package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
	"golang.org/x/tools/go/packages"
)

// Which fields a JSON body fills is encoding/json's to say, and the walk of
// internal/check only has it by heart: H1 of the review was one line of it
// wrong, and a tag passed over in silence. So it is not asked of the same
// reading again. Struct types are made up here - embedded or not, exported or
// not, by value and by pointer, shadowed, renamed, left out - and a program is
// built that sends every short body to encoding/json, sees which field came
// out filled, and holds the rules to that: a tag on a field a body fills is
// enforced under the name the body used, or the type is refused.

// shapesProgram is that program; the types and the table come after it
const shapesProgram = `package main

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
)

type result struct {
	Rules check.Rules
	Err   string
	// fields with a tag that a body filled
	Filled int
	Wrong []string
}

func main() {
	out := map[string]*result{}
	for _, t := range all {
		r := &result{}
		out[t.Name()] = r
		rules, err := check.Compile(check.Reflect(t))
		r.Rules = rules
		if err != nil {
			r.Err = err.Error()
			continue
		}
		enforced := map[string]bool{}
		keys := map[string]bool{"a": true, "b": true, "B": true, "c": true, "X": true, "-": true, "é": true, "😀": true}
		called(t, keys)
		bodies(t, keys, "", "%s", "", 0, func(path, body string) {
			v := reflect.New(t)
			if decode(strings.Replace(body, "%s", "\"xx\"", 1), v.Interface(), false) != nil {
				return
			}
			for _, tag := range filled(v.Elem(), "") {
				if tag != "" {
					r.Filled++
				}
				got := rules.Check(v.Elem())
				if tag == "" && len(got) > 0 || tag != "" && (len(got) != 1 || !strings.EqualFold(got[0].Field, strings.TrimSuffix(path, "[0]"))) {
					r.Wrong = append(r.Wrong, fmt.Sprintf("%s fills a field tagged %q, and refused is %v", body, tag, got))
				}
				for _, one := range got {
					enforced[one.Field] = true
				}
			}
		})
		for _, name := range names(rules, "") {
			if !enforced[name] {
				r.Wrong = append(r.Wrong, "a rule for "+name+", which no body fills")
			}
		}
	}
	json.NewEncoder(os.Stdout).Encode(out)
}

// called adds what the fields of t are called where no tag says it
func called(t reflect.Type, keys map[string]bool) {
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array, reflect.Map:
		called(t.Elem(), keys)
	case reflect.Struct:
		for i := range t.NumField() {
			keys[t.Field(i).Name] = true
			called(t.Field(i).Type, keys)
		}
	}
}

// decode: go 1.27 panics at a null for an unexported struct embedded by pointer
func decode(body string, into any, strict bool) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("%v", p)
		}
	}()
	d := json.NewDecoder(strings.NewReader(body))
	if strict {
		d.DisallowUnknownFields()
	}
	return d.Decode(into)
}

// bodies are the ones that go where the type goes
func bodies(t reflect.Type, keys map[string]bool, path, body, dot string, deep int, found func(path, body string)) {
	found(path, body)
	if deep == 7 {
		return
	}
	step := func(name, in string) {
		next := strings.Replace(body, "%s", in, 1)
		if decode(strings.Replace(next, "%s", "null", 1), reflect.New(t).Interface(), true) == nil {
			bodies(t, keys, path+name, next, ".", deep+1, found)
		}
	}
	// two, so that a list is over its max=1 as a text of two letters is
	step("[0]", "[%s,null]")
	for key := range keys {
		step(dot+key, "{\""+key+"\":%s}")
	}
}

// filled are the check tags of the fields the text ended up in
func filled(v reflect.Value, tag string) (out []string) {
	switch v.Kind() {
	case reflect.String:
		if v.String() == "xx" {
			return []string{tag}
		}
	case reflect.Pointer:
		if !v.IsNil() {
			return filled(v.Elem(), tag)
		}
	case reflect.Slice, reflect.Array:
		for i := range v.Len() {
			out = append(out, filled(v.Index(i), tag)...)
		}
	case reflect.Map:
		for it := v.MapRange(); it.Next(); {
			out = append(out, filled(it.Value(), tag)...)
		}
	case reflect.Struct:
		for i := range v.NumField() {
			out = append(out, filled(v.Field(i), v.Type().Field(i).Tag.Get("check"))...)
		}
	}
	return out
}

func names(rules check.Rules, at string) (out []string) {
	for _, r := range rules {
		name := at + r.Name
		switch {
		case r.Kind == "objects":
			out = append(out, names(r.Fields, name+"[0].")...)
		case r.Fields != nil:
			out = append(out, names(r.Fields, name+".")...)
		case r.Max != nil:
			out = append(out, name)
		}
	}
	return out
}

type Text string
type text string
type Texts []string
type Gen[T any] struct {
	A T ` + "`json:\"a\" check:\"max=1\"`" + `
}
type gen[T any] struct{ Gen[T] }
`

// madeUpTypes writes n struct types, each of fields of the ones before it
func madeUpTypes(random *rand.Rand, n int) (source string, names []string) {
	pick := func(of ...string) string { return of[random.IntN(len(of))] }
	var b strings.Builder
	depth := []int{}
	for i := range n {
		name := pick("T", "t") + strconv.Itoa(i)
		names, depth = append(names, name), append(depth, 0)
		fmt.Fprintf(&b, "type %s struct {\n", name)
		used := map[string]bool{}
		for range 1 + random.IntN(3) {
			var parts []string
			tag := pick("", "", "a", "b", "B", "c", "X", "é", "a,omitzero", ",omitempty", "-,")
			if random.IntN(7) == 0 {
				tag = pick("-", ",embed", ",embed", "b,embed", ",embed:x", "😀", "a'b", "a,string", "b,string:x")
			}
			if tag != "" {
				parts = append(parts, fmt.Sprintf("json:%q", tag))
			}
			// a type of the last few, if it does not go too deep
			typ, embeds := pick("string", "string", "*string", "[]string", "Text"), false
			inner := i - 1 - random.IntN(12)
			if inner >= 0 && depth[inner] < 2 && random.IntN(5) > 1 {
				typ, embeds = names[inner], random.IntN(3) > 0
				depth[i] = max(depth[i], depth[inner]+1)
			} else if random.IntN(6) == 0 {
				typ, embeds = pick("Text", "text", "Texts", "Gen[string]", "gen[string]"), true
			}
			field := pick("X", "Y", "Z", "x")
			if embeds {
				field = strings.TrimSuffix(typ, "[string]")
				typ = pick("", "", "*") + typ
			} else if inner >= 0 && typ == names[inner] {
				typ = pick("", "*", "[]", "[]*", "map[string]", "[1]", "[][]") + typ
			}
			// on what is no text and no list of them a tag is out of place, and refused
			if tagged := random.IntN(10); !embeds && strings.HasSuffix(typ, "string") && tagged < 6 || random.IntN(25) == 0 && !strings.HasPrefix(typ, "[]") {
				parts = append(parts, `check:"max=1"`)
			}
			if used[field] {
				continue
			}
			used[field] = true
			if !embeds {
				typ = field + " " + typ
			}
			fmt.Fprintf(&b, "\t%s `%s`\n", typ, strings.Join(parts, " "))
		}
		b.WriteString("}\n")
	}
	fmt.Fprintf(&b, "var all = []reflect.Type{\n")
	for _, name := range names {
		fmt.Fprintf(&b, "\treflect.TypeFor[%s](),\n", name)
	}
	return b.String() + "}\n", names
}

func TestEveryTagJSONReachesIsEnforcedOrRefused(t *testing.T) {
	seed := uint64(os.Getpid())
	if said := os.Getenv("BORGO_FUZZ_SEED"); said != "" {
		seed, _ = strconv.ParseUint(said, 10, 64)
	}
	source, names := madeUpTypes(rand.New(rand.NewPCG(seed, 0)), 400)
	root, err := os.MkdirTemp("testdata", "rules-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	writeTemp(t, root, "main.go", shapesProgram+source)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	// built and then run, and not go run: a deadline has to reach the program
	program := filepath.Join(t.TempDir(), "shapes.exe")
	build := exec.CommandContext(ctx, "go", "build", "-o", program, ".")
	build.Dir = root
	if said, err := build.CombinedOutput(); err != nil {
		t.Fatalf("seed %d: %v\n%s", seed, err, said)
	}
	answer, err := exec.CommandContext(ctx, program).Output()
	if err != nil {
		t.Fatalf("seed %d: %v", seed, err)
	}
	type result struct {
		Rules  any
		Err    string
		Filled int
		Wrong  []string
	}
	var results map[string]result
	if err := json.Unmarshal(answer, &results); err != nil {
		t.Fatal(err)
	}
	pkgs, err := packages.Load(&packages.Config{Dir: root, Mode: packages.NeedName | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports}, ".")
	if err != nil || len(pkgs) != 1 || len(pkgs[0].Errors) > 0 {
		t.Fatal(err, pkgs)
	}
	enforced, refused, fields := 0, 0, 0
	for _, name := range names {
		r := results[name]
		if r.Wrong != nil {
			t.Errorf("seed %d: %s: %s", seed, name, strings.Join(r.Wrong, "\n\t"))
		}
		// and borgogen reads the same in the source
		rules, err := check.Compile(goType{pkgs[0].Types.Scope().Lookup(name).Type()})
		raw, _ := json.Marshal(rules)
		var own any
		json.Unmarshal(raw, &own)
		if (err != nil) != (r.Err != "") || err == nil && !reflect.DeepEqual(own, r.Rules) {
			t.Errorf("seed %d: %s: reflect says %v %s, go/types %s %v", seed, name, r.Rules, r.Err, raw, err)
		}
		switch {
		case r.Err != "":
			refused++
		case r.Filled > 0:
			enforced++
			fields += r.Filled
		}
	}
	t.Logf("%d types: %d enforced, over %d bodies that fill a tagged field, %d refused", len(names), enforced, fields, refused)
	// a walk that refuses everything passes nothing over either
	if enforced < 50 || refused < 50 {
		t.Errorf("seed %d: %d enforced, %d refused: the types made up say little", seed, enforced, refused)
	}
	if t.Failed() {
		kept := filepath.Join(os.TempDir(), "borgo-shapes.go")
		os.WriteFile(kept, []byte(shapesProgram+source), 0o644)
		t.Logf("the types are in %s", kept)
	}
}
