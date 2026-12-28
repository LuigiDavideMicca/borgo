package main

import (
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
			root, err := os.MkdirTemp("testdata", "tenant-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(root) })
			if err := os.Mkdir(filepath.Join(root, "api"), 0o755); err != nil {
				t.Fatal(err)
			}
			source := "package api\n\nimport (\n\t\"context\"\n\t\"net/http\"\n\n\t\"github.com/LuigiDavideMicca/borgo\"\n)\n\nvar _ context.Context\nvar _ http.Handler\nvar _ borgo.Action\n\n" + c.source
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
