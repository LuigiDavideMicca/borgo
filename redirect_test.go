package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

var testRedirects = []map[string]any{
	{"from": "/old", "to": "/new", "status": 308},
	{"from": "/campaign", "to": "/landing?src=campaign#top", "status": 302},
	{"from": "/posts/:slug", "to": "/blog/[slug]", "status": 301},
	{"from": "/go/:target", "to": "/[target]", "status": 307},
	{"from": "/docs/:path*", "to": "/guide/[[...path]]", "status": 308},
	{"from": "/people/:name", "to": "https://team.example.com/[name]", "status": 302},
	{"from": "/elsewhere", "to": "https://example.com", "status": 301},
	{"from": "/café", "to": "/über", "status": 308},
	{"from": "/feed.xml", "to": "/rss.xml", "status": 301},
	{"from": "/it/blog/only-english", "to": "/en/blog/only-english", "status": 307},
	// a table can say anything; /api is the api's whatever it says
	{"from": "/api/old", "to": "/api/new", "status": 308},
}

// a render service declaring pages and redirects, counting what it renders
func redirectRenderer(t *testing.T, renders *int32) *url.URL {
	t.Helper()
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{
				"boot":      1,
				"routes":    []map[string]any{{"pattern": "/blog/:slug"}, {"pattern": "/:lang/blog/:slug"}},
				"redirects": testRedirects,
			})
			return
		}
		atomic.AddInt32(renders, 1)
		io.WriteString(w, "<html>page</html>")
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	return u
}

func TestTheFrontAnswersTheRedirectTableBeforeAnyRender(t *testing.T) {
	var renders int32
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "api") })
	front := newFrontHandler(api, frontOptions{trusted: trustAll}, redirectRenderer(t, &renders), testInternalKey, testRenderWait)
	// the table is read by the first request that could be a page
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/blog/x", nil))
	atomic.StoreInt32(&renders, 0)

	cases := []struct {
		method, target string
		status         int
		location       string
	}{
		{"GET", "/old", 308, "/new"},
		{"GET", "/old?utm_source=a&q=%20x", 308, "/new?utm_source=a&q=%20x"},
		{"HEAD", "/old", 308, "/new"},
		{"POST", "/old", 308, "/new"},
		{"GET", "/campaign", 302, "/landing?src=campaign#top"},
		{"GET", "/campaign?a=1", 302, "/landing?src=campaign&a=1#top"},
		{"GET", "/posts/hello", 301, "/blog/hello"},
		{"GET", "/posts/a%20b", 301, "/blog/a%20b"},
		{"GET", "/posts/caf%C3%A9", 301, "/blog/caf%C3%A9"},
		{"GET", "/go/evil.example", 307, "/evil.example"},
		{"GET", "/go/%5Cevil.example", 307, "/%5Cevil.example"},
		{"GET", "/go/%5C%5Cevil.example", 307, "/%5C%5Cevil.example"},
		{"GET", "/go/@evil.example", 307, "/@evil.example"},
		{"GET", "/go/javascript:alert(1)", 307, "/javascript:alert%281%29"},
		{"GET", "/go/%09evil.example", 307, "/%09evil.example"},
		{"GET", "/docs", 308, "/guide"},
		{"GET", "/docs/a/b%20c", 308, "/guide/a/b%20c"},
		{"GET", "/people/ana", 302, "https://team.example.com/ana"},
		{"GET", "/people/@evil.example", 302, "https://team.example.com/@evil.example"},
		{"GET", "/elsewhere?x=1", 301, "https://example.com?x=1"},
		{"GET", "/caf%C3%A9", 308, "/%C3%BCber"},
		// the canonical spelling first, the table on the next request
		{"GET", "/caf%c3%a9", 308, "/caf%C3%A9"},
		{"GET", "/feed.xml", 301, "/rss.xml"},
		{"GET", "/it/blog/only-english", 307, "/en/blog/only-english"},
		{"GET", "/Old", 404, ""},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest(c.method, c.target, nil))
		if c.location == "" {
			if w.Header().Get("Location") != "" && w.Code == c.status {
				t.Errorf("%s %s was redirected to %q", c.method, c.target, w.Header().Get("Location"))
			}
			continue
		}
		if w.Code != c.status || w.Header().Get("Location") != c.location {
			t.Errorf("%s %s: %d %q, want %d %q", c.method, c.target, w.Code, w.Header().Get("Location"), c.status, c.location)
		}
	}
	if n := atomic.LoadInt32(&renders); n != 1 {
		t.Errorf("the render service was asked %d times, want 1 - /Old, which is no redirect", n)
	}

	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/api/old", nil))
	if w.Code != 200 || w.Body.String() != "api" {
		t.Errorf("/api/old was not the api's: %d %q", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/blog/hello", nil))
	if w.Code != 200 || w.Header().Get("Location") != "" {
		t.Errorf("a page that is no redirect answered %d %q", w.Code, w.Header().Get("Location"))
	}
}

// A client navigation and an enhanced form post get the redirect as data, the
// way a loader's redirect() reaches them: a fetch that followed a 30x would
// render the target's props at the old address.
func TestARedirectReachesAClientNavigationAsData(t *testing.T) {
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, redirectRenderer(t, &renders), testInternalKey, testRenderWait)

	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/posts/hello?x=1&__borgo=props&__borgo_i18n=v2", nil))
	if w.Code != 200 || w.Header().Get("Location") != "" || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("props: %d, Location %q, Cache-Control %q", w.Code, w.Header().Get("Location"), w.Header().Get("Cache-Control"))
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["redirect"] != "/blog/hello?x=1" {
		t.Fatalf("props body %q (%v)", w.Body.String(), err)
	}

	w = httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/people/ana?%5F_borgo=props&a=1&__borgo%5Fi18n=v2", nil))
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["redirect"] != "https://team.example.com/ana?a=1" {
		t.Fatalf("an encoded __borgo was carried to the target: %q (%v)", w.Body.String(), err)
	}

	req := httptest.NewRequest("POST", "/old", strings.NewReader("a=1"))
	req.Header.Set("X-Borgo-Action", "1")
	w = httptest.NewRecorder()
	front.ServeHTTP(w, req)
	if w.Code != 200 || w.Header().Get("X-Borgo") != "action" || !strings.Contains(w.Body.String(), `"redirect":"/new"`) {
		t.Fatalf("action: %d %q %q", w.Code, w.Header().Get("X-Borgo"), w.Body.String())
	}
	if n := atomic.LoadInt32(&renders); n != 0 {
		t.Errorf("the render service was asked %d times", n)
	}
}

func TestTheAccessLogNamesTheRedirect(t *testing.T) {
	buf := captured(t)
	var renders int32
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{access: true, trusted: trustAll}, redirectRenderer(t, &renders), testInternalKey, testRenderWait)
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/posts/"+pathSecret, nil))
	var rec map[string]any
	for _, r := range records(t, buf) {
		if r["msg"] == "request" {
			rec = r
		}
	}
	if rec == nil || rec["path"] != "/posts/[slug]" || rec["route"] != "/posts/:slug" || rec["redirect"] != "/blog/[slug]" || rec["status"] != float64(301) {
		t.Fatalf("logged %v", rec)
	}
	if strings.Contains(buf.String(), pathSecret) {
		t.Errorf("the param reached the access log:\n%s", buf.String())
	}
}

func TestATableThatCouldLeaveTheHostIsDropped(t *testing.T) {
	raw := func(from, to string, status int) json.RawMessage {
		b, _ := json.Marshal(map[string]any{"from": from, "to": to, "status": status})
		return b
	}
	bs := string(rune(92))
	got := parseRedirects([]json.RawMessage{
		raw("/a", "//evil.example", 308),
		raw("/a", bs+"evil.example", 308),
		raw("/a", "/"+bs+"evil.example", 308),
		raw("/a", "javascript:alert(1)", 308),
		raw("/a", "evil.example", 308),
		raw("/a", "https://[x].example/", 308),
		raw("/a", "https://user@evil.example/", 308),
		raw("/a", "/b", 303),
		raw("/a", "/b", 200),
		raw("a", "/b", 308),
		raw("/a", "/b c", 308),
		json.RawMessage(`"not an object"`),
		raw("/a", "/x/../a", 308),
		raw("/a", "/./a", 308),
		raw("/a", "https://example.com/x/%2E%2E/a", 308),
		raw("/a", "/x/.%2e/a", 308),
		raw("/kept", "/b", 308),
	})
	if len(got) != 1 || got[0].from != "/kept" {
		t.Fatalf("kept %+v", got)
	}
}

// The last check before a location goes out, for a table that reached it
// without the parse: a path a browser would read as another host is no answer.
func TestALocationReadAsAnotherHostIsNotAnswered(t *testing.T) {
	bs := string(rune(92))
	table := compileRedirectTable([]redirectRule{
		{from: "/b", to: "/" + bs + "evil.example", status: 308},
		{from: "/c/:x", to: "https://example.com/[x]", status: 308},
	})
	for _, p := range []string{"/b"} {
		if _, location, ok := table.lookup(p, ""); ok {
			t.Errorf("%s answered %q", p, location)
		}
	}
	if _, location, ok := table.lookup("/c/x", ""); !ok || location != "https://example.com/x" {
		t.Errorf("/c/x answered %q %v", location, ok)
	}
}

// Whatever a param holds, the location stays on the host the table names: a
// relative one is a path, never //host or /\host, and an absolute one keeps
// its host.
func FuzzRedirectStaysOnItsHost(f *testing.F) {
	bs := string(rune(92))
	for _, seed := range []string{"x", "%2F%2Fevil", bs + bs + "evil", "@evil", "..", "%00", "a b", "%5C", "?x", "#y", ":", "évil"} {
		f.Add(seed, seed)
	}
	rules := compileRedirectTable([]redirectRule{
		{from: "/a/:x", to: "/[x]", status: 308},
		{from: "/b/:x/:y", to: "/[x]/[y]", status: 308},
		{from: "/c/:rest+", to: "/[...rest]", status: 308},
		{from: "/d/:rest*", to: "https://example.com/[[...rest]]", status: 308},
	})
	f.Fuzz(func(t *testing.T, one, two string) {
		for _, p := range []string{"/a/" + url.PathEscape(one), "/b/" + url.PathEscape(one) + "/" + url.PathEscape(two), "/c/" + url.PathEscape(one) + "/" + url.PathEscape(two), "/d/" + url.PathEscape(one)} {
			_, location, ok := rules.lookup(p, "")
			if !ok {
				continue
			}
			if strings.HasPrefix(p, "/d/") {
				u, err := url.Parse(location)
				if err != nil || u.Host != "example.com" || u.User != nil {
					t.Fatalf("%s went to %q", p, location)
				}
				continue
			}
			if !strings.HasPrefix(location, "/") || strings.HasPrefix(location, "//") || strings.HasPrefix(location, "/"+bs) {
				t.Fatalf("%s went to %q", p, location)
			}
			if u, err := url.Parse(location); err != nil || u.Host != "" {
				t.Fatalf("%s went to %q, a url with a host", p, location)
			}
		}
	})
}
