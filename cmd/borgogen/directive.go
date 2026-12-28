package main

import (
	"fmt"
	"go/token"
	"go/types"
	"strconv"
	"strings"
	"time"

	"golang.org/x/tools/go/packages"
)

// The grammar of //borgo:route since 2.0:
//
//	//borgo:route METHOD /path [attribute]...
//
// An attribute is a word after the path, in any order, each at most once:
//
//	cross-site        the route takes a POST from any site: mounted with
//	                  borgo.HandleCrossSite (1.6)
//	limit=N/duration  one client is answered at most N times in the
//	                  duration, as time.ParseDuration reads it: 5/1m,
//	                  100/1h, 3/30s. Mounted inside borgo.Limit
//	by=name           with limit: what a request is counted under, a
//	                  func(*http.Request) string of the api package. The
//	                  client's address when left out (borgo.ByClient)
//	permit=Name       the app's decision about this action comes before the
//	                  handler: borgo.Permit (permissions.go)
//	on=name           with permit: the wildcard of the path that holds the
//	                  id of what the action is on
//	store=name        with limit: where the count is kept, a variable of
//	                  the api package that is a borgo.LimitStore. This
//	                  process's memory when left out
//
// The generated mounting calls borgo's own Limit, LimitWith and
// HandleCrossSite: the directive declares, and the code that enforces is the
// one a hand-written registration would call. The handler stays the declared
// function, so its types are read as any other's - which a route mounted by
// hand as borgo.Limit(...)(h) does not get.
//
// A word that is none of these fails the run with the directive's file and
// line, before anything is written.

// routeLimit is the limit= of a directive, with its by= and store=
type routeLimit struct {
	most  int
	per   time.Duration
	by    string
	store string
	// the limit's name in a store: the pattern, in the letters a name takes
	name string
}

// limitRecord is a routeLimit in api-routes.json
type limitRecord struct {
	Most int `json:"most"`
	// as time.Duration prints it: "1m0s"
	Per   string `json:"per"`
	By    string `json:"by,omitempty"`
	Store string `json:"store,omitempty"`
}

func (l *routeLimit) record() *limitRecord {
	if l == nil {
		return nil
	}
	return &limitRecord{Most: l.most, Per: l.per.String(), By: l.by, Store: l.store}
}

// wrap is the handler as the mounting hands it over: inside the limit's
// wrapper when the route declares one
func (l *routeLimit) wrap(qualifier, handler string) string {
	if l == nil {
		return handler
	}
	if l.store == "" {
		by := "nil"
		if l.by != "" {
			by = l.by
		}
		// the duration as its nanoseconds: an untyped constant is a
		// time.Duration where one is wanted, and the file imports nothing more
		return fmt.Sprintf("%s.Limit(%d, %d /* %s */, %s)(%s)", qualifier, l.most, int64(l.per), l.per, by, handler)
	}
	key := ""
	if l.by != "" {
		key = ", Key: " + l.by
	}
	return fmt.Sprintf("%s.LimitWith(%s.LimitOptions{Most: %d, Per: %d /* %s */%s, Store: %s, Name: %q})(%s)",
		qualifier, qualifier, l.most, int64(l.per), l.per, key, l.store, l.name, handler)
}

// splitDirective parts the text of a //borgo:route into its pattern and the
// attributes after it. The pattern is the method, the blanks after it as
// they are written - net/http takes any run of them, and the pattern is the
// route's key - and the path; every word after the path is an attribute
func splitDirective(text string) (pattern string, attrs []string) {
	text = strings.TrimSpace(text)
	end := strings.IndexAny(text, " \t")
	if end < 0 {
		return text, nil
	}
	rest := text[end:]
	path := strings.TrimLeft(rest, " \t")
	if !strings.HasPrefix(path, "/") {
		// no path where one belongs: the pattern check says what is wanted
		return text, nil
	}
	pathEnd := strings.IndexAny(path, " \t")
	if pathEnd < 0 {
		return text, nil
	}
	return text[:len(text)-len(path)+pathEnd], strings.Fields(path[pathEnd:])
}

const attributeHelp = "a route takes cross-site, limit=N/duration (limit=5/1m), with a limit by=<func> and store=<var>, permit=<Action>, and with it on=<wildcard>"

// routeAttributes reads the attributes of one directive, and fails the run
// on one it cannot read, with the directive's position
func routeAttributes(pkg *packages.Package, permissions permissionDecl, pos token.Position, pattern string, attrs []string) (crossSite bool, limit *routeLimit, permit *routePermit) {
	seen := map[string]bool{}
	var by, store, action, on string
	for _, attr := range attrs {
		name, value, valued := strings.Cut(attr, "=")
		if seen[name] {
			fail("%s: //borgo:route %q: %s is written twice [BORGO_E7001]", pos, pattern, name)
		}
		seen[name] = true
		switch {
		case name == "cross-site" && !valued:
			crossSite = true
		case name == "limit" && valued:
			limit = parseLimit(pos, pattern, value)
		case name == "by" && valued:
			by = value
		case name == "store" && valued:
			store = value
		case name == "permit" && value != "":
			action = value
		case name == "on" && value != "":
			on = value
		case name == "cross-site" || name == "limit" || name == "by" || name == "store" || name == "permit" || name == "on":
			fail("%s: //borgo:route %q: %q is not how %s is written; %s [BORGO_E7002]", pos, pattern, attr, name, attributeHelp)
		default:
			fail("%s: //borgo:route %q: unknown attribute %q; %s [BORGO_E7003]", pos, pattern, attr, attributeHelp)
		}
	}
	if action != "" {
		permit = routePermitOf(permissions, pos, pattern, action, on, crossSite)
	} else if on != "" {
		fail("%s: //borgo:route %q: on= says what an action is on, and this route declares no permit=; %s [BORGO_E7010]", pos, pattern, attributeHelp)
	}
	if limit == nil {
		if seen["by"] || seen["store"] {
			fail("%s: //borgo:route %q: by= and store= say how a limit counts, and this route declares no limit=; %s [BORGO_E7004]", pos, pattern, attributeHelp)
		}
		return crossSite, nil, permit
	}
	if seen["by"] {
		limit.by = limitKeyFunc(pkg, pos, pattern, by)
	}
	if seen["store"] {
		limit.store = limitStoreVar(pkg, pos, pattern, store)
		limit.name = limitName(pattern)
	}
	return crossSite, limit, permit
}

func parseLimit(pos token.Position, pattern, value string) *routeLimit {
	count, window, ok := strings.Cut(value, "/")
	most, err := strconv.Atoi(count)
	if !ok || err != nil || most <= 0 {
		fail("%s: //borgo:route %q: limit=%s: want limit=N/duration with N a positive whole number, as in limit=5/1m [BORGO_E7005]", pos, pattern, value)
	}
	per, err := time.ParseDuration(window)
	if err != nil || per <= 0 {
		fail("%s: //borgo:route %q: limit=%s: %q is not a positive duration as Go writes one - 30s, 1m, 1h30m - as in limit=5/1m [BORGO_E7005]", pos, pattern, value, window)
	}
	return &routeLimit{most: most, per: per}
}

// limitKeyFunc checks that by= names a func(*http.Request) string of the
// api package
func limitKeyFunc(pkg *packages.Package, pos token.Position, pattern, name string) string {
	fn, ok := pkg.Types.Scope().Lookup(name).(*types.Func)
	if ok {
		sig, _ := fn.Type().(*types.Signature)
		ok = sig != nil && sig.Recv() == nil && sig.TypeParams().Len() == 0 && sig.Params().Len() == 1 && sig.Results().Len() == 1 &&
			sig.Params().At(0).Type().String() == "*net/http.Request" && types.Identical(sig.Results().At(0).Type(), types.Typ[types.String])
	}
	if !ok {
		fail("%s: //borgo:route %q: by=%s: want the name of a func(*http.Request) string declared in this package, which says what a request is counted under [BORGO_E7006]", pos, pattern, name)
	}
	return name
}

// limitStoreVar checks that store= names a variable of the api package that
// is a borgo.LimitStore
func limitStoreVar(pkg *packages.Package, pos token.Position, pattern, name string) string {
	v, ok := pkg.Types.Scope().Lookup(name).(*types.Var)
	if ok {
		ok = false
		if borgoPkg := pkg.Imports[borgoPath]; borgoPkg != nil && borgoPkg.Types != nil {
			if store, _ := borgoPkg.Types.Scope().Lookup("LimitStore").(*types.TypeName); store != nil {
				if iface, _ := store.Type().Underlying().(*types.Interface); iface != nil {
					ok = types.Implements(v.Type(), iface)
				}
			}
		}
	}
	if !ok {
		fail("%s: //borgo:route %q: store=%s: want the name of a variable declared in this package that is a borgo.LimitStore, where the count is kept [BORGO_E7007]", pos, pattern, name)
	}
	return name
}

// limitName is a pattern as a LimitStore's name: letters, digits and "._-",
// at most 64. "POST /api/contact" is "POST.api.contact"
func limitName(pattern string) string {
	var b strings.Builder
	dot := true // no leading dot, no run of them
	for _, c := range pattern {
		switch {
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-':
			b.WriteRune(c)
			dot = false
		case !dot:
			b.WriteByte('.')
			dot = true
		}
	}
	name := strings.TrimSuffix(b.String(), ".")
	if len(name) > 64 {
		// the end of a long path is what tells two routes apart
		name = name[len(name)-64:]
		name = strings.TrimLeft(name, ".")
	}
	if name == "" {
		name = "route"
	}
	return name
}
