package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"go/format"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

// testdata/mounted: an app whose main mounts a package, cms, under /api/cms,
// beside a route of its own, and imports another that it never mounts
func TestAMountedPackagesRoutesAreTypedUnderTheirFullPatterns(t *testing.T) {
	var types string
	stderr := captureStderr(t, func() { types = generateFresh(t, "mounted") })
	wants(t, types,
		`"GET /api/hello": { response: Hello }`,
		// a method value, a function, and a closure in a helper of the package
		`"GET /api/cms": { response: Array<Entry> | null };`,
		`"POST /api/cms/entries": { response: Entry; request: NewEntry$Request; errors: {`,
		`"GET /api/cms/entries/{id}": { response: Entry; errors: { 404: Record<string, string> | null } };`,
	)
	typechecks(t, types)
	// imported, never mounted: said, and no error
	if !strings.Contains(stderr, "borgogen: note: ") || !strings.Contains(stderr, "testdata/mounted/spare is imported and its package spare is not mounted") {
		t.Errorf("the import that mounts nothing is not noted:\n%s", stderr)
	}

	root := filepath.Join("testdata", "mounted")
	// the exports handed over as borgo.ExportN(function) are stubs of
	// go.cms in .borgo/go.ts, with the function's own names and types; one
	// written by hand is mounted and said to have none
	goTS := read(t, filepath.Join(root, ".borgo", "go.ts"))
	for _, want := range []string{
		"import type { Counted, Entry } from \"./api-types\";",
		"  cms: {\n    count: (status: string) => callExport<Counted>(\"cms.Count\", [status]),\n    latest: () => callExport<Entry | null>(\"cms.Latest\", []),\n  },",
	} {
		if !strings.Contains(goTS, want) {
			t.Errorf("go.ts missing:\n%s\ngot:\n%s", want, goTS)
		}
	}
	if strings.Contains(goTS, "raw:") || !strings.Contains(stderr, "the export Raw is not handed over as borgo.Export0..3(function)") {
		t.Errorf("the hand-written export: go.ts\n%s\nstderr\n%s", goTS, stderr)
	}
	var packages []packageRecord
	if err := json.Unmarshal([]byte(read(t, filepath.Join(root, ".borgo", "api-packages.json"))), &packages); err != nil {
		t.Fatal(err)
	}
	want := []packageRecord{{
		Name: "cms", Module: "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted/cms", Prefix: "/api/cms",
		Routes:     []string{"GET /api/cms", "GET /api/cms/entries/{id}", "POST /api/cms/entries"},
		Exports:    []string{"cms.Count", "cms.Latest", "cms.Raw"},
		Tables:     []string{"cms_entries", "cms_drafts"},
		Migrations: 2,
		// the files themselves, so that one changed or added is a difference the app accepts
		MigrationsHash: digestOf(t, filepath.Join(root, "cms", "migrations"), "0001_entries.sql", "0002_drafts.sql"),
		Jobs:           []string{"cms.publish"},
		Crons:          []string{"cms.sweep"},
		// and when each runs: a nightly job moved to every minute is a difference
		CronSpecs:  map[string]string{"cms.sweep": "0 3 * * *"},
		Commands:   []string{"reindex"},
		Middleware: true, Ready: true,
		// what the app said where it mounted it
		Over: []string{"GET /api/{section}/entries/{id}"}, ReadyAdvisory: true,
	}}
	if !reflect.DeepEqual(packages, want) {
		t.Errorf("api-packages.json = %+v\nwant %+v", packages, want)
	}

	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join(root, ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	owners := map[string]string{}
	const testdata = "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted/"
	for _, r := range file.Routes {
		owners[r.Pattern] = r.Package
		// every route says the Go package whose code registers it
		if want := map[bool]string{true: testdata + "cms", false: testdata + "api"}[r.Package != ""]; r.Owner != want {
			t.Errorf("the owner of %s = %q, want %q", r.Pattern, r.Owner, want)
		}
		// a doc comment is a package's words: it is in the JSON as a string, whole
		if r.Pattern == "POST /api/cms/entries" && !strings.Contains(r.Doc, "*/ ${process.exit()} \"quoted\" `ticked` </script>") {
			t.Errorf("the doc comment of a mounted route = %q", r.Doc)
		}
		if r.Pattern == "POST /api/cms/entries" && (r.File != "cms/cms.go" || r.Line == 0 || r.Handler != "cms.create" || r.Request != "NewEntry$Request") {
			t.Errorf("the record of a mounted route: %+v", r)
		}
	}
	if want := map[string]string{"GET /api/hello": "", "GET /api/cms": "cms", "GET /api/cms/entries/{id}": "cms", "POST /api/cms/entries": "cms"}; !reflect.DeepEqual(owners, want) {
		t.Errorf("the packages of api-routes.json = %v, want %v", owners, want)
	}
	// a route of the app's carries no "package" at all
	if raw := read(t, filepath.Join(root, ".borgo", "api-routes.json")); strings.Count(raw, `"package"`) != 3 {
		t.Errorf("api-routes.json names a package %d times, want 3", strings.Count(raw, `"package"`))
	}
}

// an app that mounts nothing writes the empty list, and pays no second load
func TestAnAppThatMountsNothingListsNoPackage(t *testing.T) {
	generate(t, "app")
	if got := read(t, filepath.Join("testdata", "app", ".borgo", "api-packages.json")); got != "[]\n" {
		t.Errorf("api-packages.json = %q", got)
	}
	if mentionsUnder(filepath.Join("testdata", "app")) {
		t.Error("testdata/app is read as an app that mounts something")
	}
}

func TestAMountingThatCannotBeReadStopsTheRun(t *testing.T) {
	cases := []struct {
		dir, code string
		words     []string
	}{
		{"mountcomputed", "BORGO_E9060", []string{"main.go:12:", "is computed", `borgo.Under("/api/name")`}},
		{"mountloose", "BORGO_E9061", []string{"main.go:10:", "not handed straight to a package's Mount"}},
		{"mountnodirective", "BORGO_E9062", []string{"main.go:10:", "pkg.Mount", "//borgo:package name"}},
		{"mountbaddirective", "BORGO_E9062", []string{"pkg.go:10:", `//borgo:package "Pkg"`, "lower case"}},
		{"mountname", "BORGO_E9063", []string{"pkg.go:11:", `m.Package says "other"`, `m.Package("pkg")`}},
		{"mountunnamed", "BORGO_E9063", []string{"never says its name", `m.Package("pkg")`}},
		{"mountpattern", "BORGO_E9064", []string{"pkg.go:14:", "is computed", `m.Handle("GET /path", handler)`}},
		{"mountrelative", "BORGO_E9064", []string{"pkg.go:12:", `"GET x" is not a pattern`}},
		{"mounttwice", "BORGO_E9065", []string{"main.go:11:", "mounted twice", "main.go:10:"}},
		{"mountexportclash", "BORGO_E9066", []string{"api.go:7:", "go.pkg", "rename the export"}},
		// the app's options are read where they are written
		{"mountoption", "BORGO_E9060", []string{"main.go:10:", "borgo.Over(...) or borgo.ReadyAdvisory()"}},
		// a name the migrations, the CLI or borgo's own tables have
		{"mountreserved", "BORGO_E9062", []string{"//borgo:package migrate", "takes another name"}},
		// my_ and my_cms_: one package could write the other's tables
		{"mountoverlap", "BORGO_E9074", []string{"main.go:", "my_", "my_cms_"}},
		// what the boot would refuse, the build refuses: a name it cannot read
		{"mountcomputedkind", "BORGO_E9073", []string{"pkg.go:", "the name of a job kind is computed", "jobs.Kind{Name:"}},
		// a package's words that would be written into TypeScript and onto a terminal
		{"mounthostileexport", "BORGO_E9073", []string{"pkg.go:", `is not the name of an export`, `\"]);alert(1);//`}},
		// the check tags of what such an export takes
		{"mountbadtags", "BORGO_E7015", []string{"pkg.go:18:", `"requird" is not a rule`}},
		// migrations handed over from somewhere the build cannot read: the lock would say nothing of them
		{"mountmigrationsunread", "BORGO_E9075", []string{"pkg.go:12:", "m.Migrations", "//go:embed migrations/*.sql"}},
		// migrations the migrator would refuse: refused at the build, by the same grammar, with the file and its line
		{"mountmigrationsrows", "BORGO_E9075", []string{"package pkg", "0001_notes.sql:2:", "reads or writes no row", "Go"}},
		// migrations of the grammar that name a table that is not the package's: refused at the build, as Up would
		{"mountmigrationsforeign", "BORGO_E9075", []string{"package pkg", "0001_notes.sql:2:", "notes", "pkg_", "[BORGO_E9050]"}},
		// a decision about the whole app, in somebody else's package
		{"mountpermit", "BORGO_E7011", []string{"pkg.go:16:", "in a package the app mounts", "the app's own"}},
		{"mountpermiteach", "BORGO_E7011", []string{"pkg.go:16:", "in a package the app mounts"}},
		{"mounthostilecommand", "BORGO_E9073", []string{"pkg.go:", `"prune\x1b[2J" is not the name of a command`}},
		{"mounthostilepattern", "BORGO_E9064", []string{"pkg.go:", `\x1b[2J`, "is not a pattern of m.Handle"}},
	}
	for _, c := range cases {
		t.Run(c.dir, func(t *testing.T) {
			t.Parallel()
			root := filepath.Join("testdata", c.dir)
			os.RemoveAll(filepath.Join(root, ".borgo"))
			err := run(root)
			if err == nil {
				t.Fatal("the run went through")
			}
			// nothing of a refusal is a raw control character
			if strings.ContainsAny(err.Error(), "\x1b\x00") {
				t.Errorf("the refusal carries a control character: %q", err.Error())
			}
			for _, word := range append(c.words, "["+c.code+"]") {
				if !strings.Contains(err.Error(), word) {
					t.Errorf("the refusal does not say %q:\n%s", word, err)
				}
			}
			// refused before anything was written
			if _, statErr := os.Stat(filepath.Join(root, ".borgo")); statErr == nil {
				t.Error("a refused run left a .borgo behind")
			}
			if _, statErr := os.Stat(filepath.Join(root, "api", "borgo.gen.go")); statErr == nil {
				t.Error("a refused run left a borgo.gen.go behind")
			}
		})
	}
}

// the generated mounting says what each mounted package was read to
// register, in Go that compiles and that gofmt leaves alone; the stubs of
// its exports in .borgo/go.ts compile as TypeScript
func TestTheGeneratedFilesOfAMountedPackageCompile(t *testing.T) {
	generateFresh(t, "mounted")
	root := filepath.Join("testdata", "mounted")
	gen := read(t, filepath.Join(root, "api", "borgo.gen.go"))
	const testdata = "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted"
	want := "\tborgo.ExpectMounted(\"github.com/LuigiDavideMicca/borgo/v2\",\n" +
		"\t\tborgo.MountedPackage{Name: \"cms\", Prefix: \"/api/cms\", Import: \"" + testdata + "/cms\", " +
		"Routes: []string{\"GET /api/cms\", \"GET /api/cms/entries/{id}\", \"POST /api/cms/entries\"}, " +
		"Exports: []string{\"cms.Count\", \"cms.Latest\", \"cms.Raw\"}, Jobs: []string{\"cms.publish\"}, Crons: []string{\"cms.sweep\"}, Commands: []string{\"reindex\"}, " +
		"Middleware: true, Migrations: true, Ready: true, MigrationsHash: " + strconv.Quote(digestOf(t, filepath.Join(root, "cms", "migrations"), "0001_entries.sql", "0002_drafts.sql")) + "},\n\t)\n"
	if !strings.Contains(gen, want) {
		t.Errorf("borgo.gen.go does not say what the package was read to register:\n%s\nwant\n%s", gen, want)
	}
	formatted, err := format.Source([]byte(gen))
	if err != nil {
		t.Fatalf("borgo.gen.go is not Go: %v\n%s", err, gen)
	}
	if string(formatted) != gen {
		t.Errorf("gofmt would rewrite borgo.gen.go:\n%s", gen)
	}
	if out, err := exec.Command("go", "build", "-o", os.DevNull, "./testdata/mounted").CombinedOutput(); err != nil {
		t.Errorf("the app does not build with its generated mounting: %v\n%s", err, out)
	}

	const internal = "declare module \"borgo-framework/internal\" {\n  export function callExport<T>(name: string, args: unknown[]): Promise<T>;\n}\n"
	goTS := read(t, filepath.Join(root, ".borgo", "go.ts"))
	types := read(t, filepath.Join(root, ".borgo", "api-types.d.ts"))
	bin, script, dir := tscProject(t, types, goTS)
	writeTemp(t, dir, "internal.d.ts", internal)
	cmd := exec.Command(bin, script, "--noEmit", "-p", "tsconfig.json")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("tsc rejected .borgo/go.ts: %v\n%s\n%s", err, out, goTS)
	}
	// and what the check is worth: a stub that names a type nobody declared
	// is refused
	bin, script, dir = tscProject(t, types, strings.Replace(goTS, "callExport<Counted>", "callExport<NoSuchType>", 1))
	writeTemp(t, dir, "internal.d.ts", internal)
	cmd = exec.Command(bin, script, "--noEmit", "-p", "tsconfig.json")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err == nil {
		t.Errorf("tsc accepted a go.ts it has to reject:\n%s", out)
	}
}

// Every app says which module it is and what it mounts, an app that mounts
// nothing and one that registers nothing included: the call that names the
// app is then made once, by the app's own generated file, and a dependency
// that makes it too is the second caller.
func TestTheGeneratedMountingNamesTheAppInEveryApp(t *testing.T) {
	const call = `.ExpectMounted("github.com/LuigiDavideMicca/borgo/v2")` + "\n"
	for dir, qualifier := range map[string]string{"app": "borgo", "borgoname": "borgoPkg", "middlewareonly": "borgo", "expectalone": "borgo"} {
		root := filepath.Join("testdata", dir)
		if err := run(root); err != nil {
			t.Fatalf("%s: %v", dir, err)
		}
		gen := strings.ReplaceAll(read(t, filepath.Join(root, "api", "borgo.gen.go")), "\r\n", "\n")
		if strings.Count(gen, "\t"+qualifier+call) != 1 {
			t.Errorf("%s: borgo.gen.go does not name the app's module once:\n%s", dir, gen)
		}
		// before anything is registered, and after the word on sessions alone
		before := gen[:strings.Index(gen, "ExpectMounted")]
		if strings.Contains(before, ".Handle(") || strings.Contains(before, ".UseMiddleware(") || strings.Contains(before, ".Export(") {
			t.Errorf("%s: something is registered before the app is named:\n%s", dir, gen)
		}
	}
	gen := strings.ReplaceAll(read(t, filepath.Join("testdata", "expectalone", "api", "borgo.gen.go")), "\r\n", "\n")
	want := "// generated by borgogen - do not edit\npackage api\n\nimport \"github.com/LuigiDavideMicca/borgo/v2\"\n\nfunc init() {\n\tborgo.ExpectMounted(\"github.com/LuigiDavideMicca/borgo/v2\")\n}\n"
	if gen != want {
		t.Errorf("an app that registers nothing: borgo.gen.go is\n%s\nwant\n%s", gen, want)
	}
	if formatted, err := format.Source([]byte(gen)); err != nil || string(formatted) != gen {
		t.Errorf("gofmt would rewrite it (%v):\n%s", err, gen)
	}
}

// what the record's migrationsHash is, worked out here from the files: each
// name, a line feed, the file with its line ends as git stores them, a NUL
func digestOf(t *testing.T, dir string, names ...string) string {
	t.Helper()
	h := sha256.New()
	for _, name := range names {
		body, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		h.Write([]byte(name + "\n"))
		h.Write([]byte(strings.ReplaceAll(string(body), "\r\n", "\n")))
		h.Write([]byte{0})
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil))
}

// go list may be stopped - no memory, a limit of the build - and the app is
// as it was: a run that read no main.go says so, and does not go on as if the
// app mounted nothing
func TestAMainThatCouldNotBeReadStopsTheRun(t *testing.T) {
	root := filepath.Join("testdata", "mounted")
	ctx, stop := context.WithCancel(context.Background())
	cfg := &packages.Config{Context: ctx, Dir: root, Mode: packages.NeedName | packages.NeedFiles | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports | packages.NeedModule}
	api := loadAPI(cfg, root)
	stop()
	defer func() {
		ge, refused := recover().(genError)
		if !refused || !strings.Contains(ge.msg, "main.go could not be read") {
			t.Fatalf("the run went on, or said something else: %q", ge.msg)
		}
	}()
	collectMounted(root, cfg, api)
}
