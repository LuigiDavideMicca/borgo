package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/check"
	"golang.org/x/tools/go/packages"
)

// The `check:"..."` tags of the forms, read once here: refused where they
// cannot be enforced, written to api-routes.json and, for the browser, to
// .borgo/rules.ts. What a tag means is internal/check's, which borgo.BindValid
// runs.

// goType is a go/types type as internal/check reads it
type goType struct{ types.Type }

var goKinds = map[types.BasicKind]reflect.Kind{
	types.Bool: reflect.Bool, types.String: reflect.String,
	types.Int: reflect.Int, types.Int8: reflect.Int8, types.Int16: reflect.Int16, types.Int32: reflect.Int32, types.Int64: reflect.Int64,
	types.Uint: reflect.Uint, types.Uint8: reflect.Uint8, types.Uint16: reflect.Uint16, types.Uint32: reflect.Uint32, types.Uint64: reflect.Uint64,
	types.Uintptr: reflect.Uintptr, types.Float32: reflect.Float32, types.Float64: reflect.Float64, types.Complex64: reflect.Complex64, types.Complex128: reflect.Complex128,
}

func (t goType) Kind() reflect.Kind {
	switch u := t.Underlying().(type) {
	case *types.Basic:
		return goKinds[u.Kind()]
	case *types.Pointer:
		return reflect.Pointer
	case *types.Slice:
		return reflect.Slice
	case *types.Array:
		return reflect.Array
	case *types.Map:
		return reflect.Map
	case *types.Struct:
		return reflect.Struct
	case *types.Interface:
		return reflect.Interface
	case *types.Chan:
		return reflect.Chan
	case *types.Signature:
		return reflect.Func
	}
	return reflect.Invalid
}

func (t goType) named() *types.TypeName {
	if n, ok := types.Unalias(t.Type).(*types.Named); ok {
		return n.Obj()
	}
	return nil
}

func (t goType) Name() string {
	obj := t.named()
	if obj == nil || obj.Pkg() == nil {
		return ""
	}
	return obj.Pkg().Path() + "." + obj.Name()
}

func (t goType) String() string {
	return types.TypeString(t.Type, func(p *types.Package) string { return p.Name() })
}

// Key: two types declared in two functions print the same, and are not
func (t goType) Key() any {
	key := types.TypeString(types.Unalias(t.Type), nil)
	if obj := t.named(); obj != nil {
		key += fmt.Sprint(" ", obj.Pos())
	}
	return key
}

func (t goType) Elem() check.Type {
	return goType{t.Underlying().(interface{ Elem() types.Type }).Elem()}
}

func (t goType) Members() []check.Member {
	u := t.Underlying().(*types.Struct)
	out := make([]check.Member, u.NumFields())
	for i := range out {
		f := u.Field(i)
		out[i] = check.Member{Name: f.Name(), Tag: u.Tag(i), Exported: f.Exported(), Embedded: f.Embedded(), Type: goType{f.Type()}}
	}
	return out
}

func (t goType) HasMethod(name string) bool {
	obj, _, _ := types.LookupFieldOrMethod(t.Type, true, nil, name)
	_, ok := obj.(*types.Func)
	return ok
}

// rulesOf are the rules of a form, or the end of the run at pos
func rulesOf(form types.Type, pos token.Position) check.Rules {
	rules, err := check.Compile(goType{form})
	if err != nil {
		fail("%s: %v [BORGO_E7015]", pos, err)
	}
	return rules
}

// routeForms are the forms a route binds, for the rules of its body
type routeForms struct {
	types []types.Type
	rules check.Rules
	// bound through a type parameter: which form that is, a call says
	generic bool
	// and a call of a generic function names a type with check tags
	tagged bool
}

// called notes the type arguments of a call the walk follows
func (f *routeForms) called(info *types.Info, call *ast.CallExpr) {
	ast.Inspect(call.Fun, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok {
			for i := range info.Instances[id].TypeArgs.Len() {
				if rules, err := check.Compile(goType{info.Instances[id].TypeArgs.At(i)}); rules != nil || err != nil {
					f.tagged = true
				}
			}
		}
		return true
	})
}

func (f *routeForms) add(form types.Type, name string, pos token.Position) {
	if _, param := types.Unalias(form).(*types.TypeParam); param {
		f.generic = true
		return
	}
	for _, have := range f.types {
		if types.Identical(have, form) {
			return
		}
	}
	f.types = append(f.types, form)
	if name == "BindValid" || name == "Signup" {
		if rules := rulesOf(form, pos); rules != nil {
			f.rules = rules
		}
	}
}

// one is the rules of the route's body, and a note where the code does not
// say which they are: a page is told nothing rather than the wrong thing
func (f *routeForms) one() (check.Rules, string) {
	switch {
	case f.generic && f.tagged:
		return nil, "the form is bound through a type parameter, so which one it is is not read here: its check tags are enforced, and rules() has none for this route"
	case f.rules != nil && len(f.types) > 1:
		return nil, "the handler binds more than one form, so which one a body is for is decided at run time: the check tags are enforced, and rules() has none for this route"
	}
	return f.rules, ""
}

// refuseTaggedBinds ends the run at a Bind, BindMax or BindMultipart of a type
// with check tags, which none of them enforces: anywhere in the packages that
// were read, called or handed on as a value, and through a generic function
// of theirs that binds its type parameter. What is in no package that was
// read is refused by the binary, request by request (validate_tags.go)
func refuseTaggedBinds(pkgs []*packages.Package) {
	// the generic functions that hand a type parameter on to one of the three,
	// and which: by name, since two loads have two objects for one function
	binders := map[string]map[int]string{}
	each := func(found func(pkg *packages.Package, id *ast.Ident, arg types.Type, reader string)) {
		for _, pkg := range pkgs {
			for id, inst := range pkg.TypesInfo.Instances {
				fn, ok := pkg.TypesInfo.Uses[id].(*types.Func)
				if !ok || fn.Pkg() == nil {
					continue
				}
				into := binders[fn.Origin().FullName()]
				if fn.Pkg().Path() == borgoPath && (fn.Name() == "Bind" || fn.Name() == "BindMax" || strings.HasPrefix(fn.Name(), "BindMultipart")) {
					into = map[int]string{0: "borgo." + fn.Name()}
				}
				for i, reader := range into {
					if i < inst.TypeArgs.Len() {
						found(pkg, id, inst.TypeArgs.At(i), reader)
					}
				}
			}
		}
	}
	for again := true; again; {
		again = false
		each(func(pkg *packages.Package, id *ast.Ident, arg types.Type, reader string) {
			param, ok := types.Unalias(arg).(*types.TypeParam)
			if !ok {
				return
			}
			fn := enclosing(pkg, id)
			if fn == nil || fn.Signature().TypeParams().Len() <= param.Index() || fn.Signature().TypeParams().At(param.Index()) != param {
				return // a method's: its receiver says the type, out of sight here
			}
			name := fn.FullName()
			if binders[name][param.Index()] == "" {
				if binders[name] == nil {
					binders[name] = map[int]string{}
				}
				binders[name][param.Index()] = fn.Pkg().Name() + "." + fn.Name() + ", through " + reader
				again = true
			}
		})
	}
	var refused []string
	each(func(pkg *packages.Package, id *ast.Ident, arg types.Type, reader string) {
		if rules, err := check.Compile(goType{arg}); rules != nil || err != nil {
			refused = append(refused, fmt.Sprintf("%s: %s has check tags, and %s does not enforce them: a tag nobody checks is one somebody trusts; bind the form with borgo.BindValid, or take the tags away [BORGO_E7016]", pkg.Fset.Position(id.Pos()), goType{arg}, reader))
		}
	})
	if len(refused) > 0 {
		sort.Strings(refused)
		fail("%s", strings.Join(refused, "\n"))
	}
}

// enclosing is the function whose declaration holds the identifier
func enclosing(pkg *packages.Package, id *ast.Ident) *types.Func {
	for _, file := range pkg.Syntax {
		if id.Pos() < file.FileStart || id.Pos() >= file.FileEnd {
			continue
		}
		for _, d := range file.Decls {
			if fd, ok := d.(*ast.FuncDecl); ok && fd.Pos() <= id.Pos() && id.Pos() < fd.End() {
				fn, _ := pkg.TypesInfo.Defs[fd.Name].(*types.Func)
				return fn
			}
		}
	}
	return nil
}

// fieldNames is the TypeScript union of the names checkField takes: the
// fields with a rule, and the ones inside them by their way there
func fieldNames(rules check.Rules, at string) []string {
	var out []string
	for _, r := range rules {
		name := at + strings.ReplaceAll(r.Name, "$", `\$`)
		out = append(out, "`"+name+"`")
		inside := name + "."
		if r.Kind == "objects" {
			inside = name + "[${number}]."
		}
		out = append(out, fieldNames(r.Fields, inside)...)
	}
	return out
}

// writeRules writes .borgo/rules.ts, one route a line: the build of the pages
// leaves out the lines no page asks for (packages/borgo/src/rules-table.ts)
func writeRules(root string, records []routeRecord) {
	path := filepath.Join(root, ".borgo", "rules.ts")
	var names, table strings.Builder
	n := 0
	for _, r := range records {
		if r.Rules == nil {
			continue
		}
		n++
		raw, err := json.Marshal(r.Rules)
		if err != nil {
			fail("rules.ts: %v", err)
		}
		fmt.Fprintf(&names, "  %s: %s;\n", tsString(r.Pattern), strings.Join(fieldNames(r.Rules, ""), " | "))
		fmt.Fprintf(&table, "  %s: %s,\n", tsString(r.Pattern), raw)
	}
	if n == 0 {
		os.Remove(path)
		return
	}
	writeIfChanged(path, `// generated by borgogen - do not edit
//
// The check tags of the structs the routes bind, for a page to ask before it
// sends. A courtesy to who is typing: Go enforces the same tags on every
// request, and its answer is the one that counts.
import { routeRules, type RouteRules, type Rules } from "borgo-framework/rules";

type Fields = {
`+names.String()+`};

const table: Partial<Record<keyof Fields, Rules>> = {
`+table.String()+`};

export const rules = <Route extends keyof Fields>(route: Route): RouteRules<Fields[Route]> => routeRules(table[route], route);
`)
	fmt.Printf("borgogen: the rules of %d routes -> .borgo/rules.ts\n", n)
}

// The bridge is what this build and another have to agree on to talk: twelve
// hex digits of a hash over the routes, the shapes that cross them - the
// bodies, the refusals, the query, the exports, the events of the topics - and
// the rules. Not over what is neither: names of Go types and functions, files,
// lines, comments, the order fields are declared in.
type bridgeText struct {
	// the body of each declared type by its name, and the number each was given
	defs map[string]string
	seen map[string]int
	out  strings.Builder
	todo []string
}

var (
	defName  = regexp.MustCompile(`(?m)^export (?:interface|type) ([\p{L}_$][\p{L}\p{Nd}_$]*)(?: = | )`)
	tsWord   = regexp.MustCompile(`"(?:[^"\\]|\\.)*"|[\p{L}_$][\p{L}\p{Nd}_$]*(?:\??:)?`)
	tsRemark = regexp.MustCompile(`(?m)^\s*//.*\n`)
)

func newBridgeText(defs []string) *bridgeText {
	b := &bridgeText{defs: map[string]string{}, seen: map[string]int{}}
	for _, def := range defs {
		def = tsRemark.ReplaceAllString(def, "")
		at := defName.FindStringSubmatchIndex(def)
		if at == nil {
			continue
		}
		body := def[at[1]:]
		if strings.HasPrefix(body, "{") {
			// an interface has a field a line, and their order is nobody's
			lines := strings.Split(body, "\n")
			sort.Strings(lines)
			body = strings.Join(lines, "\n")
		}
		b.defs[def[at[2]:at[3]]] = body
	}
	return b
}

// say writes a line with every declared type by its number, and the types it
// names for the first time after it
func (b *bridgeText) say(line string) {
	number := func(text string) string {
		return tsWord.ReplaceAllStringFunc(text, func(word string) string {
			if _, declared := b.defs[word]; !declared {
				return word
			}
			if b.seen[word] == 0 {
				b.seen[word] = len(b.seen) + 1
				b.todo = append(b.todo, word)
			}
			return fmt.Sprintf("#%d", b.seen[word])
		})
	}
	b.out.WriteString(number(line) + "\n")
	for len(b.todo) > 0 {
		name := b.todo[0]
		b.todo = b.todo[1:]
		fmt.Fprintf(&b.out, "#%d %s\n", b.seen[name], number(b.defs[name]))
	}
}

func (b *bridgeText) sum() string {
	sum := sha256.Sum256([]byte(b.out.String()))
	return hex.EncodeToString(sum[:6])
}

func bridgeOf(defs []string, records []routeRecord, exports string, topics []string, events map[string]string) string {
	b := newBridgeText(defs)
	for _, r := range records {
		rules, _ := json.Marshal(r.Rules)
		b.say(fmt.Sprintf("%q multipart=%t query=%q rules=%s", r.Pattern, r.Multipart, r.Query, rules))
		b.say("request " + r.Request)
		b.say("response " + r.Response)
		for _, status := range sortedKeysOf(r.Errors) {
			b.say(status + " " + r.Errors[status])
		}
	}
	for _, line := range strings.Split(exports, "\n") {
		if strings.HasPrefix(line, "  ") {
			b.say("export" + line)
		}
	}
	for _, topic := range topics {
		b.say(fmt.Sprintf("topic %q ", topic) + events[topic])
	}
	return b.sum()
}

func sortedKeysOf(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
