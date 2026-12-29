package main

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

const tsApp = `package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var Erase = borgo.NewActionOn("tasks.delete")
var kept = borgo.NewMemoryLimitStore()

func byUser(r *http.Request) string { return borgo.ByClient(r) }

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	return false, nil
}

//borgo:route GET /api/go
func inGo(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, 1) }
`

func tsRoutesFile(routes ...string) string {
	return `{"version":1,"routes":[` + strings.Join(routes, ",") + `]}`
}

const tsNote = `{"pattern":"POST /api/notes/{id}","name":"createNote","file":"api/notes.ts","line":5,"doc":"Keeps a note.",` +
	`"declared":"POST /api/notes/{id} session=required limit=20/1m by=byUser store=kept permit=tasks.delete on=id body=2048",` +
	`"rules":{"title":{"kind":"text","required":true,"max":200}},"request":"{ \"title\": string }","maxBody":2048,` +
	`"session":true,"limit":"20/1m","by":"byUser","store":"kept","permit":"tasks.delete","on":"id"}`
const tsList = `{"pattern":"GET /api/notes","name":"listNotes","file":"api/notes.ts","line":9,"declared":"GET /api/notes"}`

// a route of TypeScript is mounted by the calls a directive is, typed by its
// own declaration, and on record beside the Go ones
func TestTypeScriptRoutesAreMountedBesideTheGoOnes(t *testing.T) {
	root, err := generateApp(t, map[string]string{"api/api.go": tsApp, ".borgo/ts-routes.json": tsRoutesFile(tsNote, tsList)})
	if err != nil {
		t.Fatal(err)
	}
	gen := read(t, filepath.Join(root, "api", "borgo.gen.go"))
	for _, want := range []string{
		`borgo.Handle("POST /api/notes/{id}", borgo.LimitWith(borgo.LimitOptions{Most: 20, Per: 60000000000 /* 1m0s */, Key: byUser, Store: kept, Name: "POST.api.notes.id"})(borgo.Permit(Erase, "id")(borgo.TypeScript(borgo.TypeScriptRoute{Declared: "POST /api/notes/{id} session=required limit=20/1m by=byUser store=kept permit=tasks.delete on=id body=2048", Session: true, MaxBody: 2048}))))`,
		`borgo.Handle("GET /api/notes", borgo.TypeScript(borgo.TypeScriptRoute{Declared: "GET /api/notes", Session: false, MaxBody: 0}))`,
		`borgo.UsesSessions("api/notes.ts:5: session: \"required\"")`,
	} {
		if !strings.Contains(gen, want) {
			t.Errorf("borgo.gen.go misses %s\n%s", want, gen)
		}
	}
	// what the boot compares are the directives of api/*.go alone
	if strings.Contains(gen, "ExpectAttributes") {
		t.Errorf("a route without a directive is expected to have one:\n%s", gen)
	}
	types := read(t, filepath.Join(root, ".borgo", "api-types.d.ts"))
	wants(t, types, `"POST /api/notes/{id}": import("borgo-framework/server").RouteEntry<typeof import("../api/notes").createNote> & { errors: { 400: { error: string }; 401: `,
		`"GET /api/notes": import("borgo-framework/server").RouteEntry<typeof import("../api/notes").listNotes> & { errors: { 400: `)
	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join(root, ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	for _, r := range file.Routes {
		switch r.Pattern {
		case "POST /api/notes/{id}":
			if r.Runtime != "ts" || r.Session != "required" || r.Permit != "tasks.delete" || r.Limit == nil || r.Limit.Most != 20 || len(r.Rules) != 1 || r.Rules[0].Max == nil || r.File != "api/notes.ts" || r.Line != 5 || r.Errors["403"] == "" || r.Errors["422"] != codesShape {
				t.Errorf("%+v", r)
			}
		case "GET /api/go":
			if r.Runtime != "" || r.Declared != "" {
				t.Errorf("%+v", r)
			}
		}
	}
	// the rules reach the browser as a Go form's do
	if rules := read(t, filepath.Join(root, ".borgo", "rules.ts")); !strings.Contains(rules, `"POST /api/notes/{id}"`) || !strings.Contains(rules, `"max":200`) {
		t.Errorf("rules.ts:\n%s", rules)
	}
	// and the second run loads what the first wrote
	if err := run(root); err != nil {
		t.Fatal(err)
	}
}

// Go code there is none of: the package the mounting is in is written
func TestAnApiOfTypeScriptAlone(t *testing.T) {
	root, err := generateApp(t, map[string]string{"api/notes.ts": "", ".borgo/ts-routes.json": tsRoutesFile(tsList)})
	if err != nil {
		t.Fatal(err)
	}
	if gen := read(t, filepath.Join(root, "api", "borgo.gen.go")); !strings.Contains(gen, "borgo.TypeScript(") {
		t.Error(gen)
	}
}

func TestEveryMistakeInATypeScriptRouteStopsTheRun(t *testing.T) {
	edit := func(from, to string) string {
		if !strings.Contains(tsNote, from) {
			t.Fatalf("no %s", from)
		}
		return strings.Replace(tsNote, from, to, 1)
	}
	for name, c := range map[string]struct{ route, want string }{
		"the pattern of a Go route": {strings.Replace(tsList, `GET /api/notes"`, `GET /api/go"`, 1), "BORGO_E7018"},
		"the pattern of its own":    {tsList + "," + tsList, "BORGO_E7018"},
		"an action nobody declared": {edit(`"permit":"tasks.delete"`, `"permit":"tasks.erase"`), "tasks.erase"},
		"on without its wildcard":   {edit(`"on":"id"`, `"on":"slug"`), "slug"},
		"an action on nothing":      {edit(`,"on":"id"`, ``), "on="},
		"a limit that is none":      {edit(`"limit":"20/1m"`, `"limit":"20"`), "limit"},
		"a function that is not":    {edit(`"by":"byUser"`, `"by":"byNobody"`), "byNobody"},
		"a store that is not":       {edit(`"store":"kept"`, `"store":"lost"`), "lost"},
	} {
		_, err := generateApp(t, map[string]string{"api/api.go": tsApp, ".borgo/ts-routes.json": tsRoutesFile(c.route)})
		if err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "api/notes.ts:") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := generateApp(t, map[string]string{"api/api.go": tsApp, ".borgo/ts-routes.json": `{"version":2,"routes":[]}`}); err == nil {
		t.Error("the file of another version was read")
	}
}

// the two halves are of one build when their bridges agree: of a route of
// TypeScript that is its pattern, its body, its rules and every guard
func TestTheBridgeCoversTypeScriptRoutes(t *testing.T) {
	bridge := func(files ...string) string {
		t.Helper()
		app := map[string]string{"api/api.go": tsApp}
		if len(files) > 0 {
			app[".borgo/ts-routes.json"] = tsRoutesFile(files...)
		}
		root, err := generateApp(t, app)
		if err != nil {
			t.Fatal(err)
		}
		return routeFileOf(t, root).Bridge
	}
	was := bridge(tsNote)
	if bridge(strings.Replace(tsNote, `"line":5`, `"line":50`, 1)) != was {
		t.Error("a route further down its file is another bridge")
	}
	seen := map[string]string{was: "as it was"}
	for name, got := range map[string]string{
		"without it":     bridge(),
		"another beside": bridge(tsNote, tsList),
		"another rule":   bridge(strings.Replace(tsNote, `"max":200`, `"max":100`, 1)),
		"another guard":  bridge(strings.Replace(tsNote, "limit=20/1m by=byUser", "limit=10/1m by=byUser", 1)),
		"another field":  bridge(strings.Replace(tsNote, `{ \"title\": string }`, `{ \"title\": string; \"b\"?: number }`, 1)),
	} {
		if before, twice := seen[got]; twice {
			t.Errorf("%s: the bridge of %s", name, before)
		}
		seen[got] = name
	}
}
