package main

import (
	"go/ast"
	"go/types"
	"sort"
	"strconv"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
	"golang.org/x/tools/go/packages"
)

// What a route refuses with. The typed client throws an ApiError for every
// answer that is not a 2xx, and until 2.0 that error was a status and a
// string whatever the handler had written. The walk that reads the statuses
// (statusflow.go) also sees, for each constant status of 400 or more, what
// is written under it, and the route's entry in ApiRoutes carries it:
//
//	"POST /api/invites": { response: Invited; request: Invite$Request;
//	  errors: { 400: { error: string }; 404: Refusal; 422: { error: string; fields: Record<string, string> } } };
//
// Only what the code proves is there:
//
//   - borgo.JSON and borgo.Error under a constant status,
//     in the call or handed to a helper as one: the type written;
//   - an encoder on the writer after w.WriteHeader(status): the type encoded;
//   - http.Error and http.NotFound: a text body, which is no JSON - undefined;
//   - borgo.BindError: 400, 413 and 415 as {error}, and 422 with the fields
//     of a borgo.Invalid where the route binds with BindValid; 500 for a
//     multipart form the server cannot read; 400 alone where all it is
//     handed is the error of borgo.Paging;
//   - borgo.BadCursor: 400 as {error};
//   - borgo.Authed around the handler: 401 as {error};
//   - a limit= on the directive: 429 as {error}.
//
// A status that is not a constant, a body written with w.Write, a refusal a
// middleware or the framework's own checks answer (403 for a csrf token, 429
// for a body limit, 502 with the api down) are not in the map, and the error
// of such an answer is the general ApiError it always was.

// refusal is what the walk saw written under one error status
type refusal struct {
	// JSON bodies, as encoding/json writes them through an any
	bodies []types.Type
	// borgo's own bodies, already TypeScript
	shapes []string
	// a text body: http.Error
	text bool
	// a body the walk reads no shape from
	opaque bool
}

func (r *refusal) json(t types.Type) {
	if t == nil {
		r.opaque = true
		return
	}
	for _, have := range r.bodies {
		if types.Identical(have, t) {
			return
		}
	}
	r.bodies = append(r.bodies, t)
}

func (r *refusal) shape(ts string) {
	for _, have := range r.shapes {
		if have == ts {
			return
		}
	}
	r.shapes = append(r.shapes, ts)
}

func (sw *statusWalker) refused(code int) *refusal {
	r := sw.refusals[code]
	if r == nil {
		r = &refusal{}
		sw.refusals[code] = r
	}
	return r
}

// argType is the type of a call's i-th argument as it is handed to an any
func argType(info *types.Info, call *ast.CallExpr, i int) types.Type {
	if i >= len(call.Args) {
		return nil
	}
	t, _ := staticBehind(info, call.Args[i])
	return t
}

const (
	errorShape  = "{ error: string }"
	fieldsShape = "{ error: string; fields: Record<string, string> }"
	// of a form with check tags: codes beside the fields where they refused
	codesShape = "{ error: string; fields: Record<string, string>; codes?: Record<string, Array<string | number>> }"
)

// frameworkRefusals adds what borgo's own code answers for this route: the
// statuses of BindError, Authed's 401, permit='s 401 and 403, a limit's 429. A note comes back for
// what could not be said
func (sw *statusWalker) frameworkRefusals(pkg *packages.Package, loader *helperLoader, authed, permit, multipart bool, limit *routeLimit) (notes []string) {
	if authed || permit {
		sw.refused(401).shape(errorShape)
	}
	if permit {
		sw.refused(403).shape(errorShape)
	}
	if limit != nil {
		sw.refused(429).shape(errorShape)
		if limit.store != "" {
			// a store that fails refuses the request
			sw.refused(503).shape(errorShape)
		}
	}
	if !sw.bindErrors {
		return nil
	}
	for _, form := range sw.validated {
		switch validateRefuses(pkg, loader, form) {
		case 1:
			// a Refusal carries any status and any body: nothing BindError
			// answers on this route can be promised
			return []string{"Validate of " + types.TypeString(form, types.RelativeTo(pkg.Types)) + " returns a borgo.Refuse, whose status and body are decided at run time: what borgo.BindError answers for this route is left out of its errors"}
		case -1:
			return []string{"Validate of " + types.TypeString(form, types.RelativeTo(pkg.Types)) + " is not in a package this generator reads, so whether it answers with a borgo.Refuse is not known: what borgo.BindError answers for this route is left out of its errors"}
		}
	}
	sw.refused(400).shape(errorShape)
	if sw.bound || !sw.paged {
		// a body: too large, or not JSON. A route that only reads its page
		// from the query answers neither
		sw.refused(413).shape(errorShape)
		sw.refused(415).shape(errorShape)
	}
	if multipart {
		sw.refused(500).shape(errorShape)
	}
	if len(sw.validated) > 0 {
		shape := fieldsShape
		for _, form := range sw.validated {
			if rules, err := check.Compile(goType{form}); rules != nil || err != nil {
				shape = codesShape
			}
		}
		sw.refused(422).shape(shape)
	}
	return nil
}

// validateRefuses: 1 when the form's Validate holds a borgo.Refuse, 0 when
// it was read and holds none, or the form has no Validate; -1 when its body
// is out of reach
func validateRefuses(pkg *packages.Package, loader *helperLoader, form types.Type) int {
	obj, _, _ := types.LookupFieldOrMethod(form, true, pkg.Types, "Validate")
	fn, ok := obj.(*types.Func)
	if !ok {
		return 0
	}
	fn = fn.Origin()
	var body *ast.BlockStmt
	var info *types.Info
	switch {
	case fn.Pkg() == pkg.Types:
		for _, file := range pkg.Syntax {
			for _, d := range file.Decls {
				if fd, ok := d.(*ast.FuncDecl); ok && pkg.TypesInfo.Defs[fd.Name] == fn {
					body, info = fd.Body, pkg.TypesInfo
				}
			}
		}
	case fn.Pkg() != nil && loader.sameModule(fn.Pkg().Path()):
		if hp := loader.load(fn.Pkg().Path(), ""); hp != nil {
			if fd := hp.method(fn); fd != nil {
				body, info = fd.Body, hp.pkg.TypesInfo
			}
		}
	}
	if body == nil {
		return -1
	}
	found := 0
	ast.Inspect(body, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok {
			if name, _ := borgoFunc(info, call); name == "Refuse" {
				found = 1
			}
		}
		return true
	})
	return found
}

// method finds the declaration of a method in a package loaded on its own,
// by the name of its receiver's type and its own: the objects of two loads
// are not the same objects
func (hp *helperPkg) method(fn *types.Func) *ast.FuncDecl {
	sig, ok := fn.Type().(*types.Signature)
	if !ok || sig.Recv() == nil {
		return nil
	}
	want := receiverName(sig.Recv().Type())
	if want == "" {
		return nil
	}
	for _, file := range hp.pkg.Syntax {
		for _, d := range file.Decls {
			fd, ok := d.(*ast.FuncDecl)
			if !ok || fd.Recv == nil || len(fd.Recv.List) != 1 || fd.Name.Name != fn.Name() {
				continue
			}
			if def, ok := hp.pkg.TypesInfo.Defs[fd.Name].(*types.Func); ok {
				if s, ok := def.Type().(*types.Signature); ok && s.Recv() != nil && receiverName(s.Recv().Type()) == want {
					return fd
				}
			}
		}
	}
	return nil
}

// receiverName is the name of the type a method is declared on, T for T and
// for *T; "" for anything that has none
func receiverName(t types.Type) string {
	if p, ok := types.Unalias(t).(*types.Pointer); ok {
		t = p.Elem()
	}
	if named, ok := types.Unalias(t).(*types.Named); ok {
		return named.Obj().Name()
	}
	return ""
}

// refusalTypes renders what the walk saw, by status in order: the map
// api-routes.json carries, and the errors member of the route's entry in
// api-types.d.ts ("" for a route that refuses with nothing the code shows)
func (g *tsGen) refusalTypes(sw *statusWalker) (map[string]string, string) {
	if len(sw.refusals) == 0 {
		return nil, ""
	}
	codes := make([]int, 0, len(sw.refusals))
	for code := range sw.refusals {
		codes = append(codes, code)
	}
	sort.Ints(codes)
	out := make(map[string]string, len(codes))
	members := make([]string, 0, len(codes))
	for _, code := range codes {
		r := sw.refusals[code]
		ts := "unknown"
		if !r.opaque {
			var u union
			for _, t := range r.bodies {
				// written through an any: the unaddressable shape, as a response
				u.add(g.tsType(t, site{}))
			}
			for _, shape := range r.shapes {
				u.add(tsRef{ts: shape})
			}
			switch {
			case u.empty() && r.text:
				// text is no JSON: ApiError.json() answers undefined
				ts = "undefined"
			case u.empty():
				// a bare w.WriteHeader(status): whether a body follows it is
				// not something the walk says
			case r.text:
				ts = u.String() + " | undefined"
			default:
				ts = u.String()
			}
		}
		out[strconv.Itoa(code)] = ts
		members = append(members, strconv.Itoa(code)+": "+ts)
	}
	return out, "errors: { " + strings.Join(members, "; ") + " }"
}
