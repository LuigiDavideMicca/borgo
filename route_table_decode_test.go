package borgo

import (
	"net/url"
	"path"
	"testing"
)

// The front asks the table about r.URL.Path, which net/http has decoded
// once. The table decoded a segment again before holding it against a page's
// name, so /%256Eews - the address "/%6Eews", a page of its own name or a
// [slug]'s - was read as /news: its cache policy, its label, its slash. The
// render service decodes once, and routes it elsewhere.
func TestTheFrontDecodesAnAddressOnce(t *testing.T) {
	entries := []policyEntry{
		{pattern: "/news", policy: &isrPolicy{seconds: 300}},
		{pattern: "/docs/:rest+", policy: &isrPolicy{seconds: 60}},
		{pattern: "/:slug"},
	}
	f := &front{policies: &policySource{loaded: true, entries: entries}, assets: &assetIndex{}}
	for raw, want := range map[string]string{
		"/news":              "/news",
		"/%6Eews":            "/news",
		"/%256Eews":          "/:slug",
		"/%25256Eews":        "/:slug",
		"/citt%C3%A0":        "/:slug",
		"/docs/a":            "/docs/:rest+",
		"/%64ocs/a":          "/docs/:rest+",
		"/%2564ocs/a":        "",
		"/docs/a%252Fb":      "/docs/:rest+",
		"/docs/%252E%252E/x": "/docs/:rest+",
	} {
		u, err := url.ParseRequestURI(raw)
		if err != nil {
			t.Fatalf("%s: %v", raw, err)
		}
		_, route, _ := f.routeOwns(path.Clean(u.Path))
		if route.pattern != want {
			t.Errorf("%s (the address %q): read as %q, the render service reads %q", raw, u.Path, route.pattern, want)
		}
		if raw == "/%256Eews" && route.policy != nil {
			t.Errorf("%s is given the cache policy of /news", raw)
		}
	}
	// the table asked with an address as it was written still decodes it:
	// the redirects and the mirror ask it so
	if p, ok := matchPolicy(entries, "/%6Eews"); !ok || p == nil || p.seconds != 300 {
		t.Errorf("an escaped address is no longer decoded: %v %v", p, ok)
	}
}
