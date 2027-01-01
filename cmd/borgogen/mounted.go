package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
	"golang.org/x/tools/go/packages"
)

// Packages an app mounts (provisional in 2.0).
//
// The app's main, or its api package, hands a place to a package's Mount:
//
//	analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db})
//
// and the function that takes the Mounter says whose it is, in its doc
// comment:
//
//	//borgo:package analytics
//	func Mount(m *borgo.Mounter, o Options) {
//		m.Package("analytics")
//		m.Handle("POST /collect", collect)
//	}
//
// The directive is on the function, not on the package clause: it marks the
// one function an app calls, which is also where borgo.Under's Mounter is
// seen going. What the package registers through a *borgo.Mounter, anywhere
// in its Go package, is read as that package's: its routes are typed in
// api-types.d.ts under their full patterns and carry "package" in
// api-routes.json, and .borgo/api-packages.json says what each package adds.
//
// What is read is what is written as constants: the prefix, the patterns,
// the names of commands, scheduled jobs and job kinds. A prefix or a pattern
// that is computed fails the run; a computed name of anything else is left
// out, with a note.

var packageDirectiveRe = regexp.MustCompile(`^//borgo:package(\s+(\S*))?\s*$`)
var packageNameRe = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// packageRecord is one package in .borgo/api-packages.json
type packageRecord struct {
	Name string `json:"name"`
	// the Go package that holds its Mount, by import path
	Module string `json:"module"`
	Prefix string `json:"prefix"`
	// the full patterns
	Routes  []string `json:"routes"`
	Exports []string `json:"exports"`
	// the tables its migrations create, when the directory they are embedded
	// from is found; left out otherwise
	Tables     []string `json:"tables,omitempty"`
	Migrations int      `json:"migrations"`
	// the files themselves: sha256 over each one's name and text, in the
	// order they are applied. In packages.lock.json with the rest, so that a
	// migration added or rewritten by an update of the package is a
	// difference the app accepts, not a number that went from 6 to 7
	MigrationsHash string   `json:"migrationsHash,omitempty"`
	Jobs           []string `json:"jobs"`
	Crons          []string `json:"crons"`
	// the schedule of each, by its name, as written in the call: in the lock
	// with the names, so that an update that moves a nightly job to every
	// minute is a difference. One that is not a constant is computedSchedule
	CronSpecs  map[string]string `json:"cronSpecs,omitempty"`
	Commands   []string          `json:"commands"`
	Middleware bool              `json:"middleware"`
	Ready      bool              `json:"ready"`
	// what the app said where it mounted the package: the patterns of
	// others its routes may share requests with (borgo.Over), and that its
	// readiness check only reports (borgo.ReadyAdvisory)
	Over          []string `json:"over,omitempty"`
	ReadyAdvisory bool     `json:"readyAdvisory,omitempty"`
}

// what the lock says of a schedule that is not written as a constant
const computedSchedule = "(computed in Go)"

// mountedPackage is a package the app mounts, read
type mountedPackage struct {
	record packageRecord
	pkg    *packages.Package
	decls  map[*types.Func]*ast.FuncDecl
	loader *helperLoader
	routes []route
	// the exports whose function is read through borgo.Export0..3
	exports []mountedExport
	// it hands migrations to its Mounter, wherever they are embedded from
	migrates   bool
	migratesAt token.Position
}

// mountedExport is m.HandleExport("Name", borgo.ExportN(fn)): the function's
// signature, and its declaration when it has one, for the parameters' names
type mountedExport struct {
	name string
	sig  *types.Signature
	decl *ast.FuncDecl
	pos  token.Position
}

// routeUnit is a route with where its handler is read from: the api package
// for a route of the app, the mounted package for one of a package
type routeUnit struct {
	route
	pkg    *packages.Package
	decls  map[*types.Func]*ast.FuncDecl
	loader *helperLoader
	// the package that mounted it; "" for a route of the app
	owner string
}

// mentionsUnder is whether any Go file of the app's root or of api/ writes
// .Under( - what every mounting has. The load of the main package, a go list
// of its own, is paid only by an app that mounts something
func mentionsUnder(root string) bool {
	for _, dir := range []string{root, filepath.Join(root, "api")} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			name := e.Name()
			if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || name == "borgo.gen.go" {
				continue
			}
			if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil && strings.Contains(string(raw), ".Under(") {
				return true
			}
		}
	}
	return false
}

// a place handed to a function: the call and the borgo.Under inside it
type mounting struct {
	fset   *token.FileSet
	info   *types.Info
	call   *ast.CallExpr
	under  *ast.CallExpr
	pos    token.Position
	callee *types.Func
	prefix string
	// the options written after the prefix
	over          []string
	readyAdvisory bool
}

// collectMounted reads the packages the app mounts. cfg is the load of the
// api package, overlay and all.
func collectMounted(root string, cfg *packages.Config, api *packages.Package) []*mountedPackage {
	if !mentionsUnder(root) {
		return nil
	}
	sources := []*packages.Package{api}
	mains, err := packages.Load(cfg, ".")
	if err != nil {
		// go was stopped, not the app wrong: without main.go what it mounts
		// would be missing, and nothing of it refused
		fail("main.go could not be read for the packages it mounts: %v", err)
	}
	if len(mains) == 1 && mains[0].TypesInfo != nil {
		// errors in it are not refused here: go build says them, and what
		// is needed of it is its calls
		sources = append(sources, mains[0])
	}
	var found []mounting
	for _, src := range sources {
		for _, file := range src.Syntax {
			if strings.HasSuffix(src.Fset.Position(file.Pos()).Filename, "_test.go") {
				continue
			}
			handed := map[*ast.CallExpr]bool{}
			ast.Inspect(file, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				for _, arg := range call.Args {
					inner, ok := ast.Unparen(arg).(*ast.CallExpr)
					if !ok {
						continue
					}
					if name, _ := borgoFunc(src.TypesInfo, inner); name == "Under" {
						handed[inner] = true
						found = append(found, mounting{fset: src.Fset, info: src.TypesInfo, call: call, under: inner, pos: src.Fset.Position(call.Pos())})
					}
				}
				return true
			})
			ast.Inspect(file, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				if name, _ := borgoFunc(src.TypesInfo, call); name == "Under" && !handed[call] {
					fail("%s: borgo.Under is not handed straight to a package's Mount, so what is mounted there cannot be read: write the call as pkg.Mount(borgo.Under(\"/api/name\"), options) [BORGO_E9061]", src.Fset.Position(call.Pos()))
				}
				return true
			})
		}
	}
	if len(found) == 0 {
		return nil
	}
	var paths []string
	seenPath := map[string]bool{}
	for i := range found {
		m := &found[i]
		if len(m.under.Args) == 0 {
			fail("%s: borgo.Under takes a prefix [BORGO_E9060]", m.pos)
		}
		// what the app says of the package after the prefix is read where
		// it is written, as the prefix is
		for _, arg := range m.under.Args[1:] {
			option, isCall := ast.Unparen(arg).(*ast.CallExpr)
			name := ""
			if isCall {
				name, _ = borgoFunc(m.info, option)
			}
			switch name {
			case "ReadyAdvisory":
				m.readyAdvisory = true
			case "Over":
				for i := range option.Args {
					pattern, ok := constArg(m.info, option, i)
					if !ok || option.Ellipsis.IsValid() {
						fail("%s: a pattern given to borgo.Over is computed: which routes a package may share requests with is read where it is written - write each as a constant, borgo.Over(\"GET /api/{section}/stats\") [BORGO_E9060]", m.pos)
					}
					m.over = append(m.over, pattern)
				}
			default:
				fail("%s: what follows the prefix of borgo.Under is not borgo.Over(...) or borgo.ReadyAdvisory() written there: what the app says of a package is read where it is written [BORGO_E9060]", m.pos)
			}
		}
		tv := m.info.Types[m.under.Args[0]]
		if tv.Value == nil || tv.Value.Kind() != constant.String {
			fail("%s: the prefix given to borgo.Under is computed: a package's place is read where it is written, so that its routes are typed and listed - write it as a constant, borgo.Under(\"/api/name\") [BORGO_E9060]", m.pos)
		}
		m.prefix = constant.StringVal(tv.Value)
		m.callee = callee(m.info, m.call)
		if m.callee == nil || m.callee.Pkg() == nil || m.callee.Signature().Recv() != nil {
			fail("%s: borgo.Under is handed to something that is not a package-level function, so what is mounted there cannot be read: write the call as pkg.Mount(borgo.Under(%q), options) [BORGO_E9061]", m.pos, m.prefix)
		}
		if path := m.callee.Pkg().Path(); !seenPath[path] {
			seenPath[path] = true
			paths = append(paths, path)
		}
	}
	// what main imports beside them, to say which packages are imported and
	// never mounted
	mounted := map[string]bool{}
	for path := range seenPath {
		mounted[path] = true
	}
	for _, src := range sources {
		for path := range src.Imports {
			if !seenPath[path] && path != borgoPath && !strings.HasPrefix(path, borgoPath+"/internal/") && strings.Contains(strings.SplitN(path, "/", 2)[0], ".") {
				seenPath[path] = true
				paths = append(paths, path)
			}
		}
	}
	sort.Strings(paths)
	load := &packages.Config{
		Dir: root, Overlay: cfg.Overlay,
		Mode: packages.NeedName | packages.NeedFiles | packages.NeedSyntax |
			packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports | packages.NeedModule,
	}
	loaded, err := packages.Load(load, paths...)
	if err != nil {
		fail("loading the packages the app mounts: %v", err)
	}
	byPath := map[string]*packages.Package{}
	for _, p := range loaded {
		byPath[p.PkgPath] = p
	}
	for _, p := range loaded {
		if mounted[p.PkgPath] {
			continue
		}
		for _, file := range p.Syntax {
			for _, d := range file.Decls {
				if fd, ok := d.(*ast.FuncDecl); ok {
					if name, has := packageDirective(fd); has {
						fmt.Fprintf(os.Stderr, "borgogen: note: %s is imported and its package %s is not mounted: importing a package mounts nothing - call %s.%s(borgo.Under(\"/api/%s\"), ...) in main.go, or drop the import\n", p.PkgPath, name, p.Name, fd.Name.Name, name)
					}
				}
			}
		}
	}
	var out []*mountedPackage
	names := map[string]token.Position{}
	for _, m := range found {
		p := byPath[m.callee.Pkg().Path()]
		if p == nil || len(p.Errors) > 0 {
			reason := "it was not found"
			if p != nil {
				reason = p.Errors[0].Error()
			}
			fail("%s: the package %s, mounted under %s, cannot be read: %s", m.pos, m.callee.Pkg().Path(), m.prefix, reason)
		}
		refusePackagePermit(p)
		refusePackageTenants(p)
		var decl *ast.FuncDecl
		for _, file := range p.Syntax {
			for _, d := range file.Decls {
				if fd, ok := d.(*ast.FuncDecl); ok && fd.Recv == nil && fd.Name.Name == m.callee.Name() {
					decl = fd
				}
			}
		}
		name, has := "", false
		if decl != nil {
			name, has = packageDirective(decl)
		}
		if !has {
			fail("%s: %s.%s is handed borgo.Under(%q) and has no //borgo:package directive: the function a package is mounted by says the package's name in its doc comment - //borgo:package name, on the line above func %s [BORGO_E9062]", m.pos, m.callee.Pkg().Name(), m.callee.Name(), m.prefix, m.callee.Name())
		}
		where := p.Fset.Position(decl.Pos())
		if !packageNameRe.MatchString(name) {
			fail("%s: //borgo:package %q: the name of a package is lower case letters, digits and -, a letter first [BORGO_E9062]", where, name)
		}
		if why := migrate.ReservedName(name); why != "" {
			fail("%s: //borgo:package %s: %s - the package takes another name [BORGO_E9062]", where, name, why)
		}
		for other, at := range names {
			if a, b := migrate.TablePrefix(name), migrate.TablePrefix(other); other != name && (strings.HasPrefix(a, b) || strings.HasPrefix(b, a)) {
				fail("%s: the tables of the package %s begin with %s and those of the package %s, mounted at %s, with %s: one could write the other's - one of the two takes another name [BORGO_E9074]", m.pos, name, a, other, at, b)
			}
		}
		if first, twice := names[name]; twice {
			fail("%s: the package %s is mounted twice, here and at %s: its tables, jobs and commands have one owner - call its Mount once [BORGO_E9065]", m.pos, name, first)
		}
		names[name] = m.pos
		mp := &mountedPackage{pkg: p, decls: funcDecls(p), loader: newHelperLoader(root, p)}
		mp.record = packageRecord{Name: name, Module: p.PkgPath, Prefix: m.prefix, Routes: []string{}, Exports: []string{}, Jobs: []string{}, Crons: []string{}, Commands: []string{}, Over: m.over, ReadyAdvisory: m.readyAdvisory}
		mp.read(where)
		mp.readMigrations()
		out = append(out, mp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].record.Name < out[j].record.Name })
	return out
}

// packageDirective is the name a //borgo:package line of the function's doc
// comment says; has is true for a line that says none, too
func packageDirective(fd *ast.FuncDecl) (name string, has bool) {
	if fd.Doc == nil {
		return "", false
	}
	for _, c := range fd.Doc.List {
		if match := packageDirectiveRe.FindStringSubmatch(c.Text); match != nil {
			return match[2], true
		}
	}
	return "", false
}

// mounterMethod is the name of the method of *borgo.Mounter a call calls, or ""
func mounterMethod(info *types.Info, call *ast.CallExpr) string {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return ""
	}
	fn, ok := info.Uses[sel.Sel].(*types.Func)
	if !ok || fn.Pkg() == nil || fn.Pkg().Path() != borgoPath {
		return ""
	}
	recv := fn.Signature().Recv()
	if recv == nil {
		return ""
	}
	t := recv.Type()
	if ptr, ok := t.(*types.Pointer); ok {
		t = ptr.Elem()
	}
	if named, ok := t.(*types.Named); !ok || named.Obj().Name() != "Mounter" {
		return ""
	}
	return fn.Name()
}

func constArg(info *types.Info, call *ast.CallExpr, i int) (string, bool) {
	if i >= len(call.Args) {
		return "", false
	}
	tv := info.Types[call.Args[i]]
	if tv.Value == nil || tv.Value.Kind() != constant.String {
		return "", false
	}
	return constant.StringVal(tv.Value), true
}

// a method and a path of plain segments, {wildcards} and {$}: what a package
// writes there goes into generated files and onto terminals
var mountedPatternRe = regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/|(?:/(?:[A-Za-z0-9._~-]+|\{[A-Za-z_][A-Za-z0-9_]*(?:\.\.\.)?\}|\{\$\}))+/?)$`)

// the names a package registers under, as the Mounter takes them
var mountedExportRe = regexp.MustCompile(`^[A-Z][A-Za-z0-9_]*$`)
var mountedWordRe = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// read is every call the package makes on a *borgo.Mounter
func (mp *mountedPackage) read(mountAt token.Position) {
	p, rec := mp.pkg, &mp.record
	info := p.TypesInfo
	// what a package registers is printed by the build and held against
	// what runs when the app starts: a name that cannot be read here would
	// stop the boot, so it stops the build
	computed := func(pos token.Pos, what, write string) {
		fail("%s: package %s: %s is computed: what a package registers is read by the build, printed, and held against what runs - write it as a constant, %s [BORGO_E9073]", p.Fset.Position(pos), rec.Name, what, write)
	}
	word := func(pos token.Pos, what, name string, re *regexp.Regexp, shape string) {
		if !re.MatchString(name) {
			fail("%s: package %s: %q is not the name of %s: %s [BORGO_E9073]", p.Fset.Position(pos), rec.Name, name, what, shape)
		}
	}
	const wordShape = "lower case letters, digits and -, a letter first"
	said := false
	for _, file := range p.Syntax {
		if strings.HasSuffix(p.Fset.Position(file.Pos()).Filename, "_test.go") {
			continue
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			pos := p.Fset.Position(call.Pos())
			switch mounterMethod(info, call) {
			case "Package":
				name, ok := constArg(info, call, 0)
				if !ok || name != rec.Name {
					got := "a computed name"
					if ok {
						got = fmt.Sprintf("%q", name)
					}
					fail("%s: m.Package says %s and the //borgo:package directive at %s says %s: the two are one name - write m.Package(%q) [BORGO_E9063]", pos, got, mountAt, rec.Name, rec.Name)
				}
				said = true
			case "Handle":
				pattern, ok := constArg(info, call, 0)
				if !ok {
					fail("%s: package %s: the pattern given to m.Handle is computed: a mounted route is typed and listed by its pattern - write it as a constant, m.Handle(\"GET /path\", handler) [BORGO_E9064]", pos, rec.Name)
				}
				match := mountedPatternRe.FindStringSubmatch(pattern)
				if match == nil || len(call.Args) != 2 {
					fail("%s: package %s: %q is not a pattern of m.Handle: \"METHOD /path\", the path starting at the package's prefix and made of plain segments, {wildcards} and {$} [BORGO_E9064]", pos, rec.Name, pattern)
				}
				full := match[1] + " " + rec.Prefix
				if match[2] != "/" {
					full += match[2]
				}
				target := initialised(p, call.Args[1])
				fn, decl := handlerTarget(info, target)
				if fn == nil && decl == nil {
					warn("%s: m.Handle with a handler expression that is not a function, a method, a closure or a conversion of one; the route is registered but its request and response types stay unknown", pos)
				}
				mp.routes = append(mp.routes, route{pattern: full, handler: fn, decl: decl, authed: isAuthed(info, target), pos: pos})
				rec.Routes = append(rec.Routes, full)
			case "HandleExport":
				name, ok := constArg(info, call, 0)
				if !ok {
					computed(call.Pos(), "the name of an export", "m.HandleExport(\"Name\", ...)")
				}
				word(call.Pos(), "an export", name, mountedExportRe, "an exported Go name - a capital letter, then letters, digits and _")
				rec.Exports = append(rec.Exports, rec.Name+"."+name)
				if sig, decl := exportedFunc(mp, call); sig != nil {
					for i := 1; i < sig.Params().Len(); i++ {
						rulesOf(sig.Params().At(i).Type(), pos)
					}
					mp.exports = append(mp.exports, mountedExport{name: name, sig: sig, decl: decl, pos: pos})
				} else {
					fmt.Fprintf(os.Stderr, "borgogen: note: %s: package %s: the export %s is not handed over as borgo.Export0..3(function), so it is mounted and has no typed stub in .borgo/go.ts\n", pos, rec.Name, name)
				}
			case "Middleware":
				rec.Middleware = true
			case "Migrations":
				mp.migrates = true
				mp.migratesAt = pos
			case "Ready":
				rec.Ready = true
			case "Cron":
				name, ok := constArg(info, call, 1)
				if !ok {
					computed(call.Pos(), "the name of a scheduled job", "m.Cron(schedule, \"name\", run)")
				}
				word(call.Pos(), "a scheduled job", name, mountedWordRe, wordShape)
				rec.Crons = append(rec.Crons, rec.Name+"."+name)
				spec, written := constArg(info, call, 0)
				if !written {
					// not refused: a schedule read from an option is a thing a
					// package does. It is said, so that the lock does not
					// read as if the schedule were held
					spec = computedSchedule
					fmt.Fprintf(os.Stderr, "borgogen: note: %s: package %s: the schedule of the job %s is not a constant, so packages.lock.json says %q and a change of it is no difference\n", pos, rec.Name, name, computedSchedule)
				}
				if rec.CronSpecs == nil {
					rec.CronSpecs = map[string]string{}
				}
				rec.CronSpecs[rec.Name+"."+name] = spec
			case "Command":
				name, ok := constArg(info, call, 0)
				if !ok {
					computed(call.Pos(), "the name of a command", "m.Command(\"name\", run)")
				}
				word(call.Pos(), "a command", name, mountedWordRe, wordShape)
				rec.Commands = append(rec.Commands, name)
			case "Jobs":
				for _, arg := range call.Args[min(1, len(call.Args)):] {
					name, ok := kindName(info, arg)
					if !ok {
						computed(arg.Pos(), "the name of a job kind", "jobs.Kind{Name: \"name\", Run: run} in the call of m.Jobs")
					}
					word(arg.Pos(), "a job kind", name, mountedWordRe, wordShape)
					rec.Jobs = append(rec.Jobs, rec.Name+"."+name)
				}
			}
			return true
		})
	}
	if !said {
		fail("%s: the package %s never says its name to its Mounter: the first line of its Mount is m.Package(%q) [BORGO_E9063]", mountAt, rec.Name, rec.Name)
	}
	sort.Strings(rec.Routes)
	sort.Strings(rec.Exports)
	sort.Strings(rec.Jobs)
	sort.Strings(rec.Crons)
	sort.Strings(rec.Commands)
}

// kindName is the constant Name of a jobs.Kind{...} literal
func kindName(info *types.Info, expr ast.Expr) (string, bool) {
	lit, ok := ast.Unparen(expr).(*ast.CompositeLit)
	if !ok {
		return "", false
	}
	for _, el := range lit.Elts {
		kv, ok := el.(*ast.KeyValueExpr)
		if !ok {
			continue
		}
		if key, ok := kv.Key.(*ast.Ident); ok && key.Name == "Name" {
			tv := info.Types[kv.Value]
			if tv.Value != nil && tv.Value.Kind() == constant.String {
				return constant.StringVal(tv.Value), true
			}
		}
	}
	return "", false
}

var embedRe = regexp.MustCompile(`^//go:embed\s+(.+)$`)

// readMigrations finds the directory the package embeds its .sql files from
// - //go:embed migrations/*.sql, or //go:embed migrations - and reads how
// many there are, the tables they create and what they say. A package that
// hands migrations to its Mounter and embeds them from more than one such
// directory, or from none the build finds, stops the run: its tables and its
// files would be in no lock [BORGO_E9075]. One that embeds .sql files and
// never calls m.Migrations is not asked.
func (mp *mountedPackage) readMigrations() {
	p := mp.pkg
	if len(p.GoFiles) == 0 {
		return
	}
	base := filepath.Dir(p.GoFiles[0])
	dirs := map[string]bool{}
	for _, file := range p.Syntax {
		for _, group := range file.Comments {
			for _, c := range group.List {
				match := embedRe.FindStringSubmatch(c.Text)
				if match == nil {
					continue
				}
				for _, pattern := range strings.Fields(match[1]) {
					pattern = strings.Trim(pattern, "\"`")
					dir := pattern
					if strings.HasSuffix(pattern, ".sql") {
						dir = filepath.ToSlash(filepath.Dir(pattern))
					}
					if strings.ContainsAny(dir, "*?[") || dir == "." {
						continue
					}
					full := filepath.Join(base, filepath.FromSlash(dir))
					if entries, err := os.ReadDir(full); err == nil {
						for _, e := range entries {
							if strings.HasSuffix(e.Name(), ".sql") {
								dirs[full] = true
								break
							}
						}
					}
				}
			}
		}
	}
	if len(dirs) != 1 {
		if mp.migrates {
			found := "none"
			if len(dirs) > 1 {
				found = fmt.Sprintf("%d", len(dirs))
			}
			fail("%s: package %s: m.Migrations is handed files the build cannot read - it looks for the one directory of .sql files the package embeds, and found %s: what a package's migrations create is printed and accepted before they run - embed them from one directory, //go:embed migrations/*.sql, and hand that to m.Migrations [BORGO_E9075]", mp.migratesAt, mp.record.Name, found)
		}
		return
	}
	for dir := range dirs {
		fsys := os.DirFS(dir)
		// the names are read the same by either dialect's reader
		names, err := migrate.Names(fsys, migrate.SQLite)
		if err != nil {
			if mp.migrates {
				fail("%s: package %s: the migrations in %s cannot be read: %v [BORGO_E9075]", mp.migratesAt, mp.record.Name, filepath.ToSlash(dir), err)
			}
			return
		}
		mp.record.Migrations = len(names)
		// read by the grammar of a package's migrations, as Up will read
		// them: a file Up would refuse is refused here, at the build, and
		// not printed in the lock as a package with no tables
		// - and by the package's own prefix, so a name that is not its own
		// stops the build and not the first Up
		tables, err := migrate.TablesOf(mp.record.Name, fsys, migrate.SQLite)
		if err != nil {
			if mp.migrates {
				fail("%s: package %s: the migrations in %s are not ones a package may hand over: %v [BORGO_E9075]", mp.migratesAt, mp.record.Name, filepath.ToSlash(dir), err)
			}
			return
		}
		mp.record.Tables = tables
		digest, err := migrate.Digest(fsys)
		if err != nil {
			if mp.migrates {
				fail("%s: package %s: the migrations in %s cannot be read: %v [BORGO_E9075]", mp.migratesAt, mp.record.Name, filepath.ToSlash(dir), err)
			}
			return
		}
		mp.record.MigrationsHash = digest
	}
}

func encodePackages(mounted []*mountedPackage) string {
	records := make([]packageRecord, 0, len(mounted))
	for _, mp := range mounted {
		records = append(records, mp.record)
	}
	raw, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		fail("api-packages.json: %v", err)
	}
	return string(raw) + "\n"
}

var exportAdapterRe = regexp.MustCompile(`^Export[0-3]$`)

// exportedFunc is the signature of fn in m.HandleExport(name,
// borgo.ExportN(fn)), with fn's declaration when it is a function or a
// method of the package; nil for a handler written any other way
func exportedFunc(mp *mountedPackage, call *ast.CallExpr) (*types.Signature, *ast.FuncDecl) {
	if len(call.Args) != 2 {
		return nil, nil
	}
	adapter, ok := ast.Unparen(call.Args[1]).(*ast.CallExpr)
	if !ok || len(adapter.Args) != 1 {
		return nil, nil
	}
	info := mp.pkg.TypesInfo
	if name, _ := borgoFunc(info, adapter); !exportAdapterRe.MatchString(name) {
		return nil, nil
	}
	sig, ok := info.Types[adapter.Args[0]].Type.(*types.Signature)
	if !ok || sig.Params().Len() < 1 || sig.Results().Len() != 2 {
		return nil, nil
	}
	var decl *ast.FuncDecl
	if fn, _ := handlerTarget(info, adapter.Args[0]); fn != nil {
		decl = mp.decls[fn.Origin()]
	}
	return sig, decl
}

// packageStubs is the stubs of the mounted packages' exports for
// .borgo/go.ts, one object per package under the package's name:
//
//	analytics: {
//	  total: () => callExport<number>("analytics.Total", []),
//	},
//
// taken is the names the app's own exports have there: a package of the same
// name would hide one, and stops the run.
func (g *tsGen) packageStubs(mounted []*mountedPackage, taken map[string]token.Position) []string {
	var out []string
	for _, mp := range mounted {
		if len(mp.exports) == 0 {
			continue
		}
		name := mp.record.Name
		if at, hidden := taken[name]; hidden {
			fail("%s: the app's export %s and the package %s would both be go.%s in .borgo/go.ts: rename the export [BORGO_E9066]", at, name, name, name)
		}
		key := name
		if strings.Contains(key, "-") || tsKeywords[key] {
			key = tsString(key)
		}
		sort.Slice(mp.exports, func(i, j int) bool { return mp.exports[i].name < mp.exports[j].name })
		lines := []string{"  " + key + ": {"}
		for _, e := range mp.exports {
			var names []string
			if e.decl != nil {
				names = paramNames(e.decl)
			}
			var params, args []string
			used := map[string]bool{"callExport": true}
			for i := 1; i < e.sig.Params().Len(); i++ {
				param := e.sig.Params().At(i).Name()
				if i < len(names) && names[i] != "" {
					param = names[i]
				}
				if param == "" || param == "_" {
					param = fmt.Sprintf("arg%d", i)
				}
				if tsKeywords[param] {
					param += "_"
				}
				for used[param] {
					param += "_"
				}
				used[param] = true
				params = append(params, param+": "+g.tsType(e.sig.Params().At(i).Type(), inbound()).String())
				args = append(args, param)
			}
			result := g.tsType(e.sig.Results().At(0).Type(), site{}).String()
			// the key and the string are a package's words: the name was held to
			// mountedExportRe where it was read, and is written as a string
			// of TypeScript, not of Go
			lines = append(lines, fmt.Sprintf("    %s: (%s) => callExport<%s>(%s, [%s]),", lowerFirst(e.name), strings.Join(params, ", "), result, tsString(name+"."+e.name), strings.Join(args, ", ")))
		}
		lines = append(lines, "  },")
		out = append(out, strings.Join(lines, "\n"))
	}
	return out
}
