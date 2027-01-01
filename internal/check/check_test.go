package check_test

import (
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
)

func sortedKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }

type node struct {
	Name string  `json:"name" check:"required"`
	Next []*node `json:"next"`
}

type embedsItself struct {
	*embedsItself        //lint:ignore U1000 what is tried is that it is there
	Name          string `json:"name" check:"required"`
}

type ownText string

func (o *ownText) UnmarshalText([]byte) error { return nil }

type ownJSON struct {
	Name string `json:"name" check:"required"`
}

func (o *ownJSON) UnmarshalJSON([]byte) error { return nil }

type box[T any] struct {
	Value T `json:"value"`
}

type boxed[T any] struct {
	Value T `json:"value" check:"max=3"`
}

// field is a struct of one field, called V, with the tag
func field(typ any, tag string) reflect.Type {
	t := reflect.TypeOf(typ)
	return reflect.StructOf([]reflect.StructField{{Name: "V", Type: t, Tag: reflect.StructTag(tag)}})
}

// Every tag is enforced or refused by name: nothing is passed over
func TestRefusedTags(t *testing.T) {
	for _, c := range []struct {
		name string
		typ  reflect.Type
		says string
	}{
		{"an unknown rule", field("", `check:"requird"`), `"requird" is not a rule`},
		{"a blank before a rule", field("", `check:"required, email"`), `" email" is not a rule`},
		{"an empty tag", field("", `check:""`), "says nothing"},
		{"a rule said twice", field("", `check:"max=1,max=2"`), "says max twice"},
		{"two formats", field("", `check:"email,url"`), "one format"},
		{"max without a value", field("", `check:"max"`), "max needs a value"},
		{"max of nothing", field("", `check:"max="`), "max needs a value"},
		{"max of a word", field("", `check:"max=ten"`), "not a plain number"},
		{"max in another base", field("", `check:"max=0x10"`), "not a plain number"},
		{"max with an exponent", field(1, `check:"max=1e3"`), "not a plain number"},
		{"max that is no number", field(1.5, `check:"max=NaN"`), "not a plain number"},
		{"max past what a browser counts", field(1, `check:"max=9007199254740992"`), "2^53"},
		{"a length with a fraction", field("", `check:"max=1.5"`), "whole number of 1 or more"},
		{"a length below one", field("", `check:"max=0"`), "whole number of 1 or more"},
		{"a negative length", field([]string{}, `check:"min=-1"`), "whole number of 1 or more"},
		{"a fraction on a whole number", field(1, `check:"min=1.5"`), "the field is a whole number"},
		{"min over max", field(1, `check:"min=5,max=4"`), "no value"},
		{"min over a format's own max", field("", `check:"date,min=11"`), "no value"},
		{"min=1 of an optional text", field("", `check:"min=1"`), "only required"},
		{"a value for required", field("", `check:"required=yes"`), "takes no value"},
		{"a value for a format", field("", `check:"email=x"`), "takes no value"},
		{"oneof of one empty word", field("", `check:"oneof=a  b"`), "different words"},
		{"oneof with a word twice", field("", `check:"oneof=a a"`), "different words"},
		{"oneof with a replacement character", field("", "check:\"oneof=a\ufffd\""), "different words"},
		{"oneof and a length", field("", `check:"oneof=a b,max=3"`), "oneof already says"},
		{"required on a number", field(1, `check:"required"`), "use a pointer"},
		{"required on a bool", field(true, `check:"required"`), "use a pointer"},
		{"required on a struct", field(address{}, `check:"required"`), "use a pointer"},
		{"max on a bool", field(new(bool), `check:"max=1"`), "not for this type"},
		{"max on a struct", field(&address{}, `check:"max=1"`), "not for this type"},
		{"email on a number", field(1, `check:"email"`), "not for this type"},
		{"oneof on a number", field(1, `check:"oneof=1 2"`), "not for this type"},
		{"email on a list", field([]string{}, `check:"email"`), "not for this type"},
		{"integer on a whole number", field(1, `check:"integer"`), "not for this type"},
		{"integer on a text", field("", `check:"integer"`), "not for this type"},
		{"a float32", field(float32(1), `check:"max=1"`), "use float64"},
		{"a list of float32", field([]float32{}, `check:"max=1"`), "use float64"},
		{"a map", field(map[string]string{}, `check:"max=1"`), "not for map[string]string"},
		{"an array", field([2]int{}, `check:"max=1"`), "not for [2]int"},
		{"an interface", field(struct{ V any }{}, `check:"required"`), "use a pointer"},
		{"any", reflect.TypeFor[struct {
			V any `check:"required"`
		}](), "not for interface {}"},
		{"bytes", field([]byte{}, `check:"max=1"`), "bytes"},
		{"a list of lists", field([][]string{}, `check:"max=1"`), "list of lists"},
		{"a pointer to a list", field(&[]string{}, `check:"max=1"`), "pointer to a slice"},
		{"a pointer to a pointer", field(new(*string), `check:"max=1"`), "not for *string"},
		{"a time", field(time.Time{}, `check:"max=1"`), "reads its own JSON"},
		{"a json.Number", field(json.Number(""), `check:"max=1"`), "reads its own JSON"},
		{"a text that decodes itself", field(ownText(""), `check:"max=1"`), "reads its own JSON"},
		{"a struct that decodes itself", reflect.TypeFor[ownJSON](), "reads its own JSON"},
		{"a field that is one", field(ownJSON{}, ``), "reads its own JSON"},
		{"a struct that embeds one", reflect.TypeFor[struct{ ownJSON }](), "reads its own JSON"},
		{"a number written as text", field(1, `json:"v,string" check:"max=1"`), "written as text"},
		{"a field JSON leaves out", field("", `json:"-" check:"max=1"`), "JSON never fills it"},
		{"an unexported field", reflect.TypeFor[struct {
			v string `check:"max=1"` //lint:ignore U1000 read by reflect
		}](), "JSON never fills it"},
		{"a comma between two keys", field("", `json:"v",check:"required"`), "never read"},
		{"a blank after the key", field("", `check: "required"`), "never read"},
		{"a dot in the name", field("", `json:"a.b" check:"max=1"`), "cannot be called"},
		{"a name JavaScript owns", field("", `json:"__proto__" check:"max=1"`), "cannot be called"},
		{"a tagged embedded struct", reflect.TypeFor[struct {
			address `check:"required"`
		}](), "gives its fields up"},
		{"a struct embedded through a pointer", reflect.TypeFor[struct{ *address }](), "embed it by value"},
		{"a named embed through a pointer nothing makes", reflect.TypeFor[struct {
			*address `json:"at"`
		}](), "JSON cannot make"},
		{"the embed option", field(address{}, `json:",embed"`), "in one encoding/json and not in another"},
		{"the embed option on a name", field(address{}, `json:"at,embed:x"`), "in one encoding/json and not in another"},
		{"a name of one version", field("", `json:"a'b" check:"max=1"`), "in one version and not in another"},
		{"two fields of one name", reflect.TypeFor[struct {
			address
			City string `json:"city"`
		}](), "two fields answer"},
		{"two of one name, the tag on the second", reflect.StructOf([]reflect.StructField{
			{Name: "A", Type: reflect.TypeFor[string](), Tag: `json:"a"`},
			{Name: "B", Type: reflect.TypeFor[string](), Tag: `json:"a" check:"max=1"`},
		}), "two fields answer"},
		{"a type that holds itself", reflect.TypeFor[node](), "holds itself"},
		{"a type that embeds itself", reflect.TypeFor[embedsItself](), "embed it by value"},
		{"tags in a map", field(map[string]address{}, ``), "not for map"},
		{"tags in a list of lists", field([][]address{}, ``), "list of lists"},
		{"tags in an array", field([2]address{}, ``), "not for [2]"},
		{"a list of forms", reflect.TypeFor[[]address](), "has to be that struct"},
		{"a map of forms", reflect.TypeFor[map[string]address](), "has to be that struct"},
		{"a generic of a type the tag is not for", reflect.TypeFor[boxed[bool]](), "not for this type"},
	} {
		t.Run(c.name, func(t *testing.T) {
			rules, err := check.Compile(check.Reflect(c.typ))
			if err == nil || !strings.Contains(err.Error(), c.says) {
				t.Errorf("%s: rules %v, error %v; want one that says %q", c.typ, rules, err, c.says)
			}
		})
	}
}

func TestTypesWithoutTags(t *testing.T) {
	type plain struct {
		*plain        //lint:ignore U1000 what is tried is that it is there
		Gorm   string `gorm:"not null;check:age > 13"`
		Any    any
		M      map[string][]time.Time
	}
	for _, typ := range []reflect.Type{reflect.TypeFor[plain](), reflect.TypeFor[string](), reflect.TypeFor[any](), reflect.TypeFor[map[string]any](), reflect.TypeFor[box[time.Time]]()} {
		if rules, err := check.Compile(check.Reflect(typ)); rules != nil || err != nil {
			t.Errorf("%s: %v, %v", typ, rules, err)
		}
	}
	for _, typ := range []reflect.Type{reflect.TypeFor[box[address]](), reflect.TypeFor[boxed[string]](), reflect.TypeFor[*address]()} {
		if rules, err := check.Compile(check.Reflect(typ)); len(rules) == 0 || err != nil {
			t.Errorf("%s: %v, %v", typ, rules, err)
		}
	}
}

// two types of one name in two functions are two types
func TestTypesOfOneName(t *testing.T) {
	a := func() any { type form struct{ A string }; return form{} }()
	b := func() any {
		type form struct {
			B string `check:"required"`
		}
		return form{}
	}()
	typ := reflect.StructOf([]reflect.StructField{{Name: "A", Type: reflect.TypeOf(a)}, {Name: "B", Type: reflect.TypeOf(b)}})
	if rules, err := check.Compile(check.Reflect(typ)); len(rules) != 1 || err != nil {
		t.Errorf("%v, %v", rules, err)
	}
}

func TestRefusalsAreBounded(t *testing.T) {
	form := struct {
		Lines []line `json:"lines"`
	}{make([]line, 10_000)}
	if n := len(compile(t, form).Check(reflect.ValueOf(form))); n != check.MaxRefused {
		t.Errorf("%d fields named", n)
	}
}

// A megabyte is judged in the time it takes to read it: ten times the text,
// about ten times the time, on the texts a backtracking engine dies of
func TestRulesAreLinear(t *testing.T) {
	const million = 1_000_000
	for name, text := range map[string]string{
		"email": "a@" + strings.Repeat("a.", million/2) + "@", "slug": strings.Repeat("a-", million/2),
		"url": "http://" + strings.Repeat("a", million) + " ", "max": strings.Repeat("\u0301", million/2),
	} {
		tag := `check:"` + name + `,max=9000000"`
		if name == "max" {
			tag = `check:"max=10"`
		}
		typ := field("", tag)
		v := reflect.New(typ).Elem()
		v.Field(0).SetString(text)
		rules, err := check.Compile(check.Reflect(typ))
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		if len(rules.Check(v)) != 1 {
			t.Errorf("%s: accepted", name)
		}
		if took := time.Since(start); took > 3*time.Second {
			t.Errorf("%s: %s for a megabyte", name, took)
		}
	}
}
