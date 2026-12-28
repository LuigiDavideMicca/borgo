package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// besideApp is an app in a module of its own, on the borgo of this checkout
// and on modules written beside it: "beside/<folder>/go.mod" of files, whose
// BORGO is borgo's repository. go.mod's replace lines are written for each
func besideApp(t *testing.T, files map[string]string) string {
	t.Helper()
	repo, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	write := func(file, text string) {
		t.Helper()
		full := filepath.Join(root, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	borgos := strings.ReplaceAll(read(t, filepath.Join(repo, "go.mod")), "\r\n", "\n")
	_, required, _ := strings.Cut(borgos, "\n\n")
	mod := "module shop\n\n" + required + "\nrequire " + borgoPath + " v2.0.0\n\nreplace " + borgoPath + " => " + filepath.ToSlash(repo) + "\n"
	for file, text := range files {
		text = strings.ReplaceAll(text, "BORGO", borgoRepo)
		write(file, text)
		if folder, ok := strings.CutSuffix(file, "/go.mod"); ok && strings.HasPrefix(file, "beside/") {
			module := strings.Fields(text)[1]
			version := "v1.7.0"
			if strings.HasSuffix(module, "/v2") {
				version = "v2.0.0"
			}
			mod += "\nrequire " + module + " " + version + "\n\nreplace " + module + " => ./" + folder + "\n"
		}
	}
	write("go.mod", mod)
	write("go.sum", read(t, filepath.Join(repo, "go.sum")))
	// what the modules beside it need is in the go.mod above, or it is asked of nobody
	t.Setenv("GOFLAGS", "-mod=mod")
	t.Setenv("GOPROXY", "off")
	t.Setenv("GOWORK", "off")
	return root
}

// borgo/saml and borgo/ldap are modules of their own, whose paths end in the
// major: not below borgo's. Read as a stranger's, an app that signs in through
// one would lose the refusal of a boot without SESSION_SECRET, with nothing said
func TestAModuleBesideBorgoIsReadAsBorgos(t *testing.T) {
	for _, c := range []struct{ name, want string }{{"saml", "borgo/saml"}, {"ldap", "borgo/ldap"}, {"other", ""}} {
		t.Run(c.name, func(t *testing.T) {
			root := besideApp(t, map[string]string{
				"beside/sso/go.mod": "module BORGO/" + c.name + "/v2\n\ngo 1.27\n",
				"beside/sso/sso.go": "package sso\n\nimport \"net/http\"\n\ntype Flow struct{}\n\nfunc (*Flow) Start(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }\n",
				"api/api.go":        "package api\n\nimport (\n\t\"net/http\"\n\n\t\"BORGO/v2\"\n\tsso \"BORGO/" + c.name + "/v2\"\n)\n\nvar flow = &sso.Flow{}\n\n//borgo:route GET /api/start\nfunc Start(w http.ResponseWriter, r *http.Request) {\n\tif r.URL.Path == \"\" {\n\t\tborgo.JSON(w, 200, \"\")\n\t\treturn\n\t}\n\tflow.Start(w, r)\n}\n",
			})
			if err := run(root); err != nil {
				t.Fatal(err)
			}
			gen := read(t, filepath.Join(root, "api", "borgo.gen.go"))
			if c.want == "" == strings.Contains(gen, "UsesSessions") || !strings.Contains(gen, c.want) {
				t.Errorf("want a use of %q in\n%s", c.want, gen)
			}
			// a handler outside the app is a note of the route's; borgo's is none
			if noted := strings.Contains(read(t, filepath.Join(root, ".borgo", "api-routes.json")), "outside this module"); noted != (c.want == "") {
				t.Errorf("a note of a handler outside the app: %v", noted)
			}
		})
	}
}
