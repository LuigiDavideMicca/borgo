package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/constant"
	"go/types"
	"sort"
	"strings"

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
//     borgo.JSON, borgo.WriteJSON, w.WriteHeader, http.Redirect, borgo's
//     own handlers - and 200 for an answer Go writes without a status:
//     w.Write, a json.Encoder on the writer, io.Copy, fmt.Fprint, a
//     template executed into it, http.ServeContent and ServeFile,
//     Uploads.Serve, borgo.SSE. A status handed to a helper as a constant
//     is read at the call. A status that is not constant is left out.
//   - session: "required" when the route is wrapped in borgo.Authed, or
//     reads borgo.GetSession and returns when its ok is false; "optional"
//     when it reads one and goes on without; "none" when it never reads
//     one. A session refused by the app's api/middleware.go is not seen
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
	// the TypeScript of api-types.d.ts's entry, as written there
	Response  string   `json:"response"`
	Request   string   `json:"request,omitempty"`
	Multipart bool     `json:"multipart,omitempty"`
	Query     []string `json:"query"`
	Status    []int    `json:"status"`
	Session   string   `json:"session"`
	Auth      []string `json:"auth"`
	// registered with borgo.HandleCrossSite; left out of every other route
	CrossSite bool `json:"crossSite,omitempty"`
}

// routeFile is api-routes.json: a version, so a reader can tell a shape it
// does not know from one it does
type routeFile struct {
	Version int           `json:"version"`
	Routes  []routeRecord `json:"routes"`
}

const routeFileVersion = 1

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
	status       map[int]bool
	readsSession bool
	refuses      bool
	readsAuthz   bool
}

type factWalker struct {
	loader  *helperLoader
	f       *facts
	visited map[string]bool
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
		query: map[string]bool{}, formValues: map[string]bool{}, status: map[int]bool{},
	}, visited: map[string]bool{}}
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

func (fw *factWalker) addStatus(code int) {
	if code >= 100 && code < 400 {
		fw.f.status[code] = true
	}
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

	// first the names given to the request's query and to the ok of a
	// session read, wherever in the body they are declared
	queries := map[types.Object]bool{}
	oks := map[types.Object]bool{}
	ast.Inspect(d.Body, func(n ast.Node) bool {
		var lhs, rhs []ast.Expr
		switch s := n.(type) {
		case *ast.AssignStmt:
			lhs, rhs = s.Lhs, s.Rhs
		case *ast.ValueSpec:
			for _, name := range s.Names {
				lhs = append(lhs, name)
			}
			rhs = s.Values
		default:
			return true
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
		if len(lhs) == 2 && len(rhs) == 1 {
			if call, ok := ast.Unparen(rhs[0]).(*ast.CallExpr); ok {
				if name, _ := borgoFunc(info, call); name == "GetSession" {
					if o := obj(lhs[1]); o != nil {
						oks[o] = true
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
			if isQuery(x.X) {
				if name, ok := constStr(info, x.Index, b); ok {
					fw.f.query[name] = true
				}
			}
			return true
		case *ast.IfStmt:
			// if !ok { ...; return }: the route answers nobody without a session
			if fw.refusesWithout(info, x, oks) {
				fw.f.refuses = true
			}
			return true
		case *ast.CallExpr:
			fw.call(pkg, decls, x, b, isQuery, depth)
		}
		return true
	})
}

// refusesWithout: an if whose condition is !ok - alone, or first of an ||
// - for the ok of a session read, and whose body returns
func (fw *factWalker) refusesWithout(info *types.Info, s *ast.IfStmt, oks map[types.Object]bool) bool {
	cond := ast.Unparen(s.Cond)
	for {
		bin, ok := cond.(*ast.BinaryExpr)
		if !ok || bin.Op.String() != "||" {
			break
		}
		cond = ast.Unparen(bin.X)
	}
	not, ok := cond.(*ast.UnaryExpr)
	if !ok || not.Op.String() != "!" {
		return false
	}
	id, ok := ast.Unparen(not.X).(*ast.Ident)
	if !ok || !oks[info.Uses[id]] {
		return false
	}
	if len(s.Body.List) == 0 {
		return false
	}
	_, returns := s.Body.List[len(s.Body.List)-1].(*ast.ReturnStmt)
	return returns
}

func (fw *factWalker) call(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, call *ast.CallExpr, b bindings, isQuery func(ast.Expr) bool, depth int) {
	info := pkg.TypesInfo
	if name, _ := borgoFunc(info, call); name != "" {
		switch name {
		case "JSON", "WriteJSON":
			if len(call.Args) == 3 {
				if code, ok := constInt(info, call.Args[1], b); ok {
					fw.addStatus(code)
				}
			}
		case "SSE":
			fw.addStatus(200)
		case "Serve", "ServePreview":
			// (*borgo.Uploads).Serve, and not borgo.Serve, the server
			if sig, ok := callee(info, call).Type().(*types.Signature); ok && sig.Recv() != nil {
				fw.addStatus(200)
			}
		case "GetSession":
			fw.f.readsSession = true
		}
		return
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
		case "WriteHeader":
			if isWriter(info, sel.X) && len(call.Args) == 1 {
				if code, ok := constInt(info, call.Args[0], b); ok {
					fw.addStatus(code)
				}
				return
			}
		case "Write":
			if isWriter(info, sel.X) {
				fw.addStatus(200)
				return
			}
		case "Encode":
			if encodedType(info, call) != nil {
				fw.addStatus(200)
				return
			}
		}
	}
	fn := callee(info, call)
	if fn == nil {
		return
	}
	if fn.Pkg() != nil {
		switch path, name := fn.Pkg().Path(), fn.Name(); {
		case path == "net/http" && name == "Redirect" && len(call.Args) == 4:
			if code, ok := constInt(info, call.Args[3], b); ok {
				fw.addStatus(code)
			}
			return
		case path == "net/http" && (name == "ServeContent" || name == "ServeFile" || name == "ServeFileFS"):
			fw.addStatus(200)
			return
		case path == "io" && (name == "Copy" || name == "CopyN" || name == "WriteString") && len(call.Args) > 0 && isWriter(info, call.Args[0]):
			fw.addStatus(200)
			return
		case path == "fmt" && strings.HasPrefix(name, "Fprint") && len(call.Args) > 0 && isWriter(info, call.Args[0]):
			fw.addStatus(200)
			return
		case (path == "html/template" || path == "text/template") && (name == "Execute" || name == "ExecuteTemplate") && len(call.Args) > 0 && isWriter(info, call.Args[0]):
			fw.addStatus(200)
			return
		}
	}
	// a function of the app's: followed as bridgeTypes follows it, with
	// the constants this call hands its parameters
	var hpkg *packages.Package
	var hdecls map[*types.Func]*ast.FuncDecl
	var hdecl *ast.FuncDecl
	nextDepth := depth
	switch {
	case fn.Pkg() == pkg.Types:
		hpkg, hdecls, hdecl = pkg, decls, decls[fn]
	case fn.Pkg() == nil || !fw.loader.sameModule(fn.Pkg().Path()) || !takesHTTP(fn) || depth >= maxCrossPkgDepth:
		return
	default:
		if sig, ok := fn.Type().(*types.Signature); !ok || sig.Recv() != nil {
			return
		}
		hp := fw.loader.load(fn.Pkg().Path(), "")
		if hp == nil {
			return
		}
		hpkg, hdecls, hdecl = hp.pkg, hp.decls, hp.byName[fn.Name()]
		nextDepth = depth + 1
	}
	if hdecl == nil {
		return
	}
	fw.walk(hpkg, hdecls, hdecl, bindArgs(info, hpkg.TypesInfo, call, hdecl, b), nextDepth)
}

// bindArgs is the constants a call hands the callee's parameters, by the
// callee's own parameter objects
func bindArgs(caller, calleeInfo *types.Info, call *ast.CallExpr, d *ast.FuncDecl, b bindings) bindings {
	if d.Type.Params == nil || call.Ellipsis.IsValid() {
		return nil
	}
	var params []*types.Var
	for _, field := range d.Type.Params.List {
		if len(field.Names) == 0 {
			params = append(params, nil)
			continue
		}
		for _, name := range field.Names {
			v, _ := calleeInfo.Defs[name].(*types.Var)
			params = append(params, v)
		}
	}
	if len(params) != len(call.Args) {
		return nil
	}
	out := bindings{}
	for i, arg := range call.Args {
		if params[i] == nil {
			continue
		}
		if c := constOf(caller, arg, b); c != nil {
			out[params[i]] = c
		}
	}
	return out
}

// record is the route's facts as api-routes.json writes them
func (f *facts) record(method string, authed bool) (query []string, status []int, session string, auth []string) {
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
	for s := range f.status {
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

// docOf is a function's doc comment without its //borgo: and //go: lines
func docOf(d *ast.FuncDecl) string {
	if d == nil || d.Doc == nil {
		return ""
	}
	var lines []string
	for _, c := range d.Doc.List {
		text := c.Text
		if strings.HasPrefix(text, "//borgo:") || strings.HasPrefix(text, "//go:") {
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

// borgoHandlerStatus is what borgo's own handlers answer when they do what
// was asked, read from auth.go: a sign-in 200 with its principal, a
// registration 201, a sign-out 204
func borgoHandlerStatus(r route) []int {
	if r.signup != nil {
		return []int{201}
	}
	if r.handler == nil || r.handler.Pkg() == nil || r.handler.Pkg().Path() != borgoPath {
		return nil
	}
	switch r.handler.Name() {
	case "LoginHandler":
		return []int{200}
	case "RegisterHandler":
		return []int{201}
	case "LogoutHandler":
		return []int{204}
	}
	return nil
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
