package borgo

import (
	"fmt"
	"net/http"
	"reflect"
	"sync"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
)

// The `check:"..."` tags of a form (internal/check has the vocabulary):
// BindValid enforces them, and borgogen writes the same rules for the
// browser. Every other way of binding refuses a type that has them, so that
// a tag is never a decoration somebody trusts.

// formPlan is what is known of a form's type: its rules, nil for a type
// without tags, or why its tags cannot be enforced
type formPlan struct {
	rules check.Rules
	err   error
}

var (
	formPlans sync.Map // reflect.Type -> *formPlan
	untagged  = &formPlan{}
)

func planOf(t reflect.Type) *formPlan {
	if known, ok := formPlans.Load(t); ok {
		return known.(*formPlan)
	}
	plan := untagged
	if rules, err := check.Compile(check.Reflect(t)); rules != nil || err != nil {
		plan = &formPlan{rules, err}
	}
	formPlans.Store(t, plan)
	return plan
}

// refuseTagged is for the ways of binding that check no tag: borgogen refuses
// what it can follow, and this is the rest. The app's mistake, so 500 and a
// line in the log, as a struct BindMultipart cannot fill
func refuseTagged(t reflect.Type, reader string) error {
	if planOf(t) == untagged {
		return nil
	}
	return &multipartTypeError{fmt.Sprintf("%s: %s has check tags, and only borgo.BindValid enforces them; bind it with BindValid, or take the tags away [BORGO_E7016]", reader, t)}
}

// bindTagged is Bind and then the tags of T
func bindTagged[T any](r *http.Request) (T, error) {
	plan := planOf(reflect.TypeFor[T]())
	if plan.err != nil {
		var none T
		return none, &multipartTypeError{"borgo.BindValid: " + plan.err.Error() + " [BORGO_E7015]"}
	}
	v, err := decodeBody[T](r, bindLimit)
	if err != nil {
		return v, err
	}
	rv := reflect.ValueOf(&v).Elem()
	if rv.Kind() == reflect.Pointer && rv.IsNil() {
		return v, errNullForm
	}
	return v, plan.enforce(rv)
}

// enforce is what the tags refuse in a decoded value; a nil pointer has none
func (p *formPlan) enforce(v reflect.Value) error {
	if p.rules == nil {
		return nil
	}
	if v.Kind() == reflect.Pointer {
		if v.IsNil() {
			return nil
		}
		v = v.Elem()
	}
	if refused := p.rules.Check(v); len(refused) > 0 {
		return tagsRefused(refused)
	}
	return nil
}

var errNullForm = Refuse(http.StatusBadRequest, map[string]string{"error": "the body is null where a form is expected"})

// tagRefusal is an Invalid that also says each refusal as a code, so that a
// page can put it in its own words. errors.As finds the Invalid in it
type tagRefusal struct {
	fields Invalid
	codes  map[string][]any
}

func (e *tagRefusal) Error() string { return e.fields.Error() }
func (e *tagRefusal) Unwrap() error { return e.fields }

func tagsRefused(refused []check.Refused) error {
	e := &tagRefusal{Invalid{}, map[string][]any{}}
	for _, r := range refused {
		e.fields[r.Field] = r.Text()
		e.codes[r.Field] = []any{r.Code}
		if r.Limit != nil {
			e.codes[r.Field] = append(e.codes[r.Field], *r.Limit)
		}
	}
	return e
}
