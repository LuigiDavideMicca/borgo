package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// What 2.0 removed from the Go half, and what to write instead. An app that
// still calls one would be told "undefined: borgo.WriteJSON" by the compiler,
// which names no fix; borgogen runs before the compiler in borgo build and
// borgo dev, so it says it first, for every package of the app and not only
// api/. The replacement is written with %s where the app's name for the
// borgo import goes.
var removedIn2 = map[string]string{
	"WriteJSON": "write %[1]s.JSON(w, status, v) - the same arguments, and the response's type is read by the bridge - or %[1]s.Error(w, status, message) for a refusal",
}

// refuseRemoved reads the app's Go files as syntax - no types, so that it
// works on a package that no longer compiles, which is the case it is for -
// and stops the run on a use of a name 2.0 removed. Only a selector on the
// file's own import of borgo counts: a method of the app's with the same name
// is the app's. Tests are read too: they stop compiling as the rest does.
// An import of another borgo is refused on the same walk, and first.
func refuseRemoved(root string) {
	var found, elsewhere []string
	fset := token.NewFileSet()
	filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			name := d.Name()
			if path != root && (strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") || name == "node_modules" || name == "vendor" || name == "testdata" || name == "dist") {
				return filepath.SkipDir
			}
			if path != root {
				// another module is another program, with its own borgo
				if _, err := os.Stat(filepath.Join(path, "go.mod")); err == nil {
					return filepath.SkipDir
				}
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || d.Name() == "borgo.gen.go" {
			return nil
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		elsewhere = append(elsewhere, importsAnotherBorgo(fset, root, path, src)...)
		// the word is nowhere in most files: those are not parsed
		if !mentionsRemoved(src) {
			return nil
		}
		// a file that does not parse still gives the tree of what did: read
		// as far as it goes, and the compiler is the one to say the rest
		file, _ := parser.ParseFile(fset, path, src, parser.SkipObjectResolution)
		if file == nil {
			return nil
		}
		alias := ""
		for _, imp := range file.Imports {
			if p, _ := strconv.Unquote(imp.Path.Value); p == borgoPath {
				alias = "borgo"
				if imp.Name != nil {
					alias = imp.Name.Name
				}
			}
		}
		if alias == "" || alias == "_" || alias == "." {
			return nil
		}
		ast.Inspect(file, func(n ast.Node) bool {
			sel, ok := n.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			x, ok := sel.X.(*ast.Ident)
			if !ok || x.Name != alias || removedIn2[sel.Sel.Name] == "" {
				return true
			}
			pos := fset.Position(sel.Pos())
			name := pos.Filename
			if rel, err := filepath.Rel(root, name); err == nil {
				name = rel
			}
			found = append(found, fmt.Sprintf("%s:%d: %s.%s was removed in 2.0: ", filepath.ToSlash(name), pos.Line, alias, sel.Sel.Name)+fmt.Sprintf(removedIn2[sel.Sel.Name], alias))
			if alias != "borgo" {
				// said once under the name the docs use, so that a search finds it
				found[len(found)-1] += fmt.Sprintf(" (borgo.%s was removed in 2.0)", sel.Sel.Name)
			}
			return true
		})
		return nil
	})
	if len(elsewhere) > 0 {
		fail("%s\n\n[BORGO_E1006] see docs/upgrading.md, 2.0 - `borgo upgrade --write` makes this edit", strings.Join(elsewhere, "\n"))
	}
	if len(found) > 0 {
		// the code is docs/errors.md's: a script matches it, not these words
		fail("%s\n\n[BORGO_E1001] see docs/upgrading.md, 2.0 - `borgo upgrade --write` makes this edit", strings.Join(found, "\n"))
	}
}

func mentionsRemoved(src []byte) bool {
	for name := range removedIn2 {
		if strings.Contains(string(src), "."+name) {
			return true
		}
	}
	return false
}
