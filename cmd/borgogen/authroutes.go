package main

import (
	"go/ast"
	"go/token"
	"go/types"

	"golang.org/x/tools/go/packages"
)

// The routes mounted on borgo.Auth's own handlers. Their bodies are the
// framework's and never read, and what they answer is whatever Auth.Principal
// returns - a func(U) any, the one place the api throws a type away. So they
// came out `response: unknown`, the three routes every app has.
//
// The type is not in the signature; it is in the source. The Auth is a
// package-level value built from a literal, and Principal, when it is set, is
// a function whose return statements say what it returns. Read there, the
// route is typed; where that cannot be read - the value is built somewhere
// else, the field is assigned later, a return is already an interface - the
// route stays unknown, as it was. Never a guess.

type authAnswer struct {
	// what the handler answers with on success; nil when it cannot be read
	principal []types.Type
	// borgo.Credentials, for LoginHandler and RegisterHandler; nil for
	// Signup, whose form is the app's and is read from the instantiation
	credentials types.Type
}

// authRoute is the answer of a handler expression that is one of
// (*borgo.Auth[U]).LoginHandler, .RegisterHandler or borgo.Signup(&auth, ...),
// through borgo.Authed and conversions as handlerTarget looks; nil for
// anything else.
func authRoute(pkg *packages.Package, expr ast.Expr) *authAnswer {
	info := pkg.TypesInfo
	switch e := expr.(type) {
	case *ast.ParenExpr:
		return authRoute(pkg, e.X)
	case *ast.SelectorExpr:
		fn, ok := info.Uses[e.Sel].(*types.Func)
		if !ok || fn.Pkg() == nil || fn.Pkg().Path() != borgoPath {
			return nil
		}
		if fn.Name() != "LoginHandler" && fn.Name() != "RegisterHandler" {
			return nil
		}
		sig, ok := fn.Type().(*types.Signature)
		if !ok || sig.Recv() == nil || !isBorgoAuth(sig.Recv().Type()) {
			return nil
		}
		answer := &authAnswer{principal: principalOf(pkg, e.X)}
		if creds := fn.Pkg().Scope().Lookup("Credentials"); creds != nil {
			answer.credentials = creds.Type()
		}
		return answer
	case *ast.CallExpr:
		if name, _ := borgoFunc(info, e); name == "Signup" && len(e.Args) == 2 {
			return &authAnswer{principal: principalOf(pkg, e.Args[0])}
		}
		if name, _ := borgoFunc(info, e); name == "Authed" && len(e.Args) == 1 {
			return authRoute(pkg, e.Args[0])
		}
		if len(e.Args) == 1 && info.Types[e.Fun].IsType() {
			return authRoute(pkg, e.Args[0])
		}
	}
	return nil
}

func isBorgoAuth(t types.Type) bool {
	if p, ok := t.(*types.Pointer); ok {
		t = p.Elem()
	}
	named, ok := types.Unalias(t).(*types.Named)
	if !ok {
		return false
	}
	obj := named.Obj()
	return obj.Name() == "Auth" && obj.Pkg() != nil && obj.Pkg().Path() == borgoPath
}

// principalOf reads what the Auth named by expr answers with: the types its
// Principal returns, or its U when it has none. nil when the source does not
// say.
func principalOf(pkg *packages.Package, expr ast.Expr) []types.Type {
	info := pkg.TypesInfo
	ident, ok := unwrapValue(expr).(*ast.Ident)
	if !ok {
		return nil
	}
	v, ok := info.Uses[ident].(*types.Var)
	if !ok {
		return nil
	}
	// nil for a local, a field or another package's value: built where this
	// does not look
	lit := authLiteral(pkg, v)
	if lit == nil {
		return nil
	}
	named, ok := types.Unalias(info.TypeOf(lit)).(*types.Named)
	if !ok || !isBorgoAuth(named) || named.TypeArgs().Len() != 1 {
		return nil
	}
	// set after the literal, in an init or anywhere: what the literal says
	// is then not what runs
	if principalAssigned(pkg, v) {
		return nil
	}
	var principal ast.Expr
	for _, elt := range lit.Elts {
		kv, ok := elt.(*ast.KeyValueExpr)
		if !ok {
			// positional fields: Principal is among them, and which one is not
			// worth being wrong about
			return nil
		}
		if key, ok := kv.Key.(*ast.Ident); ok && key.Name == "Principal" {
			principal = kv.Value
		}
	}
	if principal == nil {
		// no Principal: the user is the principal
		return []types.Type{named.TypeArgs().At(0)}
	}
	body := funcBody(pkg, principal)
	if body == nil {
		return nil
	}
	return returnTypes(info, body)
}

// unwrapValue strips the parentheses and the & a value is passed with.
func unwrapValue(expr ast.Expr) ast.Expr {
	for {
		switch e := expr.(type) {
		case *ast.ParenExpr:
			expr = e.X
		case *ast.UnaryExpr:
			if e.Op != token.AND {
				return expr
			}
			expr = e.X
		default:
			return expr
		}
	}
}

// authLiteral is the composite literal a package-level variable is declared
// with, or nil when it is declared any other way.
func authLiteral(pkg *packages.Package, v *types.Var) *ast.CompositeLit {
	for _, file := range pkg.Syntax {
		for _, decl := range file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.VAR {
				continue
			}
			for _, spec := range gen.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok || len(vs.Values) != len(vs.Names) {
					continue
				}
				for i, name := range vs.Names {
					if pkg.TypesInfo.Defs[name] != v {
						continue
					}
					lit, _ := unwrapValue(vs.Values[i]).(*ast.CompositeLit)
					return lit
				}
			}
		}
	}
	return nil
}

// principalAssigned reports an assignment to v.Principal, or to v whole,
// anywhere in the package.
func principalAssigned(pkg *packages.Package, v *types.Var) bool {
	info := pkg.TypesInfo
	names := func(expr ast.Expr) bool {
		id, ok := unwrapValue(expr).(*ast.Ident)
		return ok && info.Uses[id] == v
	}
	found := false
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			assign, ok := n.(*ast.AssignStmt)
			if !ok || found {
				return !found
			}
			for _, lhs := range assign.Lhs {
				if names(lhs) {
					found = true
				}
				if sel, ok := lhs.(*ast.SelectorExpr); ok && sel.Sel.Name == "Principal" && names(sel.X) {
					found = true
				}
			}
			return !found
		})
	}
	return found
}

// funcBody is the body of a function literal, or of a function of this
// package named by expr; nil for anything else.
func funcBody(pkg *packages.Package, expr ast.Expr) *ast.BlockStmt {
	switch e := unwrapValue(expr).(type) {
	case *ast.FuncLit:
		return e.Body
	case *ast.Ident:
		fn, ok := pkg.TypesInfo.Uses[e].(*types.Func)
		if !ok || fn.Pkg() != pkg.Types {
			return nil
		}
		for _, file := range pkg.Syntax {
			for _, decl := range file.Decls {
				if fd, ok := decl.(*ast.FuncDecl); ok && pkg.TypesInfo.Defs[fd.Name] == fn {
					return fd.Body
				}
			}
		}
	}
	return nil
}

// returnTypes is the type of every value the body returns, each once; nil
// when one of them is an interface or has no type to read - then what
// reaches the wire is decided at run time, and no union here would be true.
func returnTypes(info *types.Info, body *ast.BlockStmt) []types.Type {
	var out []types.Type
	unknown := false
	ast.Inspect(body, func(n ast.Node) bool {
		switch s := n.(type) {
		case *ast.FuncLit:
			// its returns are its own
			return false
		case *ast.ReturnStmt:
			if len(s.Results) != 1 {
				unknown = true
				return false
			}
			t := info.TypeOf(s.Results[0])
			if t == nil || types.IsInterface(t) {
				unknown = true
				return false
			}
			if basic, ok := t.(*types.Basic); ok && basic.Kind() == types.UntypedNil {
				unknown = true
				return false
			}
			t = types.Default(t)
			for _, seen := range out {
				if types.Identical(seen, t) {
					return true
				}
			}
			out = append(out, t)
		}
		return true
	})
	if unknown || len(out) == 0 {
		return nil
	}
	return out
}
