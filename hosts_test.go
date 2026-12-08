package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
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
	front := newFrontHandler(api, frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": siteHosts}), testInternalKey, time.Second)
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": hosts}), testInternalKey, time.Second)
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, assets: &assetIndex{}}, siteRenderer(t, &renders, map[string]any{"trailingSlash": "always"}), testInternalKey, time.Second)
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, nil), testInternalKey, time.Second)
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"trailingSlash": "always"}), testInternalKey, time.Second)
	if w := hostGet(t, front, "GET", "example.com", "/about/"); w.Code != 200 || w.Header().Get("Location") != "" {
		t.Errorf("/about/ first: %d %q", w.Code, w.Header().Get("Location"))
	}

	down := &url.URL{Scheme: "http", Host: "127.0.0.1:1"}
	front = newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, down, testInternalKey, 200*time.Millisecond)
	for target, location := range map[string]string{"/about/": "/about", "/ab%6Fut/": "/about", "/about": ""} {
		if w := hostGet(t, front, "GET", "example.com", target); w.Header().Get("Location") != location {
			t.Errorf("%s with no table: %d %q, want %q", target, w.Code, w.Header().Get("Location"), location)
		}
	}
}

// A name hosts moves, asked for before anything read the table, is answered
// once the page request has read it - and an /api call or a file asks the
// render service nothing it would not have asked before.
func TestAHostAskedForFirstIsAnsweredOnceThePageReadTheTable(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, siteRenderer(t, &renders, map[string]any{"hosts": siteHosts}), testInternalKey, time.Second)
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
