package borgo

import (
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"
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
	if err != nil || plan == untagged {
		return v, err
	}
	rv := reflect.ValueOf(&v).Elem()
	if rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return v, errNullForm
		}
		rv = rv.Elem()
	}
	if refused := plan.rules.Check(rv); len(refused) > 0 {
		tagRefusals.add(r.Pattern)
		return v, tagsRefused(refused)
	}
	return v, nil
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

// routeCounter counts by the pattern a route is registered under, so what a
// visitor sends never makes a label. Past maxMetricRoutes the rest is "other"
type routeCounter struct {
	mu sync.Mutex
	n  map[string]int64
}

func (c *routeCounter) add(route string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, known := c.n[route]; route == "" || !known && len(c.n) >= maxMetricRoutes {
		route = "other"
	}
	if c.n == nil {
		c.n = map[string]int64{}
	}
	c.n[route]++
}

func (c *routeCounter) write(b *strings.Builder, name, help string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.n) == 0 {
		return
	}
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s counter\n", name, help, name)
	for _, route := range slices.Sorted(maps.Keys(c.n)) {
		fmt.Fprintf(b, "%s{route=\"%s\"} %d\n", name, escapeLabel(route), c.n[route])
	}
}

var tagRefusals routeCounter
