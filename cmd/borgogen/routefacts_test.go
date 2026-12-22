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
