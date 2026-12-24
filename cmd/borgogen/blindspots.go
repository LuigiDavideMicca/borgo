package main

import (
	"go/ast"
	"go/token"
	"go/types"
	"path/filepath"
	"strings"

	"golang.org/x/tools/go/packages"
)

// Where the analysis stops, and what it says there. A route's types are read
// from the calls its handler reaches, and some calls lead where the walk
// does not go. Until 2.0 most of those were silent: the route came out
// "response: unknown", or with one alternative missing, and nothing said
// why. Each is now either followed or named - a note per route, printed
// where the generator runs and written to api-routes.json for whatever
// reads it after (borgo check lists them).
//
// Followed since 2.0:
//
//   - an encoder kept in a variable, enc := json.NewEncoder(w), where the
//     variable is only ever encoded with (statusflow.go finds them);
//   - a method of another package of the module, matched by its receiver's
//     type and its name;
//   - a helper of another package of the module that takes no
//     http.ResponseWriter and no *http.Request of its own, when the call
//     hands it one inside something else: a struct that holds the writer;
//   - borgo.JSON(w, status, any(v)): the type is v's, not any.
//
// Named, and left as they are:
//
//   - a helper outside the module that is handed the writer or the request;
//   - a helper more than maxCrossPkgDepth package hops from the handler;
//   - a call through an interface or a function value that is handed the
//     writer: which code runs is decided at run time;
//   - a value whose static type is an interface: what is encoded is decided
//     at run time;
//   - a handler that is not a function, a closure or a conversion of one,
//     and one declared outside the module.

// staticBehind is the type a value has before it is handed to an any: a
// conversion to an interface, any(v), is looked through. dynamic is true
// when what is left is still an interface, whose value only the run decides
func staticBehind(info *types.Info, e ast.Expr) (t types.Type, dynamic bool) {
	for {
		e = ast.Unparen(e)
		call, ok := e.(*ast.CallExpr)
		if !ok || len(call.Args) != 1 {
			break
		}
		tv, ok := info.Types[call.Fun]
		if !ok || !tv.IsType() || !types.IsInterface(tv.Type) {
			break
		}
		e = call.Args[0]
	}
	tv := info.Types[e]
	if tv.Type == nil {
		return nil, false
	}
	t = types.Default(tv.Type)
	return t, isDynamic(t)
}

// isDynamic: an interface with no marshaler of its own to say what it writes.
// A named interface is left to tsType, which renders it unknown and lets a
// //borgo:type override say more
func isDynamic(t types.Type) bool {
	if _, named := types.Unalias(t).(*types.Named); named {
		return false
	}
	_, ok := types.Unalias(t).Underlying().(*types.Interface)
	return ok
}

// jsonType is the T of a borgo.JSON[T] call: the instantiation's, or, where
// that is an interface the value was converted to in the call itself -
// borgo.JSON(w, 200, any(v)) - the type of v
func jsonType(info *types.Info, call *ast.CallExpr) (t types.Type, dynamic bool) {
	_, sel := borgoFunc(info, call)
	if sel == nil {
		return nil, false
	}
	inst, ok := info.Instances[sel]
	if !ok || inst.TypeArgs.Len() != 1 {
		return nil, false
	}
	t = inst.TypeArgs.At(0)
	if !isDynamic(t) || len(call.Args) != 3 {
		return t, false
	}
	if behind, dyn := staticBehind(info, call.Args[2]); behind != nil {
		return behind, dyn
	}
	return t, true
}

// isHTTP: an http.ResponseWriter or a *http.Request
func isHTTP(t types.Type) bool {
	if t == nil {
		return false
	}
	switch t.String() {
	case "net/http.ResponseWriter", "*net/http.Request":
		return true
	}
	return false
}

// holdsHTTP: the writer or the request, or a struct - or a pointer to one -
// with either in a field: type reply struct{ w http.ResponseWriter }
func holdsHTTP(t types.Type) bool {
	if isHTTP(t) {
		return true
	}
	if p, ok := types.Unalias(t).Underlying().(*types.Pointer); ok {
		t = p.Elem()
	}
	s, ok := types.Unalias(t).Underlying().(*types.Struct)
	if !ok {
		return false
	}
	for i := 0; i < s.NumFields(); i++ {
		if isHTTP(s.Field(i).Type()) {
			return true
		}
	}
	return false
}

// handsHTTP: the call hands its callee the writer or the request - as an
// argument, inside a struct, or as the receiver it is called on
func handsHTTP(info *types.Info, call *ast.CallExpr) bool {
	if call == nil {
		return false
	}
	for _, arg := range call.Args {
		if tv, ok := info.Types[arg]; ok && holdsHTTP(tv.Type) {
			return true
		}
	}
	if sel, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr); ok {
		if s, ok := info.Selections[sel]; ok && s.Kind() == types.MethodVal && holdsHTTP(s.Recv()) {
			return true
		}
	}
	return false
}

// handsWriter is handsHTTP for the writer alone, as an argument: what a
// helper needs to answer
func handsWriter(info *types.Info, call *ast.CallExpr) bool {
	for _, arg := range call.Args {
		if isWriter(info, arg) {
			return true
		}
	}
	return false
}

// declOf finds a function or a method of this package by what it is called:
// the objects of the load that called it are not this load's
func (hp *helperPkg) declOf(fn *types.Func) *ast.FuncDecl {
	if sig, ok := fn.Type().(*types.Signature); ok && sig.Recv() != nil {
		return hp.method(fn)
	}
	return hp.byName[fn.Name()]
}

// standard: a package of the standard library, by its path having no dot in
// its first element
func standard(path string) bool {
	first, _, _ := strings.Cut(path, "/")
	return !strings.Contains(first, ".")
}

// notes is what one route's walk could not follow, said once each
type notes struct {
	root string
	seen map[string]bool
	list []string
}

func (n *notes) add(fset *token.FileSet, pos token.Pos, text string) {
	n.say(n.where(fset.Position(pos)) + ": " + text)
}

func (n *notes) say(text string) {
	if n.seen == nil {
		n.seen = map[string]bool{}
	}
	if !n.seen[text] {
		n.seen[text] = true
		n.list = append(n.list, text)
	}
}

// where is a position as a note carries it: the file from the app's root,
// with forward slashes, so the same code gives the same note on every machine
func (n *notes) where(pos token.Position) string {
	file := pos.Filename
	if abs, err := filepath.Abs(n.root); err == nil {
		if rel, err := filepath.Rel(abs, file); err == nil {
			file = rel
		}
	}
	return filepath.ToSlash(file) + ":" + itoa(pos.Line)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

// unfollowed names a call the walk does not go into, when it is one that
// could answer: nil for the calls that are simply not the bridge's business
func unfollowed(pkg *packages.Package, loader *helperLoader, body *ast.BlockStmt, call *ast.CallExpr, fn *types.Func) string {
	info := pkg.TypesInfo
	if fn == nil {
		// a function value: a field, a parameter, a package variable. One
		// declared in this body is a closure, and its body is read in place
		if !handsWriter(info, call) {
			return ""
		}
		fun := ast.Unparen(call.Fun)
		if tv, ok := info.Types[fun]; ok && (tv.IsType() || tv.IsBuiltin()) {
			return ""
		}
		switch f := fun.(type) {
		case *ast.FuncLit, *ast.CallExpr:
			// read in place; borgo.Authed(h)(w, r) and its like
			return ""
		case *ast.Ident:
			if obj := info.Uses[f]; obj != nil && body != nil && obj.Pos() >= body.Pos() && obj.Pos() <= body.End() {
				return ""
			}
		}
		return "a function value is handed the response writer here: which function runs is decided at run time, so what it answers is not in this route's types"
	}
	sig, _ := fn.Type().(*types.Signature)
	if sig != nil && sig.Recv() != nil && types.IsInterface(sig.Recv().Type()) {
		if fn.Pkg() == nil || standard(fn.Pkg().Path()) || !handsWriter(info, call) {
			return ""
		}
		return "the method " + fn.Name() + " is called through an interface and handed the response writer: which implementation runs is decided at run time, so what it answers is not in this route's types"
	}
	if fn.Pkg() == nil || fn.Pkg() == pkg.Types || loader.sameModule(fn.Pkg().Path()) {
		return ""
	}
	path := fn.Pkg().Path()
	if standard(path) || path == borgoPath || strings.HasPrefix(path, borgoPath+"/") || !handsWriter(info, call) {
		return ""
	}
	return fn.Pkg().Name() + "." + fn.Name() + " is outside this module and is handed the response writer: its source is not read, so what it answers is not in this route's types"
}
