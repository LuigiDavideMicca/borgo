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

// An app on this borgo, and a package it uses made for 1.x: Go builds both
// and says nothing, and nobody serves what the package registers
func TestTwoBorgosInOneBuildAreRefused(t *testing.T) {
	const api = "package api\n\nimport (\n\t\"net/http\"\n\n\t\"BORGO/v2\"\n)\n\n//borgo:route GET /api/a\nfunc A(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, 200, \"\") }\n"
	const main = "package main\n\nimport (\n\t\"BORGO/v2\"\n\t_ \"shop/api\"\n\t_ \"github.com/acme/cms/pages\"\n)\n\nfunc main() { borgo.Serve() }\n"
	old := map[string]string{
		"beside/old/go.mod":        "module BORGO\n\ngo 1.27\n",
		"beside/old/borgo.go":      "package borgo\n\nfunc Handle(string, any) {}\n",
		"beside/old/jobs/jobs.go":  "package jobs\n",
		"beside/cms/go.mod":        "module github.com/acme/cms\n\ngo 1.27\n\nrequire BORGO v1.7.0\n",
		"beside/cms/pages/cms.go":  "package pages\n\nimport \"BORGO\"\n\nfunc init() { borgo.Handle(\"GET /api/cms\", nil) }\n",
		"beside/ldap/go.mod":       "module BORGO/ldap\n\ngo 1.27\n",
		"beside/ldap/ldap.go":      "package ldap\n",
		"beside/people/go.mod":     "module github.com/acme/people\n\ngo 1.27\n\nrequire BORGO/ldap v1.7.0\n",
		"beside/people/people.go":  "package people\n\nimport _ \"BORGO/ldap\"\n",
		"beside/other/go.mod":      "module github.com/acme/other\n\ngo 1.27\n",
		"beside/other/a/unused.go": "package a\n",
	}
	for _, c := range []struct {
		name  string
		files map[string]string
		want  []string
	}{
		{"a package of somebody else's", map[string]string{"main.go": main}, []string{"github.com/acme/cms/pages (github.com/acme/cms v1.7.0) is made for another major", "it imports " + borgoRepo + ",", "this app is on " + borgoPath, "[BORGO_E1006]"}},
		{"required and not in the build", map[string]string{"main.go": strings.Replace(main, "\t_ \"github.com/acme/cms/pages\"\n", "", 1)}, nil},
		{"a module of 1.x that holds no borgo", map[string]string{"main.go": strings.Replace(main, "acme/cms/pages", "acme/people", 1)}, nil},
		{"files of the app, the generated env and a test among them", map[string]string{
			"main.go":          strings.Replace(main, "\t_ \"github.com/acme/cms/pages\"\n", "", 1),
			"work/work.go":     "package work\n\n// BORGO in a comment, and in a string: \"BORGO\"\nimport (\n\t\"BORGO/jobs\"\n)\n\nvar _ = jobs.X\n",
			"env/env.gen.go":   "package env\n\nimport \"BORGO\"\n",
			"api/a_test.go":    "package api\n\nimport b \"BORGO\"\n",
			"work/fine.go":     "package work\n\n// see BORGO/jobs\nconst path = \"BORGO\"\n",
			"api/borgo.gen.go": "package api\n\nimport \"BORGO\"\n\nfunc init() { borgo.Handle(\"\", nil) }\n",
		}, []string{"work/work.go:5: " + borgoRepo + "/jobs is imported", "env/env.gen.go:3: ", "api/a_test.go:3: ", "`borgo upgrade --write`", "[BORGO_E1006]"}},
		{"the generated mounting alone, which is written again", map[string]string{
			"main.go":          strings.Replace(main, "\t_ \"github.com/acme/cms/pages\"\n", "", 1),
			"api/borgo.gen.go": "package api\n\nimport \"BORGO\"\n\nfunc init() { borgo.Handle(\"\", nil) }\n",
		}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			files := map[string]string{"api/api.go": api}
			for _, more := range []map[string]string{old, c.files} {
				for file, text := range more {
					files[file] = text
				}
			}
			root := besideApp(t, files)
			err := run(root)
			if len(c.want) == 0 {
				if err != nil {
					t.Fatal(err)
				}
				if gen := read(t, filepath.Join(root, "api", "borgo.gen.go")); !strings.Contains(gen, `"`+borgoPath+`"`) {
					t.Errorf("not written for this borgo:\n%s", gen)
				}
				return
			}
			if err == nil {
				t.Fatal("not refused")
			}
			for _, want := range c.want {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("the refusal does not say %q:\n%v", want, err)
				}
			}
			if strings.Contains(err.Error(), "fine.go") || strings.Contains(err.Error(), "borgo.gen.go") {
				t.Errorf("a file that imports no other borgo was named:\n%v", err)
			}
		})
	}
}

// borgo/saml and borgo/ldap are modules of their own, whose paths end in the
// major: not below borgo's. Read as a stranger's, an app that signs in through
// one would lose the refusal of a boot without SESSION_SECRET, with nothing said
func TestAModuleBesideBorgoIsReadAsBorgos(t *testing.T) {
	for _, c := range []struct{ name, want string }{{"BORGO/saml", "borgo/saml"}, {"BORGO/ldap", "borgo/ldap"}, {"github.com/acme/saml", ""}} {
		t.Run(c.name, func(t *testing.T) {
			root := besideApp(t, map[string]string{
				"beside/sso/go.mod": "module " + c.name + "/v2\n\ngo 1.27\n",
				"beside/sso/sso.go": "package sso\n\nimport \"net/http\"\n\ntype Flow struct{}\n\nfunc (*Flow) Start(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }\n",
				"api/api.go":        "package api\n\nimport (\n\t\"net/http\"\n\n\t\"BORGO/v2\"\n\tsso \"" + c.name + "/v2\"\n)\n\nvar flow = &sso.Flow{}\n\n//borgo:route GET /api/start\nfunc Start(w http.ResponseWriter, r *http.Request) {\n\tif r.URL.Path == \"\" {\n\t\tborgo.JSON(w, 200, \"\")\n\t\treturn\n\t}\n\tflow.Start(w, r)\n}\n",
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
