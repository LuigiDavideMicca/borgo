package main

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// Each route of testdata/routeshapes was run for a guest and read by the
// generator: what is written of it here is what it does. The shapes are the
// ones a hunt found read wrongly - a session's ok reused for a map read, a
// lookup that refuses nobody, a refusal in an else, borgo.Authed called in a
// handler, a deferred write, a method borgo's errors have, a switch on the
// status a helper is handed
func TestRouteFactsSayWhatTheRouteDoes(t *testing.T) {
	generateFresh(t, "routeshapes")
	var file routeFile
	if err := json.Unmarshal([]byte(read(t, filepath.Join("testdata", "routeshapes", ".borgo", "api-routes.json"))), &file); err != nil {
		t.Fatal(err)
	}
	type want struct {
		session  string
		status   []int
		response string
	}
	wants := map[string]want{
		"GET /api/a-okreused":            {"optional", []int{200}, "Thing"},
		"GET /api/b-helperoptional":      {"optional", []int{200}, "Thing"},
		"GET /api/c-wrapped":             {"required", []int{200}, "Me"},
		"GET /api/d-orsecond":            {"required", []int{200}, "Me"},
		"GET /api/e-else":                {"required", []int{200}, "Me"},
		"GET /api/f-authedcalled":        {"required", []int{200}, "Thing"},
		"GET /api/g-authedvar":           {"required", []int{200}, "Thing"},
		"GET /api/h-guest200":            {"optional", []int{200}, "Me"},
		"POST /api/i-errormethod":        {"none", []int{200, 204}, "Thing"},
		"PUT /api/i2-draft":              {"none", []int{200, 202}, "Draft | Thing"},
		"POST /api/j-login":              {"none", []int{200}, "unknown"},
		"POST /api/j2-login":             {"none", []int{200}, "unknown"},
		"GET /api/j3-raw":                {"none", []int{200}, "unknown"},
		"GET /api/k-defer":               {"none", []int{201}, "unknown"},
		"GET /api/k2-deferrefusal":       {"none", []int{202}, "Thing"},
		"GET /api/l-switch":              {"none", []int{201}, "unknown"},
		"GET /api/m-promoted":            {"none", []int{201}, "Thing"},
		"GET /api/n-branch":              {"none", []int{200}, "Thing"},
		"GET /api/o-explicit":            {"none", []int{200}, "Refusal | Thing"},
		"GET /api/p-genmethod":           {"required", []int{200}, "Thing"},
		"GET /api/p2-genmethod":          {"required", []int{200}, "Thing"},
		"GET /api/q-methodexpr":          {"none", []int{}, "unknown"},
		"GET /api/r-recursive":           {"none", []int{201}, "unknown"},
		"GET /api/s-flow":                {"none", []int{202}, "unknown"},
		"GET /api/t-queryset":            {"none", []int{302}, "unknown"},
		"POST /api/u-packed":             {"none", []int{200}, "BoxU"},
		"POST /api/u-pointed":            {"none", []int{200}, "Named | Record<string, number> | null"},
		"GET /api/v-lookuperr":           {"required", []int{200}, "Me"},
		"GET /api/v2-lookupptr":          {"required", []int{200}, "Me"},
		"GET /api/v3-lookupptr-optional": {"optional", []int{200}, "Thing"},
		"GET /api/v4-after":              {"required", []int{200}, "Me"},
		"GET /api/v5-helperrefuses":      {"required", []int{200}, "Me"},
		"GET /api/v6-otherok":            {"optional", []int{200}, "Thing"},
		"GET /api/v7-recover":            {"none", []int{200}, "Thing"},
	}
	if len(file.Routes) != len(wants) {
		t.Errorf("%d routes written, %d expected", len(file.Routes), len(wants))
	}
	for _, r := range file.Routes {
		w := wants[r.Pattern]
		if got := (want{r.Session, r.Status, r.Response}); !reflect.DeepEqual(got, w) {
			t.Errorf("%s: %+v, want %+v", r.Pattern, got, w)
		}
		// a key set on the query is not one the route reads
		if len(r.Query) != 0 {
			t.Errorf("%s: query %v", r.Pattern, r.Query)
		}
	}
}

// a route open to other sites that greets whoever is there was refused, and
// nothing was written for the whole app
func TestACrossSiteRouteMayLookForASession(t *testing.T) {
	generateFresh(t, "crosssitelookup")
	routes := read(t, filepath.Join("testdata", "crosssitelookup", ".borgo", "api-routes.json"))
	if !strings.Contains(routes, `"session": "none"`) || !strings.Contains(routes, `"crossSite": true`) {
		t.Errorf("%s", routes)
	}
}
