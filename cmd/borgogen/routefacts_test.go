package main

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// what api-routes.json says of each route of testdata/routefacts, which
// holds one of every shape routefacts.go reads
func TestRouteFactsAreWrittenForEveryRoute(t *testing.T) {
	generateFresh(t, "routefacts")
	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join("testdata", "routefacts", ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	if file.Version != 1 {
		t.Errorf("version %d", file.Version)
	}
	got := map[string]routeRecord{}
	for _, r := range file.Routes {
		got[r.Pattern] = r
	}
	type want struct {
		query   []string
		status  []int
		session string
		auth    []string
	}
	for pattern, w := range map[string]want{
		// a helper refusing without a session, the query read every way,
		// a helper handed the name, a form value of a GET
		"GET /api/messages": {[]string{"around", "before", "limit", "pinned", "thread"}, []int{200}, "required", []string{"session"}},
		// !ok || ... refused; a status handed to a generic helper; a form
		// value of a POST is not the query's
		"POST /api/messages":        {[]string{"dry"}, []int{201, 204}, "required", []string{"session"}},
		"GET /api/hello":            {[]string{}, []int{200}, "optional", []string{"session"}},
		"GET /api/go":               {[]string{}, []int{303}, "none", []string{}},
		"GET /api/files/{key}":      {[]string{}, []int{200}, "none", []string{}},
		"GET /scim/v2/Users":        {[]string{}, []int{200}, "none", []string{"authorization"}},
		"DELETE /api/messages/{id}": {[]string{}, []int{204}, "none", []string{}},
		"GET /api/secret":           {[]string{}, []int{200}, "required", []string{"session"}},
		"POST /api/login":           {[]string{}, []int{200}, "none", []string{}},
		"POST /api/logout":          {[]string{}, []int{204}, "none", []string{}},
		"GET /api/closure":          {[]string{"x"}, []int{200}, "none", []string{}},
	} {
		r, ok := got[pattern]
		if !ok {
			t.Errorf("%s: not written", pattern)
			continue
		}
		if !reflect.DeepEqual(r.Query, w.query) || !reflect.DeepEqual(r.Status, w.status) || r.Session != w.session || !reflect.DeepEqual(r.Auth, w.auth) {
			t.Errorf("%s:\n got query %v status %v session %s auth %v\nwant query %v status %v session %s auth %v",
				pattern, r.Query, r.Status, r.Session, r.Auth, w.query, w.status, w.session, w.auth)
		}
	}
	if len(got) != 11 {
		t.Errorf("%d routes", len(got))
	}
	h := got["GET /api/messages"]
	if h.Method != "GET" || h.Path != "/api/messages" || h.Handler != "history" || !strings.Contains(h.Response, "Array<Message>") ||
		h.Doc != "history lists the messages before a point.\n\nA page at a time." {
		t.Errorf("the record: %+v", h)
	}
	if c := got["GET /api/closure"]; c.Handler != "" {
		t.Errorf("a closure named: %q", c.Handler)
	}
}

// routes of a fixture, by pattern
func routesOf(t *testing.T, dir string) map[string]routeRecord {
	t.Helper()
	generate(t, dir)
	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join("testdata", dir, ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	got := map[string]routeRecord{}
	for _, r := range file.Routes {
		got[r.Pattern] = r
	}
	return got
}

// piazza's F45: a body written once a status was is that status's, on every
// path it is; and borgo's own handlers called from an app's answer what they
// answer mounted
func TestStatusesAreTheOnesTheRouteAnswers(t *testing.T) {
	got := routesOf(t, "statusflow")
	for pattern, want := range map[string][]int{
		"GET /api/refused":          {201},
		"GET /api/headeronly":       {200, 204},
		"GET /api/sometimes":        {200, 202},
		"GET /api/buffered":         {200},
		"GET /api/encoder":          {200},
		"GET /api/early":            {103, 200},
		"GET /api/send":             {201},
		"GET /api/closure":          {201, 202, 204},
		"GET /api/nested":           {202},
		"GET /api/typed":            {200},
		"GET /api/unknownstatus":    {200},
		"GET /api/softened":         {200},
		"GET /api/both":             {200},
		"GET /api/onlyrefusal":      {},
		"POST /api/logout":          {204},
		"POST /api/login":           {200},
		"POST /api/register":        {201},
		"GET /api/sso/start":        {303},
		"GET /api/sso/callback":     {303},
		"POST /api/sso/logout":      {303},
		"POST /api/sso/backchannel": {200},
	} {
		if r, ok := got[pattern]; !ok || !reflect.DeepEqual(r.Status, want) {
			t.Errorf("%s: status %v, want %v", pattern, r.Status, want)
		}
	}
	for pattern, want := range map[string][]string{
		"GET /api/sso/start":    {"next"},
		"GET /api/sso/callback": {"code", "error", "error_description", "state"},
	} {
		if !reflect.DeepEqual(got[pattern].Query, want) {
			t.Errorf("%s: query %v, want %v", pattern, got[pattern].Query, want)
		}
	}
}

// piazza's F17: a refusal written through a helper is out of the route's
// type when the status handed to it is an error's, and only then
func TestAHelpersRefusalIsNotPartOfARoutesType(t *testing.T) {
	got := routesOf(t, "statusflow")
	for pattern, want := range map[string]string{
		"GET /api/typed":         "Thing",
		"GET /api/unknownstatus": "Refusal | Thing",
		"GET /api/softened":      "Refusal | Thing",
		"GET /api/both":          "Refusal",
		"GET /api/onlyrefusal":   "Refusal",
	} {
		if got[pattern].Response != want {
			t.Errorf("%s: response %s, want %s", pattern, got[pattern].Response, want)
		}
	}
	types := generate(t, "statusflow")
	// still declared: an app may import it from the generated file
	wants(t, types, "export interface Refusal {")
	typechecks(t, types)
}

// names and shapes at the edge of what the two languages share: each of
// these came out wrong, or as TypeScript that does not parse
func TestOddNamesAndShapes(t *testing.T) {
	got := routesOf(t, "oddnames")
	types := read(t, filepath.Join("testdata", "oddnames", ".borgo", "api-types.d.ts"))
	wants(t, types, "export interface Holder {\n  x: number;\n  y: number;\n}")
	first, second := got["GET /api/first"].Response, got["GET /api/second"].Response
	if first == second {
		t.Errorf("two pages of two local types are one type, %s:\n%s", first, types)
	}
	typechecks(t, types)

	for _, pattern := range []string{"GET  /api/spaced", "GET\t/api/tabbed"} {
		r := got[pattern]
		if want := "/api/" + strings.TrimSpace(pattern)[len(pattern)-6:]; r.Method != "GET" || r.Path != want {
			t.Errorf("%q: method %q, path %q", pattern, r.Method, r.Path)
		}
		if want := "Spaced is mounted with the blanks net/http takes between the two"; r.Doc != want {
			t.Errorf("%q: doc %q", pattern, r.Doc)
		}
	}

	goTS := read(t, filepath.Join("testdata", "oddnames", ".borgo", "go.ts"))
	wants(t, goTS,
		`import type { Città, Città$Request } from "./api-types";`,
		`  été: (città: Città$Request) => callExport<Città>("Été", [città]),`,
		`  swap: (new_: string, new__: string, arg3: number, arg4: number, callExport_: boolean) => callExport<null>("Swap", [new_, new__, arg3, arg4, callExport_]),`,
	)
}

// a route open to other sites is mounted as one, and its record says so;
// the records of every other route are written as they were, without the word
func TestACrossSiteRouteIsMountedAndRecordedAsOne(t *testing.T) {
	generateFresh(t, "crosssite")
	mounting := read(t, filepath.Join("testdata", "crosssite", "api", "borgo.gen.go"))
	for _, want := range []string{`borgo.HandleCrossSite("POST /api/paid", paid)`, `borgo.Handle("POST /api/orders", orders)`} {
		if !strings.Contains(mounting, want) {
			t.Errorf("no %s in\n%s", want, mounting)
		}
	}
	raw := read(t, filepath.Join("testdata", "crosssite", ".borgo", "api-routes.json"))
	if n := strings.Count(raw, "crossSite"); n != 2 {
		t.Errorf("the word is written %d times, for two routes:\n%s", n, raw)
	}
	var file routeFile
	if err := json.Unmarshal([]byte(raw), &file); err != nil {
		t.Fatal(err)
	}
	for _, r := range file.Routes {
		if r.CrossSite != (r.Pattern != "POST /api/orders") {
			t.Errorf("%s: crossSite %v", r.Pattern, r.CrossSite)
		}
		if r.Session != "none" {
			t.Errorf("%s: session %s", r.Pattern, r.Session)
		}
	}
	types := read(t, filepath.Join("testdata", "crosssite", ".borgo", "api-types.d.ts"))
	if !strings.Contains(types, `"POST /api/paid": { response: Paid`) {
		t.Errorf("the types of the route:\n%s", types)
	}
}

// where each handler is written: the file, from the app's root with forward
// slashes, and the line of its func - what an editor or `borgo routes` jumps
// to from an api() key
func TestEveryRouteSaysWhereItsHandlerIs(t *testing.T) {
	got := routesOf(t, "routefacts")
	for pattern, line := range map[string]int{
		// a directive: the func under it, not the comment
		"GET /api/messages": 56,
		// through borgo.Authed
		"GET /api/secret": 121,
		// a closure: the func literal
		"GET /api/closure": 129,
		// borgo's own handler has no line in the app: where it is mounted
		"POST /api/login": 127,
	} {
		r := got[pattern]
		if r.File != "api/api.go" || r.Line != line {
			t.Errorf("%s: %s:%d, want api/api.go:%d", pattern, r.File, r.Line, line)
		}
	}
	// a handler of another package of the module is where that package is
	other := routesOf(t, "pkghandler")
	for pattern, r := range other {
		if r.File == "" || r.Line == 0 || strings.Contains(r.File, `\`) || filepath.IsAbs(r.File) {
			t.Errorf("%s: %q:%d", pattern, r.File, r.Line)
		}
	}
	if r := other["GET /api/users"]; r.File != "users/users.go" {
		t.Errorf("a handler in users/: %q", r.File)
	}
}

// M5: what a route refuses with crosses the bridge by status. Each entry is
// what the code proves, and a route whose refusals it does not show has none
func TestRoutesSayWhatTheyRefuseWith(t *testing.T) {
	got := routesOf(t, "errortypes")
	fields := "{ error: string; fields: Record<string, string> }"
	said := "{ error: string }"
	for pattern, want := range map[string]map[string]string{
		"GET /api/things/{id}": {"404": "Refusal", "409": "Conflict | Refusal", "410": "Refusal", "418": "undefined"},
		"POST /api/invites":    {"400": said, "413": said, "415": said, "422": fields},
		"POST /api/things":     {"400": said, "413": said, "415": said},
		"POST /api/picky":      nil,
		"POST /api/elsewhere":  {"400": said, "413": said, "415": said, "422": fields},
		"GET /api/header":      {"403": "Refusal", "406": "unknown", "502": "unknown"},
		"GET /api/dynamic":     nil,
		"GET /api/plain":       nil,
		"GET /api/secret":      {"401": said},
	} {
		r, ok := got[pattern]
		if !ok {
			t.Errorf("%s: not written", pattern)
			continue
		}
		if !reflect.DeepEqual(r.Errors, want) {
			t.Errorf("%s: errors %v, want %v", pattern, r.Errors, want)
		}
	}
	// the refusals stay out of the response, as before
	for pattern, want := range map[string]string{"GET /api/things/{id}": "Thing", "GET /api/header": "Thing", "GET /api/dynamic": "Refusal | Thing"} {
		if got[pattern].Response != want {
			t.Errorf("%s: response %s, want %s", pattern, got[pattern].Response, want)
		}
	}
	if notes := got["POST /api/picky"].Notes; len(notes) != 1 || !strings.Contains(notes[0], "Validate of Picky returns a borgo.Refuse") {
		t.Errorf("a Validate that refuses is not said: %v", notes)
	}
	types := read(t, filepath.Join("testdata", "errortypes", ".borgo", "api-types.d.ts"))
	wants(t, types,
		`"GET /api/things/{id}": { response: Thing; errors: { 404: Refusal; 409: Conflict | Refusal; 410: Refusal; 418: undefined } };`,
		`"POST /api/invites": { response: Thing; request: Invite$Request; errors: { 400: { error: string }; 413: { error: string }; 415: { error: string }; 422: { error: string; fields: Record<string, string> } } };`,
		`"GET /api/plain": { response: Thing };`,
		`"GET /api/dynamic": { response: Refusal | Thing };`,
		"export interface Conflict {\n  with: number;\n}",
	)
	typechecks(t, types)
}
