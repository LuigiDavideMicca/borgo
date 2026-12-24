package main

import (
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"

	"golang.org/x/tools/go/packages"
)

// Whether a route answers somebody without a session is read from what such
// a request meets: the branch of an if it takes, and what is written there.
// The ok of a borgo.GetSession says who is asking, and so does the last
// result of a function of the app's that hands it on - currentUser(r)
// (User, bool), or an error, or a nil pointer. A function that only looks a
// user up refuses nobody: what its caller does with the answer decides.

// sessionScope is one function body, and which of its variables say whether
// there is a session, from where on
type sessionScope struct {
	fw    *factWalker
	pkg   *packages.Package
	decls map[*types.Func]*ast.FuncDecl
	body  *ast.BlockStmt
	depth int
	defs  map[types.Object][]sessionDef
}

// sessionDef is one assignment to a variable. The ok of a session read is
// often the ok of the map read under it too: the last one before a use is
// the one it means
type sessionDef struct {
	pos  token.Pos
	says bool
}

func (fw *factWalker) scope(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl, body *ast.BlockStmt, depth int) *sessionScope {
	s := &sessionScope{fw: fw, pkg: pkg, decls: decls, body: body, depth: depth, defs: map[types.Object][]sessionDef{}}
	ast.Inspect(body, func(n ast.Node) bool {
		lhs, rhs := assigned(n)
		for i, l := range lhs {
			id, ok := l.(*ast.Ident)
			if !ok {
				continue
			}
			obj := pkg.TypesInfo.ObjectOf(id)
			if obj == nil {
				continue
			}
			var from ast.Expr
			switch {
			case len(lhs) == len(rhs):
				from = rhs[i]
			case len(rhs) == 1 && i == len(lhs)-1:
				from = rhs[0]
			}
			call, _ := ast.Unparen(from).(*ast.CallExpr)
			s.defs[obj] = append(s.defs[obj], sessionDef{pos: n.End(), says: call != nil && s.saysSession(call)})
		}
		return true
	})
	return s
}

// saysSession: the last result of the call is whether there is a session
func (s *sessionScope) saysSession(call *ast.CallExpr) bool {
	if name, _ := borgoFunc(s.pkg.TypesInfo, call); name != "" {
		return name == "GetSession"
	}
	fn := calledFunc(s.pkg.TypesInfo, call)
	if fn == nil {
		return false
	}
	next, ok := followed(s.fw.loader, s.pkg, s.decls, fn, s.depth, call)
	if !ok {
		return false
	}
	if says, ok := s.fw.lookups[next.decl]; ok {
		return says
	}
	s.fw.lookups[next.decl] = false // a function that calls itself
	in := s.fw.scope(next.pkg, next.decls, next.decl.Body, next.depth)
	says := in.handsOn()
	s.fw.lookups[next.decl] = says
	return says
}

// handsOn: a return of the body hands on whether there is a session - the ok
// itself, or a false, an error or a nil where there is none
func (s *sessionScope) handsOn() bool {
	found := false
	returns(s.body, func(r *ast.ReturnStmt) {
		if n := len(r.Results); n > 0 {
			last := r.Results[n-1]
			call, _ := ast.Unparen(last).(*ast.CallExpr)
			found = found || s.guest(last) == -1 || call != nil && s.saysSession(call)
			if id, ok := ast.Unparen(last).(*ast.Ident); ok && s.says(id) {
				found = true // the error, or the pointer, of another lookup
			}
		}
	})
	s.guestPaths(func(path []ast.Stmt) {
		if r := lastReturn(path); r != nil && len(r.Results) > 0 {
			found = found || s.isNobody(r.Results[len(r.Results)-1])
		}
	})
	return found
}

// returns visits the returns of a body, and not those of the closures in it
func returns(body *ast.BlockStmt, visit func(*ast.ReturnStmt)) {
	ast.Inspect(body, func(n ast.Node) bool {
		if r, ok := n.(*ast.ReturnStmt); ok {
			visit(r)
		}
		_, closure := n.(*ast.FuncLit)
		return !closure
	})
}

func lastReturn(list []ast.Stmt) *ast.ReturnStmt {
	if len(list) == 0 {
		return nil
	}
	switch s := list[len(list)-1].(type) {
	case *ast.ReturnStmt:
		return s
	case *ast.BlockStmt:
		return lastReturn(s.List)
	}
	return nil
}

// isNobody: a false, a nil pointer, or an error that is not nil
func (s *sessionScope) isNobody(e ast.Expr) bool {
	tv := s.pkg.TypesInfo.Types[e]
	if tv.Value != nil {
		return tv.Value.Kind() == constant.Bool && !constant.BoolVal(tv.Value)
	}
	if tv.IsNil() {
		return !isError(tv.Type)
	}
	return isError(tv.Type)
}

func isError(t types.Type) bool {
	if t == nil {
		return false
	}
	err := types.Universe.Lookup("error").Type()
	if types.Identical(t, err) {
		return true
	}
	return !types.IsInterface(t) && types.Implements(t, err.Underlying().(*types.Interface))
}

func (s *sessionScope) says(id *ast.Ident) bool {
	var last sessionDef
	for _, d := range s.defs[s.pkg.TypesInfo.ObjectOf(id)] {
		if d.pos <= id.Pos() && d.pos >= last.pos {
			last = d
		}
	}
	return last.says
}

// guest is what a condition comes to for a request with no session: 1 true,
// -1 false, 0 not known
func (s *sessionScope) guest(e ast.Expr) int {
	info := s.pkg.TypesInfo
	isBool := func(e ast.Expr) bool {
		t := info.TypeOf(e)
		if t == nil {
			return false
		}
		b, ok := t.Underlying().(*types.Basic)
		return ok && b.Info()&types.IsBoolean != 0
	}
	switch e := ast.Unparen(e).(type) {
	case *ast.Ident:
		if isBool(e) && s.says(e) {
			return -1
		}
	case *ast.CallExpr:
		if isBool(e) && s.saysSession(e) {
			return -1
		}
	case *ast.UnaryExpr:
		if e.Op == token.NOT {
			return -s.guest(e.X)
		}
	case *ast.BinaryExpr:
		switch e.Op {
		case token.LAND:
			return min(s.guest(e.X), s.guest(e.Y))
		case token.LOR:
			return max(s.guest(e.X), s.guest(e.Y))
		case token.EQL, token.NEQ:
			// err != nil, me == nil
			x, y := e.X, e.Y
			if info.Types[x].IsNil() {
				x, y = y, x
			}
			id, ok := ast.Unparen(x).(*ast.Ident)
			if !ok || !info.Types[y].IsNil() || !s.says(id) {
				return 0
			}
			if isError(info.TypeOf(id)) == (e.Op == token.NEQ) {
				return 1
			}
			return -1
		}
	}
	return 0
}

// guestPaths visits what a request with no session runs where an if tells it
// from one that has it: the body of if !ok, the else of if ok, and what
// follows an if ok that returns
func (s *sessionScope) guestPaths(visit func([]ast.Stmt)) {
	lists := func(list []ast.Stmt) {
		for i, stmt := range list {
			if l, ok := stmt.(*ast.LabeledStmt); ok {
				stmt = l.Stmt
			}
			cond, ok := stmt.(*ast.IfStmt)
			for ok {
				switch s.guest(cond.Cond) {
				case 1:
					visit(cond.Body.List)
				case -1:
					if cond.Else != nil {
						visit([]ast.Stmt{cond.Else})
					} else if lastReturn(cond.Body.List) != nil {
						visit(list[i+1:])
					}
				}
				cond, ok = cond.Else.(*ast.IfStmt)
			}
		}
	}
	ast.Inspect(s.body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.BlockStmt:
			lists(n.List)
		case *ast.CaseClause:
			lists(n.Body)
		case *ast.CommClause:
			lists(n.Body)
		}
		return true
	})
}

// refuses: a request with no session is written an error, or left with
// nothing by a bare return. One written a success is an answer, and a path
// that writes nothing and returns a value leaves it to the caller
func (s *sessionScope) refuses() bool {
	found := false
	s.guestPaths(func(path []ast.Stmt) {
		if found {
			return
		}
		sw := newStatusWalker(s.fw.loader)
		f := sw.enterBody(s.pkg, s.decls, s.body, nil, s.depth)
		end := f.block(path, written{}).or(f.returned)
		for code := range sw.status {
			if code >= 200 && code < 300 {
				return
			}
		}
		ret := lastReturn(path)
		found = end.sent && !end.dead || ret != nil && len(ret.Results) == 0
	})
	return found
}
