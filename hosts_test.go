package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// a render service declaring pages, hosts and a trailing slash, answering
// every page with the path it was asked for
func siteRenderer(t *testing.T, renders *int32, site map[string]any) *url.URL {
	t.Helper()
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			table := map[string]any{
				"boot":      1,
				"routes":    []map[string]any{{"pattern": "/"}, {"pattern": "/about"}, {"pattern": "/blog/:slug"}, {"pattern": "/docs/:path*"}},
				"redirects": []map[string]any{{"from": "/old", "to": "/about", "status": 308}, {"from": "/gone", "to": "/nowhere", "status": 308}},
			}
			for k, v := range site {
				table[k] = v
			}
			json.NewEncoder(w).Encode(table)
			return
		}
		atomic.AddInt32(renders, 1)
		// a loader's redirect(), where the query asks for one
		if to := r.URL.Query().Get("redirect"); to != "" {
			w.Header().Set("Location", to)
			w.WriteHeader(http.StatusSeeOther)
			return
		}
		io.WriteString(w, "<html>"+r.URL.EscapedPath()+"?"+r.URL.RawQuery+"</html>")
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	return u
}

var siteHosts = map[string]any{
	"redirects": []map[string]any{
		{"from": "www.example.com", "to": "https://example.com", "status": 308},
		{"from": "example.dev", "to": "https://example.com", "status": 301},
		{"from": "*.example.dev", "to": "https://example.com", "status": 301},
		{"from": "*.eu.example.dev", "to": "https://eu.example.com", "status": 302},
	},
}

func hostGet(t *testing.T, h http.Handler, method, host, target string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, target, nil)
	r.Host = host
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestAHostOfTheTableIsSentToItsOriginPathAndQueryKept(t *testing.T) {
	var renders int32
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "api") })
	front := newFrontHandler(api, frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": siteHosts}), testInternalKey, testRenderWait)
	cases := []struct {
		method, host, target string
		status               int
		location             string
	}{
		{"GET", "www.example.com", "/blog/x?ref=mail&q=%20a", 308, "https://example.com/blog/x?ref=mail&q=%20a"},
		{"POST", "www.example.com", "/about", 308, "https://example.com/about"},
		{"HEAD", "WWW.Example.COM", "/", 308, "https://example.com/"},
		{"GET", "www.example.com.", "/about", 308, "https://example.com/about"},
		{"GET", "www.example.com:8443", "/about", 308, "https://example.com/about"},
		// the spelling of the path is settled in the same answer
		{"GET", "www.example.com", "/about/", 308, "https://example.com/about"},
		{"GET", "www.example.com", "/ab%6Fut", 308, "https://example.com/about"},
		{"GET", "www.example.com", "/api/tasks?x=1", 308, "https://example.com/api/tasks?x=1"},
		{"GET", "example.dev", "/blog/x", 301, "https://example.com/blog/x"},
		{"GET", "old.example.dev", "/blog/x", 301, "https://example.com/blog/x"},
		{"GET", "a.b.example.dev", "/", 301, "https://example.com/"},
		// the longest wildcard first
		{"GET", "x.eu.example.dev", "/", 302, "https://eu.example.com/"},
		// a path that reads as another host stays a path of the fixed one
		{"GET", "www.example.com", "//evil.example/x", 308, "https://example.com/evil.example/x"},
	}
	for _, c := range cases {
		w := hostGet(t, front, c.method, c.host, c.target)
		if w.Code != c.status || w.Header().Get("Location") != c.location {
			t.Errorf("%s %s%s: %d %q, want %d %q", c.method, c.host, c.target, w.Code, w.Header().Get("Location"), c.status, c.location)
		}
	}
	if n := atomic.LoadInt32(&renders); n != 0 {
		t.Errorf("the render service was asked %d times", n)
	}
	// every other host is the site's own, and so is a name that only ends like one
	for _, host := range []string{"example.com", "example.com:3000", "127.0.0.1:3000", "notexample.dev", "example.dev.evil.example", "evil.example"} {
		if w := hostGet(t, front, "GET", host, "/about"); w.Code != 200 {
			t.Errorf("%s/about answered %d %q", host, w.Code, w.Header().Get("Location"))
		}
	}
	// the monitors answer whatever name they are asked under
	for _, p := range []string{"/healthz", "/readyz"} {
		if w := hostGet(t, front, "GET", "www.example.com", p); w.Header().Get("Location") != "" {
			t.Errorf("%s was redirected to %q", p, w.Header().Get("Location"))
		}
	}
}

func TestTheCanonicalHostTakesEveryOtherNameButLoopback(t *testing.T) {
	var renders int32
	hosts := map[string]any{
		"redirects": []map[string]any{{"from": "example.dev", "to": "https://example.com", "status": 301}},
		"canonical": map[string]any{"to": "https://example.com", "status": 308},
	}
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": hosts}), testInternalKey, testRenderWait)
	for host, want := range map[string]string{
		"www.example.com":  "https://example.com/about?a=1",
		"203.0.113.7":      "https://example.com/about?a=1",
		"anything.invalid": "https://example.com/about?a=1",
		"example.dev":      "https://example.com/about?a=1",
		"example.com":      "",
		"EXAMPLE.com:443":  "",
		"localhost:3000":   "",
		"app.localhost":    "",
		"127.0.0.1:3000":   "",
		"[::1]:3000":       "",
		"127.0.0.2":        "",
		"":                 "",
	} {
		w := hostGet(t, front, "GET", host, "/about?a=1")
		if got := w.Header().Get("Location"); got != want {
			t.Errorf("Host %q: %d %q, want %q", host, w.Code, got, want)
		}
	}
}

func TestAHostLineTheBuildWouldRefuseIsDropped(t *testing.T) {
	raw, _ := json.Marshal(map[string]any{"hosts": map[string]any{
		"redirects": []map[string]any{
			{"from": "a.example.com", "to": "javascript:alert(1)", "status": 308},
			{"from": "b.example.com", "to": "https://user@evil.example", "status": 308},
			{"from": "c.example.com", "to": "https://example.com/path", "status": 308},
			{"from": "d.example.com", "to": "https://example.com?x=1", "status": 308},
			{"from": "e.example.com", "to": "//example.com", "status": 308},
			{"from": "f.example.com", "to": "https://example.com", "status": 200},
			{"from": "*", "to": "https://example.com", "status": 308},
			{"from": "*.com", "to": "https://example.com", "status": 308},
			{"from": "a.*.example.com", "to": "https://example.com", "status": 308},
			{"from": "localhost", "to": "https://example.com", "status": 308},
			{"from": "127.0.0.1", "to": "https://example.com", "status": 308},
			{"from": "g.example.com:80", "to": "https://example.com", "status": 308},
			// a loop: its to is sent on by another line
			{"from": "h.example.com", "to": "https://i.example.com", "status": 308},
			{"from": "i.example.com", "to": "https://h.example.com", "status": 308},
			{"from": "kept.example.com", "to": "https://example.com", "status": 308},
		},
	}})
	table := parseHosts(raw)
	if table == nil || len(table.exact) != 1 || len(table.wild) != 0 {
		t.Fatalf("kept %+v", table)
	}
	if _, ok := table.exact["kept.example.com"]; !ok {
		t.Fatalf("kept %+v", table.exact)
	}
	// a canonical name a line sends away is no canonical name
	raw, _ = json.Marshal(map[string]any{"hosts": map[string]any{
		"redirects": []map[string]any{{"from": "example.com", "to": "https://www.example.com", "status": 308}},
		"canonical": map[string]any{"to": "https://example.com", "status": 308},
	}})
	if table := parseHosts(raw); table == nil || table.canonical != nil {
		t.Fatalf("kept the canonical: %+v", table)
	}
	if parseHosts([]byte(`{"redirects":[]}`)) != nil {
		t.Fatal("a table without hosts has some")
	}
}

// Whatever the Host and the path, the answer names the origin of the line
// and nothing a request wrote: the path and the query follow it.
func FuzzAHostRedirectStaysOnItsOrigin(f *testing.F) {
	for _, seed := range []string{"www.example.com", "WWW.EXAMPLE.COM.", "x.example.dev", "evil.example", "www.example.com@evil.example", "[::1]", ""} {
		f.Add(seed, "/a")
	}
	raw, _ := json.Marshal(map[string]any{"hosts": map[string]any{
		"redirects": siteHosts["redirects"],
		"canonical": map[string]any{"to": "https://example.com", "status": 308},
	}})
	table := parseHosts(raw)
	f.Fuzz(func(t *testing.T, host, rest string) {
		rule, ok := table.lookup(host)
		if !ok {
			return
		}
		u, err := url.Parse(rule.to + "/" + url.PathEscape(rest))
		if err != nil || (u.Host != "example.com" && u.Host != "eu.example.com") || u.User != nil {
			t.Fatalf("%q went to %q", host, rule.to)
		}
	})
}

func TestAlwaysSpellsAPageWithItsSlash(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, assets: &assetIndex{}}, siteRenderer(t, &renders, map[string]any{"trailingSlash": "always"}), testInternalKey, testRenderWait)
	// the table is read by the first request for a page
	hostGet(t, front, "GET", "example.com", "/")
	for _, c := range []struct {
		target   string
		status   int
		location string
		body     string
	}{
		{"/about", 308, "/about/", ""},
		{"/about?x=1", 308, "/about/?x=1", ""},
		{"/about//", 308, "/about/", ""},
		{"/ab%6Fut", 308, "/about/", ""},
		{"/blog/hello", 308, "/blog/hello/", ""},
		{"/docs", 308, "/docs/", ""},
		// one spelling travels on: the render service and the cache see /about
		{"/about/", 200, "", "<html>/about?</html>"},
		{"/about/?__borgo=props", 200, "", "<html>/about?__borgo=props</html>"},
		{"/blog/caf%C3%A9/", 200, "", "<html>/blog/caf%C3%A9?</html>"},
		{"/", 200, "", "<html>/?</html>"},
		// a file's address, and one no page has, keep borgo's own spelling
		{"/robots.txt/", 308, "/robots.txt", ""},
		{"/nothing/here/", 308, "/nothing/here", ""},
		// the table sends a page with its slash, in one answer
		{"/old", 308, "/about/", ""},
		{"/old/", 308, "/old", ""},
		{"/gone", 308, "/nowhere", ""},
	} {
		w := hostGet(t, front, "GET", "example.com", c.target)
		if w.Code != c.status || w.Header().Get("Location") != c.location || (c.body != "" && w.Body.String() != c.body) {
			t.Errorf("%s: %d %q %q, want %d %q %q", c.target, w.Code, w.Header().Get("Location"), w.Body.String(), c.status, c.location, c.body)
		}
	}
	// /api keeps every spelling it had
	if w := hostGet(t, front, "GET", "example.com", "/api/x/"); w.Header().Get("Location") != "" {
		t.Errorf("/api/x/ was redirected to %q", w.Header().Get("Location"))
	}
}

func TestNeverIsWhatBorgoHasAlwaysAnswered(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, nil), testInternalKey, testRenderWait)
	for target, location := range map[string]string{"/about/": "/about", "/about/?x=1": "/about?x=1", "/blog/x//": "/blog/x", "/about": ""} {
		w := hostGet(t, front, "GET", "example.com", target)
		if w.Header().Get("Location") != location {
			t.Errorf("%s: %d %q, want %q", target, w.Code, w.Header().Get("Location"), location)
		}
	}
}

// The table says which spelling is the page's, so a trailing slash asked
// for before anything read it has the table read first: a 308 answered
// against it is remembered by the browser, and would loop with the next.
// A render service that cannot be read leaves borgo's own spelling.
func TestATrailingSlashAskedForFirstHasTheTableRead(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"trailingSlash": "always"}), testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "example.com", "/about/"); w.Code != 200 || w.Header().Get("Location") != "" {
		t.Errorf("/about/ first: %d %q", w.Code, w.Header().Get("Location"))
	}

	down := &url.URL{Scheme: "http", Host: "127.0.0.1:1"}
	front = newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, down, testInternalKey, 200*time.Millisecond)
	// with no table to read, borgo's own spelling - and for a slash alone,
	// never a redirect a browser keeps: the table may say "always" later
	for target, want := range map[string]struct {
		code     int
		location string
	}{"/about/": {307, "/about"}, "/ab%6Fut/": {308, "/about"}, "/ab%6Fut": {308, "/about"}} {
		if w := hostGet(t, front, "GET", "example.com", target); w.Code != want.code || w.Header().Get("Location") != want.location {
			t.Errorf("%s with no table: %d %q, want %d %q", target, w.Code, w.Header().Get("Location"), want.code, want.location)
		}
	}
}

// A name hosts moves, asked for before anything read the table, is answered
// once the page request has read it - and an /api call or a file asks the
// render service nothing it would not have asked before.
func TestAHostAskedForFirstIsAnsweredOnceThePageReadTheTable(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": siteHosts}), testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "www.example.com", "/about?x=1"); w.Code != 308 || w.Header().Get("Location") != "https://example.com/about?x=1" {
		t.Errorf("the first page request: %d %q", w.Code, w.Header().Get("Location"))
	}
	if n := atomic.LoadInt32(&renders); n != 0 {
		t.Errorf("the render service rendered %d pages for a name it moves", n)
	}
}

func TestTheTableReadsTheTrailingSlash(t *testing.T) {
	for raw, want := range map[string]bool{`{"trailingSlash":"always"}`: true, `{"trailingSlash":"never"}`: false, `{}`: false, `{"trailingSlash":true}`: false, `{"trailingSlash":"ALWAYS"}`: false} {
		if got := parseTrailingSlash([]byte(raw)); got != want {
			t.Errorf("%s: %v", raw, got)
		}
	}
}

// OPTIONS * names no path: the host line has nothing to put after its origin
func TestARequestForStarIsNotMoved(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": siteHosts}), testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "example.com", "/")
	r := httptest.NewRequest("OPTIONS", "/", nil)
	r.URL = &url.URL{Path: "*"}
	r.RequestURI = "*"
	r.Host = "www.example.com"
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if loc := w.Header().Get("Location"); strings.HasPrefix(loc, "https://example.com") && !strings.HasPrefix(loc, "https://example.com/") {
		t.Fatalf("OPTIONS * went to %q", loc)
	}
}

// A copy kept on disk carries the headers of its render: one stored under
// another BORGO_CSP is not one to serve after a restart that changed it
func TestThePersistedCopiesAreKeyedToThePolicyToo(t *testing.T) {
	for _, name := range []string{"BORGO_CSP", "BORGO_SECURITY_HEADERS", "BORGO_ASSET_ORIGIN"} {
		t.Setenv(name, "")
	}
	plain := isrPersistFromEnv(buildOutputs{build: "b1"}).buildID
	if plain != buildIDFromInventory(buildOutputs{build: "b1"}) {
		t.Fatalf("a deployment that sets none of them lost its copies: %q", plain)
	}
	t.Setenv("BORGO_CSP", "default-src 'self'; script-src 'self' {nonce}")
	custom := isrPersistFromEnv(buildOutputs{build: "b1"}).buildID
	t.Setenv("BORGO_CSP", "default-src 'self'; script-src 'self' {nonce} https://x.example")
	if other := isrPersistFromEnv(buildOutputs{build: "b1"}).buildID; custom == plain || other == custom {
		t.Errorf("keys %q %q %q", plain, custom, other)
	}
}

func writeSite(t *testing.T, site map[string]any) string {
	t.Helper()
	file := t.TempDir() + "/site.json"
	raw, _ := json.Marshal(site)
	if err := os.WriteFile(file, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return file
}

// The build's hosts are read at boot: an /api call and a file under an old
// name are moved from the first request, before the render service has been
// asked anything
func TestTheBuildsHostsAreAnsweredFromTheFirstRequest(t *testing.T) {
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	site, err := siteFromBuild(writeSite(t, map[string]any{"hosts": siteHosts}))
	if err != nil || !site.known || site.rules.hosts == nil {
		t.Fatalf("%+v %v", site, err)
	}
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("the render service was asked for %s", r.URL.Path)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site}, u, testInternalKey, testRenderWait)
	for target, want := range map[string]string{
		"/api/tasks?x=1":      "https://example.com/api/tasks?x=1",
		"/assets/app-1234.js": "https://example.com/assets/app-1234.js",
		"/about/":             "https://example.com/about",
	} {
		if w := hostGet(t, front, "GET", "www.example.com", target); w.Header().Get("Location") != want {
			t.Errorf("%s: %d %q, want %q", target, w.Code, w.Header().Get("Location"), want)
		}
	}
}

func TestBorgoHostsOffAndACanonicalNameFromBorgoOrigin(t *testing.T) {
	canonical := map[string]any{"hosts": map[string]any{"canonical": map[string]any{"status": 308}}}
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	if _, err := siteFromBuild(writeSite(t, canonical)); err == nil || !strings.Contains(err.Error(), "BORGO_ORIGIN is not set") {
		t.Fatalf("a canonical name of nowhere booted: %v", err)
	}
	t.Setenv("BORGO_ORIGIN", "https://Staging.Example.com/")
	site, err := siteFromBuild(writeSite(t, canonical))
	if err != nil || site.rules.hosts == nil || site.rules.hosts.canonical == nil || site.rules.hosts.canonical.to != "https://staging.example.com" {
		t.Fatalf("%+v %v", site.rules.hosts, err)
	}
	if rule, ok := site.rules.hosts.lookup("www.example.com"); !ok || rule.to != "https://staging.example.com" {
		t.Errorf("www went to %+v %v", rule, ok)
	}
	t.Setenv("BORGO_ORIGIN", "")
	t.Setenv("BORGO_HOSTS", "off")
	site, err = siteFromBuild(writeSite(t, map[string]any{"hosts": siteHosts, "trailingSlash": "always"}))
	if err != nil || site.rules.hosts != nil || !site.rules.trailingSlash {
		t.Fatalf("off: %+v %v", site, err)
	}
	if _, err := siteFromBuild(writeSite(t, canonical)); err != nil {
		t.Errorf("off still asked for an origin: %v", err)
	}
	t.Setenv("BORGO_HOSTS", "maybe")
	if _, err := siteFromBuild(writeSite(t, canonical)); err == nil || !strings.Contains(err.Error(), "BORGO_HOSTS") {
		t.Errorf("an unreadable BORGO_HOSTS booted: %v", err)
	}
	t.Setenv("BORGO_HOSTS", "")
	if site, err := siteFromBuild(t.TempDir() + "/none.json"); err != nil || site.known {
		t.Errorf("no site file: %+v %v", site, err)
	}
}

// A loader's or middleware.ts's redirect to a page of the site is spelled
// as the site spells it; another origin, a file and an address no page
// answers go as they were written
func TestAlwaysSpellsARedirectTheAppReturned(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, assets: &assetIndex{}}, siteRenderer(t, &renders, map[string]any{"trailingSlash": "always"}), testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "example.com", "/")
	for to, want := range map[string]string{
		"/about":                  "/about/",
		"/about?x=1#y":            "/about/?x=1#y",
		"/blog/caf%C3%A9":         "/blog/caf%C3%A9/",
		"/about/":                 "/about/",
		"/":                       "/",
		"/feed.xml":               "/feed.xml",
		"/nowhere":                "/nowhere",
		"https://other.example/x": "https://other.example/x",
		"//other.example/x":       "//other.example/x",
	} {
		w := hostGet(t, front, "GET", "example.com", "/blog/hop/?redirect="+url.QueryEscape(to))
		if w.Code != http.StatusSeeOther || w.Header().Get("Location") != want {
			t.Errorf("%s: %d %q, want %q", to, w.Code, w.Header().Get("Location"), want)
		}
	}
	never := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, nil), testInternalKey, testRenderWait)
	hostGet(t, never, "GET", "example.com", "/")
	if w := hostGet(t, never, "GET", "example.com", "/blog/hop?redirect=%2Fabout"); w.Header().Get("Location") != "/about" {
		t.Errorf("never: %q", w.Header().Get("Location"))
	}
}

// POST /_theme is a theme switcher's form without javascript, answered by
// the render service ahead of every page: under an old name, under
// "always", under a catch-all that would claim it, it reaches the render
// service as /_theme - a redirect would send the post nowhere, or away
func TestThemePostsAreNeverMoved(t *testing.T) {
	var seen []string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/"}, {"pattern": "/:all*"}}, "redirects": []map[string]any{}})
			return
		}
		seen = append(seen, r.Method+" "+r.URL.Path)
		w.WriteHeader(http.StatusSeeOther)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	site, err := siteFromBuild(writeSite(t, map[string]any{"trailingSlash": "always", "hosts": map[string]any{
		"redirects": siteHosts["redirects"],
		"canonical": map[string]any{"to": "https://example.com", "status": 308},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, site: site, assets: &assetIndex{}}, u, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "example.com", "/")
	for _, c := range []struct{ host, target string }{{"www.example.com", "/_theme"}, {"elsewhere.example", "/_theme"}, {"example.com", "/_theme"}, {"example.com", "/_theme/"}} {
		seen = nil
		w := hostGet(t, front, "POST", c.host, c.target)
		if w.Code != http.StatusSeeOther || len(seen) != 1 || seen[0] != "POST /_theme" {
			t.Errorf("POST %s%s: %d %q, render saw %v", c.host, c.target, w.Code, w.Header().Get("Location"), seen)
		}
	}
	// the catch-all's other addresses are pages, and spelled with the slash
	if w := hostGet(t, front, "GET", "example.com", "/about"); w.Header().Get("Location") != "/about/" {
		t.Errorf("/about: %d %q", w.Code, w.Header().Get("Location"))
	}
}
