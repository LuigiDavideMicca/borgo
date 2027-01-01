package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTenantsAreMountedAndTyped(t *testing.T) {
	types := generateFresh(t, "tenants")
	wants(t, types, "  interface TenantTypes {\n    data: Brand;\n  }\n", "\"orders/moved\": Moved;")
	if strings.Contains(types, "Billing") || strings.Contains(types, "Keys") {
		t.Error("the private configuration is in the browser's types")
	}
	root := filepath.Join("testdata", "tenants")
	gen, err := os.ReadFile(filepath.Join(root, "api", "borgo.gen.go"))
	if err != nil {
		t.Fatal(err)
	}
	wants(t, string(gen), "borgo.HandleTenants(ByHost)\n\tborgo.HandleTenantsByID(ByID)\n")
	if said, _ := os.ReadFile(filepath.Join(root, ".borgo", "tenants.json")); string(said) != "{\"tenants\":true}\n" {
		t.Errorf("the render service is told %q", said)
	}
}

func TestAnAppWithoutTenantsIsWrittenAsBefore(t *testing.T) {
	types := generateFresh(t, "permissions")
	root := filepath.Join("testdata", "permissions")
	gen, _ := os.ReadFile(filepath.Join(root, "api", "borgo.gen.go"))
	if strings.Contains(types, "Tenant") || strings.Contains(string(gen), "Tenant") {
		t.Error("an app without tenants is written something about them")
	}
	if _, err := os.Stat(filepath.Join(root, ".borgo", "tenants.json")); err == nil {
		t.Error(".borgo/tenants.json in an app without")
	}
}

func TestEveryMistakeInTheTenantsStopsTheRun(t *testing.T) {
	const head = "type P struct{}\ntype S struct{}\n"
	const byHost = head + "//borgo:tenant\nfunc ByHost(ctx context.Context, host string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	const byID = "//borgo:tenant-by-id\nfunc ByID(ctx context.Context, id string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	for _, c := range []struct{ name, source, want string }{
		{"of another shape", "//borgo:tenant\nfunc ByHost(r *http.Request) string { return \"\" }\n", "which is not a func(ctx context.Context, host string)"},
		{"from the request", head + "//borgo:tenant\nfunc ByHost(ctx context.Context, r *http.Request) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n", "which is not a func(ctx context.Context, host string)"},
		{"twice", byHost + strings.TrimPrefix(strings.Replace(byHost, "func ByHost", "func Other", 1), head), "an app has one answer"},
		{"by id twice", byHost + byID + strings.Replace(byID, "func ByID", "func Other", 1), "an app has one"},
		{"in brackets", byHost + "func f() { (borgo.Revalidate)(\"/\") }\n", "borgo.RevalidateIn takes the context"},
		{"under another name", byHost + "func f() { g := borgo.Revalidate; g(\"/\") }\n", "borgo.RevalidateIn takes the context"},
		{"in a variable of the package", byHost + "var push = borgo.Push[int]\n", "borgo.PushIn takes the context"},
		{"handed to somebody", byHost + "func use(func(string) error) {}\nfunc f() { use(borgo.RevalidateTag) }\n", "borgo.RevalidateTagIn takes the context"},
		{"a method of a hub, handed on", byHost + "var hub = borgo.NewSSEHub()\nvar say = hub.Publish\n", "SSEHub.PublishIn takes the context"},
		{"by id alone", head + byID, "no function carries //borgo:tenant"},
		{"with a space", byHost + strings.Replace(byID, "//", "// ", 1), "is not the directive of any function"},
		{"with an argument", strings.Replace(byHost, ":tenant", ":tenant all", 1), "is not the directive of any function"},
		{"by id of another type", byHost + strings.Replace(byID, "[P, S]", "[S, S]", -1), "a job reads the same configuration"},
		{"a push that names no tenant", byHost + "func f() { borgo.Push(\"orders\", \"moved\", 1) }\n", "borgo.PushIn takes the context"},
		{"a revalidation that names no tenant", byHost + "func f() { borgo.RevalidateTag(\"home\") }\n", "borgo.RevalidateTagIn takes the context"},
		{"a disconnect that names no tenant", byHost + "func f() { borgo.Disconnect(func(int, []string) bool { return true }) }\n", "borgo.DisconnectIn takes the context"},
		{"a revocation that names no tenant", byHost + "func f() { borgo.ForgetFor(func(int) bool { return true }) }\n", "borgo.ForgetForIn takes the context"},
		{"accounts of no tenant", byHost + "func f() { borgo.ForgetReaders(\"7\") }\n", "borgo.ForgetReadersIn takes the context"},
		{"a hub cut for no tenant", byHost + "var hub borgo.SSEHub\nfunc f() { hub.Forget() }\n", "SSEHub.ForgetIn takes the context"},
		{"an event for no tenant", byHost + "var hub = borgo.NewSSEHub()\nfunc f() { hub.Publish(\"a\", 1) }\n", "SSEHub.PublishIn takes the context"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			root, err := os.MkdirTemp("testdata", "tenant-")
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
			if err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "api.go:") || !strings.Contains(err.Error(), "[BORGO_E7013]") {
				t.Fatalf("want a refusal with its place, its code and %q, got %v", c.want, err)
			}
		})
	}
}

// An app that works for a tenant by its id, in api/ or in a package api/
// imports, has the function that finds one; and one that does not, does not
// need it.
func TestWorkForATenantByItsIDNeedsTheFunction(t *testing.T) {
	const api = "package api\n\nimport (\n\t\"context\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n%s)\n\ntype P struct{}\ntype S struct{}\n\n" +
		"//borgo:tenant\nfunc ByHost(ctx context.Context, host string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	const byID = "//borgo:tenant-by-id\nfunc ByID(ctx context.Context, id string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	const jobs = "package work\n\nimport \"github.com/LuigiDavideMicca/borgo/v2/jobs\"\n\nvar Of jobs.Backend\n"
	const named = "package work\n\nimport (\n\t\"context\"\n\n\tb \"github.com/LuigiDavideMicca/borgo/v2\"\n)\n\nfunc Of(ctx context.Context) { b.InTenant(ctx, \"a\") }\n"
	const inAPI = "func f(ctx context.Context) { borgo.InTenant(ctx, \"a\") }\n"
	for name, c := range map[string]struct {
		body, work, at string
	}{
		"a helper of the app names none":   {byID, "package work\n\nimport b \"github.com/LuigiDavideMicca/borgo/v2\"\n\nfunc Of() { b.Revalidate(\"/\") }\n", "work.go:5"},
		"a hub in a helper of the app":     {byID, "package work\n\nimport \"github.com/LuigiDavideMicca/borgo/v2\"\n\nfunc Of(h *borgo.SSEHub) { h.Publish(\"a\", 1) }\n", "work.go:5"},
		"in api/":                          {inAPI, "", "api.go:"},
		"in api/, with it":                 {inAPI + byID, "", ""},
		"jobs in another package":          {"", jobs, "work.go:3"},
		"jobs in another package, with it": {byID, jobs, ""},
		"named in another package":         {"", named, "work.go:9"},
		"nothing by id":                    {"", "package work\n\nvar Of = 1\n", ""},
	} {
		t.Run(name, func(t *testing.T) {
			root, err := os.MkdirTemp("testdata", "tenant-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(root) })
			imports := ""
			if c.work != "" {
				imports = "\t_ \"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/" + filepath.Base(root) + "/work\"\n"
			}
			for file, source := range map[string]string{"api/api.go": fmt.Sprintf(api, imports) + c.body, "work/work.go": c.work} {
				if source == "" {
					continue
				}
				file = filepath.Join(root, filepath.FromSlash(file))
				if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, []byte(source), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			err = run(root)
			if c.at == "" {
				if err != nil {
					t.Errorf("refused: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.at) || !strings.Contains(err.Error(), "[BORGO_E701") {
				t.Errorf("want a refusal at %s with its code, got %v", c.at, err)
			}
		})
	}
}

// main.go is where a program starts its goroutines, and a command under cmd/
// that has the app's api/ in it has its tenants too. One that has not is a
// program with no tenants, where the plain calls are the right ones.
func TestTheCommandsOfAnAppAreReadToo(t *testing.T) {
	const api = "package api\n\nimport (\n\t\"context\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n)\n\ntype P struct{}\ntype S struct{}\n\n" +
		"//borgo:tenant\nfunc ByHost(ctx context.Context, host string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	const byID = "//borgo:tenant-by-id\nfunc ByID(ctx context.Context, id string) (borgo.Tenant[P, S], error) { return borgo.Tenant[P, S]{}, nil }\n"
	const own = "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/ROOT/"
	const with = "package main\n\nimport (\n\t\"context\"\n\n\t\"github.com/LuigiDavideMicca/borgo/v2\"\n\t_ \"" + own + "api\"\n)\n\nvar _ context.Context\n\nfunc main() { "
	const without = "package main\n\nimport \"github.com/LuigiDavideMicca/borgo/v2\"\n\nfunc main() { "
	for name, c := range map[string]struct {
		api   string
		files map[string]string
		at    string
	}{
		"main.go names none":   {byID, map[string]string{"main.go": with + "borgo.Revalidate(\"/\") }\n"}, "main.go:12"},
		"a command names none": {byID, map[string]string{"cmd/x/main.go": with + "borgo.Push(\"a\", \"b\", 1) }\n"}, "main.go:12"},
		"a package only main.go imports": {byID, map[string]string{
			"main.go":      "package main\n\nimport (\n\t_ \"" + own + "api\"\n\t\"" + own + "work\"\n)\n\nfunc main() { work.Of() }\n",
			"work/work.go": "package work\n\nimport \"github.com/LuigiDavideMicca/borgo/v2\"\n\nfunc Of() { borgo.Revalidate(\"/\") }\n",
		}, "work.go:5"},
		"main.go names one by id":               {"", map[string]string{"main.go": with + "borgo.InTenant(context.Background(), \"a\") }\n"}, "main.go:12"},
		"main.go names one by id, with it":      {byID, map[string]string{"main.go": with + "borgo.InTenant(context.Background(), \"a\") }\n"}, ""},
		"main.go names one in its calls":        {byID, map[string]string{"main.go": with + "borgo.RevalidateIn(borgo.AcrossTenants(context.Background(), \"a deploy\"), \"/\") }\n"}, ""},
		"a command with no tenants":             {byID, map[string]string{"main.go": with + "borgo.Serve() }\n", "cmd/x/main.go": without + "borgo.Revalidate(\"/\") }\n"}, ""},
		"jobs across tenants, wired in main.go": {"", map[string]string{"main.go": "package main\n\nimport (\n\t_ \"" + own + "api\"\n\t\"github.com/LuigiDavideMicca/borgo/v2/jobs\"\n)\n\nvar _ jobs.Backend\n\nfunc main() {}\n"}, ""},
		"a command that does not compile":       {byID, map[string]string{"cmd/x/main.go": with + "nothing.Here() }\n"}, ""},
		"an own function of the same name":      {byID, map[string]string{"main.go": with + "Revalidate(\"/\") }\n\nfunc Revalidate(string) { borgo.Serve() }\n"}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			root, err := os.MkdirTemp("testdata", "tenant-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(root) })
			c.files["api/api.go"] = api + c.api
			for file, source := range c.files {
				file = filepath.Join(root, filepath.FromSlash(file))
				if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, []byte(strings.ReplaceAll(source, "ROOT", filepath.Base(root))), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			err = run(root)
			if c.at == "" {
				if err != nil {
					t.Errorf("refused: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.at) || !strings.Contains(err.Error(), "[BORGO_E701") {
				t.Errorf("want a refusal at %s with its code, got %v", c.at, err)
			}
		})
	}
}
