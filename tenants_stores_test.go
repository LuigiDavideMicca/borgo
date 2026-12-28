package borgo

import (
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// Everything borgo's Go half keeps between two requests has a line in
// testdata/tenant-stores.txt that says how one tenant's is kept from
// another's, or why it is everybody's (docs/design/tenancy.md, I3). This
// reads the source for what can keep: a package-level variable, or the field
// of a struct, that is a map, a sync.Map, a list, a pool, an atomic pointer.
// A new one with no line fails here, and so does a line about nothing.
var keepsRe = regexp.MustCompile(`\bmap\[|\bsync\.(Map|Pool)\b|\blist\.List\b|\batomic\.(Pointer|Value)\b|\blru|\[\]\*?[a-zA-Z.]*(entry|held|frame|event)`)

func TestTenantStoresAreDecided(t *testing.T) {
	fset := token.NewFileSet()
	text := func(n ast.Node) string {
		var b strings.Builder
		printer.Fprint(&b, fset, n)
		return b.String()
	}
	found := map[string]string{}
	for _, dir := range []string{".", "account", "jobs", "mail", "oidc", "passkey", "totp", "storage", "tenantpg", "internal/tenant"} {
		files, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s: %v", dir, err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			parsed, err := parser.ParseFile(fset, file, nil, parser.SkipObjectResolution)
			if err != nil {
				t.Fatal(err)
			}
			add := func(name, what string) {
				if dir != "." {
					name = dir + ":" + name
				}
				found[filepath.ToSlash(name)] = what
			}
			for _, d := range parsed.Decls {
				gen, ok := d.(*ast.GenDecl)
				if !ok {
					continue
				}
				for _, spec := range gen.Specs {
					switch s := spec.(type) {
					case *ast.ValueSpec:
						if gen.Tok != token.VAR {
							continue
						}
						for i, name := range s.Names {
							what := ""
							if s.Type != nil {
								what = text(s.Type)
							} else if i < len(s.Values) {
								switch v := s.Values[i].(type) {
								case *ast.CompositeLit:
									what = text(v.Type)
									// a table written out in the source is never added to
									if len(v.Elts) > 0 && strings.HasPrefix(what, "map[") {
										continue
									}
								case *ast.CallExpr:
									what = text(v.Fun)
									if len(v.Args) > 0 && what == "make" {
										what = text(v.Args[0])
									}
								case *ast.UnaryExpr:
									what = text(v)
								}
							}
							if st, ok := s.Type.(*ast.StructType); ok {
								for _, f := range st.Fields.List {
									for _, n := range f.Names {
										if w := text(f.Type); keepsRe.MatchString(w) {
											add(name.Name+"."+n.Name, w)
										}
									}
								}
								continue
							}
							if keepsRe.MatchString(what) {
								add(name.Name, what)
							}
						}
					case *ast.TypeSpec:
						st, ok := s.Type.(*ast.StructType)
						if !ok {
							continue
						}
						// what has a lock or an atomic is kept between requests; a
						// struct of plain fields is a request's own, or settings
						kept := false
						for _, f := range st.Fields.List {
							if w := text(f.Type); strings.HasPrefix(w, "sync.") || strings.Contains(w, "atomic.") {
								kept = true
							}
						}
						for _, f := range st.Fields.List {
							w := text(f.Type)
							if !kept || !keepsRe.MatchString(w) {
								continue
							}
							for _, n := range f.Names {
								add(s.Name.Name+"."+n.Name, w)
							}
						}
					}
				}
			}
		}
	}
	raw, err := os.ReadFile(filepath.Join("testdata", "tenant-stores.txt"))
	if err != nil {
		t.Fatal(err)
	}
	decided := map[string]bool{}
	for i, line := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
		if line = strings.TrimSpace(line); line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, why, _ := strings.Cut(line, " ")
		kind, why, _ := strings.Cut(strings.TrimSpace(why), " ")
		if kind != "tenant" && kind != "shared" && kind != "setting" && kind != "request" || len(strings.TrimSpace(why)) < 5 {
			t.Errorf("tenant-stores.txt:%d: want NAME tenant|shared|setting|request and the reason: %q", i+1, line)
		}
		if decided[name] {
			t.Errorf("tenant-stores.txt:%d: %s twice", i+1, name)
		}
		decided[name] = true
	}
	var missing []string
	for name, what := range found {
		if !decided[name] {
			missing = append(missing, name+"\t"+strings.Join(strings.Fields(what), " "))
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("kept between requests, and testdata/tenant-stores.txt does not say how one tenant's is kept from another's:\n%s", strings.Join(missing, "\n"))
	}
	for name := range decided {
		if _, ok := found[name]; !ok {
			t.Errorf("testdata/tenant-stores.txt speaks of %s, which is not there", name)
		}
	}
}
