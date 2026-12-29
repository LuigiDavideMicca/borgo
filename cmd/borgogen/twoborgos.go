package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Two majors of a module are two modules to Go, which builds both into one
// binary and says nothing. A package made for borgo 1.x registers its routes
// and its jobs with 1.x's registries, and nothing serves those; and what
// borgogen compares with borgoPath does not see it either. So the build
// refuses it here, by name, and the boot does for what was built another way.

// anotherBorgo is whether an import path is of borgo's at another major:
// under the repository, and in none of the modules of this one
func anotherBorgo(path string) bool {
	return (path == borgoRepo || strings.HasPrefix(path, borgoRepo+"/")) && !borgosOwn(path)
}

// importsAnotherBorgo is a line for each import of it in a file of the app
func importsAnotherBorgo(fset *token.FileSet, root, path string, src []byte) []string {
	// nearly every file imports this borgo or none: those are not parsed
	if !bytes.Contains(bytes.ReplaceAll(src, []byte(borgoPath), nil), []byte(borgoRepo)) {
		return nil
	}
	file, _ := parser.ParseFile(fset, path, src, parser.ImportsOnly)
	if file == nil {
		return nil
	}
	var found []string
	for _, imp := range file.Imports {
		if p, _ := strconv.Unquote(imp.Path.Value); anotherBorgo(p) {
			name := path
			if rel, err := filepath.Rel(root, path); err == nil {
				name = rel
			}
			found = append(found, fmt.Sprintf("%s:%d: %s is imported, the path of another major of borgo: this app is on %s", filepath.ToSlash(name), fset.Position(imp.Pos()).Line, p, borgoPath))
		}
	}
	return found
}

// a line of go.mod that gives a borgo of another major a version
var requiresAnotherBorgo = regexp.MustCompile(`(?m)^\s*(?:require\s+)?"?(` + regexp.QuoteMeta(borgoRepo) + `(?:/v\d+)?)"?\s+v\d`)

// refuseTwoBorgos names the packages the app uses that are built on another
// major of borgo. A second borgo in the build has a line in go.mod - Go asks
// for one for every module it builds from - so an app without that line is
// asked nothing more
func refuseTwoBorgos(root string) {
	mod, err := os.ReadFile(filepath.Join(root, "go.mod"))
	if err != nil || !slices.ContainsFunc(requiresAnotherBorgo.FindAllSubmatch(mod, -1), func(m [][]byte) bool { return string(m[1]) != borgoPath }) {
		return
	}
	args := []string{"list", "-e", "-deps", "-json=ImportPath,Module,Imports", "./api", "."}
	if at, err := os.Stat(filepath.Join(root, "cmd")); err == nil && at.IsDir() {
		args = append(args, "./cmd/...")
	}
	list := exec.Command("go", args...)
	list.Dir = root
	// one that fails is a build that fails, which says why
	out, _ := list.Output()
	var found []string
	built := false
	for dec := json.NewDecoder(bytes.NewReader(out)); ; {
		var pkg struct {
			ImportPath string
			Imports    []string
			Module     *struct {
				Path, Version string
				Main          bool
			}
		}
		if dec.Decode(&pkg) != nil {
			break
		}
		if anotherBorgo(pkg.ImportPath) {
			// borgo/ldap imports no borgo: alone, it is no second one
			built = built || pkg.Module != nil && regexp.MustCompile(`^`+regexp.QuoteMeta(borgoRepo)+`(/v\d+)?$`).MatchString(pkg.Module.Path)
			continue
		}
		at := slices.IndexFunc(pkg.Imports, anotherBorgo)
		// the app's own files were judged by the walk, which knows that
		// borgo.gen.go is about to be written again
		if at < 0 || pkg.Module != nil && pkg.Module.Main {
			continue
		}
		of := pkg.ImportPath
		if pkg.Module != nil && pkg.Module.Version != "" {
			of += " (" + pkg.Module.Path + " " + pkg.Module.Version + ")"
		}
		found = append(found, fmt.Sprintf("%s is made for another major of borgo: it imports %s, and this app is on %s", of, pkg.Imports[at], borgoPath))
	}
	if built && len(found) > 0 {
		slices.Sort(found)
		fail("%s\n\nboth would be in the binary, and nothing serves what such a package registers with the other. Install a version of it made for this borgo, or remove it; one of your own, in a module beside the app, is moved by `borgo upgrade --write` in its folder [BORGO_E1006]", strings.Join(found, "\n"))
	}
}
