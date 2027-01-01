package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"weak"
)

var siteList = map[string]any{
	"default": "family",
	"list": []map[string]any{
		{"id": "family", "origin": "https://smart-state.example", "hosts": []string{"smart-state.example", "www.smart-state.example"}},
		{"id": "react", "origin": "https://react.example", "hosts": []string{"react.example"}},
	},
}

func bootSites(t *testing.T, extra map[string]any) bootSite {
	t.Helper()
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	t.Setenv("BORGO_SITE", "")
	file := map[string]any{"sites": siteList}
	for k, v := range extra {
		file[k] = v
	}
	site, err := siteFromBuild(writeSite(t, file))
	if err != nil || site.rules.sites == nil {
		t.Fatalf("%+v %v", site, err)
	}
	t.Cleanup(func() { processSites.Store(nil) })
	return site
}

// a render service that answers with the site the front stated, and the
// shared renders it was asked for
func siteEcho(t *testing.T) (*url.URL, *sync.Map) {
	t.Helper()
	seen := &sync.Map{}
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{
				"boot":   1,
				"routes": []map[string]any{{"pattern": "/"}, {"pattern": "/news", "seconds": 60, "tags": []string{"news"}}},
			})
			return
		}
		if r.Header.Get(sharedRenderHeader) == "1" {
			seen.Store(r.Host+"|"+r.Header.Get(siteHeader), true)
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>site="+r.Header.Get(siteHeader)+"</html>")
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	return u, seen
}

func TestTheSiteFileIsReadAndRefusedWhenItIsNotTheBuilds(t *testing.T) {
	site := bootSites(t, nil)
	s := site.rules.sites
	if s.def != "family" || s.byHost["www.smart-state.example"] != "family" || s.origins["react"] != "https://react.example" {
		t.Fatalf("%+v", s)
	}
	if processSites.Load() != s {
		t.Error("the table is not the process's")
	}
	for name, bad := range map[string]map[string]any{
		"an id":           {"default": "x", "list": []map[string]any{{"id": "X Y", "origin": "https://a.example", "hosts": []string{"a.example"}}}},
		"a default":       {"default": "nobody", "list": []map[string]any{{"id": "a", "origin": "https://a.example", "hosts": []string{"a.example"}}}},
		"a wildcard":      {"default": "a", "list": []map[string]any{{"id": "a", "origin": "https://a.example", "hosts": []string{"*.a.example"}}}},
		"a name twice":    {"default": "a", "list": []map[string]any{{"id": "a", "origin": "https://a.example", "hosts": []string{"a.example"}}, {"id": "b", "origin": "https://b.example", "hosts": []string{"a.example"}}}},
		"an origin":       {"default": "a", "list": []map[string]any{{"id": "a", "origin": "https://a.example/path", "hosts": []string{"a.example"}}}},
		"an empty list":   {"default": "a", "list": []map[string]any{}},
		"localhost names": {"default": "a", "list": []map[string]any{{"id": "a", "origin": "https://a.example", "hosts": []string{"a.localhost"}}}},
	} {
		if _, err := siteFromBuild(writeSite(t, map[string]any{"sites": bad})); err == nil {
			t.Errorf("%s: a table the build does not write was believed", name)
		}
	}
}

func TestBorgoSitePinsEveryRequestToOneSite(t *testing.T) {
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	t.Cleanup(func() { processSites.Store(nil) })
	t.Setenv("BORGO_SITE", "react")
	site, err := siteFromBuild(writeSite(t, map[string]any{"sites": siteList}))
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := site.rules.sites.resolve("smart-state.example", false); !ok || id != "react" {
		t.Errorf("pinned: %q %v", id, ok)
	}
	t.Setenv("BORGO_SITE", "vue")
	if _, err := siteFromBuild(writeSite(t, map[string]any{"sites": siteList})); err == nil || !strings.Contains(err.Error(), "not a site") {
		t.Errorf("a site of nowhere booted: %v", err)
	}
	if _, err := siteFromBuild(writeSite(t, map[string]any{"trailingSlash": "always"})); err == nil || !strings.Contains(err.Error(), "no sites.ts") {
		t.Errorf("BORGO_SITE without sites.ts booted: %v", err)
	}
	if _, err := siteFromBuild(t.TempDir() + "/none.json"); err == nil {
		t.Error("BORGO_SITE without a site file booted")
	}
}

func TestAHostIsItsSiteLoopbackTheDefaultsAndAnyOtherIsRefused(t *testing.T) {
	s := bootSites(t, nil).rules.sites
	cases := []struct {
		host string
		dev  bool
		id   string
		ok   bool
	}{
		{"smart-state.example", false, "family", true},
		{"WWW.Smart-State.Example:443", false, "family", true},
		{"react.example.", false, "react", true},
		{"127.0.0.1:3000", false, "family", true},
		{"[::1]:3000", false, "family", true},
		{"localhost", false, "family", true},
		// <id>.localhost is a site under borgo dev alone
		{"react.localhost:3000", true, "react", true},
		{"react.localhost:3000", false, "family", true},
		{"nobody.localhost", true, "family", true},
		{"evil.example", false, "", false},
		{"react.example.evil.example", false, "", false},
		{"", false, "", false},
	}
	for _, c := range cases {
		if id, ok := s.resolve(c.host, c.dev); id != c.id || ok != c.ok {
			t.Errorf("%q (dev %v): %q %v, want %q %v", c.host, c.dev, id, ok, c.id, c.ok)
		}
	}
}

func TestTheFrontStatesTheSiteAndNoClientCan(t *testing.T) {
	site := bootSites(t, nil)
	renderer, _ := siteEcho(t)
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, Site(r)+" "+SiteOrigin(r)+" "+r.Header.Get(siteHeader))
	})
	front := newFrontHandler(api, frontOptions{trusted: trustAll, site: site}, renderer, testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "react.example", "/"); !strings.Contains(w.Body.String(), "site=react") {
		t.Errorf("render: %d %q", w.Code, w.Body.String())
	}
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "react.example"
	r.Header.Set(siteHeader, "family")
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "site=react") {
		t.Errorf("a forged site was believed: %q", w.Body.String())
	}
	r = httptest.NewRequest("GET", "/api/x", nil)
	r.Host = "smart-state.example"
	r.Header.Set(siteHeader, "react")
	w = httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if got := w.Body.String(); got != "family https://smart-state.example " {
		t.Errorf("api: %q", got)
	}
}

func TestANameNoSiteAnswersIsRefusedOrSentToTheDefaultSite(t *testing.T) {
	renderer, _ := siteEcho(t)
	site := bootSites(t, nil)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site}, renderer, testInternalKey, testRenderWait)
	w := hostGet(t, front, "GET", "evil.example", "/news")
	if w.Code != http.StatusMisdirectedRequest || strings.Contains(w.Body.String(), "site=") {
		t.Errorf("an unknown name: %d %q", w.Code, w.Body.String())
	}
	// /healthz answers whatever the name: a load balancer asks by address
	if w := hostGet(t, front, "GET", "10.0.0.7:3000", "/healthz"); w.Code == http.StatusMisdirectedRequest {
		t.Errorf("healthz was refused")
	}
	// hosts.canonical: the default site's origin, and the sites' own names stay
	site = bootSites(t, map[string]any{"hosts": map[string]any{"canonical": map[string]any{"status": 308}}})
	front = newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site}, renderer, testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "old.example", "/news?a=1"); w.Code != 308 || w.Header().Get("Location") != "https://smart-state.example/news?a=1" {
		t.Errorf("canonical: %d %q", w.Code, w.Header().Get("Location"))
	}
	for _, host := range []string{"react.example", "www.smart-state.example", "smart-state.example"} {
		if w := hostGet(t, front, "GET", host, "/"); w.Code != 200 {
			t.Errorf("%s was moved: %d %q", host, w.Code, w.Header().Get("Location"))
		}
	}
}

func TestTheInternalListenerBelievesAStatedSiteOfTheTableAlone(t *testing.T) {
	bootSites(t, nil)
	var got string
	h := requireInternalKey(testInternalKey, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = Site(r) + "|" + SiteOrigin(r) + "|" + r.Header.Get(siteHeader)
	}))
	for stated, want := range map[string]string{"react": "react|https://react.example|", "vue": "||", "": "||"} {
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.Header.Set(internalKeyHeader, testInternalKey)
		r.Header.Set(siteHeader, stated)
		h.ServeHTTP(httptest.NewRecorder(), r)
		if got != want {
			t.Errorf("stated %q: %q, want %q", stated, got, want)
		}
	}
}

func TestACachedPageIsOneCopyPerSiteAndCarriesItsSiteTag(t *testing.T) {
	site := bootSites(t, nil)
	renderer, seen := siteEcho(t)
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site, isr: pages, cdn: true, ownCSP: true}, renderer, testInternalKey, testRenderWait)
	for _, host := range []string{"react.example", "smart-state.example"} {
		for range 2 {
			w := hostGet(t, front, "GET", host, "/news")
			if !strings.Contains(w.Body.String(), "site=") {
				t.Fatalf("%s: %d %q", host, w.Code, w.Body.String())
			}
		}
	}
	for _, key := range []string{"react.example|react", "smart-state.example|family"} {
		if _, ok := seen.Load(key); !ok {
			t.Errorf("no shared render stated %s", key)
		}
	}
	w := hostGet(t, front, "GET", "react.example", "/news")
	if w.Header().Get("X-Borgo-Cache") != "hit" || !strings.Contains(w.Body.String(), "site=react") {
		t.Fatalf("%q %q", w.Header().Get("X-Borgo-Cache"), w.Body.String())
	}
	if keys := strings.Fields(w.Header().Get(surrogateKeyHeader)); !slices.Equal(keys, []string{"news", "site:react"}) {
		t.Errorf("surrogate keys %q", keys)
	}
	pages.invalidateTag("site:react")
	if w := hostGet(t, front, "GET", "react.example", "/news"); w.Header().Get("X-Borgo-Cache") == "hit" {
		t.Error("the react copy outlived its site's tag")
	}
	if w := hostGet(t, front, "GET", "smart-state.example", "/news"); w.Header().Get("X-Borgo-Cache") != "hit" {
		t.Errorf("the family copy went with react's tag: %q", w.Header().Get("X-Borgo-Cache"))
	}
}

func TestPurgesReachEverySitesOrigin(t *testing.T) {
	bootSites(t, nil)
	t.Setenv("BORGO_CDN_PURGE_PATH", "POST https://api.cdn.example/purge?url={url}")
	t.Setenv("BORGO_CDN_PURGE_ORIGIN", "")
	cfg, err := purgeConfigFromEnv()
	if err != nil || cfg == nil {
		t.Fatalf("%+v %v", cfg, err)
	}
	if !slices.Equal(cfg.origins, []string{"https://smart-state.example", "https://react.example"}) {
		t.Errorf("origins %q", cfg.origins)
	}
}

// borgo dev: the front may start before the build writes the site file, so
// a pool of two builds has its table read again and again, and each reading
// makes the policies anew: those of a table that is gone go with it
func TestASitesPoliciesGoWithTheirTable(t *testing.T) {
	r := withSiteID(httptest.NewRequest("GET", "/", nil), "react")
	policy := &isrPolicy{pattern: "/news", tags: []string{"news"}}
	if own := sitePolicy(r, policy); len(own.tags) != 2 || len(policy.tags) != 1 || own.pattern != "/news" {
		t.Fatalf("%+v of %+v", own, policy)
	}
	gone := weak.Make(policy)
	policy = nil
	for range 5 {
		runtime.GC()
	}
	if gone.Value() != nil {
		t.Error("the policy of a table that was replaced is still held")
	}
}

// the sites and the canonical name come with the route table
func TestUnderBorgoDevTheSitesComeWithTheTable(t *testing.T) {
	t.Setenv("BORGO_SITE", "")
	t.Cleanup(func() { processSites.Store(nil) })
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{
				"boot":   1,
				"routes": []map[string]any{{"pattern": "/"}},
				"sites":  siteList,
				"hosts":  map[string]any{"canonical": map[string]any{"status": 307}},
			})
			return
		}
		io.WriteString(w, "site="+r.Header.Get(siteHeader))
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, dev: true}, u, testInternalKey, testRenderWait)
	for host, want := range map[string]string{"react.localhost:3000": "site=react", "localhost:3000": "site=family", "react.example": "site=react"} {
		if w := hostGet(t, front, "GET", host, "/"); w.Body.String() != want {
			t.Errorf("%s: %d %q, want %q", host, w.Code, w.Body.String(), want)
		}
	}
	if w := hostGet(t, front, "GET", "other.example", "/x"); w.Code != 307 || w.Header().Get("Location") != "https://smart-state.example/x" {
		t.Errorf("an unknown name: %d %q", w.Code, w.Header().Get("Location"))
	}
	if processSites.Load() == nil {
		t.Error("the internal listener was not told the table's sites")
	}
}

// every name of a site shares one copy, and the copy is rendered under the
// site's origin: the name that asked first leaves nothing of itself in it
func TestTheNamesOfASiteShareOneCopyRenderedUnderItsOrigin(t *testing.T) {
	site := bootSites(t, nil)
	var hosts sync.Map
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/news", "seconds": 60}}})
			return
		}
		if r.Header.Get(sharedRenderHeader) == "1" {
			hosts.Store(r.Host+" "+r.Header.Get("X-Forwarded-Host")+" "+r.Header.Get("X-Forwarded-Proto"), true)
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>"+r.Host+"</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, testRenderWait)
	first := hostGet(t, front, "GET", "www.smart-state.example", "/news")
	if !strings.Contains(first.Body.String(), "<html>smart-state.example</html>") {
		t.Fatalf("rendered under %q", first.Body.String())
	}
	if w := hostGet(t, front, "GET", "smart-state.example", "/news"); w.Header().Get("X-Borgo-Cache") != "hit" {
		t.Errorf("the other name of the site has a copy of its own: %q", w.Header().Get("X-Borgo-Cache"))
	}
	n := 0
	hosts.Range(func(k, _ any) bool {
		n++
		if k != "smart-state.example smart-state.example https" {
			t.Errorf("a shared render under %q", k)
		}
		return true
	})
	if n != 1 {
		t.Errorf("%d shared renders", n)
	}
	if w := hostGet(t, front, "GET", "react.example", "/news"); w.Header().Get("X-Borgo-Cache") == "hit" || !strings.Contains(w.Body.String(), "react.example") {
		t.Errorf("another site was served the family's copy: %q %q", w.Header().Get("X-Borgo-Cache"), w.Body.String())
	}
}
