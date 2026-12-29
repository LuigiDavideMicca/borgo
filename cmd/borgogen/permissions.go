package main

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"os"
	"regexp"
	"sort"
	"strings"

	"golang.org/x/tools/go/packages"
)

// The app's permission check (docs/design/permissions.md): the actions the
// api package declares with borgo.NewAction and borgo.NewActionOn, and the
// one function that carries //borgo:permit. Both go into the generated
// mounting; the names go into interface Permissions of api-types.d.ts, where
// can() and requires() read them. An app that has neither gets the files it
// always got.
//
// Every mistake fails the run: an authorization that is silently not
// mounted is one that silently does not happen.

// actionDecl is one declared action: the variable, the name TypeScript uses,
// and whether it is asked about one thing
type actionDecl struct {
	variable string
	name     string
	on       bool
	pos      token.Position
}

type permissionDecl struct {
	// the function's name, "" in an app without one
	decide string
	// the one that takes many resources, "" for none
	each    string
	actions []actionDecl
}

func (p permissionDecl) action(variable string) *actionDecl {
	for i := range p.actions {
		if p.actions[i].variable == variable {
			return &p.actions[i]
		}
	}
	return nil
}

// routePermit is the permit= of a directive, with its on=
type routePermit struct {
	action actionDecl
	// the wildcard that holds the resource's id, "" for an action on nothing
	on string
}

func (p *routePermit) wrap(qualifier, handler string) string {
	if p == nil {
		return handler
	}
	if p.on == "" {
		return fmt.Sprintf("%s.Permit(%s)(%s)", qualifier, p.action.variable, handler)
	}
	return fmt.Sprintf("%s.Permit(%s, %q)(%s)", qualifier, p.action.variable, p.on, handler)
}

func (p *routePermit) record() string {
	if p == nil {
		return ""
	}
	return p.action.name
}

const (
	permitSig     = "func(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error)"
	permitEachSig = "func(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error)"
	permitHelp    = "permit= names an action this package declares, as in permit=DeleteTask, and on= the wildcard of the path that holds the id of what the action is on, as in on=id"
)

var (
	permitRe      = regexp.MustCompile(`^//borgo:permit\s*$`)
	permitEachRe  = regexp.MustCompile(`^//borgo:permit-each\s*$`)
	loosePermitRe = regexp.MustCompile(`^//\s*borgo:permit\b`)
	// what borgo.NewAction takes; borgo panics at boot on any other
	actionNameRe = regexp.MustCompile(`^[a-z0-9_-]+(\.[a-z0-9_-]+)*$`)
	wildcardRe   = regexp.MustCompile(`\{([A-Za-z_][A-Za-z0-9_]*)(\.\.\.)?\}`)
)

func collectPermissions(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl) permissionDecl {
	p := permissionDecl{actions: collectActions(pkg)}
	var at, eachAt token.Position
	attached := map[*ast.Comment]bool{}
	fns := make([]*types.Func, 0, len(decls))
	for fn := range decls {
		fns = append(fns, fn)
	}
	sort.Slice(fns, func(i, j int) bool { return decls[fns[i]].Pos() < decls[fns[j]].Pos() })
	for _, fn := range fns {
		decl := decls[fn]
		if decl.Doc == nil {
			continue
		}
		for _, comment := range decl.Doc.List {
			pos := pkg.Fset.Position(comment.Pos())
			if permitEachRe.MatchString(comment.Text) {
				attached[comment] = true
				if !isPermitSig(fn, "[]string", "[]bool") {
					fail("%s: //borgo:permit-each on %s, which is not a %s [BORGO_E7011]", pos, fn.Name(), permitEachSig)
				}
				if p.each != "" {
					fail("%s: //borgo:permit-each on %s, and on %s at %s: an app has one [BORGO_E7011]", pos, fn.Name(), p.each, eachAt)
				}
				p.each, eachAt = fn.Name(), pos
				continue
			}
			if !permitRe.MatchString(comment.Text) {
				continue
			}
			attached[comment] = true
			if !isPermitSig(fn, "string", "bool") {
				fail("%s: //borgo:permit on %s, which is not a %s [BORGO_E7011]", pos, fn.Name(), permitSig)
			}
			if p.decide != "" {
				fail("%s: //borgo:permit on %s, and on %s at %s: an app has one decision, which every door asks [BORGO_E7011]", pos, fn.Name(), p.decide, at)
			}
			p.decide, at = fn.Name(), pos
		}
	}
	for _, file := range pkg.Syntax {
		for _, group := range file.Comments {
			for _, comment := range group.List {
				if !attached[comment] && loosePermitRe.MatchString(comment.Text) {
					fail("%s: %q is not the directive of any function: write //borgo:permit (or //borgo:permit-each), alone and with no space, in the comment right above the function that decides [BORGO_E7011]", pkg.Fset.Position(comment.Pos()), comment.Text)
				}
			}
		}
	}
	if p.decide == "" && p.each != "" {
		fail("%s: //borgo:permit-each on %s, and no function carries //borgo:permit: the one for many is a form of the decision, which a route and a guard ask about one thing [BORGO_E7011]", eachAt, p.each)
	}
	if p.decide == "" && len(p.actions) > 0 {
		fail("%s: the action %s is declared and nothing decides about it, so every question is denied: write %s with //borgo:permit above it [BORGO_E7011]", p.actions[0].pos, p.actions[0].name, permitSig)
	}
	return p
}

// resource is the type of the last parameter, answer the one of the first result
func isPermitSig(fn *types.Func, resource, answer string) bool {
	sig, _ := fn.Type().(*types.Signature)
	if sig == nil || sig.Recv() != nil || sig.TypeParams().Len() != 0 || sig.Variadic() || sig.Params().Len() != 4 || sig.Results().Len() != 2 {
		return false
	}
	for i, want := range []string{"context.Context", borgoPath + ".Subject", borgoPath + ".Action", resource} {
		if types.Unalias(sig.Params().At(i).Type()).String() != want {
			return false
		}
	}
	return sig.Results().At(0).Type().String() == answer && sig.Results().At(1).Type().String() == "error"
}

// collectActions reads the declared actions. An action made anywhere but in
// a package-level var with a constant name could not be mounted or named in
// TypeScript, and fails the run
func collectActions(pkg *packages.Package) []actionDecl {
	var out []actionDecl
	declared := map[*ast.CallExpr]bool{}
	for _, file := range pkg.Syntax {
		for _, d := range file.Decls {
			gen, ok := d.(*ast.GenDecl)
			if !ok || gen.Tok != token.VAR {
				continue
			}
			for _, spec := range gen.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok || len(vs.Names) != len(vs.Values) {
					continue
				}
				for i, value := range vs.Values {
					call, ok := ast.Unparen(value).(*ast.CallExpr)
					if !ok {
						continue
					}
					made, _ := borgoFunc(pkg.TypesInfo, call)
					if made != "NewAction" && made != "NewActionOn" || len(call.Args) != 1 {
						continue
					}
					pos := pkg.Fset.Position(call.Pos())
					name, constant := constString(pkg, call.Args[0])
					if !constant || !actionNameRe.MatchString(name) || len(name) > 100 {
						fail("%s: borgo.%s wants a constant name of lower case letters, digits, - and _, in parts joined by a dot, as in \"tasks.delete\" [BORGO_E7012]", pos, made)
					}
					if vs.Names[i].Name == "_" {
						fail("%s: the action %q is given to _, and nothing can ask about it: give it a name [BORGO_E7012]", pos, name)
					}
					for _, prev := range out {
						if prev.name == name {
							fail("%s: the action %q is already declared by %s at %s [BORGO_E7012]", pos, name, prev.variable, prev.pos)
						}
					}
					declared[call] = true
					out = append(out, actionDecl{variable: vs.Names[i].Name, name: name, on: made == "NewActionOn", pos: pos})
				}
			}
		}
	}
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || declared[call] {
				return true
			}
			if made, _ := borgoFunc(pkg.TypesInfo, call); made == "NewAction" || made == "NewActionOn" {
				fail("%s: an action is declared as a package-level variable of its own - var DeleteTask = borgo.%s(\"tasks.delete\") - or it is not mounted and has no type [BORGO_E7012]", pkg.Fset.Position(call.Pos()), made)
			}
			return true
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].name < out[j].name })
	return out
}

// routePermitOf reads permit= and on= of one directive
func routePermitOf(perms permissionDecl, pos token.Position, pattern, permit, on string, crossSite bool) *routePermit {
	action := perms.action(permit)
	if action == nil {
		known := make([]string, 0, len(perms.actions))
		for _, a := range perms.actions {
			known = append(known, a.variable)
		}
		declares := "this package declares none"
		if len(known) > 0 {
			declares = "this package declares " + strings.Join(known, ", ")
		}
		fail("%s: //borgo:route %q: permit=%s is not an action: %s; %s [BORGO_E7010]", pos, pattern, permit, declares, permitHelp)
	}
	if crossSite {
		fail("%s: //borgo:route %q: a cross-site route is lent no session, so permit=%s would ask about nobody [BORGO_E7010]", pos, pattern, permit)
	}
	if !action.on {
		if on != "" {
			fail("%s: //borgo:route %q: %s is on nothing in particular, and on=%s names a resource: declare the action with borgo.NewActionOn, or drop on= [BORGO_E7010]", pos, pattern, permit, on)
		}
		return &routePermit{action: *action}
	}
	if on == "" {
		fail("%s: //borgo:route %q: %s is on one thing, and the route does not say which: add on= with the wildcard of the path that holds its id, as in on=id [BORGO_E7010]", pos, pattern, permit)
	}
	for _, m := range wildcardRe.FindAllStringSubmatch(pattern, -1) {
		if m[1] == on {
			return &routePermit{action: *action, on: on}
		}
	}
	fail("%s: //borgo:route %q: on=%s names no wildcard of the path; %s [BORGO_E7010]", pos, pattern, on, permitHelp)
	return nil
}

// mounting is the call of the generated file, "" for an app without
func (p permissionDecl) mounting(qualifier string) string {
	if p.decide == "" {
		return ""
	}
	args := []string{p.decide}
	for _, a := range p.actions {
		args = append(args, a.variable)
	}
	out := fmt.Sprintf("\t%s.HandlePermissions(%s)\n", qualifier, strings.Join(args, ", "))
	if p.each != "" {
		out += fmt.Sprintf("\t%s.HandlePermissionsEach(%s)\n", qualifier, p.each)
	}
	return out
}

// permissionsTS is interface Permissions: the name, and whether a question
// about it names a resource
func (p permissionDecl) permissionsTS() string {
	if len(p.actions) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("  interface Permissions {\n")
	for _, a := range p.actions {
		fmt.Fprintf(&b, "    %s: %t;\n", tsString(a.name), a.on)
	}
	b.WriteString("  }\n")
	return b.String()
}

// refusePackagePermit: a mounted package's //borgo:permit, or its action,
// would decide for the app that mounts it
func refusePackagePermit(pkg *packages.Package) {
	for _, file := range pkg.Syntax {
		for _, group := range file.Comments {
			for _, comment := range group.List {
				if loosePermitRe.MatchString(comment.Text) {
					fail("%s: //borgo:permit in a package the app mounts: the decision is the app's own, in its api package [BORGO_E7011]", pkg.Fset.Position(comment.Pos()))
				}
			}
		}
	}
}

func warnUnusedDecision(p permissionDecl) {
	if p.decide != "" && len(p.actions) == 0 {
		fmt.Fprintf(os.Stderr, "borgogen: warning: %s decides, and api/ declares no action: declare one with borgo.NewAction\n", p.decide)
	}
}

// guardedRoutes is what the generated file says it mounts guards for: the
// boot, and borgo check, hold a directive of permit= or limit= against it
// (route_attributes.go), or one written since is a route that is open
func guardedRoutes(qualifier string, routes []route) string {
	var out []string
	for _, r := range routes {
		// one of TypeScript's has no directive to be held against: the render
		// service answers to the guards the front was built with, or not at all
		if r.permit == nil && r.limit == nil || r.ts != nil {
			continue
		}
		attrs := append([]string(nil), r.attrs...)
		sort.Strings(attrs)
		out = append(out, fmt.Sprintf("%q", strings.Join(append(strings.Fields(r.pattern), attrs...), " ")))
	}
	if len(out) == 0 {
		return ""
	}
	return fmt.Sprintf("\t%s.ExpectAttributes(%s)\n", qualifier, strings.Join(out, ", "))
}
