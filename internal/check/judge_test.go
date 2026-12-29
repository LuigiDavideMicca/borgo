package check_test

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
)

// Go's half of the differential fuzz: packages/borgo/test/check-fuzz.test.ts
// makes up forms and bodies, one form a line on stdin, and compares what is
// answered here with what rules.ts says.

type inventedField struct {
	Name   string          `json:"name"`
	Type   string          `json:"type"`
	Tag    string          `json:"tag"`
	Fields []inventedField `json:"fields"`
}

func inventedType(fields []inventedField) reflect.Type {
	out := make([]reflect.StructField, len(fields))
	for i, f := range fields {
		var typ reflect.Type
		switch f.Type {
		case "struct":
			typ = inventedType(f.Fields)
		case "*struct":
			typ = reflect.PointerTo(inventedType(f.Fields))
		case "[]struct":
			typ = reflect.SliceOf(inventedType(f.Fields))
		case "[]*struct":
			typ = reflect.SliceOf(reflect.PointerTo(inventedType(f.Fields)))
		default:
			typ = map[string]reflect.Type{
				"string": reflect.TypeFor[string](), "*string": reflect.TypeFor[*string](), "[]string": reflect.TypeFor[[]string](),
				"int": reflect.TypeFor[int](), "*int": reflect.TypeFor[*int](), "int8": reflect.TypeFor[int8](), "[]int16": reflect.TypeFor[[]int16](),
				"uint32": reflect.TypeFor[uint32](), "uint64": reflect.TypeFor[uint64](), "float64": reflect.TypeFor[float64](),
				"*float64": reflect.TypeFor[*float64](), "*bool": reflect.TypeFor[*bool](), "[]bool": reflect.TypeFor[[]bool](),
			}[f.Type]
		}
		// embedded: its fields are the form's, or it has a name and they are its own
		_, embedded := strings.CutPrefix(f.Type, "embedded")
		if embedded {
			typ = inventedType(f.Fields)
		}
		out[i] = reflect.StructField{Anonymous: embedded, Name: fmt.Sprintf("F%d", i), Type: typ, Tag: reflect.StructTag(fmt.Sprintf("json:%q check:%q", f.Name, f.Tag))}
		if f.Tag == "" {
			out[i].Tag = reflect.StructTag(fmt.Sprintf("json:%q", f.Name))
		}
	}
	return reflect.StructOf(out)
}

func TestJudgeStdin(t *testing.T) {
	if os.Getenv("BORGO_CHECK_JUDGE") != "1" {
		t.Skip("run by check-fuzz.test.ts")
	}
	type verdict struct {
		Refused map[string][]any `json:"refused,omitempty"`
		Decode  bool             `json:"decode,omitempty"`
	}
	lines := bufio.NewScanner(os.Stdin)
	lines.Buffer(nil, 64<<20)
	for lines.Scan() {
		var asked struct {
			Fields []inventedField `json:"fields"`
			Bodies []string        `json:"bodies"`
		}
		if err := json.Unmarshal(lines.Bytes(), &asked); err != nil {
			t.Fatal(err)
		}
		form := reflect.New(inventedType(asked.Fields)).Elem().Interface()
		rules, err := check.Compile(check.Reflect(reflect.TypeOf(form)))
		if err != nil {
			t.Fatalf("%s: %v", reflect.TypeOf(form), err)
		}
		verdicts := make([]verdict, len(asked.Bodies))
		for i, body := range asked.Bodies {
			verdicts[i].Refused, verdicts[i].Decode = judge(form, rules, body)
		}
		answer, _ := json.Marshal(map[string]any{"rules": rules, "verdicts": verdicts})
		fmt.Printf("%s\n", answer)
	}
}
