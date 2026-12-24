package main

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"maps"
	"strings"

	"golang.org/x/tools/go/packages"
)

// The statuses a route answers with, read in the order its statements run.
// The first status written is the one the client gets: a w.Write after a
// w.WriteHeader(403) is the body of a 403, and the same w.Write on a path
// where nothing was written is a 200. So the handler is followed statement
// by statement, with what every path so far has written, into the helpers
// it calls and with the constants each call hands them.
//
// The same walk says which bodies are a refusal's: a call that writes one
// only where the status is a constant of 300 or more is left out of the
// route's response type, as it is when the constant is in the call itself.

// written is what the response holds at a point of the handler: whether
// every path to it has written a status, and whether on every one of them
// that status is an error's. dead is a point nothing reaches.
type written struct {
	dead, sent, failed bool
	// the status every path wrote, 0 where they differ or the code does not
	// say: a body written after w.WriteHeader(404) is the body of a 404
	code int
}

func (a written) or(b written) written {
	switch {
	case a.dead:
		return b
	case b.dead:
		return a
	}
	out := written{sent: a.sent && b.sent, failed: a.failed && b.failed}
	if out.sent && a.code == b.code {
		out.code = a.code
	}
	return out
}

type statusWalker struct {
	loader *helperLoader
	status map[int]bool
	// the calls that write a body, by what they were reached with
	success, refusal map[*ast.CallExpr]bool
	// the calls on a branch the constants rule out, and those run
	skipped, run map[*ast.CallExpr]bool
	// what a function leaves written, by the function, its constants and
	// what was written before it
	seen map[string]written
	// the functions being walked, and whether they were called again inside
	open map[string]bool
	// the calls being read are deferred ones: what they write of an error is
	// a refusal, whatever the function had written by its end
	deferring bool
	// what the route refuses with, by status (refusals.go)
	refusals map[int]*refusal
	// borgo.BindError answers on some path, and the forms BindValid asks
	bindErrors bool
	validated  []types.Type
	// a body is bound on some path, and borgo.Paging read on some
	bound, paged bool
	// the value a json.Encoder kept in a variable encodes, by the call
	encoded map[*ast.CallExpr]types.Type
}

func newStatusWalker(loader *helperLoader) *statusWalker {
	return &statusWalker{
		loader: loader, status: map[int]bool{}, seen: map[string]written{}, open: map[string]bool{},
		success: map[*ast.CallExpr]bool{}, refusal: map[*ast.CallExpr]bool{},
		skipped: map[*ast.CallExpr]bool{}, run: map[*ast.CallExpr]bool{},
		refusals: map[int]*refusal{}, encoded: map[*ast.CallExpr]types.Type{},
	}
}

// statusesOf walks a route's handler for its statuses
func statusesOf(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, decl *ast.FuncDecl, loader *helperLoader) *statusWalker {
	sw := newStatusWalker(loader)
	if decl != nil && decl.Body != nil {
		sw.function(pkg, decls, decl.Type, decl.Body, nil, 0, written{}, nil)
	}
	return sw
}

// refusalOnly: every way the walk reached the call writes it under an error
func (sw *statusWalker) refusalOnly(call *ast.CallExpr) bool {
	return sw.refusal[call] && !sw.success[call]
}

// neverRun: the walk met the call only where nothing reaches it
func (sw *statusWalker) neverRun(call *ast.CallExpr) bool {
	return sw.skipped[call] && !sw.run[call]
}

// succeeds: some way through the route writes a success
func (sw *statusWalker) succeeds() bool {
	for code := range sw.status {
		if code < 300 {
			return true
		}
	}
	return false
}

// fnWalk is the walk of one function body
type fnWalk struct {
	*statusWalker
	pkg   *packages.Package
	decls map[*types.Func]*ast.FuncDecl
	b     bindings
	depth int
	// what the returns met so far left written
	returned written
	// the statements a break leaves, innermost last
	breaks []*breakTarget
	label  string
	// functions kept in a variable that is only ever called, read at the
	// calls and not where they are written
	local map[types.Object]*ast.FuncLit
	// json encoders on the writer, by the variable that holds them
	encoders map[types.Object]bool
	// the deferred calls met so far, run from the function's end
	deferred []ast.Expr
}

type breakTarget struct {
	label string
	at    written
}

func (sw *statusWalker) function(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, typ *ast.FuncType, body *ast.BlockStmt, b bindings, depth int, st written, outer *fnWalk) written {
	key := fmt.Sprintf("%p|%s|%t%t%d", body, b.key(), st.sent, st.failed, st.code)
	if out, ok := sw.seen[key]; ok {
		if _, walking := sw.open[key]; walking {
			sw.open[key] = true
		}
		return out
	}
	// a call of the function inside itself comes back as its other paths
	// leave it: none at first, then what a walk with that one found, until
	// it says nothing new
	before := maps.Clone(sw.seen)
	out := written{dead: true}
	for range 4 {
		sw.seen[key], sw.open[key] = out, false
		f := sw.enterBody(pkg, decls, body, outer, depth)
		f.b = b
		end := f.block(body.List, st).or(f.returned)
		for i := len(f.deferred) - 1; i >= 0; i-- {
			was := sw.deferring
			sw.deferring = true
			end = end.or(f.expr(f.deferred[i], end))
			sw.deferring = was
		}
		again := sw.open[key] && end != out
		delete(sw.open, key)
		out = end
		if !again {
			break
		}
		// what was read of others on the way rested on the last answer
		sw.seen = maps.Clone(before)
	}
	sw.seen[key] = out
	return out
}

// enterBody is a walk about to begin on a function's body
func (sw *statusWalker) enterBody(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, body *ast.BlockStmt, outer *fnWalk, depth int) *fnWalk {
	f := &fnWalk{
		statusWalker: sw, pkg: pkg, decls: decls, depth: depth,
		returned: written{dead: true},
		local:    map[types.Object]*ast.FuncLit{}, encoders: map[types.Object]bool{},
	}
	if outer != nil {
		// a closure calls the functions and the encoders around it
		maps.Copy(f.local, outer.local)
		maps.Copy(f.encoders, outer.encoders)
	}
	f.names(body)
	return f
}

// names finds the functions and the encoders the body keeps in variables
func (f *fnWalk) names(body *ast.BlockStmt) {
	info := f.pkg.TypesInfo
	defs := map[types.Object]int{}
	calls := map[*ast.Ident]bool{}
	ast.Inspect(body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			if id, ok := ast.Unparen(n.Fun).(*ast.Ident); ok {
				calls[id] = true
			}
		case *ast.AssignStmt, *ast.ValueSpec:
			lhs, rhs := assigned(n)
			for i, l := range lhs {
				id, ok := l.(*ast.Ident)
				if !ok {
					continue
				}
				obj := info.ObjectOf(id)
				if obj == nil {
					continue
				}
				defs[obj]++
				if i >= len(rhs) || len(lhs) != len(rhs) {
					continue
				}
				if lit, ok := ast.Unparen(rhs[i]).(*ast.FuncLit); ok {
					f.local[obj] = lit
				}
				if isEncoderOnWriter(info, rhs[i]) {
					f.encoders[obj] = true
				}
			}
		}
		return true
	})
	if len(f.local) == 0 {
		return
	}
	ast.Inspect(body, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok {
			if obj := info.Uses[id]; obj != nil && f.local[obj] != nil && !calls[id] {
				// handed on, or assigned to again: read where it is written
				delete(f.local, obj)
			}
		}
		return true
	})
}

// assigned is the two sides of an assignment or of a var declaration
func assigned(n ast.Node) (lhs, rhs []ast.Expr) {
	switch s := n.(type) {
	case *ast.AssignStmt:
		return s.Lhs, s.Rhs
	case *ast.ValueSpec:
		for _, name := range s.Names {
			lhs = append(lhs, name)
		}
		return lhs, s.Values
	}
	return nil, nil
}

func (f *fnWalk) block(list []ast.Stmt, st written) written {
	for _, s := range list {
		st = f.stmt(s, st)
	}
	return st
}

func (f *fnWalk) stmt(s ast.Stmt, st written) written {
	label := f.label
	f.label = ""
	switch s := s.(type) {
	case nil:
		return st
	case *ast.BlockStmt:
		return f.block(s.List, st)
	case *ast.LabeledStmt:
		if st.dead {
			// a goto may lead here, from a point not followed
			st = written{}
		}
		f.label = s.Label.Name
		return f.stmt(s.Stmt, st)
	case *ast.ReturnStmt:
		for _, r := range s.Results {
			st = f.expr(r, st)
		}
		f.returned = f.returned.or(st)
		return written{dead: true}
	case *ast.BranchStmt:
		switch s.Tok {
		case token.BREAK:
			for i := len(f.breaks) - 1; i >= 0; i-- {
				if s.Label == nil || f.breaks[i].label == s.Label.Name {
					f.breaks[i].at = f.breaks[i].at.or(st)
					break
				}
			}
		case token.FALLTHROUGH:
			return st // cases reads it
		}
		return written{dead: true}
	case *ast.IfStmt:
		st = f.stmt(s.Init, st)
		st = f.expr(s.Cond, st)
		then, other := st, st
		switch f.known(s.Cond) {
		case 1:
			other.dead = true
		case -1:
			then.dead = true
		}
		then = f.stmt(s.Body, then)
		if s.Else != nil {
			other = f.stmt(s.Else, other)
		}
		return then.or(other)
	case *ast.ForStmt:
		st = f.stmt(s.Init, st)
		if s.Cond != nil {
			st = f.expr(s.Cond, st)
		}
		target := f.enter(label)
		end := f.stmt(s.Body, st)
		if s.Post != nil {
			f.stmt(s.Post, end)
		}
		left := f.leave(target)
		if s.Cond == nil {
			return left
		}
		return st.or(left)
	case *ast.RangeStmt:
		st = f.expr(s.X, st)
		target := f.enter(label)
		f.stmt(s.Body, st)
		return st.or(f.leave(target))
	case *ast.SwitchStmt:
		st = f.stmt(s.Init, st)
		st = f.expr(s.Tag, st)
		return f.cases(label, s.Body, st, s.Tag, true)
	case *ast.TypeSwitchStmt:
		st = f.stmt(s.Init, st)
		st = f.stmt(s.Assign, st)
		return f.cases(label, s.Body, st, nil, false)
	case *ast.SelectStmt:
		target := f.enter(label)
		out := written{dead: true}
		for _, c := range s.Body.List {
			if c, ok := c.(*ast.CommClause); ok {
				out = out.or(f.block(c.Body, f.stmt(c.Comm, st)))
			}
		}
		return out.or(f.leave(target))
	case *ast.DeferStmt:
		if recovers(s.Call) {
			// run by a panic too, which may come before anything is written
			f.expr(s.Call, st)
			return st
		}
		if !st.dead {
			f.deferred = append(f.deferred, s.Call)
		}
		return st
	case *ast.GoStmt:
		f.expr(s.Call, st)
		return st
	case *ast.AssignStmt:
		return f.assign(s, st)
	case *ast.DeclStmt:
		if gen, ok := s.Decl.(*ast.GenDecl); ok {
			for _, spec := range gen.Specs {
				if spec, ok := spec.(*ast.ValueSpec); ok {
					st = f.assign(spec, st)
				}
			}
		}
		return st
	}
	return f.children(s, st)
}

func (f *fnWalk) assign(n ast.Node, st written) written {
	lhs, rhs := assigned(n)
	for i, r := range rhs {
		if len(lhs) == len(rhs) {
			if id, ok := lhs[i].(*ast.Ident); ok {
				if obj := f.pkg.TypesInfo.ObjectOf(id); obj != nil && f.local[obj] != nil {
					continue
				}
			}
		}
		st = f.expr(r, st)
	}
	for _, l := range lhs {
		st = f.expr(l, st)
	}
	return st
}

func (f *fnWalk) enter(label string) *breakTarget {
	t := &breakTarget{label: label, at: written{dead: true}}
	f.breaks = append(f.breaks, t)
	return t
}

func (f *fnWalk) leave(t *breakTarget) written {
	f.breaks = f.breaks[:len(f.breaks)-1]
	return t.at
}

// cases walks a switch. valued is one on values, whose cases constants may
// decide: a helper's case for a 204 is not the one a call handing it a 201
// takes
func (f *fnWalk) cases(label string, body *ast.BlockStmt, st written, tag ast.Expr, valued bool) written {
	target := f.enter(label)
	out := written{dead: true}
	through := written{dead: true}
	whole := false
	// 1 the case taken, -1 one that is not, 0 not known; past the one taken
	// nothing is, and the default is not where one is
	verdicts := map[*ast.CaseClause]int{}
	taken := false
	for _, c := range body.List {
		c, ok := c.(*ast.CaseClause)
		if !ok || !valued || c.List == nil {
			continue
		}
		verdict := -1
		for _, e := range c.List {
			if tag == nil {
				verdict = max(verdict, f.known(e))
			} else {
				verdict = max(verdict, f.compared(tag, token.EQL, e))
			}
		}
		if taken {
			verdict = -1
		}
		verdicts[c] = verdict
		taken = taken || verdict == 1
	}
	for _, c := range body.List {
		c, ok := c.(*ast.CaseClause)
		if !ok {
			continue
		}
		whole = whole || c.List == nil
		at := st
		for _, e := range c.List {
			at = f.expr(e, at)
		}
		if verdicts[c] == -1 || c.List == nil && taken {
			at.dead = true
		}
		end := f.block(c.Body, at.or(through))
		through = written{dead: true}
		if n := len(c.Body); n > 0 {
			if b, ok := c.Body[n-1].(*ast.BranchStmt); ok && b.Tok == token.FALLTHROUGH {
				through = end
				continue
			}
		}
		out = out.or(end)
	}
	if !whole && !taken {
		out = out.or(st)
	}
	return out.or(f.leave(target))
}

// recovers: the deferred call is a closure that calls recover
func recovers(call *ast.CallExpr) bool {
	lit, ok := ast.Unparen(call.Fun).(*ast.FuncLit)
	found := false
	if ok {
		ast.Inspect(lit.Body, func(n ast.Node) bool {
			if c, ok := n.(*ast.CallExpr); ok {
				if id, ok := c.Fun.(*ast.Ident); ok && id.Name == "recover" {
					found = true
				}
			}
			return !found
		})
	}
	return found
}

// compared is x op y where both are integer constants at this call
func (f *fnWalk) compared(x ast.Expr, op token.Token, y ast.Expr) int {
	a, b := constOf(f.pkg.TypesInfo, x, f.b), constOf(f.pkg.TypesInfo, y, f.b)
	switch {
	case a == nil || b == nil || a.Kind() != constant.Int || b.Kind() != constant.Int:
		return 0
	case constant.Compare(a, op, b):
		return 1
	}
	return -1
}

// known is what a condition on constants comes to - 1 true, -1 false, 0 not
// known: the branch a helper keeps for a 204 is not one a call handing it a
// 201 takes
func (f *fnWalk) known(e ast.Expr) int {
	switch e := ast.Unparen(e).(type) {
	case *ast.UnaryExpr:
		if e.Op == token.NOT {
			return -f.known(e.X)
		}
	case *ast.BinaryExpr:
		switch e.Op {
		case token.LAND:
			x, y := f.known(e.X), f.known(e.Y)
			return min(x, y)
		case token.LOR:
			x, y := f.known(e.X), f.known(e.Y)
			return max(x, y)
		case token.EQL, token.NEQ, token.LSS, token.LEQ, token.GTR, token.GEQ:
			return f.compared(e.X, e.Op, e.Y)
		}
	}
	return 0
}

func (f *fnWalk) children(n ast.Node, st written) written {
	ast.Inspect(n, func(c ast.Node) bool {
		if c == n {
			return true
		}
		switch c := c.(type) {
		case ast.Expr:
			st = f.expr(c, st)
		case ast.Stmt:
			st = f.stmt(c, st)
		case nil:
		default:
			return true
		}
		return false
	})
	return st
}

func (f *fnWalk) expr(e ast.Expr, st written) written {
	switch e := e.(type) {
	case nil:
		return st
	case *ast.Ident, *ast.BasicLit:
		return st
	case *ast.FuncLit:
		// run by whoever is handed it, when it says: read here, and what it
		// writes is not counted on after it
		f.literal(e, nil, st)
		return st
	case *ast.BinaryExpr:
		st = f.expr(e.X, st)
		if e.Op == token.LAND || e.Op == token.LOR {
			return st.or(f.expr(e.Y, st))
		}
		return f.expr(e.Y, st)
	case *ast.CallExpr:
		fun := ast.Unparen(e.Fun)
		lit, _ := fun.(*ast.FuncLit)
		if id, ok := fun.(*ast.Ident); ok && lit == nil {
			if obj := f.pkg.TypesInfo.Uses[id]; obj != nil {
				lit = f.local[obj]
			}
		}
		if sel, ok := fun.(*ast.SelectorExpr); ok {
			st = f.expr(sel.X, st)
		} else if inner, ok := fun.(*ast.CallExpr); ok {
			st = f.expr(inner, st)
		}
		for _, arg := range e.Args {
			st = f.expr(arg, st)
		}
		if st.dead {
			f.skipped[e] = true
			return st
		}
		f.run[e] = true
		if lit != nil {
			return f.literal(lit, e, st)
		}
		return f.call(e, st)
	}
	return f.children(e, st)
}

func (f *fnWalk) literal(lit *ast.FuncLit, call *ast.CallExpr, st written) written {
	if st.dead {
		return st
	}
	b := bindings{}
	maps.Copy(b, f.b)
	if call != nil {
		info := f.pkg.TypesInfo
		maps.Copy(b, bindArgs(info, info, call, lit.Type, lit.Body, f.b, constant.Int))
	}
	return f.function(f.pkg, f.decls, lit.Type, lit.Body, b, f.depth, st, f)
}

// answer is the response after a write under a status, 0 when the code does
// not say which: only the first one written is the response's
func (f *fnWalk) answer(st written, code int) written {
	if st.sent {
		return st
	}
	if code >= 100 && code < 400 {
		f.status[code] = true
	}
	if code >= 100 && code < 200 && code != 101 {
		return st // informational: the answer is still to come
	}
	if code >= 400 {
		f.refused(code)
	}
	return written{sent: true, failed: code >= 300, code: code}
}

// body is answer for a call whose body the route's type is read from: t is
// what it writes, nil where the walk does not say
func (f *fnWalk) body(call *ast.CallExpr, st written, code int, t types.Type) written {
	if st.sent && st.failed || (!st.sent || f.deferring) && code >= 300 {
		f.refusal[call] = true
	} else {
		f.success[call] = true
	}
	switch {
	case !st.sent && code >= 400:
		f.refused(code).json(t)
	case st.sent && st.failed && st.code >= 400:
		// w.WriteHeader(404), then the body
		f.refused(st.code).json(t)
	}
	return f.answer(st, code)
}

// unread is answer for a write the walk reads no shape from - w.Write, a
// template, io.Copy: under an error status already written it is that
// refusal's body, and nothing is known of it
func (f *fnWalk) unread(st written, code int) written {
	if st.sent && st.failed && st.code >= 400 {
		f.refused(st.code).opaque = true
	}
	return f.answer(st, code)
}

// text is answer for http.Error and http.NotFound: a text body, not JSON
func (f *fnWalk) text(st written, code int) written {
	if !st.sent && code >= 400 {
		f.refused(code).text = true
	}
	return f.answer(st, code)
}

func (f *fnWalk) call(call *ast.CallExpr, st written) written {
	info := f.pkg.TypesInfo
	code := func(i int) int {
		if i < len(call.Args) {
			if c, ok := constInt(info, call.Args[i], f.b); ok {
				return c
			}
		}
		return 0
	}
	if inner, ok := ast.Unparen(call.Fun).(*ast.CallExpr); ok && authedCall(info, call) == nil {
		// borgo.Signup(&auth, create)(w, r)
		if name, _ := borgoFunc(info, inner); name == "Signup" {
			return f.answer(st, 201)
		}
		return st
	}
	if name, _ := borgoFunc(info, call); name != "" {
		switch name {
		case "JSON":
			t, _ := jsonType(info, call)
			return f.body(call, st, code(1), t)
		case "WriteJSON":
			return f.body(call, st, code(1), argType(info, call, 2))
		case "Error":
			// borgo.Error, and not the Error of borgo.Invalid or *borgo.Refusal
			if sig, ok := callee(info, call).Type().(*types.Signature); ok && sig.Recv() == nil {
				if st.sent {
					return written{sent: true, failed: st.failed, code: st.code}
				}
				c := code(1)
				if c >= 400 {
					f.refused(c).json(argType(info, call, 2))
				}
				return written{sent: true, failed: true, code: c}
			}
			return st
		case "BindError":
			// 400, 413 or 415 as {error}, 422 with the fields of an Invalid:
			// which, the error decides at run time (refusals.go)
			if st.sent {
				return st
			}
			f.bindErrors = true
			return written{sent: true, failed: true}
		case "BindValid":
			f.bound = true
			if _, sel := borgoFunc(info, call); sel != nil {
				if inst, ok := info.Instances[sel]; ok && inst.TypeArgs.Len() == 1 {
					f.validated = append(f.validated, inst.TypeArgs.At(0))
				}
			}
			return st
		case "Bind", "BindMax", "BindMultipart", "BindMultipartMax":
			f.bound = true
			return st
		case "Paging":
			f.paged = true
			return st
		case "BadCursor":
			if !st.sent {
				f.refused(400).shape(errorShape)
			}
			return f.answer(st, 400)
		case "SSE":
			return f.answer(st, 200)
		case "Serve", "ServePreview":
			// (*borgo.Uploads).Serve, and not borgo.Serve, the server
			if sig, ok := callee(info, call).Type().(*types.Signature); ok && sig.Recv() != nil {
				return f.answer(st, 200)
			}
		}
		if own := borgoAnswer(callee(info, call)); own != nil {
			return f.answer(st, own.status)
		}
		return st
	}
	if t := encodedType(info, call); t != nil {
		return f.body(call, st, 200, t)
	}
	if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
		switch sel.Sel.Name {
		case "WriteHeader":
			if (isWriter(info, sel.X) || ofWriter(info, sel)) && len(call.Args) == 1 {
				return f.answer(st, code(0))
			}
		case "Write":
			if isWriter(info, sel.X) || ofWriter(info, sel) {
				return f.unread(st, 200)
			}
		case "WriteTo":
			// a bytes.Buffer, a bytes.Reader, a strings.Reader into the writer
			if len(call.Args) == 1 && isWriter(info, call.Args[0]) {
				return f.unread(st, 200)
			}
		case "Encode":
			if id, ok := sel.X.(*ast.Ident); ok && f.encoders[info.Uses[id]] {
				// enc := json.NewEncoder(w), encoded later: the same body as
				// the inline chain's
				if t := argType(info, call, 0); t != nil && len(call.Args) == 1 {
					f.encoded[call] = t
					return f.body(call, st, 200, t)
				}
				return f.unread(st, 200)
			}
		}
	}
	fn := calledFunc(info, call)
	if fn == nil {
		if id, ok := call.Fun.(*ast.Ident); ok {
			if b, ok := info.Uses[id].(*types.Builtin); ok && b.Name() == "panic" {
				st.dead = true
			}
		}
		return st
	}
	if own := borgoAnswer(fn); own != nil {
		return f.answer(st, own.status)
	}
	if fn.Pkg() != nil {
		path, name := fn.Pkg().Path(), fn.Name()
		first := len(call.Args) > 0 && isWriter(info, call.Args[0])
		switch {
		case path == "net/http" && name == "Redirect" && len(call.Args) == 4:
			return f.answer(st, code(3))
		case path == "net/http" && name == "Error" && len(call.Args) == 3:
			return f.text(st, code(2))
		case path == "net/http" && name == "NotFound":
			return f.text(st, 404)
		case path == "net/http" && (name == "ServeContent" || name == "ServeFile" || name == "ServeFileFS"),
			path == "io" && (name == "Copy" || name == "CopyN" || name == "WriteString") && first,
			path == "fmt" && strings.HasPrefix(name, "Fprint") && first,
			(path == "html/template" || path == "text/template") && (name == "Execute" || name == "ExecuteTemplate") && first:
			return f.unread(st, 200)
		}
	}
	next, ok := followed(f.loader, f.pkg, f.decls, fn, f.depth, call)
	if !ok {
		return st
	}
	b := bindArgs(info, next.pkg.TypesInfo, call, next.decl.Type, next.decl.Body, f.b, constant.Int)
	return f.function(next.pkg, next.decls, next.decl.Type, next.decl.Body, b, next.depth, st, nil)
}

// ofWriter: a method an app's own writer has from the http.ResponseWriter it
// embeds, struct{ http.ResponseWriter; io.Writer }, and does not write itself
func ofWriter(info *types.Info, sel *ast.SelectorExpr) bool {
	fn, ok := info.Uses[sel.Sel].(*types.Func)
	return ok && fn.FullName() == "(net/http.ResponseWriter)."+sel.Sel.Name
}

// isEncoderOnWriter: json.NewEncoder(w)
func isEncoderOnWriter(info *types.Info, e ast.Expr) bool {
	call, ok := ast.Unparen(e).(*ast.CallExpr)
	if !ok || len(call.Args) != 1 || !isWriter(info, call.Args[0]) {
		return false
	}
	fn := callee(info, call)
	return fn != nil && fn.Name() == "NewEncoder" && fn.Pkg() != nil && fn.Pkg().Path() == "encoding/json"
}

// ownAnswer is what one of borgo's own handlers answers when it does what
// was asked, and the query it reads
type ownAnswer struct {
	status int
	query  []string
}

// borgoAnswer is read from auth.go, sse.go and oidc/flow.go: a sign-in 200
// with its principal, a registration 201, a sign-out 204, and the doors of
// an oidc.Flow. nil for any other function
func borgoAnswer(fn *types.Func) *ownAnswer {
	if fn == nil || fn.Pkg() == nil {
		return nil
	}
	sig, ok := fn.Type().(*types.Signature)
	if !ok || sig.Recv() == nil {
		return nil
	}
	recv := sig.Recv().Type()
	if p, ok := recv.(*types.Pointer); ok {
		recv = p.Elem()
	}
	named, ok := types.Unalias(recv).(*types.Named)
	if !ok {
		return nil
	}
	if a, ok := ownAnswers[fn.Pkg().Path()+"."+named.Obj().Name()+"."+fn.Name()]; ok {
		return &a
	}
	return nil
}

const oidcPath = borgoPath + "/oidc"

var ownAnswers = map[string]ownAnswer{
	borgoPath + ".Auth.LoginHandler":    {status: 200},
	borgoPath + ".Auth.RegisterHandler": {status: 201},
	borgoPath + ".Auth.LogoutHandler":   {status: 204},
	borgoPath + ".SSEHub.ServeHTTP":     {status: 200},
	oidcPath + ".Flow.Start":            {status: 303, query: []string{"next"}},
	oidcPath + ".Flow.Callback":         {status: 303, query: []string{"code", "error", "error_description", "state"}},
	oidcPath + ".Flow.Finish":           {status: 303},
	oidcPath + ".Flow.Logout":           {status: 303},
	oidcPath + ".Flow.BackChannel":      {status: 200},
}
