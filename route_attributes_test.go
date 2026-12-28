package borgo

import (
	"encoding/json"
	"go/ast"
	"go/build"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// F12: a directive given permit= after borgogen last ran is a route without
// its guard, and the boot says so instead of serving it
func TestABinaryWithoutADeclaredGuardDoesNotBoot(t *testing.T) {
	mountedAttributesMu.Lock()
	was := mountedAttributes
	mountedAttributes = map[string]bool{}
	mountedAttributesMu.Unlock()
	t.Cleanup(func() { mountedAttributes = was })
	t.Chdir(t.TempDir())
	if err := CheckEnv(); err != nil {
		t.Fatalf("with no sources there is nothing to compare: %v", err)
	}
	os.Mkdir("api", 0o755)
	write := func(name, source string) {
		if err := os.WriteFile(filepath.Join("api", name), []byte(source), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ExpectAttributes("DELETE /api/x/{id} limit=5/1m on=id permit=Erase")
	const mounted = "package api\r\n\r\n//borgo:route DELETE  /api/x/{id}   permit=Erase limit=5/1m on=id\r\nfunc a() {}\r\n//borgo:route GET /api/open\r\n//borgo:route POST /api/hook cross-site\r\n"
	write("x.go", mounted)
	write("x_test.go", "//borgo:route GET /api/t permit=Erase\n")
	write("other.go", "//go:build never\n\n//borgo:route GET /api/n permit=Erase\n")
	if err := CheckEnv(); err != nil {
		t.Errorf("a guard that is mounted: %v", err)
	}
	for _, c := range []struct{ name, line string }{
		{"permit= written since", "//borgo:route GET /api/y permit=List"},
		{"limit= written since", "//borgo:route GET /api/y limit=5/1m"},
		{"another action", "//borgo:route DELETE /api/x/{id} permit=List limit=5/1m on=id"},
		{"another path", "//borgo:route DELETE /api/z/{id} permit=Erase limit=5/1m on=id"},
	} {
		write("y.go", "package api\n"+c.line+"\nfunc y() {}\n")
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "api/y.go:2") || !strings.Contains(err.Error(), "BORGO_E3140") {
			t.Errorf("%s: booted, or said something else: %v", c.name, err)
		}
	}
}

// S9: the files and the comments the go command takes, by a table borgo check
// is held to as well, and by go/build and go/parser themselves
func TestADirectiveIsReadWhereTheGoCommandReadsIt(t *testing.T) {
	raw, err := os.ReadFile("packages/borgo/test/fixtures/go-files.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Files []struct {
			Name, Source   string
			Linux, Windows []string
		}
	}
	if err := json.Unmarshal(raw, &table); err != nil || len(table.Files) < 15 {
		t.Fatalf("%d files: %v", len(table.Files), err)
	}
	for _, f := range table.Files {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, f.Name), []byte(f.Source), 0o644); err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, d := range declaredAttributes(dir) {
			got = append(got, d.route)
		}
		if runtime.GOARCH == "amd64" && (runtime.GOOS == "linux" || runtime.GOOS == "windows") {
			if want := map[string][]string{"linux": f.Linux, "windows": f.Windows}[runtime.GOOS]; !slices.Equal(got, want) {
				t.Errorf("%s: %q, want %q", f.Name, got, want)
			}
		}
		oracle := []string{}
		if match, err := build.Default.MatchFile(dir, f.Name); err != nil {
			t.Errorf("%s: go/build: %v", f.Name, err)
		} else if match && !strings.HasSuffix(f.Name, "_test.go") {
			parsed, err := parser.ParseFile(token.NewFileSet(), f.Name, f.Source, parser.ParseComments)
			if err != nil {
				t.Fatalf("%s: %v", f.Name, err)
			}
			for _, decl := range parsed.Decls {
				if fn, ok := decl.(*ast.FuncDecl); ok && fn.Doc != nil {
					for _, c := range fn.Doc.List {
						if route := guardedDirective(c.Text); route != "" {
							oracle = append(oracle, route)
						}
					}
				}
			}
		}
		if !slices.Equal(got, oracle) {
			t.Errorf("%s: %q, and the go command's own packages say %q", f.Name, got, oracle)
		}
	}
	// every name of a system there is
	for _, name := range []string{"a_linux.go", "a_android.go", "a_ios.go", "a_illumos.go", "a_plan9_386.go", "a_js_wasm.go", "a_wasip1.go", "a_linux_test.go", "a_foo_linux_amd64.go", "a_linux_foo.go", "windows_amd64.go", "a_riscv64.go", "a_linux.b.go"} {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, name), []byte("package api\n"), 0o644)
		want, _ := build.Default.MatchFile(dir, name)
		if got := builtHere(name) || strings.HasSuffix(name, "_test.go") && want; got != want {
			t.Errorf("%s: %v, go/build says %v", name, got, want)
		}
	}
}
