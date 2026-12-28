package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/tools/go/packages"
)

// The app's tenants (docs/design/tenancy.md): the one function that carries
// //borgo:tenant, from a host name to a tenant, and the one that carries
// //borgo:tenant-by-id. Both go into the generated mounting; the type of the
// public configuration goes into interface TenantTypes of api-types.d.ts,
// where useTenant() and a loader's tenant read it. An app that has neither
// gets the files it always got.

type tenantDecl struct {
	// the functions' names, "" for none
	byHost, byID string
	at           token.Position
	// the public configuration
	public types.Type
}

const (
	tenantSig     = "func(ctx context.Context, host string) (borgo.Tenant[Public, Private], error)"
	tenantByIDSig = "func(ctx context.Context, id string) (borgo.Tenant[Public, Private], error)"
)

var (
	tenantRe      = regexp.MustCompile(`^//borgo:tenant\s*$`)
	tenantByIDRe  = regexp.MustCompile(`^//borgo:tenant-by-id\s*$`)
	looseTenantRe = regexp.MustCompile(`^//\s*borgo:tenant\b`)
)

func collectTenants(pkg *packages.Package, decls map[*types.Func]*ast.FuncDecl) tenantDecl {
	var t tenantDecl
	var byIDAt token.Position
	var byIDResult types.Type
	var byHostResult types.Type
	attached := map[*ast.Comment]bool{}
	for fn, decl := range decls {
		if decl.Doc == nil {
			continue
		}
		for _, comment := range decl.Doc.List {
			pos := pkg.Fset.Position(comment.Pos())
			switch {
			case tenantRe.MatchString(comment.Text):
				attached[comment] = true
				result := tenantResult(fn)
				if result == nil {
					fail("%s: //borgo:tenant on %s, which is not a %s [BORGO_E7013]", pos, fn.Name(), tenantSig)
				}
				if t.byHost != "" {
					fail("%s: //borgo:tenant on %s, and on %s at %s: an app has one answer to whose a host is [BORGO_E7013]", pos, fn.Name(), t.byHost, t.at)
				}
				t.byHost, t.at, t.public, byHostResult = fn.Name(), pos, result.TypeArgs().At(0), result
			case tenantByIDRe.MatchString(comment.Text):
				attached[comment] = true
				result := tenantResult(fn)
				if result == nil {
					fail("%s: //borgo:tenant-by-id on %s, which is not a %s [BORGO_E7013]", pos, fn.Name(), tenantByIDSig)
				}
				if t.byID != "" {
					fail("%s: //borgo:tenant-by-id on %s, and on %s at %s: an app has one [BORGO_E7013]", pos, fn.Name(), t.byID, byIDAt)
				}
				t.byID, byIDAt, byIDResult = fn.Name(), pos, result
			}
		}
	}
	for _, file := range pkg.Syntax {
		for _, group := range file.Comments {
			for _, comment := range group.List {
				if !attached[comment] && looseTenantRe.MatchString(comment.Text) {
					fail("%s: %q is not the directive of any function: write //borgo:tenant (or //borgo:tenant-by-id), alone and with no space, in the comment right above the function that answers [BORGO_E7013]", pkg.Fset.Position(comment.Pos()), comment.Text)
				}
			}
		}
	}
	if t.byID != "" && t.byHost == "" {
		fail("%s: //borgo:tenant-by-id on %s, and no function carries //borgo:tenant: a request is decided by its host [BORGO_E7013]", byIDAt, t.byID)
	}
	if t.byID != "" && !types.Identical(byHostResult, byIDResult) {
		fail("%s: %s answers a %s and %s a %s: a job reads the same configuration a request does [BORGO_E7013]", byIDAt, t.byID, byIDResult, t.byHost, byHostResult)
	}
	return t
}

// tenantResult is the borgo.Tenant a function answers, nil for one of another shape
func tenantResult(fn *types.Func) *types.Named {
	sig, _ := fn.Type().(*types.Signature)
	if sig == nil || sig.Recv() != nil || sig.TypeParams().Len() != 0 || sig.Variadic() || sig.Params().Len() != 2 || sig.Results().Len() != 2 {
		return nil
	}
	if types.Unalias(sig.Params().At(0).Type()).String() != "context.Context" || sig.Params().At(1).Type().String() != "string" || sig.Results().At(1).Type().String() != "error" {
		return nil
	}
	named, _ := types.Unalias(sig.Results().At(0).Type()).(*types.Named)
	if named == nil || named.Obj().Name() != "Tenant" || named.Obj().Pkg() == nil || named.Obj().Pkg().Path() != borgoPath || named.TypeArgs().Len() != 2 {
		return nil
	}
	return named
}

// the calls that name no tenant, and the one each is instead
var unnamedCalls = map[string]string{
	"Push": "PushIn", "PushEach": "PushEachIn", "Revalidate": "RevalidateIn", "RevalidateTag": "RevalidateTagIn",
	"Subscribers": "SubscribersIn", "SubscriberCount": "SubscriberCountIn", "Forget": "ForgetIn",
	"Disconnect": "DisconnectIn", "ForgetFor": "ForgetForIn", "ForgetReaders": "ForgetReadersIn",
}

// the same of an SSEHub's methods
var unnamedHubCalls = map[string]string{"Publish": "PublishIn", "Subscribers": "SubscribersIn", "Forget": "ForgetIn"}

// refuseUnnamedCalls: in an app with tenants these answer an error at run
// time, or log one; here they are a line to change
func (t tenantDecl) refuseUnnamedCalls(pkg *packages.Package) {
	if t.byHost == "" {
		return
	}
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok {
				name, at := borgoFunc(pkg.TypesInfo, call)
				instead, on := unnamedCalls[name], "borgo."
				if at != nil {
					if fn, ok := pkg.TypesInfo.Uses[at].(*types.Func); ok && fn.Signature().Recv() != nil {
						instead = ""
						if strings.HasSuffix(fn.Signature().Recv().Type().String(), ".SSEHub") {
							instead, on = unnamedHubCalls[name], "SSEHub."
						}
					}
				}
				if instead != "" {
					fail("%s: %s%s names no tenant, and the app has them: %s%s takes the context that does - the request's, borgo.InTenant's or borgo.AcrossTenants' [BORGO_E7013]", pkg.Fset.Position(call.Pos()), on, name, on, instead)
				}
			}
			return true
		})
	}
}

// requireByID: whatever works for a tenant with no request at hand names it by
// its id - a job, borgo.InTenant - and needs the function that finds it, or a
// tenant that was removed is worked for all the same. Looked for in api/ and
// in every package of the app it reaches, since jobs are often one of those.
// Asked of the go command only by an app with tenants and without the function
func (t tenantDecl) requireByID(root, api string) {
	if t.byHost == "" || t.byID != "" {
		return
	}
	list := exec.Command("go", "list", "-e", "-deps", "-json=ImportPath,Dir,GoFiles,Module", "./api")
	list.Dir = root
	out, err := list.Output()
	if err != nil {
		fail("borgogen: the packages of the app could not be listed: %v", err)
	}
	type listed struct {
		ImportPath, Dir string
		GoFiles         []string
		Module          *struct{ Main bool }
	}
	for dec := json.NewDecoder(bytes.NewReader(out)); ; {
		var pkg listed
		if dec.Decode(&pkg) != nil {
			return
		}
		// borgo's own are no app's, where borgo is the module being built
		own := pkg.ImportPath == borgoPath || strings.HasPrefix(pkg.ImportPath, borgoPath+"/") && !strings.HasPrefix(pkg.ImportPath, strings.TrimSuffix(api, "/api")+"/")
		if pkg.Module == nil || !pkg.Module.Main || own {
			continue
		}
		for _, name := range pkg.GoFiles {
			if what, at := tenantByIDUse(filepath.Join(pkg.Dir, name)); what != "" {
				fail("%s: %s, and no function of api/ carries //borgo:tenant-by-id: work that has no request names its tenant by id, and without the function one that was removed would be worked for as if it were still there. Write %s [BORGO_E7014]", at, what, tenantByIDSig)
			}
		}
	}
}

// tenantByIDUse is what in a file works for a tenant by its id, "" for nothing
func tenantByIDUse(path string) (what string, at token.Position) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, path, nil, 0)
	if err != nil {
		return "", at
	}
	borgo := ""
	for _, imp := range file.Imports {
		switch strings.Trim(imp.Path.Value, `"`) {
		case borgoPath + "/jobs":
			return "borgo/jobs is used, and a job runs with the tenant it was queued for", fset.Position(imp.Pos())
		case borgoPath:
			if borgo = "borgo"; imp.Name != nil {
				borgo = imp.Name.Name
			}
		}
	}
	ast.Inspect(file, func(n ast.Node) bool {
		if sel, ok := n.(*ast.SelectorExpr); ok && what == "" && borgo != "" && sel.Sel.Name == "InTenant" {
			if on, ok := sel.X.(*ast.Ident); ok && on.Name == borgo {
				what, at = "borgo.InTenant names a tenant by its id", fset.Position(sel.Pos())
			}
		}
		return true
	})
	return what, at
}

func (t tenantDecl) mounting(qualifier string) string {
	if t.byHost == "" {
		return ""
	}
	out := fmt.Sprintf("\t%s.HandleTenants(%s)\n", qualifier, t.byHost)
	if t.byID != "" {
		out += fmt.Sprintf("\t%s.HandleTenantsByID(%s)\n", qualifier, t.byID)
	}
	return out
}

// typeTS is the public configuration in TypeScript; before the definitions it
// may add are written
func (t tenantDecl) typeTS(gen *tsGen) string {
	if t.byHost == "" {
		return ""
	}
	return gen.tsType(t.public, site{}).String()
}

func tenantTypesTS(public string) string {
	if public == "" {
		return ""
	}
	return "  interface TenantTypes {\n    data: " + strings.TrimSpace(public) + ";\n  }\n"
}

// write tells the render service and borgo export, which read no Go, that the
// app has tenants
func (t tenantDecl) write(root string) {
	path := filepath.Join(root, ".borgo", "tenants.json")
	if t.byHost == "" {
		os.Remove(path)
		return
	}
	writeIfChanged(path, "{\"tenants\":true}\n")
}

// refusePackageTenants: a mounted package's //borgo:tenant would decide for
// the app that mounts it
func refusePackageTenants(pkg *packages.Package) {
	for _, file := range pkg.Syntax {
		for _, group := range file.Comments {
			for _, comment := range group.List {
				if looseTenantRe.MatchString(comment.Text) {
					fail("%s: //borgo:tenant in a package the app mounts: whose a host is, is the app's own to say, in its api package [BORGO_E7013]", pkg.Fset.Position(comment.Pos()))
				}
			}
		}
	}
}
