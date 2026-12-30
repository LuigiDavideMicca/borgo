package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// one decision and its actions: mounted ahead of the routes, the routes
// inside borgo.Permit, the names typed for can() and requires()
func TestPermissionsAreMountedAndTyped(t *testing.T) {
	types := generateFresh(t, "permissions")
	wants(t, types, "  interface Permissions {\n    \"admin.open\": false;\n    \"tasks.delete\": true;\n    \"tasks.list\": false;\n  }\n",
		`"DELETE /api/tasks/{id}": { response: unknown; errors: { 401: { error: string }; 403: { error: string }; 429: { error: string } } }`)
	root := filepath.Join("testdata", "permissions")
	gen := read(t, filepath.Join(root, "api", "borgo.gen.go"))
	for _, want := range []string{
		"borgo.HandlePermissions(Permit, openAdmin, DeleteTask, ListTasks)\n\tborgo.HandlePermissionsEach(PermitEach)\n",
		`borgo.Handle("GET /api/tasks", borgo.Permit(ListTasks)(listTasks))`,
		`borgo.Handle("DELETE /api/tasks/{id}", borgo.Limit(5, 60000000000 /* 1m0s */, nil)(borgo.Permit(DeleteTask, "id")(deleteTask)))`,
		"borgo.UsesSessions(",
		// what the boot holds the directives against
		`borgo.ExpectAttributes("DELETE /api/tasks/{id} limit=5/1m on=id permit=DeleteTask", "GET /api/tasks permit=ListTasks")` + "\n",
	} {
		if !strings.Contains(gen, want) {
			t.Errorf("borgo.gen.go misses %s\n%s", want, gen)
		}
	}
	if strings.Index(gen, "HandlePermissions") > strings.Index(gen, "borgo.Handle(") {
		t.Error("a route is mounted ahead of the decision that guards it")
	}
	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join(root, ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	for _, r := range file.Routes {
		want := map[string]string{"GET /api/tasks": "tasks.list", "DELETE /api/tasks/{id}": "tasks.delete", "GET /api/admin": ""}[r.Pattern]
		if r.Permit != want || r.Session != "optional" || !reflect.DeepEqual(r.Auth, []string{"session"}) {
			t.Errorf("%s: permit %q session %q auth %v", r.Pattern, r.Permit, r.Session, r.Auth)
		}
	}
	// the generated mounting compiles against this borgo: a second run loads it
	generateFresh(t, "permissions")
}

func TestAnAppWithoutPermissionsIsWrittenAsBefore(t *testing.T) {
	types := generate(t, "middleware")
	gen := read(t, filepath.Join("testdata", "middleware", "api", "borgo.gen.go"))
	if strings.Contains(types, "Permissions") || strings.Contains(gen, "Permi") || strings.Contains(gen, "ExpectAttributes") {
		t.Errorf("an app that declares nothing was given something:\n%s\n%s", types, gen)
	}
}

func TestEveryMistakeInAPermissionStopsTheRun(t *testing.T) {
	const decision = "//borgo:permit\nfunc Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) { return false, nil }\n"
	const actions = "var Open = borgo.NewAction(\"admin.open\")\nvar Erase = borgo.NewActionOn(\"tasks.delete\")\n"
	const each = "//borgo:permit-each\nfunc Each(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) { return nil, nil }\n"
	const handler = "\nfunc h(w http.ResponseWriter, r *http.Request) {}\n"
	for _, c := range []struct{ name, source, want string }{
		{"a misspelt action", actions + decision + "//borgo:route GET /api/x permit=Opn" + handler, "permit=Opn is not an action: this package declares Open, Erase"},
		{"no resource named", actions + decision + "//borgo:route DELETE /api/x/{id} permit=Erase" + handler, "add on="},
		{"a wildcard that is not there", actions + decision + "//borgo:route DELETE /api/x/{id} permit=Erase on=task" + handler, "on=task names no wildcard"},
		{"a resource for nothing", actions + decision + "//borgo:route GET /api/x/{id} permit=Open on=id" + handler, "is on nothing in particular"},
		{"on= alone", actions + decision + "//borgo:route GET /api/x/{id} on=id" + handler, "declares no permit="},
		{"permit= empty", actions + decision + "//borgo:route GET /api/x permit=" + handler, "is not how permit is written"},
		{"cross-site", actions + decision + "//borgo:route POST /api/x cross-site permit=Open" + handler, "lent no session"},
		{"a decision of another shape", actions + "//borgo:permit\nfunc Permit(r *http.Request, action borgo.Action) bool { return true }\n", "which is not a func(ctx context.Context"},
		{"two decisions", actions + decision + strings.Replace(decision, "func Permit", "func Other", 1), "an app has one decision"},
		{"a directive with a space", actions + "// borgo:permit\nfunc Permit(ctx context.Context) {}\n", "is not the directive of any function"},
		{"a directive with an argument", actions + strings.Replace(decision, ":permit", ":permit all", 1), "is not the directive of any function"},
		{"one for many, of another shape", actions + decision + "//borgo:permit-each\nfunc Each(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) (bool, error) { return false, nil }\n", "which is not a func(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error)"},
		{"two for many", actions + decision + each + strings.Replace(each, "func Each", "func Every", 1), "an app has one"},
		{"one for many and no decision", actions + each, "no function carries //borgo:permit"},
		{"one for many, with a space", actions + decision + strings.Replace(each, "//", "// ", 1), "is not the directive of any function"},
		{"actions and no decision", actions, "nothing decides about it"},
		{"a name twice", actions + "var Again = borgo.NewAction(\"tasks.delete\")\n" + decision, "already declared by Erase"},
		{"a name that is computed", "var suffix = \"x\"\nvar Open = borgo.NewAction(\"admin.\" + suffix)\n" + decision, "wants a constant name"},
		{"a name borgo refuses", "var Open = borgo.NewAction(\"Admin\")\n" + decision, "wants a constant name"},
		{"an action in a function", decision + "func f() borgo.Action { return borgo.NewAction(\"admin.open\") }\n", "package-level variable"},
		{"an action in a map", decision + "var all = map[string]borgo.Action{\"a\": borgo.NewAction(\"admin.open\")}\n", "package-level variable"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			root, err := os.MkdirTemp("testdata", "permit-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(root) })
			if err := os.Mkdir(filepath.Join(root, "api"), 0o755); err != nil {
				t.Fatal(err)
			}
			source := "package api\n\nimport (\n\t\"context\"\n\t\"net/http\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n)\n\nvar _ context.Context\nvar _ http.Handler\nvar _ borgo.Action\n\n" + c.source
			if err := os.WriteFile(filepath.Join(root, "api", "api.go"), []byte(source), 0o644); err != nil {
				t.Fatal(err)
			}
			err = run(root)
			if err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "api.go:") || !strings.Contains(err.Error(), "[BORGO_E70") {
				t.Fatalf("want a refusal with its place, its code and %q, got %v", c.want, err)
			}
			if _, err := os.Stat(filepath.Join(root, "api", "borgo.gen.go")); err == nil {
				t.Error("a run that failed wrote the mounting")
			}
		})
	}
}
