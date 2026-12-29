package borgo

import (
	"errors"
	"net/http"
	"reflect"
	"sort"
	"strings"
)

// One way to say "this form is wrong, and here": every app with more than a
// few forms invented its own body for it, and the page reading it had to
// know which. Invalid is that answer - a 422 with the fields named - and
// BindValid is Bind that asks the form itself whether it is acceptable.

// Invalid is a refusal that names fields: what a form's Validate returns
// when it is not acceptable, each field with what is wrong with it.
//
//	func (f Signup) Validate() error {
//		bad := borgo.Invalid{}
//		if !strings.Contains(f.Email, "@") {
//			bad["email"] = "not an address"
//		}
//		return bad.OrNil()
//	}
//
// BindError writes it as 422 {"error": ..., "fields": {...}}, and on the
// other side ApiError.fields() reads it back.
type Invalid map[string]string

// Error names the fields, sorted: what a log line says of it.
func (v Invalid) Error() string {
	names := make([]string, 0, len(v))
	for name := range v {
		names = append(names, name)
	}
	sort.Strings(names)
	return "invalid: " + strings.Join(names, ", ")
}

// OrNil is the error to return from Validate: nil when nothing was found
// wrong. Returning an empty Invalid directly would be a non-nil error that
// refuses a form with nothing wrong in it.
func (v Invalid) OrNil() error {
	if len(v) == 0 {
		return nil
	}
	return v
}

// BindValid is Bind for a form that says what it accepts. The `check:"..."`
// tags of its fields are enforced after decoding, and then a T with a
// Validate() error method - on the value or on its pointer - is asked, for
// what a tag cannot say: Validate is never given a value the tags refused.
// An Invalid, or a Refuse, is written by BindError as the form meant it.
//
//	type Signup struct {
//		Email string `json:"email" check:"required,email"`
//		Age   int    `json:"age" check:"min=13,max=130"`
//	}
//
//	form, err := borgo.BindValid[Signup](r)
//	if err != nil {
//		borgo.BindError(w, err)
//		return
//	}
func BindValid[T any](r *http.Request) (T, error) {
	v, err := bindTagged[T](r)
	if err != nil {
		return v, err
	}
	// T may itself be a pointer: then the form is v, and &v is a pointer to
	// a pointer that has no methods at all - asked that way, a *Form was
	// never judged (found by the verifier of 1.1)
	type judge interface{ Validate() error }
	if rv := reflect.ValueOf(&v).Elem(); rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return v, errNullForm
		}
		if j, ok := any(v).(judge); ok {
			return v, j.Validate()
		}
		return v, nil
	}
	if j, ok := any(&v).(judge); ok {
		if err := j.Validate(); err != nil {
			return v, err
		}
	}
	return v, nil
}

// writeValidation answers a form's own refusal, and reports whether err was
// one: an Invalid as 422 with its fields, a Refuse as its status and body.
// What the tags refused has its codes beside the fields. Nothing the visitor
// sent is in either, and writeJSON escapes what HTML would read.
func writeValidation(w http.ResponseWriter, err error) bool {
	if tags := (*tagRefusal)(nil); errors.As(err, &tags) {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "some fields are not acceptable", "fields": tags.fields, "codes": tags.codes})
		return true
	}
	var fields Invalid
	if errors.As(err, &fields) {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "some fields are not acceptable", "fields": map[string]string(fields)})
		return true
	}
	if refusal := (*Refusal)(nil); errors.As(err, &refusal) {
		writeRefusal(w, err, http.StatusBadRequest, nil)
		return true
	}
	return false
}
