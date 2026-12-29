package check_test

import (
	"encoding/json"
	"flag"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
)

// testdata/check-vectors.json is what the two halves agree on: the rules of
// each form below as borgogen writes them, and bodies with the verdict both
// have to give. packages/borgo/test/rules.test.ts runs the same lines.

var update = flag.Bool("update", false, "write the rules and the formats of the vectors again; the verdicts are written by hand")

const vectorsPath = "../../testdata/check-vectors.json"

type vector struct {
	// the body, as text: 1e3 and 1000 are two bodies
	Body string `json:"body"`
	// each refused field with its code and its limit; empty for a body that passes
	Refused map[string][]any `json:"refused,omitempty"`
	// Go refuses it as it decodes: 400 and no codes
	Decode bool `json:"decode,omitempty"`
	// no JSON.stringify writes this text, so only Go meets it
	Raw bool `json:"raw,omitempty"`
}

type vectorForm struct {
	Rules json.RawMessage `json:"rules"`
	Cases []vector        `json:"cases"`
}

type vectorFile struct {
	Formats map[string]string `json:"formats"`
	// each code said in English, with 1 and with 7 where it has a limit
	Texts map[string][]string    `json:"texts"`
	Forms map[string]*vectorForm `json:"forms"`
}

type address struct {
	City string `json:"city" check:"required,max=5"`
	Zip  string `json:"zip"`
}

type line struct {
	Name string `json:"name" check:"required"`
	N    int    `json:"n" check:"min=1"`
}

type base struct {
	ID string `json:"id" check:"uuid"`
}

type plan string

var vectorForms = map[string]any{
	"required": struct {
		V string `json:"v" check:"required"`
	}{},
	"max": struct {
		V string `json:"v" check:"max=10"`
	}{},
	"min": struct {
		V string `json:"v" check:"min=3"`
	}{},
	"length": struct {
		V string `json:"v" check:"required,min=2,max=4"`
	}{},
	"textPointer": struct {
		V *string `json:"v" check:"required,max=3"`
	}{},
	"oneof": struct {
		V plan `json:"v" check:"oneof=free pro"`
	}{},
	"email": struct {
		V string `json:"v" check:"email"`
	}{},
	"url": struct {
		V string `json:"v" check:"url"`
	}{},
	"date": struct {
		V string `json:"v" check:"date"`
	}{},
	"uuid": struct {
		V string `json:"v" check:"uuid"`
	}{},
	"slug": struct {
		V string `json:"v" check:"slug,max=8"`
	}{},
	"int": struct {
		V int `json:"v" check:"min=13,max=130"`
	}{},
	"intMax": struct {
		V int64 `json:"v" check:"max=9007199254740991"`
	}{},
	"int8": struct {
		V int8 `json:"v" check:"min=-128"`
	}{},
	"int64": struct {
		V int64 `json:"v" check:"min=-9007199254740991"`
	}{},
	"uint8": struct {
		V uint8 `json:"v" check:"min=0"`
	}{},
	"uint64": struct {
		V uint64 `json:"v" check:"min=0"`
	}{},
	"float": struct {
		V float64 `json:"v" check:"min=-0.5,max=2.5"`
	}{},
	"integer": struct {
		V float64 `json:"v" check:"integer"`
	}{},
	"intPointer": struct {
		V *int `json:"v" check:"required,min=0,max=5"`
	}{},
	"intOptional": struct {
		V *int `json:"v" check:"min=1"`
	}{},
	"bool": struct {
		V *bool `json:"v" check:"required"`
	}{},
	"list": struct {
		V []string `json:"v" check:"min=2,max=3"`
	}{},
	"listRequired": struct {
		V []int8 `json:"v" check:"required"`
	}{},
	"nested": struct {
		base
		Home address  `json:"home"`
		Work *address `json:"work" check:"required"`
		Old  *address `json:"old"`
	}{},
	// not exported, and filled all the same: it has a json name
	"embeddedNamed": struct {
		address `json:"address"`
		Name    string `json:"name"`
	}{},
	"rows": struct {
		Lines []line     `json:"lines" check:"required,max=2"`
		More  []*address `json:"more"`
	}{},
}

func readVectors(t testing.TB) vectorFile {
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var file vectorFile
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	return file
}

func compile(t testing.TB, form any) check.Rules {
	rules, err := check.Compile(check.Reflect(reflect.TypeOf(form)))
	if err != nil {
		t.Fatal(err)
	}
	return rules
}

// judge is what Go says of a body: refused as it decodes, or by the rules
func judge(form any, rules check.Rules, body string) (refused map[string][]any, decode bool) {
	v := reflect.New(reflect.TypeOf(form))
	if json.Unmarshal([]byte(body), v.Interface()) != nil || strings.Contains(body, `\u0000`) {
		return nil, true // bind_nul.go refuses the second
	}
	refused = map[string][]any{}
	for _, r := range rules.Check(v.Elem()) {
		refused[r.Field] = []any{r.Code}
		if r.Limit != nil {
			refused[r.Field] = append(refused[r.Field], *r.Limit)
		}
	}
	return refused, false
}

func texts() map[string][]string {
	out := map[string][]string{}
	one, seven := 1.0, 7.0
	for _, code := range []string{"required", "pattern", "notNumber", "notWhole", "notEmail", "notUrl", "notDate", "notOption"} {
		out[code] = []string{check.Refused{Code: code}.Text()}
	}
	for _, code := range []string{"tooShort", "tooLong", "tooSmall", "tooLarge", "tooMany", "tooFew"} {
		out[code] = []string{check.Refused{Code: code, Limit: &one}.Text(), check.Refused{Code: code, Limit: &seven}.Text()}
	}
	return out
}

func TestVectors(t *testing.T) {
	file := readVectors(t)
	if *update {
		writeVectors(t, file)
		file = readVectors(t)
	}
	if !reflect.DeepEqual(file.Formats, check.Formats) {
		t.Errorf("the formats of %s are not the ones of this package; run go test ./internal/check -update", vectorsPath)
	}
	if !reflect.DeepEqual(file.Texts, texts()) {
		t.Errorf("the texts of %s are not the ones of this package; run go test ./internal/check -update", vectorsPath)
	}
	lines := 0
	for name, form := range vectorForms {
		f := file.Forms[name]
		if f == nil || len(f.Cases) == 0 {
			t.Errorf("%s: no vectors", name)
			continue
		}
		rules := compile(t, form)
		written, _ := json.Marshal(rules)
		// and read back, as borgogen reads a route's of api/*.ts, they are the same
		var read check.Rules
		if err := json.Unmarshal(written, &read); err != nil {
			t.Fatal(err)
		}
		if again, _ := json.Marshal(read); string(again) != string(written) {
			t.Errorf("rules read back: %s, want %s", again, written)
		}
		var a, b any
		json.Unmarshal(written, &a)
		json.Unmarshal(f.Rules, &b)
		if !reflect.DeepEqual(a, b) {
			t.Errorf("%s: the vectors have other rules than the tags; run go test ./internal/check -update\n%s", name, written)
		}
		for _, c := range f.Cases {
			lines++
			refused, decode := judge(form, rules, c.Body)
			if decode != c.Decode || !decode && !(len(refused) == 0 && len(c.Refused) == 0) && !reflect.DeepEqual(refused, c.Refused) {
				t.Errorf("%s: %s: refused %v, decode error %v; the vectors say %v, %v", name, c.Body, refused, decode, c.Refused, c.Decode)
			}
		}
	}
	for name := range file.Forms {
		if vectorForms[name] == nil {
			t.Errorf("%s: vectors for a form this test does not have", name)
		}
	}
	if lines < 300 {
		t.Errorf("%d lines ran", lines)
	}
}

func writeVectors(t *testing.T, file vectorFile) {
	var b strings.Builder
	line := func(v any) string {
		var out strings.Builder
		enc := json.NewEncoder(&out)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(out.String())
	}
	b.WriteString("{\n  \"formats\": " + line(check.Formats) + ",\n  \"texts\": " + line(texts()) + ",\n  \"forms\": {")
	comma := ""
	for _, name := range sortedKeys(vectorForms) {
		b.WriteString(comma + "\n    " + line(name) + ": {\n      \"rules\": " + line(compile(t, vectorForms[name])) + ",\n      \"cases\": [")
		if f := file.Forms[name]; f != nil {
			for i, c := range f.Cases {
				b.WriteString(map[bool]string{true: "\n        ", false: ",\n        "}[i == 0] + line(c))
			}
		}
		b.WriteString("\n      ]\n    }")
		comma = ","
	}
	b.WriteString("\n  }\n}\n")
	if err := os.WriteFile(vectorsPath, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
}
