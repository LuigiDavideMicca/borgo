package borgo

import (
	"go/ast"
	"go/token"
	"go/types"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

// Everything borgo's Go half keeps between two requests has a line in
// testdata/tenant-stores.txt that says how one tenant's is kept from
// another's, or why it is everybody's (docs/design/tenancy.md, I3). What can
// keep is decided by type, over every module of the repository, and not by
// how it is written:
//
//   - a package-level variable, unless it is a table: of a type that nothing
//     can be put into, or one that no code writes to, takes the address of or
//     hands to somebody else;
//   - the field of a struct that has a lock, an atomic or a channel, when it
//     is of a type that holds what is given to it: a map, a slice, a string, an
//     interface, a sync.Map, a pool, a list, an atomic pointer, a
//     database.
//
// Locks, flags and numbers are neither.
//
// A new one with no line fails here, and so does a line about nothing. A
// struct with no lock that an app keeps for itself is what this cannot see.
func TestTenantStoresAreDecided(t *testing.T) {
	found := map[string]string{}
	for _, module := range []string{".", "saml", "ldap", "imagecodec"} {
		pkgs, err := packages.Load(&packages.Config{
			Mode: packages.NeedName | packages.NeedFiles | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports,
			Dir:  module,
		}, "./...")
		if err != nil {
			t.Fatal(err)
		}
		for _, pkg := range pkgs {
			if len(pkg.Errors) > 0 {
				t.Fatalf("%s: %v", pkg.PkgPath, pkg.Errors)
			}
			// the folder: the path without the repository and the major, which
			// a module of its own has at the end of its name
			dir := strings.TrimPrefix(strings.Replace(strings.TrimPrefix(pkg.PkgPath, borgoRepo), borgoMajor, "", 1), "/")
			// commands and what tests are written with serve nobody
			if pkg.Name == "main" || dir == "borgotest" || strings.HasPrefix(dir, "examples/") || strings.HasPrefix(dir, "e2e/") || strings.Contains(dir, "testdata") {
				continue
			}
			for name, what := range storesOf(pkg) {
				if dir != "" {
					name = dir + ":" + name
				}
				found[name] = what
			}
		}
	}
	if len(found) < 100 {
		t.Fatalf("only %d stores seen: is the source where it was?", len(found))
	}
	decidedStores(t, found, filepath.Join("testdata", "tenant-stores.txt"))
}

func decidedStores(t *testing.T, found map[string]string, list string) {
	raw, err := os.ReadFile(list)
	if err != nil {
		t.Fatal(err)
	}
	decided := map[string]bool{}
	elsewhere := map[string]bool{}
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
		// a file of one system alone is read on that system
		if _, system, on := strings.Cut(why, ", on "); on && system != runtime.GOOS {
			elsewhere[name] = true
		}
	}
	var missing []string
	for name, what := range found {
		if !decided[name] {
			missing = append(missing, name+"\t"+what)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("%d kept between requests, and testdata/tenant-stores.txt does not say how one tenant's is kept from another's:\n%s", len(missing), strings.Join(missing, "\n"))
	}
	for name := range decided {
		if _, ok := found[name]; !ok && !elsewhere[name] {
			t.Errorf("testdata/tenant-stores.txt speaks of %s, which is not there", name)
		}
	}
}

// Every way there is to write one is seen, and what is no store is not.
func TestAStoreIsSeenHoweverItIsWritten(t *testing.T) {
	dir, err := filepath.Abs("tenantpg")
	if err != nil {
		t.Fatal(err)
	}
	pkgs, err := packages.Load(&packages.Config{
		Mode: packages.NeedName | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports,
		Overlay: map[string][]byte{filepath.Join(dir, "zz_stores.go"): []byte(`package tenantpg

import ("errors"; "regexp"; "sync")

type byName map[string]string
type noLock struct{ last string; m map[string]int }

func made() map[string]int { return nil }

var (
	aMap         = map[string]string{}
	aNamedMap    byName
	returned     = made()
	aSlice       []string
	aChan        = make(chan string, 9)
	aString      string
	aStruct      noLock
	anAny        any
	oneEntry     = map[string]int{"a": 1}
	closure      = func() func() { m := map[string]int{}; return func() { m["a"]++ } }()
	aSyncMap     sync.Map
	anonymous    struct { mu sync.Mutex; last []byte }
	handedOver   = []string{"a"}

	aTable       = map[string]int{"a": 1}
	aList        = []string{"a"}
	anErr        = errors.New("x")
	anExpression = regexp.MustCompile("x")
	aFlag        bool
	aCount       int
)

type inner struct { byID map[string]int }
type locked struct {
	mu   sync.Mutex
	in   inner
	n    int
	last string
	all  byName
}

func use() (int, []string) {
	aMap["a"], aNamedMap["a"], aString, anAny = "", "", "x", 1
	aSlice = append(aSlice, "a")
	oneEntry["b"]++
	aStruct.last, aFlag, aCount = "a", true, 2
	keep := noLock{}
	_ = keep
	p := &handedOver
	_ = p
	for range aList {}
	return aTable["a"], nil
}
`)},
	}, "./tenantpg")
	if err != nil || len(pkgs) != 1 || len(pkgs[0].Errors) > 0 {
		t.Fatal(err, pkgs[0].Errors)
	}
	found := storesOf(pkgs[0])
	for _, name := range strings.Fields("aMap aNamedMap returned aSlice aChan aString aStruct anAny oneEntry closure aSyncMap anonymous.last handedOver locked.last locked.all inner.byID") {
		if _, ok := found[name]; !ok {
			t.Errorf("%s is not seen", name)
		}
	}
	for _, name := range strings.Fields("aTable aList anErr anExpression aFlag aCount anonymous.mu locked.mu locked.n") {
		if what, ok := found[name]; ok {
			t.Errorf("%s is seen as a store: %s", name, what)
		}
	}
}

func storesOf(pkg *packages.Package) map[string]string {
	found := map[string]string{}
	written := writtenVars(pkg)
	scope := pkg.Types.Scope()
	short := func(p *types.Package) string { return path.Base(p.Path()) }
	for _, name := range scope.Names() {
		switch o := scope.Lookup(name).(type) {
		case *types.Var:
			if onlyCounts(o.Type()) || !written[o] && isTable(o.Type()) {
				continue
			}
			// a struct with no name has its fields here, one by one
			if st, ok := types.Unalias(o.Type()).(*types.Struct); ok {
				for f := range st.Fields() {
					if !onlyCounts(f.Type()) {
						found[name+"."+f.Name()] = types.TypeString(f.Type(), short)
					}
				}
				continue
			}
			found[name] = types.TypeString(o.Type(), short)
		case *types.TypeName:
			st, ok := o.Type().Underlying().(*types.Struct)
			if !ok || o.IsAlias() || !isShared(st) {
				continue
			}
			// what it holds of a struct with no lock of its own is under its lock.
			// A lone string in there is a setting or a statement, and is not asked about
			seen := map[types.Type]bool{}
			var fields func(name string, st *types.Struct, inside bool)
			fields = func(name string, st *types.Struct, inside bool) {
				for f := range st.Fields() {
					if _, basic := f.Type().Underlying().(*types.Basic); inside && basic {
						continue
					}
					if grows(f.Type()) {
						found[name+"."+f.Name()] = types.TypeString(f.Type(), short)
						continue
					}
					in := types.Unalias(f.Type())
					if p, ok := in.(*types.Pointer); ok {
						in = types.Unalias(p.Elem())
					}
					n, isNamed := in.(*types.Named)
					if isNamed && n.Obj().Pkg() != pkg.Types || seen[in] {
						continue
					}
					if inner, ok := in.Underlying().(*types.Struct); ok && !isShared(inner) {
						seen[in] = true
						on := name + "." + f.Name()
						if isNamed {
							on = n.Obj().Name()
						}
						fields(on, inner, true)
					}
				}
			}
			fields(name, st, false)
		}
	}
	return found
}

// typeName is a type's package and name, "" for one that has none
func typeName(t types.Type) string {
	if p, ok := types.Unalias(t).(*types.Pointer); ok {
		t = p.Elem()
	}
	n, ok := types.Unalias(t).(*types.Named)
	if !ok || n.Obj().Pkg() == nil {
		return ""
	}
	return n.Obj().Pkg().Path() + "." + n.Obj().Name()
}

// onlyCounts: a lock, a flag or a number says how many or whether, and holds
// nothing of anybody's
func onlyCounts(t types.Type) bool {
	switch u := t.Underlying().(type) {
	case *types.Basic:
		return u.Info()&types.IsString == 0
	case *types.Array:
		return onlyCounts(u.Elem())
	}
	switch n := typeName(t); n {
	case "sync.Mutex", "sync.RWMutex", "sync.Once", "sync.WaitGroup", "sync.Cond":
		return true
	case "sync/atomic.Pointer", "sync/atomic.Value":
		return false
	default:
		return strings.HasPrefix(n, "sync/atomic.")
	}
}

// isTable: nothing can be put into it but by a write, which writtenVars sees
func isTable(t types.Type) bool {
	switch typeName(t) {
	case "regexp.Regexp", "strings.Replacer", "encoding/base64.Encoding", "encoding/base32.Encoding", "time.Location", "reflect.rtype":
		return true
	}
	if types.Identical(t, types.Universe.Lookup("error").Type()) || types.TypeString(t, nil) == "reflect.Type" {
		return true
	}
	switch u := t.Underlying().(type) {
	case *types.Basic:
		return true
	case *types.Map:
		return isTable(u.Elem())
	case *types.Slice:
		return isTable(u.Elem())
	case *types.Array:
		return isTable(u.Elem())
	case *types.Struct:
		for f := range u.Fields() {
			if !isTable(f.Type()) {
				return false
			}
		}
		return !isShared(u)
	}
	return false
}

// isShared: it is made to be reached by more than one goroutine
func isShared(st *types.Struct) bool {
	for f := range st.Fields() {
		if _, ok := f.Type().Underlying().(*types.Chan); ok {
			return true
		}
		if n := typeName(f.Type()); strings.HasPrefix(n, "sync.") || strings.HasPrefix(n, "sync/atomic.") {
			return true
		}
	}
	return false
}

func grows(t types.Type) bool {
	if b, ok := t.Underlying().(*types.Basic); ok {
		return b.Info()&types.IsString != 0
	}
	switch n := typeName(t); {
	case n == "sync.Map" || n == "sync.Pool" || n == "sync/atomic.Pointer" || n == "sync/atomic.Value" || n == "container/list.List" || n == "database/sql.DB":
		return true
	case strings.HasPrefix(n, "sync"), n == "context.Context":
		return false
	}
	switch t.Underlying().(type) {
	case *types.Map, *types.Slice, *types.Interface:
		return true
	}
	return false
}

// writtenVars are the package's variables that some code may change: assigned
// to, in whole or in part, their address taken, deleted from, or handed as
// they are to somebody who keeps them.
func writtenVars(pkg *packages.Package) map[types.Object]bool {
	written := map[types.Object]bool{}
	root := func(e ast.Expr) types.Object {
		for {
			switch x := e.(type) {
			case *ast.ParenExpr:
				e = x.X
			case *ast.IndexExpr:
				e = x.X
			case *ast.SelectorExpr:
				e = x.X
			case *ast.StarExpr:
				e = x.X
			case *ast.SliceExpr:
				e = x.X
			case *ast.Ident:
				o := pkg.TypesInfo.Uses[x]
				if o != nil && o.Parent() == pkg.Types.Scope() {
					return o
				}
				return nil
			default:
				return nil
			}
		}
	}
	mark := func(e ast.Expr) {
		if o := root(e); o != nil {
			written[o] = true
		}
	}
	container := func(e ast.Expr) bool {
		switch pkg.TypesInfo.TypeOf(e).Underlying().(type) {
		case *types.Map, *types.Slice:
			return true
		}
		return false
	}
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.AssignStmt:
				for _, e := range x.Lhs {
					mark(e)
				}
				for _, e := range x.Rhs {
					if x.Tok == token.ASSIGN && container(e) {
						mark(e)
					}
				}
			case *ast.ValueSpec:
				// what a function made, the function may have kept
				for i, e := range x.Values {
					if _, literal := e.(*ast.CompositeLit); !literal && len(x.Names) == len(x.Values) && container(e) {
						if o := pkg.TypesInfo.Defs[x.Names[i]]; o != nil && o.Parent() == pkg.Types.Scope() {
							written[o] = true
						}
					}
				}
			case *ast.IncDecStmt:
				mark(x.X)
			case *ast.UnaryExpr:
				if x.Op == token.AND {
					mark(x.X)
				}
			case *ast.CallExpr:
				if id, ok := x.Fun.(*ast.Ident); ok && (id.Name == "delete" || id.Name == "clear" || id.Name == "copy") {
					mark(x.Args[0])
				}
			}
			return true
		})
	}
	return written
}
