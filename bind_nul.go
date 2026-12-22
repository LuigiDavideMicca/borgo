package borgo

import (
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"sync"
)

// A NUL character (U+0000) in a text field is refused at binding, as 400
// naming the field. JSON can carry one ("\u0000"), so can a form, and
// nothing a person types holds one; what reached the app with it was a 500
// from wherever it went next - Postgres refuses 0x00 in text outright, and a
// C library, a log line or a file name cut the string there (I10 of the
// attack round of 1.5.0, where a message body, a display name and a search
// each answered 500). One place to refuse it is better than every handler
// remembering to.
//
// Every string the decoded value holds is looked at: fields, nested structs,
// slices, arrays, maps (keys and values), pointers and interfaces, so a
// map[string]any body is covered as a struct is. Bytes are not text: a
// []byte arrives as base64 and json.RawMessage as it was written, and either
// carries a 0x00 that is meant - that is the way to take binary in a body.

// nulFieldError is the refusal: BindError answers it 400 with its words
type nulFieldError struct{ field string }

func (e *nulFieldError) Error() string {
	return fmt.Sprintf("field %s contains a NUL character (U+0000), which no text field accepts", strconv.Quote(e.field))
}

// refuseNul is the check after a decode: the first field holding a NUL, as
// an error, or nil
func refuseNul(v reflect.Value) error {
	// nearly every body holds none, and is walked once without writing down
	// the way to each of its strings
	if !holdsNul(v, 0) {
		return nil
	}
	if path, found := nulIn(v, "", 0); found {
		if path == "" {
			path = "(the body)"
		}
		return &nulFieldError{field: path}
	}
	return nil
}

// how deep the walk goes: encoding/json stops at 10,000 levels, and a value
// that deep is walked to its first NUL at most once per level - but a
// pointer cycle in a type the app filled by hand is no business of Bind's
const nulWalkDepth = 10_000

// nulField is a field the walk goes into: under the name the client sent, or
// under none, an embedded struct's fields being its parent's
type nulField struct {
	index int
	name  string
}

// the fields of each struct type seen; a type's do not change
var nulFields sync.Map // reflect.Type -> []nulField

func nulFieldsOf(t reflect.Type) []nulField {
	if known, ok := nulFields.Load(t); ok {
		return known.([]nulField)
	}
	fields := []nulField{}
	for i := range t.NumField() {
		f := t.Field(i)
		name, tagged := jsonFieldName(f)
		switch {
		case name == "":
		// an embedded struct gives its fields up, as encoding/json does
		case f.Anonymous && !tagged:
			fields = append(fields, nulField{index: i})
		case f.IsExported():
			fields = append(fields, nulField{index: i, name: name})
		}
	}
	nulFields.Store(t, fields)
	return fields
}

// holdsNul is whether nulIn would find one: the same walk, without the path
func holdsNul(v reflect.Value, depth int) bool {
	if depth > nulWalkDepth || !v.IsValid() {
		return false
	}
	switch v.Kind() {
	case reflect.String:
		return strings.IndexByte(v.String(), 0) >= 0
	case reflect.Pointer, reflect.Interface:
		return !v.IsNil() && holdsNul(v.Elem(), depth+1)
	case reflect.Struct:
		for _, f := range nulFieldsOf(v.Type()) {
			if holdsNul(v.Field(f.index), depth+1) {
				return true
			}
		}
	case reflect.Slice, reflect.Array:
		if scalarKind(v.Type().Elem().Kind()) {
			return false
		}
		for i := range v.Len() {
			if holdsNul(v.Index(i), depth+1) {
				return true
			}
		}
	case reflect.Map:
		if v.Len() == 0 {
			return false
		}
		iter := v.MapRange()
		for iter.Next() {
			if holdsNul(iter.Key(), depth+1) || holdsNul(iter.Value(), depth+1) {
				return true
			}
		}
	}
	return false
}

// nulIn reports the path, in the names the client sent, of the first string
// holding a NUL
func nulIn(v reflect.Value, path string, depth int) (string, bool) {
	if depth > nulWalkDepth || !v.IsValid() {
		return "", false
	}
	switch v.Kind() {
	case reflect.String:
		return path, strings.IndexByte(v.String(), 0) >= 0
	case reflect.Pointer, reflect.Interface:
		if v.IsNil() {
			return "", false
		}
		return nulIn(v.Elem(), path, depth+1)
	case reflect.Struct:
		for _, f := range nulFieldsOf(v.Type()) {
			inner := path
			if f.name != "" {
				inner = joinPath(path, f.name)
			}
			if p, found := nulIn(v.Field(f.index), inner, depth+1); found {
				return p, true
			}
		}
	case reflect.Slice, reflect.Array:
		// bytes are bytes: base64 in JSON, binary on purpose. And a list of
		// numbers or booleans holds no text to look at
		if scalarKind(v.Type().Elem().Kind()) {
			return "", false
		}
		for i := 0; i < v.Len(); i++ {
			if p, found := nulIn(v.Index(i), path+"["+strconv.Itoa(i)+"]", depth+1); found {
				return p, true
			}
		}
	case reflect.Map:
		iter := v.MapRange()
		for iter.Next() {
			key := "?"
			if k := iter.Key(); k.Kind() == reflect.String {
				key = k.String()
			} else if k.CanInterface() {
				key = fmt.Sprint(k.Interface())
			}
			if p, found := nulIn(iter.Key(), joinPath(path, key), depth+1); found {
				return p, true
			}
			if p, found := nulIn(iter.Value(), joinPath(path, key), depth+1); found {
				return p, true
			}
		}
	}
	return "", false
}

func joinPath(path, name string) string {
	if path == "" {
		return name
	}
	return path + "." + name
}

func scalarKind(k reflect.Kind) bool {
	switch k {
	case reflect.Bool, reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr,
		reflect.Float32, reflect.Float64, reflect.Complex64, reflect.Complex128:
		return true
	}
	return false
}
