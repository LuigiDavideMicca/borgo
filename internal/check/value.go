package check

import (
	"math"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Refused is one field that a rule refuses: the way to it, in the names of
// the JSON, which rule, and the limit the rule has. Nothing of the value is
// in it.
type Refused struct {
	Field string
	Code  string
	Limit *float64
}

// MaxRefused is how many fields are named: a list of ten thousand wrong rows
// is as wrong as one of a hundred, and the answer is not longer than the body
const MaxRefused = 100

var expressions = func() map[string]*regexp.Regexp {
	out := map[string]*regexp.Regexp{}
	for name, text := range Formats {
		out[name] = regexp.MustCompile(regexp.MustCompile(`\\u([0-9a-f]{4})`).ReplaceAllString(strings.ReplaceAll(text, `\/`, `/`), `\x{$1}`))
	}
	return out
}()

// Check is what the rules refuse in v, a struct they were compiled from.
func (r Rules) Check(v reflect.Value) []Refused {
	return r.check(v, "", nil)
}

func (r Rules) check(v reflect.Value, at string, out []Refused) []Refused {
	for i := range r {
		if len(out) >= MaxRefused {
			return out
		}
		rule := &r[i]
		field := v.FieldByIndex(rule.Index)
		code, limit := rule.one(field)
		if code != "" {
			out = append(out, Refused{at + rule.Name, code, limit})
			continue
		}
		switch {
		case rule.Fields == nil:
		case rule.Kind == "object":
			if field.Kind() == reflect.Pointer {
				if field.IsNil() {
					continue
				}
				field = field.Elem()
			}
			out = rule.Fields.check(field, at+rule.Name+".", out)
		default:
			for n := range field.Len() {
				item := field.Index(n)
				if item.Kind() == reflect.Pointer {
					if item.IsNil() {
						continue
					}
					item = item.Elem()
				}
				if out = rule.Fields.check(item, at+rule.Name+"["+strconv.Itoa(n)+"].", out); len(out) >= MaxRefused {
					return out
				}
			}
		}
	}
	return out
}

// one judges a field itself, and not what is inside it
func (r *Rule) one(v reflect.Value) (code string, limit *float64) {
	if v.Kind() == reflect.Pointer {
		if v.IsNil() {
			if r.Required {
				return "required", nil
			}
			return "", nil
		}
		v = v.Elem()
	}
	var n float64
	switch r.Kind {
	case "object", "bool":
		return "", nil
	case "text":
		return r.text(v.String())
	case "list", "objects":
		n = float64(v.Len())
		if n == 0 && r.Required {
			return "required", nil
		}
		return r.limits(n, "tooFew", "tooMany")
	case "float":
		n = v.Float()
		if r.Integer && (n != math.Trunc(n) || math.Abs(n) >= 1<<53) {
			return "notWhole", nil
		}
	default:
		if v.CanInt() {
			n = float64(v.Int())
		} else {
			n = float64(v.Uint())
		}
	}
	return r.limits(n, "tooSmall", "tooLarge")
}

func (r *Rule) limits(n float64, under, over string) (string, *float64) {
	if r.Max != nil && n > *r.Max {
		return over, r.Max
	}
	if r.Min != nil && n < *r.Min {
		return under, r.Min
	}
	return "", nil
}

func (r *Rule) text(s string) (string, *float64) {
	if s == "" {
		if r.Required {
			return "required", nil
		}
		return "", nil
	}
	if r.OneOf != nil {
		for _, option := range r.OneOf {
			if s == option {
				return "", nil
			}
		}
		return "notOption", nil
	}
	if r.Min != nil || r.Max != nil {
		// characters, and the line break of a textarea is one of them, as the
		// browser counts for maxlength
		n := utf8.RuneCountInString(s) - strings.Count(s, "\r\n")
		if code, limit := r.limits(float64(n), "tooShort", "tooLong"); code != "" {
			return code, limit
		}
	}
	if r.Format == "" {
		return "", nil
	}
	ok := expressions[r.Format].MatchString(s)
	if ok && r.Format == "date" {
		_, err := time.Parse(time.DateOnly, s)
		ok = err == nil
	}
	if ok {
		return "", nil
	}
	return FormatCodes[r.Format], nil
}

// FormatCodes are the codes of the formats: the words borgo's forms already have
var FormatCodes = map[string]string{"email": "notEmail", "url": "notUrl", "date": "notDate", "uuid": "pattern", "slug": "pattern"}

// Text is the refusal in English: DEFAULT_FORM_MESSAGES of packages/borgo/src/forms.ts: a form
// refused by either half reads the same (the vectors hold them together)
func (r Refused) Text() string {
	if r.Limit == nil {
		return texts[r.Code]
	}
	text := strings.Replace(texts[r.Code], "#", strconv.FormatFloat(*r.Limit, 'f', -1, 64), 1)
	if *r.Limit == 1 {
		text = strings.Replace(text, "characters", "character", 1)
	}
	return text
}

var texts = map[string]string{
	"required":  "This field is required.",
	"tooShort":  "Use at least # characters.",
	"tooLong":   "Use at most # characters.",
	"pattern":   "This is not in the expected format.",
	"notNumber": "Enter a number.",
	"notWhole":  "Enter a whole number.",
	"tooSmall":  "Enter # or more.",
	"tooLarge":  "Enter # or less.",
	"notEmail":  "Enter an email address.",
	"notUrl":    "Enter an address that starts with https:// or http://.",
	"notDate":   "Enter a date.",
	"notOption": "Choose one of the options.",
	"tooMany":   "Choose at most #.",
	"tooFew":    "Choose at least #.",
}

// Reflect is a reflect.Type as Compile reads it.
func Reflect(t reflect.Type) Type { return reflected{t} }

type reflected struct{ reflect.Type }

func (t reflected) Elem() Type { return reflected{t.Type.Elem()} }

func (t reflected) Key() any { return t.Type }

func (t reflected) Name() string {
	if t.Type.Name() == "" {
		return ""
	}
	return t.PkgPath() + "." + t.Type.Name()
}

func (t reflected) HasMethod(name string) bool {
	if t.Type.Name() == "" && t.Kind() != reflect.Struct {
		return false
	}
	p, ok := reflect.PointerTo(t.Type), false
	// by constant names alone: looked up by a variable, the linker keeps every
	// exported method of the app
	switch name {
	case "UnmarshalJSON":
		_, ok = p.MethodByName("UnmarshalJSON")
	case "UnmarshalJSONFrom":
		_, ok = p.MethodByName("UnmarshalJSONFrom")
	case "UnmarshalText":
		_, ok = p.MethodByName("UnmarshalText")
	}
	return ok
}

func (t reflected) Members() []Member {
	out := make([]Member, t.NumField())
	for i := range out {
		f := t.Field(i)
		out[i] = Member{Name: f.Name, Tag: string(f.Tag), Exported: f.IsExported(), Embedded: f.Anonymous, Type: reflected{f.Type}}
	}
	return out
}
