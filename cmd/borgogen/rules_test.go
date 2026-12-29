package main

import (
	"encoding/json"
	"go/ast"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
	"golang.org/x/tools/go/packages"
)

// generateApp runs the generator over an app of these files, in a directory of
// this module so that it finds borgo, and answers where it is
func generateApp(t *testing.T, files map[string]string) (string, error) {
	t.Helper()
	root, err := os.MkdirTemp("testdata", "rules-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(root) })
	module := "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/" + filepath.Base(root)
	for name, text := range files {
		os.MkdirAll(filepath.Join(root, filepath.Dir(name)), 0o755)
		writeTemp(t, root, name, strings.ReplaceAll(text, "APP", module))
	}
	return root, run(root)
}

func routeFileOf(t *testing.T, root string) (file struct {
	Bridge string `json:"bridge"`
	Routes []struct {
		Pattern string          `json:"pattern"`
		Rules   json.RawMessage `json:"rules"`
		Notes   []string        `json:"notes"`
	} `json:"routes"`
}) {
	t.Helper()
	if err := json.Unmarshal([]byte(read(t, filepath.Join(root, ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	return file
}

const rulesApp = `package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Named[T any] struct {
	Value T ` + "`json:\"value\" check:\"max=3\"`" + `
}

type Line struct {
	Name string ` + "`json:\"na$me\" check:\"required\"`" + `
}

type Base struct {
	ID string ` + "`json:\"id\" check:\"uuid\"`" + `
}

type Order struct {
	Base
	Email string        ` + "`json:\"email\" check:\"required,email\"`" + `
	Note  string        ` + "`json:\"note\"`" + `
	Lines []*Line       ` + "`json:\"lines\" check:\"max=9\"`" + `
	Tag   Named[string] ` + "`json:\"tag\"`" + `
	Plan  *string       ` + "`json:\"plan\" check:\"oneof=<b> pro\"`" + `
}

type Plain struct {
	Note string ` + "`json:\"note\"`" + `
}

type Placed struct {
	ID int64 ` + "`json:\"id\"`" + `
}

//borgo:route POST /api/orders
func place(w http.ResponseWriter, r *http.Request) {
	if _, err := borgo.BindValid[Order](r); err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, Placed{ID: 1})
}

//borgo:route POST /api/plain
func plain(w http.ResponseWriter, r *http.Request) {
	note, err := borgo.BindValid[Plain](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, 200, note)
}
`

func TestRulesAreWrittenForTheBrowser(t *testing.T) {
	root, err := generateApp(t, map[string]string{"api/orders.go": rulesApp})
	if err != nil {
		t.Fatal(err)
	}
	rules := read(t, filepath.Join(root, ".borgo", "rules.ts"))
	for _, want := range []string{
		"  \"POST /api/orders\": `id` | `email` | `lines` | `lines[${number}].na\\$me` | `tag` | `tag.value` | `plan`;\n",
		`  "POST /api/orders": {"email":{"kind":"text","required":true,"max":254,"format":"email"},"id":{"kind":"text","max":36,"format":"uuid"},"lines":{"kind":"objects","optional":true,"max":9,"fields":{"na$me":{"kind":"text","required":true}}},"plan":{"kind":"text","optional":true,"oneof":["\u003cb\u003e","pro"]},"tag":{"kind":"object","fields":{"value":{"kind":"text","max":3}}}},` + "\n",
	} {
		if !strings.Contains(rules, want) {
			t.Errorf("rules.ts has no\n%s\nin\n%s", want, rules)
		}
	}
	if strings.Contains(rules, "/api/plain") {
		t.Error("a form without tags has rules")
	}
	file := routeFileOf(t, root)
	if !regexp.MustCompile(`^[0-9a-f]{12}$`).MatchString(file.Bridge) || file.Routes[0].Rules == nil || file.Routes[1].Rules != nil {
		t.Errorf("%+v", file)
	}
	types := read(t, filepath.Join(root, ".borgo", "api-types.d.ts"))
	wants(t, types,
		`422: { error: string; fields: Record<string, string>; codes?: Record<string, Array<string | number>> } } };`,
		`"POST /api/plain": { response: Plain; request: Plain$Request; errors: { 400: { error: string }; 413: { error: string }; 415: { error: string }; 422: { error: string; fields: Record<string, string> } } };`)
	typechecks(t, types)

	// the last tag taken away takes the file with it
	writeTemp(t, root, "api/orders.go", regexp.MustCompile(` check:"[^"]*"`).ReplaceAllString(rulesApp, ""))
	if err := run(root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, ".borgo", "rules.ts")); !os.IsNotExist(err) {
		t.Errorf("a rules.ts of no rules is left: %v", err)
	}
}

const bindApp = `package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var _ context.Context

type Form struct {
	Name string ` + "`json:\"name\" check:\"required\"`" + `
}

var _ = borgo.JSON[Form]

`

// A tag is enforced or the build stops, where the mistake is written
func TestTagsNobodyEnforcesAreRefused(t *testing.T) {
	handler := func(body string) string {
		return bindApp + "//borgo:route POST /api/x\nfunc x(w http.ResponseWriter, r *http.Request) {\n\t" + body + "\n}\n"
	}
	for _, c := range []struct {
		name  string
		files map[string]string
		says  []string
	}{
		{"Bind", map[string]string{"api/a.go": handler("borgo.Bind[Form](r)")}, []string{"a.go:20:8", "api.Form has check tags, and borgo.Bind does not enforce them", "BORGO_E7016"}},
		{"Bind of a pointer", map[string]string{"api/a.go": handler("borgo.Bind[*Form](r)")}, []string{"a.go:20:8", "*api.Form has check tags"}},
		{"BindMax", map[string]string{"api/a.go": handler("borgo.BindMax[Form](r, 10)")}, []string{"a.go:20:8", "borgo.BindMax does not"}},
		{"BindMultipart", map[string]string{"api/a.go": handler("borgo.BindMultipart[Form](r)")}, []string{"a.go:20:8", "borgo.BindMultipart does not"}},
		{"BindMultipartMax", map[string]string{"api/a.go": handler("borgo.BindMultipartMax[Form](r, 10)")}, []string{"a.go:20:8", "borgo.BindMultipartMax does not"}},
		{"in a list", map[string]string{"api/a.go": handler("borgo.Bind[[]Form](r)")}, []string{"[]api.Form has check tags"}},
		{"handed on as a value", map[string]string{"api/a.go": handler("read := borgo.Bind[Form]\n\tread(r)")}, []string{"a.go:20:16", "borgo.Bind does not"}},
		{"in a helper of the package", map[string]string{"api/a.go": handler("form(r)"), "api/b.go": "package api\n\nimport (\n\t\"net/http\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n)\n\nfunc form(r *http.Request) { borgo.Bind[Form](r) }\n"}, []string{"b.go:9:36"}},
		{"in a method of another package", map[string]string{
			"api/a.go":    strings.Replace(handler("forms.Reader{}.Read(r)"), "\"net/http\"\n", "\"net/http\"\n\n\t\"APP/forms\"", 1),
			"forms/of.go": "package forms\n\nimport (\n\t\"net/http\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n)\n\ntype Reader struct{}\n\ntype Mine struct {\n\tA string `check:\"required\"`\n}\n\nfunc (Reader) Read(r *http.Request) { borgo.Bind[Mine](r) }\n",
		}, []string{"of.go:15:45", "forms.Mine has check tags"}},
		{"a generic form with tags of its own", map[string]string{"api/a.go": handler("read[int](r)") + "\ntype Of[T any] struct {\n\tName string `check:\"required\"`\n\tV T\n}\n\nfunc read[T any](r *http.Request) (Of[T], error) { return borgo.Bind[Of[T]](r) }\n"}, []string{"api.Of[T] has check tags"}},
		{"a tag of an export's argument", map[string]string{"api/a.go": strings.Replace(bindApp, "check:\"required\"", "check:\"mail\"", 1) + "var _ http.Handler\n\n//borgo:export\nfunc Place(ctx context.Context, n int, f Form) error { return nil }\n"}, []string{"a.go:20:", `"mail" is not a rule`, "BORGO_E7015"}},
		{"an export of a list of forms", map[string]string{"api/a.go": bindApp + "var _ http.Handler\n\n//borgo:export\nfunc Place(ctx context.Context, f []Form) error { return nil }\n"}, []string{"a.go:20:", "has to be that struct"}},
		{"an unknown rule", map[string]string{"api/a.go": strings.Replace(handler("borgo.BindValid[Form](r)"), "check:\"required\"", "check:\"requird\"", 1)}, []string{"a.go:20:2", `api.Form.Name: check:"requird": "requird" is not a rule`, "BORGO_E7015"}},
		{"a rule on another type", map[string]string{"api/a.go": strings.Replace(handler("borgo.BindValid[Form](r)"), "Name string", "Name bool", 1)}, []string{"a.go:20:2", "api.Form.Name", "required cannot tell"}},
		{"a time", map[string]string{"api/a.go": strings.Replace(strings.Replace(handler("borgo.BindValid[Form](r)"), "Name string", "Name time.Time", 1), "\"net/http\"\n", "\"net/http\"\n\t\"time\"\n", 1)}, []string{"time.Time reads its own JSON"}},
		{"a tag of a Signup", map[string]string{"api/a.go": strings.Replace(strings.Replace(bindApp, "Name string", "borgo.Credentials\n\tName string", 1), "check:\"required\"", "check:\"mail\"", 1) + `
var _ http.Handler

type user struct{}

var auth = &borgo.Auth[user]{}

func init() {
	borgo.Handle("POST /api/s", borgo.Signup(auth, func(ctx context.Context, f Form, hash string) (user, error) { return user{}, nil }))
}
`}, []string{"a.go:27:", `"mail" is not a rule`}},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := generateApp(t, c.files)
			if err == nil {
				t.Fatal("accepted")
			}
			for _, want := range c.says {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("want %q in\n%v", want, err)
				}
			}
		})
	}
}

// What is enforced and not told to the browser is said, never guessed
func TestRoutesWhoseRulesAreNotKnownSaySo(t *testing.T) {
	root, err := generateApp(t, map[string]string{"api/a.go": bindApp + `
type Other struct{ Name string }

//borgo:route POST /api/either
func either(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Has("other") {
		borgo.Bind[Other](r)
		return
	}
	borgo.BindValid[Form](r)
}

//borgo:route POST /api/elsewhere
func elsewhere(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Has("other") {
		read[Other](r)
		return
	}
	borgo.BindValid[Form](r)
}

//borgo:route POST /api/generic
func generic(w http.ResponseWriter, r *http.Request) { read[Form](r) }

func read[T any](r *http.Request) (T, error) { return borgo.BindValid[T](r) }

//borgo:route POST /api/helper
func helper(w http.ResponseWriter, r *http.Request) { plain[Form](r) }

func plain[T any](r *http.Request) (T, error) { return borgo.Bind[T](r) }

type Page[T any] struct {
	Items []T
	One   T ` + "`check:\"required\"`" + `
}

type Bare[T any] struct{ V T }

//borgo:route POST /api/inside
func inside(w http.ResponseWriter, r *http.Request) { page[string](r) }

func page[T any](r *http.Request) (Page[T], error) { return borgo.BindValid[Page[T]](r) }

//borgo:route POST /api/ofbare
func ofbare(w http.ResponseWriter, r *http.Request) { bare[Form](r) }

func bare[T any](r *http.Request) (*Bare[T], error) { return borgo.BindValid[*Bare[T]](r) }

type reader[T any] struct{}

func (reader[T]) read(r *http.Request) (T, error) { return borgo.BindValid[T](r) }

//borgo:route POST /api/receiver
func receiver(w http.ResponseWriter, r *http.Request) {
	other[int]()
	forms.read(r)
}

func other[T any]() {}

var forms reader[Form]

//borgo:route POST /api/untagged
func untagged(w http.ResponseWriter, r *http.Request) { read[Other](r) }
`})
	if err != nil {
		t.Fatal(err)
	}
	const param = "through a type parameter"
	for i, want := range []string{"more than one form", "more than one form", param, param, param, param, param} {
		r := routeFileOf(t, root).Routes[i]
		if r.Rules != nil || !strings.Contains(strings.Join(r.Notes, "\n"), want) {
			t.Errorf("%s: rules %s, notes %q", r.Pattern, r.Rules, r.Notes)
		}
	}
	if notes := routeFileOf(t, root).Routes[7].Notes; len(notes) > 0 {
		t.Errorf("a form without tags has a note: %q", notes)
	}
	if _, err := os.Stat(filepath.Join(root, ".borgo", "rules.ts")); !os.IsNotExist(err) {
		t.Error("rules.ts written for no route")
	}
}

// internal/check reads one type through reflect and through go/types: the
// forms of the vectors, whose rules the first wrote, come out of the second
// the same
func TestTheTwoReadersOfATypeAgree(t *testing.T) {
	pkgs, err := packages.Load(&packages.Config{Tests: true, Mode: packages.NeedName | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports}, "../../internal/check")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Forms map[string]struct{ Rules any }
	}
	if err := json.Unmarshal([]byte(read(t, "../../testdata/check-vectors.json")), &vectors); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, pkg := range pkgs {
		if pkg.Name != "check_test" {
			continue
		}
		for _, file := range pkg.Syntax {
			ast.Inspect(file, func(n ast.Node) bool {
				v, ok := n.(*ast.ValueSpec)
				if !ok || v.Names[0].Name != "vectorForms" {
					return true
				}
				for _, e := range v.Values[0].(*ast.CompositeLit).Elts {
					kv := e.(*ast.KeyValueExpr)
					name := strings.Trim(kv.Key.(*ast.BasicLit).Value, `"`)
					rules, err := check.Compile(goType{pkg.TypesInfo.TypeOf(kv.Value)})
					raw, _ := json.Marshal(rules)
					var got any
					json.Unmarshal(raw, &got)
					if err != nil || !reflect.DeepEqual(got, vectors.Forms[name].Rules) {
						t.Errorf("%s: %s, %v", name, raw, err)
					}
					seen++
				}
				return false
			})
		}
	}
	if seen != len(vectors.Forms) || seen < 20 {
		t.Errorf("%d forms of %d", seen, len(vectors.Forms))
	}
}

// The bridge is the same for the same routes, shapes and rules, however they
// are written, and another for any other
func TestTheBridgeIsOfWhatCrossesIt(t *testing.T) {
	bridge := func(source string) string {
		t.Helper()
		root, err := generateApp(t, map[string]string{"api/orders.go": source})
		if err != nil {
			t.Fatal(err)
		}
		return routeFileOf(t, root).Bridge
	}
	was := bridge(rulesApp)
	if again := bridge(rulesApp); again != was {
		t.Fatalf("one app, two bridges: %s, %s", was, again)
	}
	edit := func(pairs ...string) string {
		t.Helper()
		text := rulesApp
		for i := 0; i < len(pairs); i += 2 {
			if !strings.Contains(text, pairs[i]) {
				t.Fatalf("no %q", pairs[i])
			}
			text = strings.ReplaceAll(text, pairs[i], pairs[i+1])
		}
		return text
	}
	email := "	Email string        `json:\"email\" check:\"required,email\"`\n"
	note := "	Note  string        `json:\"note\"`\n"
	split := strings.Index(rulesApp, "//borgo:route POST /api/orders")
	next := strings.Index(rulesApp, "//borgo:route POST /api/plain")
	for name, source := range map[string]string{
		"handlers in another order": rulesApp[:split] + rulesApp[next:] + "\n" + rulesApp[split:next],
		"CRLF":                      strings.ReplaceAll(rulesApp, "\n", "\r\n"),
		"a comment and new lines":   edit("type Order struct {", "\n\n// Order is what is bought.\ntype Order struct {\n\t// the address\n"),
		"a Go type renamed":         edit("Placed", "Bought", "Order", "Basket", "Line", "Aaa"),
		"a handler renamed":         edit("func place(", "// place puts.\nfunc putIn("),
		"fields in another order":   edit(email+note, note+email),
	} {
		if got := bridge(source); got != was {
			t.Errorf("%s: another bridge", name)
		}
	}
	seen := map[string]string{was: "as it was"}
	for name, source := range map[string]string{
		"a rule tightened":     edit("max=9", "max=8"),
		"a rule taken away":    edit(` check:"max=9"`, ""),
		"a request field more": edit(note, note+"	More  string        `json:\"more\"`\n"),
		"a field's type":       edit("ID int64", "ID *int64", "Placed{ID: 1}", "Placed{}"),
		"a field renamed":      edit("ID int64 `json:\"id\"`", "ID int64 `json:\"no\"`"),
		"a route's address":    edit("/api/plain", "/api/simple"),
		"a method":             edit("POST /api/plain", "PUT /api/plain"),
		"a route less":         edit("//borgo:route POST /api/plain", "// not a route"),
		"a query read":         edit("func plain(w http.ResponseWriter, r *http.Request) {", "func plain(w http.ResponseWriter, r *http.Request) {\n\t_ = r.URL.Query().Get(\"dry\")"),
	} {
		got := bridge(source)
		if before, twice := seen[got]; twice {
			t.Errorf("%s: the bridge of %s", name, before)
		}
		seen[got] = name
	}
}
