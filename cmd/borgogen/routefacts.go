package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
	"golang.org/x/tools/go/packages"
)

// What a route reads and answers beyond its bodies: the query parameters
// its handler reads, the statuses it answers with when it does what was
// asked, and whether it needs a session. They are seen on the same walk
// bridgeTypes makes - the handler and the helpers it calls with the writer
// or the request - and written to .borgo/api-routes.json, one record per
// route with its types beside them, for whatever an app builds from its
// routes: an OpenAPI document, a typed client's query string, a page that
// lists them. Nothing here changes api-types.d.ts, so a reader of that file
// written for an earlier borgogen reads it as it did.
//
// Each fact is what the code says in the shapes borgo's own docs write,
// and nothing is guessed past them:
//
//   - query: the constant names read from the request's query -
//     r.URL.Query().Get("before"), .Has, a q := r.URL.Query() read later
//     as q.Get("x") or q["x"], and r.FormValue("x") on a GET, HEAD, DELETE
//     or OPTIONS route, where a form value is the query's. A helper that
//     reads a name it is handed is read with the name each call hands it.
//   - status: every constant status under 400 the route answers with -
//     borgo.JSON, w.WriteHeader, http.Redirect, borgo's
//     own handlers, mounted or called - and 200 for an answer Go writes
//     without a status: w.Write, a json.Encoder on the writer, io.Copy,
//     fmt.Fprint, a template executed into it, http.ServeContent and
//     ServeFile, Uploads.Serve, borgo.SSE. A write after a status was
//     written is that answer's body, and adds none (statusflow.go). A
//     status handed to a helper as a constant is read at the call. A
//     status that is not constant is left out.
//   - session: "required" when the route is wrapped in borgo.Authed, or
//     answers a request without a session with an error or with nothing,
//     where the ok of borgo.GetSession tells it (sessionfacts.go);
//     "optional" when it reads one and answers without; "none" when it
//     never reads one. A session refused by the app's api/middleware.go is not seen
//     here: that file decides by paths the generator does not evaluate.
//   - auth: how a caller is known - "session", borgo's session (the
//     borgo_session cookie, or what the app's middleware set with
//     WithSession), and "authorization" for a route that reads the
//     Authorization header itself.

// routeRecord is one route of api-routes.json
type routeRecord struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	Pattern string `json:"pattern"`
	// the Go function that serves it, as package.Name; "" for a closure
	Handler string `json:"handler"`
	// the handler's doc comment, //borgo: lines left out
	Doc string `json:"doc,omitempty"`
	// where the handler is written: the file from the app's root, with
	// forward slashes, and the line of its func. For a handler the app does
	// not hold - one of borgo's own - where the route is mounted
	File string `json:"file"`
	Line int    `json:"line"`
	// the TypeScript of api-types.d.ts's entry, as written there
	Response  string `json:"response"`
	Request   string `json:"request,omitempty"`
	Multipart bool   `json:"multipart,omitempty"`
	// the check tags of the form it binds, field by field; left out of a route
	// whose form has none (rules.go)
	Rules   check.Rules `json:"rules,omitempty"`
	Query   []string    `json:"query"`
	Status  []int       `json:"status"`
	Session string      `json:"session"`
	Auth    []string    `json:"auth"`
	// registered with borgo.HandleCrossSite; left out of every other route
	CrossSite bool `json:"crossSite,omitempty"`
	// the package that mounted it through a borgo.Mounter; left out of a
	// route of the app's own
	Package string `json:"package,omitempty"`
	// the import path of the Go package whose code registers the route: the
	// app's api package, or the mounted package's own
	Owner string `json:"owner"`
	// what the route refuses with: the TypeScript of each body by its status,
	// as the errors member of its entry in api-types.d.ts; left out of a
	// route no refusal of which the code shows (refusals.go)
	Errors map[string]string `json:"errors,omitempty"`
	// the limit= of its //borgo:route; left out of a route that declares none
	Limit *limitRecord `json:"limit,omitempty"`
	// the action its permit= asks about, by name; left out of a route that
	// declares none
	Permit string `json:"permit,omitempty"`
	// "ts" for a route written in api/*.ts, and the line it was declared with;
	// left out of every route of Go's
	Runtime  string `json:"runtime,omitempty"`
	Declared string `json:"declared,omitempty"`
	// what the analysis could not follow in this route, one sentence each;
	// left out of a route read whole
	Notes []string `json:"notes,omitempty"`
}

// routeFile is api-routes.json: a version, so a reader can tell a shape it
// does not know from one it does
type routeFile struct {
	Version int `json:"version"`
	// what a build of another commit has to have for the two to talk (rules.go)
	Bridge string        `json:"bridge"`
	Routes []routeRecord `json:"routes"`
}

const routeFileVersion = 1

// whereIs is the file and line a route's record points at: the func of its
// handler where the generator read one, the registration where it did not
func whereIs(root string, hpkg *packages.Package, body *ast.FuncDecl, registered token.Position) (string, int) {
	pos := registered
	if body != nil && body.Type != nil && body.Type.Func.IsValid() {
		pos = hpkg.Fset.Position(body.Type.Func)
	}
	file := pos.Filename
	if abs, err := filepath.Abs(root); err == nil {
		if rel, err := filepath.Rel(abs, file); err == nil {
			file = rel
		}
	}
	return filepath.ToSlash(file), pos.Line
}

func (f routeFile) encode() string {
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		fail("api-routes.json: %v", err)
	}
	return string(raw) + "\n"
}

// facts is what one route's walk saw
type facts struct {
	query        map[string]bool
	formValues   map[string]bool
	readsSession bool
	refuses      bool
	readsAuthz   bool
}

type factWalker struct {
	loader  *helperLoader
	f       *facts
	visited map[string]bool
	// whether a function's last result says there is a session
	lookups map[*ast.FuncDecl]bool
}

// bindings are the constants a helper's parameters were handed at the call
// being followed: the name a helper reads the query by, the status it
// answers with
type bindings map[*types.Var]constant.Value

func (b bindings) key() string {
	if len(b) == 0 {
		return ""
	}
	parts := make([]string, 0, len(b))
	for v, c := range b {
		parts = append(parts, fmt.Sprintf("%p=%s", v, c.ExactString()))
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

// routeFactsOf walks a route's handler for its facts
func routeFactsOf(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, decl *ast.FuncDecl, loader *helperLoader) *facts {
	fw := &factWalker{loader: loader, f: &facts{
		query: map[string]bool{}, formValues: map[string]bool{},
	}, visited: map[string]bool{}, lookups: map[*ast.FuncDecl]bool{}}
	fw.walk(pkg, decls, decl, nil, 0)
	return fw.f
}

// constOf is the constant an expression is, at this call: its own value,
// or the one its parameter was handed
func constOf(info *types.Info, e ast.Expr, b bindings) constant.Value {
	if tv, ok := info.Types[e]; ok && tv.Value != nil {
		return tv.Value
	}
	if id, ok := ast.Unparen(e).(*ast.Ident); ok {
		if v, ok := info.Uses[id].(*types.Var); ok {
			if c, ok := b[v]; ok {
				return c
			}
		}
	}
	return nil
}

func constStr(info *types.Info, e ast.Expr, b bindings) (string, bool) {
	c := constOf(info, e, b)
	if c == nil || c.Kind() != constant.String {
		return "", false
	}
	return constant.StringVal(c), true
}

func constInt(info *types.Info, e ast.Expr, b bindings) (int, bool) {
	c := constOf(info, e, b)
	if c == nil || c.Kind() != constant.Int {
		return 0, false
	}
	v, ok := constant.Int64Val(c)
	return int(v), ok
}

func typeIs(info *types.Info, e ast.Expr, want string) bool {
	tv, ok := info.Types[e]
	return ok && tv.Type != nil && tv.Type.String() == want
}

// isRequestQuery: X.URL.Query() for an X that is the *http.Request
func isRequestQuery(info *types.Info, e ast.Expr) bool {
	call, ok := ast.Unparen(e).(*ast.CallExpr)
	if !ok || len(call.Args) != 0 {
		return false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != "Query" {
		return false
	}
	u, ok := sel.X.(*ast.SelectorExpr)
	return ok && u.Sel.Name == "URL" && typeIs(info, u.X, "*net/http.Request")
}

// isWriter: an expression of type http.ResponseWriter
func isWriter(info *types.Info, e ast.Expr) bool {
	return typeIs(info, e, "net/http.ResponseWriter")
}

func (fw *factWalker) walk(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, d *ast.FuncDecl, b bindings, depth int) {
	if d == nil || d.Body == nil {
		return
	}
	visit := fmt.Sprintf("%p|%s", d, b.key())
	if fw.visited[visit] {
		return
	}
	fw.visited[visit] = true
	info := pkg.TypesInfo

	if !fw.f.refuses {
		fw.f.refuses = fw.scope(pkg, decls, d.Body, depth).refuses()
	}

	// first the names given to the request's query, wherever in the body
	// they are declared, and the keys written to it, which are not read
	queries := map[types.Object]bool{}
	set := map[ast.Expr]bool{}
	ast.Inspect(d.Body, func(n ast.Node) bool {
		lhs, rhs := assigned(n)
		for _, l := range lhs {
			set[l] = true
		}
		obj := func(e ast.Expr) types.Object {
			id, ok := e.(*ast.Ident)
			if !ok {
				return nil
			}
			if o := info.Defs[id]; o != nil {
				return o
			}
			return info.Uses[id]
		}
		if len(lhs) == len(rhs) {
			for i := range rhs {
				if isRequestQuery(info, rhs[i]) {
					if o := obj(lhs[i]); o != nil {
						queries[o] = true
					}
				}
			}
		}
		return true
	})
	isQuery := func(e ast.Expr) bool {
		if isRequestQuery(info, e) {
			return true
		}
		if id, ok := ast.Unparen(e).(*ast.Ident); ok {
			return queries[info.Uses[id]]
		}
		return false
	}

	ast.Inspect(d.Body, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.IndexExpr:
			if isQuery(x.X) && !set[x] {
				if name, ok := constStr(info, x.Index, b); ok {
					fw.f.query[name] = true
				}
			}
			return true
		case *ast.CallExpr:
			fw.call(pkg, decls, x, b, isQuery, depth)
		}
		return true
	})
}

func (fw *factWalker) call(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, call *ast.CallExpr, b bindings, isQuery func(ast.Expr) bool, depth int) {
	info := pkg.TypesInfo
	if name, _ := borgoFunc(info, call); name != "" {
		switch name {
		case "GetSession", "Can", "Decide":
			fw.f.readsSession = true
		case "Paging":
			// borgo.Paging(r, usual, most) reads the two itself
			fw.f.query["limit"], fw.f.query["cursor"] = true, true
		}
		return
	}
	if authedCall(info, call) != nil {
		// borgo.Authed(h)(w, r), in a handler of the app's own
		fw.f.refuses = true
	}
	sel, isSel := call.Fun.(*ast.SelectorExpr)
	if isSel {
		switch sel.Sel.Name {
		case "Get", "Has":
			if isQuery(sel.X) && len(call.Args) == 1 {
				if name, ok := constStr(info, call.Args[0], b); ok {
					fw.f.query[name] = true
				}
				return
			}
			// r.Header.Get("Authorization")
			if sel.Sel.Name == "Get" && len(call.Args) == 1 && typeIs(info, sel.X, "net/http.Header") {
				if h, ok := constStr(info, call.Args[0], b); ok && strings.EqualFold(h, "Authorization") {
					fw.f.readsAuthz = true
				}
				return
			}
		case "FormValue":
			if typeIs(info, sel.X, "*net/http.Request") && len(call.Args) == 1 {
				if name, ok := constStr(info, call.Args[0], b); ok {
					fw.f.formValues[name] = true
				}
				return
			}
		}
	}
	fn := calledFunc(info, call)
	if fn == nil {
		return
	}
	if own := borgoAnswer(fn); own != nil {
		for _, q := range own.query {
			fw.f.query[q] = true
		}
		return
	}
	next, ok := followed(fw.loader, pkg, decls, fn, depth, call)
	if !ok {
		return
	}
	// a name is only read off a request the callee holds
	var handed bindings
	if takesHTTP(fn) {
		handed = bindArgs(info, next.pkg.TypesInfo, call, next.decl.Type, next.decl.Body, b, constant.String)
	}
	fw.walk(next.pkg, next.decls, next.decl, handed, next.depth)
}

// authedCall is h of borgo.Authed(h)(w, r), nil for any other call
func authedCall(info *types.Info, call *ast.CallExpr) ast.Expr {
	inner, ok := ast.Unparen(call.Fun).(*ast.CallExpr)
	if !ok || len(inner.Args) != 1 {
		return nil
	}
	if name, _ := borgoFunc(info, inner); name != "Authed" {
		return nil
	}
	return inner.Args[0]
}

// calledFunc is callee with explicit type arguments looked through, and a
// method of an instantiated type as its generic one: answer[Created](w, ...)
// calls answer
func calledFunc(info *types.Info, call *ast.CallExpr) *types.Func {
	fun := ast.Unparen(call.Fun)
	if h := authedCall(info, call); h != nil {
		fun = ast.Unparen(h)
	}
	switch idx := fun.(type) {
	case *ast.IndexExpr:
		fun = idx.X
	case *ast.IndexListExpr:
		fun = idx.X
	}
	fn := callee(info, &ast.CallExpr{Fun: fun})
	if fn == nil {
		return nil
	}
	return fn.Origin()
}

// followedFunc is a function of the app's the walks go into
type followedFunc struct {
	pkg   *packages.Package
	decls map[*types.Func]*ast.FuncDecl
	decl  *ast.FuncDecl
	depth int
}

// followed finds the body of a function of the app's, as far as bridgeTypes
// follows it: the same package freely, another of the module when it is a
// package-level function taking the writer or the request
func followed(loader *helperLoader, pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, fn *types.Func, depth int, call *ast.CallExpr) (followedFunc, bool) {
	out := followedFunc{pkg: pkg, decls: decls, depth: depth}
	switch {
	case fn.Pkg() == pkg.Types:
		out.decl = decls[fn]
	case fn.Pkg() == nil || !loader.sameModule(fn.Pkg().Path()) || depth >= maxCrossPkgDepth:
		return out, false
	case !takesHTTP(fn) && !handsHTTP(pkg.TypesInfo, call):
		return out, false
	default:
		hp := loader.load(fn.Pkg().Path(), "")
		if hp == nil {
			return out, false
		}
		out = followedFunc{pkg: hp.pkg, decls: hp.decls, decl: hp.declOf(fn), depth: depth + 1}
	}
	return out, out.decl != nil && out.decl.Body != nil
}

// bindArgs is the constants of one kind a call hands the callee's
// parameters, by the callee's own parameter objects. A parameter the callee
// writes to is not the constant it was handed, and is left out
func bindArgs(caller, calleeInfo *types.Info, call *ast.CallExpr, typ *ast.FuncType, body *ast.BlockStmt, b bindings, kind constant.Kind) bindings {
	if typ.Params == nil {
		return nil
	}
	var out bindings
	i := 0
	for _, field := range typ.Params.List {
		if _, variadic := field.Type.(*ast.Ellipsis); variadic {
			break
		}
		for n := range max(len(field.Names), 1) {
			// f(g()), with g's results for arguments, has fewer
			if i >= len(call.Args) {
				return nil
			}
			arg := call.Args[i]
			i++
			if n >= len(field.Names) {
				continue
			}
			v, _ := calleeInfo.Defs[field.Names[n]].(*types.Var)
			c := constOf(caller, arg, b)
			if v == nil || c == nil || c.Kind() != kind || writtenTo(calleeInfo, body, v) {
				continue
			}
			if out == nil {
				out = bindings{}
			}
			out[v] = c
		}
	}
	return out
}

// writtenTo: the body assigns to v, or takes its address
func writtenTo(info *types.Info, body *ast.BlockStmt, v *types.Var) bool {
	found := false
	is := func(e ast.Expr) {
		if id, ok := ast.Unparen(e).(*ast.Ident); ok && info.Uses[id] == v {
			found = true
		}
	}
	ast.Inspect(body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.AssignStmt:
			for _, l := range n.Lhs {
				is(l)
			}
		case *ast.IncDecStmt:
			is(n.X)
		case *ast.RangeStmt:
			if n.Key != nil {
				is(n.Key)
			}
			if n.Value != nil {
				is(n.Value)
			}
		case *ast.UnaryExpr:
			if n.Op == token.AND {
				is(n.X)
			}
		}
		return !found
	})
	return found
}

// record is the route's facts as api-routes.json writes them
func (f *facts) record(method string, authed bool, statuses map[int]bool) (query []string, status []int, session string, auth []string) {
	query = []string{}
	for q := range f.query {
		query = append(query, q)
	}
	switch method {
	case "GET", "HEAD", "DELETE", "OPTIONS":
		for q := range f.formValues {
			if !f.query[q] {
				query = append(query, q)
			}
		}
	}
	sort.Strings(query)
	status = []int{}
	for s := range statuses {
		status = append(status, s)
	}
	sort.Ints(status)
	session = "none"
	switch {
	case authed || f.refuses:
		session = "required"
	case f.readsSession:
		session = "optional"
	}
	auth = []string{}
	if session != "none" {
		auth = append(auth, "session")
	}
	if f.readsAuthz {
		auth = append(auth, "authorization")
	}
	return query, status, session, auth
}

// toolLineRe is a comment for a tool and not for a reader, as go/ast tells
// them apart: //borgo:route, //go:noinline, //nolint:revive
var toolLineRe = regexp.MustCompile(`^//[a-z0-9]+:[a-z0-9]`)

// docOf is a function's doc comment without its directives
func docOf(d *ast.FuncDecl) string {
	if d == nil || d.Doc == nil {
		return ""
	}
	var lines []string
	for _, c := range d.Doc.List {
		text := c.Text
		if toolLineRe.MatchString(text) {
			continue
		}
		if strings.HasPrefix(text, "/*") {
			lines = append(lines, strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(text, "/*"), "*/")))
			continue
		}
		text = strings.TrimPrefix(text, "//")
		text = strings.TrimPrefix(text, " ")
		lines = append(lines, text)
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// isAuthed: the handler expression is wrapped in borgo.Authed, through
// parentheses and conversions as handlerTarget looks
func isAuthed(info *types.Info, expr ast.Expr) bool {
	switch e := expr.(type) {
	case *ast.ParenExpr:
		return isAuthed(info, e.X)
	case *ast.CallExpr:
		if name, _ := borgoFunc(info, e); name == "Authed" {
			return true
		}
		if len(e.Args) == 1 && info.Types[e.Fun].IsType() {
			return isAuthed(info, e.Args[0])
		}
	}
	return false
}
