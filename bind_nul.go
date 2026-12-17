package borgo

import (
	"fmt"
	"reflect"
	"strconv"
	"strings"
)

// A NUL character (U+0000) in a text field is refused at binding, as 400
// naming the field. JSON can carry one ("\u0000"), so can a form, and
// nothing a person types holds one; what reached the app with it was a 500
// from wherever it went next - Postgres refuses 0x00 in text outright, and a
// C library, a log line or a file name cut the string there (I10 of the
// attack round of 1.4.3, where a message body, a display name and a search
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
		t := v.Type()
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			name, tagged := jsonFieldName(f)
			if name == "" {
				continue
			}
			// an embedded struct gives its fields up, as encoding/json does
			inner := path
			if !(f.Anonymous && !tagged) {
				if !f.IsExported() {
					continue
				}
				inner = joinPath(path, name)
			}
			if p, found := nulIn(v.Field(i), inner, depth+1); found {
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
