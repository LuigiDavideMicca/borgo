package passkey

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"unicode/utf8"
)

// The CBOR an authenticator writes, and no more of RFC 8949 than that:
// integers, byte and text strings, arrays, maps, false, true and null, each
// with the length it declares. What an authenticator never writes is
// refused, not skipped: a tag, a float, a length left open, an integer
// written longer than it needs to be (CTAP2's canonical form), a map with a
// key twice. Whoever sends this is a stranger, so nothing is allocated for a
// length the input is too short to hold, and nesting and the number of items
// have a ceiling.

type cborKind uint8

const (
	cborUint cborKind = iota
	// n is the distance below -1: the value is -1 - n
	cborNegative
	cborBytes
	cborText
	cborArray
	cborMap
	cborBool
	cborNull
)

const (
	cborMaxDepth = 8
	cborMaxItems = 1024
)

type cborValue struct {
	kind    cborKind
	n       uint64
	b       []byte
	items   []cborValue
	entries []cborEntry
	t       bool
}

type cborEntry struct{ key, value cborValue }

var errCBOR = errors.New("cbor")

func cborErr(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{errCBOR}, args...)...)
}

// decodeCBOR reads one item from the front of in and returns what follows it.
func decodeCBOR(in []byte) (cborValue, []byte, error) {
	r := cborReader{in: in}
	v, err := r.item(0)
	if err != nil {
		return cborValue{}, nil, err
	}
	return v, in[r.pos:], nil
}

type cborReader struct {
	in    []byte
	pos   int
	items int
}

func (r *cborReader) left() uint64 { return uint64(len(r.in) - r.pos) }

// head is an item's major type and its argument
func (r *cborReader) head() (major byte, arg uint64, err error) {
	if r.left() < 1 {
		return 0, 0, cborErr("it ends where an item begins")
	}
	first := r.in[r.pos]
	r.pos++
	major, info := first>>5, first&31
	if info < 24 {
		return major, uint64(info), nil
	}
	if info > 27 {
		if info == 31 {
			return 0, 0, cborErr("a length left open")
		}
		return 0, 0, cborErr("a reserved head %#x", first)
	}
	size := 1 << (info - 24)
	if r.left() < uint64(size) {
		return 0, 0, cborErr("it ends inside a head")
	}
	for i := 0; i < size; i++ {
		arg = arg<<8 | uint64(r.in[r.pos+i])
	}
	r.pos += size
	// the shortest form, as CTAP2 has it; a float or a simple value in these
	// bytes is refused by its major type below
	if major != 7 {
		floor := [...]uint64{24, 1 << 8, 1 << 16, 1 << 32}[info-24]
		if arg < floor {
			return 0, 0, cborErr("a number written longer than it needs to be")
		}
	}
	return major, arg, nil
}

func (r *cborReader) item(depth int) (cborValue, error) {
	if depth > cborMaxDepth {
		return cborValue{}, cborErr("nested deeper than %d", cborMaxDepth)
	}
	r.items++
	if r.items > cborMaxItems {
		return cborValue{}, cborErr("more than %d items", cborMaxItems)
	}
	at := r.pos
	major, arg, err := r.head()
	if err != nil {
		return cborValue{}, err
	}
	switch major {
	case 0:
		return cborValue{kind: cborUint, n: arg}, nil
	case 1:
		return cborValue{kind: cborNegative, n: arg}, nil
	case 2, 3:
		if arg > r.left() {
			return cborValue{}, cborErr("a string of %d bytes with %d left", arg, r.left())
		}
		b := r.in[r.pos : r.pos+int(arg)]
		r.pos += int(arg)
		if major == 2 {
			return cborValue{kind: cborBytes, b: b}, nil
		}
		if !utf8.Valid(b) {
			return cborValue{}, cborErr("a text that is not UTF-8")
		}
		return cborValue{kind: cborText, b: b}, nil
	case 4:
		// an item is a byte at least
		if arg > r.left() {
			return cborValue{}, cborErr("an array of %d items with %d bytes left", arg, r.left())
		}
		v := cborValue{kind: cborArray, items: make([]cborValue, 0, min(arg, cborMaxItems))}
		for i := uint64(0); i < arg; i++ {
			it, err := r.item(depth + 1)
			if err != nil {
				return cborValue{}, err
			}
			v.items = append(v.items, it)
		}
		return v, nil
	case 5:
		if arg > r.left()/2 {
			return cborValue{}, cborErr("a map of %d pairs with %d bytes left", arg, r.left())
		}
		v := cborValue{kind: cborMap, entries: make([]cborEntry, 0, min(arg, cborMaxItems))}
		for i := uint64(0); i < arg; i++ {
			k, err := r.item(depth + 1)
			if err != nil {
				return cborValue{}, err
			}
			if k.kind != cborUint && k.kind != cborNegative && k.kind != cborText {
				return cborValue{}, cborErr("a map key that is neither a number nor a text")
			}
			for _, e := range v.entries {
				if e.key.kind == k.kind && e.key.n == k.n && bytes.Equal(e.key.b, k.b) {
					return cborValue{}, cborErr("a map with a key twice")
				}
			}
			val, err := r.item(depth + 1)
			if err != nil {
				return cborValue{}, err
			}
			v.entries = append(v.entries, cborEntry{k, val})
		}
		return v, nil
	case 6:
		return cborValue{}, cborErr("a tag")
	}
	// major 7: only the three simple values, each one byte
	switch r.in[at] {
	case 0xf4:
		return cborValue{kind: cborBool}, nil
	case 0xf5:
		return cborValue{kind: cborBool, t: true}, nil
	case 0xf6:
		return cborValue{kind: cborNull}, nil
	}
	return cborValue{}, cborErr("a float or a simple value, %#x", r.in[at])
}

// int is the value of an integer that fits an int64
func (v cborValue) int() (int64, bool) {
	switch {
	case v.kind == cborUint && v.n <= math.MaxInt64:
		return int64(v.n), true
	case v.kind == cborNegative && v.n <= math.MaxInt64:
		return -1 - int64(v.n), true
	}
	return 0, false
}

// field is the value under a text key of a map
func (v cborValue) field(name string) (cborValue, bool) {
	if v.kind != cborMap {
		return cborValue{}, false
	}
	for _, e := range v.entries {
		if e.key.kind == cborText && string(e.key.b) == name {
			return e.value, true
		}
	}
	return cborValue{}, false
}

// label is the value under an integer key of a map, as COSE names its fields
func (v cborValue) label(n int64) (cborValue, bool) {
	if v.kind != cborMap {
		return cborValue{}, false
	}
	for _, e := range v.entries {
		if k, ok := e.key.int(); ok && e.key.kind != cborText && k == n {
			return e.value, true
		}
	}
	return cborValue{}, false
}
