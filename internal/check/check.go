// Package check is the vocabulary of the `check:"..."` struct tags: what a
// tag may say, on which types, and what it means for a value. It is read
// twice - by borgo.BindValid, through reflect, and by borgogen, through
// go/types, which hands the same rules to the browser - so what a tag means
// and what is refused are decided here once.
package check

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Type is a Go type as either reader has it.
type Type interface {
	// Kind is the kind of the underlying type
	Kind() reflect.Kind
	// Name is "import/path.Name" of a named type, "" of one without
	Name() string
	// String is the type as a message writes it
	String() string
	// Elem is the element of a pointer, a slice, an array or a map
	Elem() Type
	// Members are the fields of a struct, as declared
	Members() []Member
	// Key tells one type from another
	Key() any
	// HasMethod is whether the type, or a pointer to it, has the method
	HasMethod(name string) bool
}

// Member is one field of a struct, before encoding/json's rules are applied.
type Member struct {
	Name     string
	Tag      string
	Exported bool
	Embedded bool
	Type     Type
}

// Rule is what the tags say of one field. Its JSON is the wire of the rules:
// .borgo/api-routes.json, the browser's rules() and the shared vectors.
type Rule struct {
	Name  string `json:"-"`
	Index []int  `json:"-"`
	// text, bool, i8 to u64, float, list, object, or objects: a list of them
	Kind string `json:"kind"`
	// Of is the kind of what a list holds
	Of string `json:"of,omitempty"`
	// Optional: a pointer in Go, so an absent value is told from a zero one
	Optional bool     `json:"optional,omitempty"`
	Required bool     `json:"required,omitempty"`
	Min      *float64 `json:"min,omitempty"`
	Max      *float64 `json:"max,omitempty"`
	Integer  bool     `json:"integer,omitempty"`
	OneOf    []string `json:"oneof,omitempty"`
	Format   string   `json:"format,omitempty"`
	Fields   Rules    `json:"fields,omitempty"`
}

// Rules are the rules of a struct, by the name the field has in JSON.
type Rules []Rule

// MarshalJSON writes an object of the rules by name, sorted.
func (r Rules) MarshalJSON() ([]byte, error) {
	byName := make(map[string]Rule, len(r))
	for _, rule := range r {
		byName[rule.Name] = rule
	}
	return json.Marshal(byName)
}

// UnmarshalJSON reads what MarshalJSON writes, for the rules a route written
// in TypeScript was declared with: read by name, so in no order but the names'.
func (r *Rules) UnmarshalJSON(raw []byte) error {
	var byName map[string]Rule
	if err := json.Unmarshal(raw, &byName); err != nil {
		return err
	}
	*r = Rules{}
	for name, rule := range byName {
		rule.Name = name
		*r = append(*r, rule)
	}
	slices.SortFunc(*r, func(a, b Rule) int { return strings.Compare(a.Name, b.Name) })
	return nil
}

// Formats are the named formats, each written so that Go's regular
// expressions and JavaScript's read the same thing in it: every class is
// spelled out, \u00a0 is how both write a character here, and no expression
// has two ways to match one text. packages/borgo/src/rules.ts holds the same
// table, and testdata/check-vectors.json says that it does.
var Formats = map[string]string{
	"email": `^[^` + space + `@]+@[^` + space + `@.]+(?:\.[^` + space + `@.]+)+$`,
	"url":   `^[hH][tT][tT][pP][sS]?:\/\/(?:[^\u0000-\u0020\u007f` + space + `\/?#@:[\]\\]+|\[[0-9a-fA-F:.]+\])(?::[0-9]{1,5})?(?:[\/?#][^\u0000-\u0020\u007f` + space + `]*)?$`,
	"date":  `^[0-9]{4}-[0-9]{2}-[0-9]{2}$`,
	"uuid":  `^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`,
	"slug":  `^[a-z0-9]+(?:-[a-z0-9]+)*$`,
}

// what \s is in JavaScript
const space = `\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`

// a format is never read past this many characters, unless max says another
var formatMax = map[string]float64{"email": 254, "url": 2048, "date": 10, "uuid": 36, "slug": 255}

var numbers = map[reflect.Kind]string{
	reflect.Int: "i64", reflect.Int8: "i8", reflect.Int16: "i16", reflect.Int32: "i32", reflect.Int64: "i64",
	reflect.Uint: "u64", reflect.Uint8: "u8", reflect.Uint16: "u16", reflect.Uint32: "u32", reflect.Uint64: "u64",
	reflect.Float64: "float",
}

// Compile reads the check tags reachable from t. Nil rules and a nil error
// are a type without any. The error names the field and what to do: a tag is
// enforced or refused, never passed over.
func Compile(t Type) (Rules, error) {
	if !tagged(t, map[any]bool{}) {
		return nil, nil
	}
	top := t
	if t.Kind() == reflect.Pointer {
		top = t.Elem()
	}
	if top.Kind() != reflect.Struct {
		return nil, fmt.Errorf("%s holds a struct with check tags, and the form itself has to be that struct, or a pointer to it", t)
	}
	return structRules(top, top.String(), nil)
}

// tagged is whether a check tag is reachable from t through what
// encoding/json may fill
func tagged(t Type, seen map[any]bool) bool {
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array, reflect.Map:
		return tagged(t.Elem(), seen)
	case reflect.Struct:
		if t.Name() != "" {
			if seen[t.Key()] {
				return false
			}
			seen[t.Key()] = true
		}
		for _, m := range t.Members() {
			if _, has, err := checkTag(m.Tag); has || err != nil || tagged(m.Type, seen) {
				return true
			}
		}
	}
	return false
}

// structRules are the rules of one struct. path holds the structs it is
// inside of: a type that holds itself has no end to its rules
func structRules(t Type, at string, path []any) (Rules, error) {
	if by := decodesItself(t); by != "" {
		return nil, fmt.Errorf("%s: %s reads its own JSON (%s), so its check tags would be about values nobody sees; check them in Validate", at, t, by)
	}
	if slices.Contains(path, t.Key()) {
		return nil, fmt.Errorf("%s: %s holds itself, and check tags have to come to an end; check it in Validate", at, t)
	}
	path = append(slices.Clone(path), t.Key())
	var rules Rules
	names := map[string]bool{}
	add := func(name string, index []int, rule *Rule, where string) error {
		if names[name] && (rule != nil || slices.ContainsFunc(rules, func(r Rule) bool { return r.Name == name })) {
			return fmt.Errorf("%s: two fields answer to %q, and only one of them would be checked; give each its own json name", where, name)
		}
		names[name] = true
		if rule != nil {
			rule.Name, rule.Index = name, index
			rules = append(rules, *rule)
		}
		return nil
	}
	embedding := map[any]bool{}
	var walk func(t Type, at string, index []int) error
	walk = func(t Type, at string, index []int) error {
		if embedding[t.Key()] {
			return nil // a struct embedding a pointer to itself: encoding/json stops here too
		}
		embedding[t.Key()] = true
		defer delete(embedding, t.Key())
		for i, m := range t.Members() {
			where := at + "." + m.Name
			index := append(slices.Clone(index), i)
			tag, has, err := checkTag(m.Tag)
			if err != nil {
				return fmt.Errorf("%s: %w", where, err)
			}
			name, opts, skip := jsonName(m)
			inner := m.Type
			if inner.Kind() == reflect.Pointer {
				inner = inner.Elem()
			}
			embedded := m.Embedded && inner.Kind() == reflect.Struct
			// a struct embedded under a type that is not exported is filled all
			// the same, through its fields that are, with a json name or without
			if skip || !m.Exported && !embedded {
				if has {
					return fmt.Errorf("%s: has a check tag, and JSON never fills it: it is unexported, or its json tag is \"-\"", where)
				}
				continue
			}
			checked := has || tagged(m.Type, map[any]bool{})
			switch {
			case slices.Contains(opts, "embed") && (checked || inner.Kind() == reflect.Struct):
				return fmt.Errorf("%s: json \",embed\" gives the fields inside up to the form in one encoding/json and not in another; embed the struct as Go does, or leave the option out", where)
			case name == unsure: // with a tag or without: it may be the name of one that has
				return fmt.Errorf("%s: its json name is one encoding/json takes in one version and not in another; make it of letters, digits and plain punctuation", where)
			case checked && m.Embedded && !m.Exported && m.Type.Kind() == reflect.Pointer:
				return fmt.Errorf("%s: a struct with check tags is embedded through a pointer to a type that is not exported, which JSON cannot make; embed it by value", where)
			}
			if embedded && name == "" {
				if has {
					return fmt.Errorf("%s: an embedded struct gives its fields up to the form, and is no field to check; put the tags on its fields", where)
				}
				if m.Type.Kind() == reflect.Pointer && checked {
					return fmt.Errorf("%s: a struct with check tags is embedded through a pointer, which is nil when none of its fields is sent; embed it by value", where)
				}
				if err := walk(inner, where, index); err != nil {
					return err
				}
				continue
			}
			if name == "" {
				name = m.Name
			}
			var rule *Rule
			if checked {
				if strings.ContainsAny(name, ".[]") || name == "__proto__" {
					return fmt.Errorf("%s: a checked field cannot be called %q: an error names the way to a field with dots and brackets", where, name)
				}
				if slices.Contains(opts, "string") {
					return fmt.Errorf("%s: a number written as text (json \",string\") has no check tags; check it in Validate", where)
				}
				if rule, err = fieldRule(m.Type, tag, has, where, path); err != nil {
					return err
				}
			}
			if err := add(name, index, rule, where); err != nil {
				return err
			}
		}
		return nil
	}
	if err := walk(t, at, nil); err != nil {
		return nil, err
	}
	return rules, nil
}

// decodesItself names the method by which a type reads JSON its own way
func decodesItself(t Type) string {
	for _, method := range []string{"UnmarshalJSON", "UnmarshalJSONFrom", "UnmarshalText"} {
		if t.HasMethod(method) {
			return method
		}
	}
	return ""
}

// kindOf is the kind a rule is written for, or what to say of a type that has none
func kindOf(t Type) (string, error) {
	if by := decodesItself(t); by != "" || t.Name() == "encoding/json.Number" {
		return "", fmt.Errorf("%s reads its own JSON, and what it accepts is its own to say; check it in Validate", t)
	}
	if n, ok := numbers[t.Kind()]; ok {
		return n, nil
	}
	switch t.Kind() {
	case reflect.String:
		return "text", nil
	case reflect.Bool:
		return "bool", nil
	case reflect.Struct:
		return "object", nil
	case reflect.Slice:
		return "list", nil
	case reflect.Float32:
		return "", fmt.Errorf("a float32 rounds what was sent, so the two sides would compare different numbers; use float64")
	}
	return "", fmt.Errorf("check tags are for text, numbers, *bool, slices and structs, not for %s; check it in Validate", t)
}

func fieldRule(t Type, tag string, has bool, where string, path []any) (*Rule, error) {
	refuse := func(format string, args ...any) (*Rule, error) {
		return nil, fmt.Errorf("%s: %s", where, fmt.Sprintf(format, args...))
	}
	rule := &Rule{}
	if t.Kind() == reflect.Pointer {
		rule.Optional = true
		t = t.Elem()
	}
	kind, err := kindOf(t)
	if err != nil {
		return refuse("%v", err)
	}
	rule.Kind = kind
	inner := t
	if kind == "list" {
		if rule.Optional {
			return refuse("a pointer to a slice says nothing a slice does not; use %s", t)
		}
		of := t.Elem()
		if of.Kind() == reflect.Uint8 {
			return refuse("[]byte is bytes and not a list; check it in Validate")
		}
		if of.Kind() == reflect.Pointer && of.Elem().Kind() == reflect.Struct {
			rule.Optional, of = true, of.Elem()
		}
		if rule.Of, err = kindOf(of); err != nil {
			return refuse("%v", err)
		}
		if rule.Of == "list" {
			return refuse("check tags do not reach into a list of lists; check it in Validate")
		}
		inner = of
		if rule.Of == "object" {
			rule.Kind, rule.Of = "objects", ""
		}
	}
	if inner.Kind() == reflect.Struct && tagged(inner, map[any]bool{}) {
		if rule.Fields, err = structRules(inner, where, path); err != nil {
			return nil, err
		}
	}
	if !has {
		return rule, nil
	}
	if err := rule.read(tag); err != nil {
		return refuse("check:%q: %v", tag, err)
	}
	return rule, nil
}

// read fills a rule from the words of a tag
func (r *Rule) read(tag string) error {
	if strings.TrimSpace(tag) == "" {
		return fmt.Errorf("says nothing; write a rule or take the tag away")
	}
	text, list := r.Kind == "text", r.Kind == "list" || r.Kind == "objects"
	number := !text && !list && r.Kind != "bool" && r.Kind != "object"
	seen := map[string]bool{}
	for _, word := range strings.Split(tag, ",") {
		name, value, valued := strings.Cut(word, "=")
		if seen[name] {
			return fmt.Errorf("says %s twice", name)
		}
		seen[name] = true
		takes := name == "min" || name == "max" || name == "oneof"
		_, format := Formats[name]
		switch {
		case !takes && !format && name != "required" && name != "integer":
			return fmt.Errorf("%q is not a rule; the rules are required, min=, max=, integer, oneof=, email, url, date, uuid and slug", name)
		case takes && value == "":
			return fmt.Errorf("%s needs a value, written after it: %s=", name, name)
		case !takes && valued:
			return fmt.Errorf("%s takes no value", name)
		case name == "required" && (number || r.Kind == "bool") && !r.Optional:
			return fmt.Errorf("required cannot tell a 0 or a false that was sent from one that was not; use a pointer (*int, *bool), or min and max")
		case name == "required" && r.Kind == "object" && !r.Optional:
			return fmt.Errorf("required cannot tell a struct that was sent from an empty one; use a pointer to it")
		case (name == "min" || name == "max") && !text && !list && !number, (format || name == "oneof") && !text, name == "integer" && r.Kind != "float":
			return fmt.Errorf("%s is not for this type: min and max are for text, numbers and lists, integer for a float64, the rest for text", name)
		}
		switch {
		case name == "required":
			r.Required = true
		case name == "integer":
			r.Integer = true
		case name == "oneof":
			options := strings.Split(value, " ")
			for i, option := range options {
				if option == "" || slices.Contains(options[:i], option) || !utf8.ValidString(option) || strings.ContainsFunc(option, func(c rune) bool { return c == utf8.RuneError || unicode.IsControl(c) }) {
					return fmt.Errorf("oneof is a list of different words with one space between them: oneof=free pro")
				}
			}
			r.OneOf = options
		case format:
			if r.Format != "" {
				return fmt.Errorf("a text has one format, and this says %s and %s", r.Format, name)
			}
			r.Format = name
		default:
			limit, err := readLimit(value)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			if !number && (limit < 1 || limit != math.Trunc(limit)) {
				return fmt.Errorf("%s=%s: a length is a whole number of 1 or more", name, value)
			}
			if number && r.Kind != "float" && limit != math.Trunc(limit) {
				return fmt.Errorf("%s=%s: the field is a whole number", name, value)
			}
			if name == "min" {
				r.Min = &limit
			} else {
				r.Max = &limit
			}
		}
	}
	if r.OneOf != nil && (r.Min != nil || r.Max != nil || r.Format != "") {
		return fmt.Errorf("oneof already says which texts there are, and takes only required beside it")
	}
	if text && r.Min != nil && *r.Min == 1 && !r.Required {
		return fmt.Errorf("min=1 says nothing: an empty text is no value, and only required refuses it")
	}
	if r.Format != "" && r.Max == nil {
		limit := formatMax[r.Format]
		r.Max = &limit
	}
	if r.Min != nil && r.Max != nil && *r.Min > *r.Max {
		return fmt.Errorf("no value is at least %v and at most %v", *r.Min, *r.Max)
	}
	return nil
}

var limitText = regexp.MustCompile(`^-?[0-9]{1,16}(?:\.[0-9]{1,16})?$`)

// readLimit reads the number of a min or a max: one a JavaScript number
// holds as it is written
func readLimit(value string) (float64, error) {
	n, err := strconv.ParseFloat(value, 64)
	if err != nil || !limitText.MatchString(value) || math.Abs(n) >= 1<<53 {
		return 0, fmt.Errorf("%q is not a plain number under 2^53", value)
	}
	return n + 0, nil // and -0 is 0
}

// checkTag is the check tag of a field. A struct tag that cannot be read to
// its end - a comma where a space goes - hides every key after the mistake,
// and is refused when check is one of them
func checkTag(tag string) (value string, has bool, err error) {
	if value, has = reflect.StructTag(tag).Lookup("check"); has {
		return value, true, nil
	}
	if strings.Contains(tag, "check:") && hidesCheck(tag) {
		return "", false, fmt.Errorf("the struct tag `%s` is not key:\"value\" pairs with one space between them, so its check is never read", tag)
	}
	return "", false, nil
}

var tagPair = regexp.MustCompile(`^ *[a-zA-Z0-9_][^ :"\x00-\x1f\x7f]*:"(?:[^"\\]|\\.)*"`)

func hidesCheck(tag string) bool {
	for {
		pair := tagPair.FindString(tag)
		if pair == "" {
			return regexp.MustCompile(`(?:^|[^a-zA-Z0-9_])check:`).MatchString(tag)
		}
		tag = tag[len(pair):]
	}
}

// unsure is the name of a field whose json tag has one that the two
// encoding/json there are - go 1.27's, and the one GOEXPERIMENT=nojsonv2
// brings back - read differently
const unsure = "\x00"

var jsonOption = regexp.MustCompile(`^[\p{L}\p{N}_]*`)

// jsonName reads a field's json tag as encoding/json does: the name, "" for
// none; the options; and whether the field is left out
func jsonName(m Member) (name string, opts []string, skip bool) {
	tag := reflect.StructTag(m.Tag).Get("json")
	if tag == "-" {
		return "", nil, true
	}
	name, rest, _ := strings.Cut(tag, ",")
	for _, opt := range strings.Split(rest, ",") {
		opts = append(opts, jsonOption.FindString(opt)) // string:x is string
	}
	for _, c := range name {
		if !strings.ContainsRune("!#$%&()*+-./:;<=>?@[]^_{|}~ ", c) && !unicode.IsLetter(c) && !unicode.IsDigit(c) {
			return unsure, opts, false
		}
	}
	return name, opts, false
}
