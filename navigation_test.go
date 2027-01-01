package borgo

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const navBuild = "0123456789abcdef"

func navTarget(page string) string {
	sep := "?"
	if strings.Contains(page, "?") {
		sep = "&"
	}
	return page + sep + "__borgo=nav&__borgo_build=" + navBuild
}

// a render service that answers navigations, as server.ts does: it says so in
// its table, wants the header, and names the tenant it was told. `on` false is
// one that was not asked to
func navRenderer(t testing.TB, on bool) (*url.URL, *atomic.Int64) {
	t.Helper()
	var renders atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			said := map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/news", "seconds": 60, "tags": []string{"news"}}, {"pattern": "/query", "seconds": 60, "query": []string{"page"}},
				{"pattern": "/mixed", "seconds": 60}, {"pattern": "/said", "seconds": 60}, {"pattern": "/plain"}, {"pattern": "/slow"},
			}, "redirects": testRedirects}
			if on {
				said["navigation"] = true
			}
			json.NewEncoder(w).Encode(said)
			return
		}
		n := renders.Add(1)
		if r.URL.Path == "/slow" {
			select {
			case <-r.Context().Done():
			case <-time.After(3 * time.Second):
			}
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		var of struct{ ID string }
		_, stated, _ := strings.Cut(r.Header.Get(tenantHeader), ".")
		raw, _ := base64.RawURLEncoding.DecodeString(stated)
		json.Unmarshal(raw, &of)
		body := fmt.Sprintf("n=%d id=%s host=%s query=%s", n, of.ID, r.Host, r.URL.RawQuery)
		// (the two that lie: an answer where a document was asked, and the reverse)
		asked := on && r.URL.Query().Get("__borgo") == "nav"
		if asked != (r.URL.Path == "/mixed") {
			if asked && r.Header.Get(navigationHeader) != "1" {
				http.Error(w, "no header", http.StatusBadRequest)
				return
			}
			if r.URL.Path == "/said" && r.Header.Get(sharedRenderHeader) == "1" {
				w.Header().Set(navigationPrivateHeader, "it holds a form")
			}
			w.Header().Set("Content-Type", navigationType)
			w.Header().Set("X-Borgo", "nav")
			fmt.Fprintf(w, "[\"borgo\",1,\"tokentok\",%q,\"\",{}]\n[%q]\n", navBuild, body)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>"+body+"</html>")
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return u, &renders
}

func navFront(t testing.TB, on bool, opts frontOptions) (http.Handler, *atomic.Int64) {
	t.Helper()
	return navFrontFor(t, on, opts, testRenderWait)
}

// navFrontFor is navFront for a test whose render does not end: wait is the
// time it has
func navFrontFor(t testing.TB, on bool, opts frontOptions, wait time.Duration) (http.Handler, *atomic.Int64) {
	t.Helper()
	u, renders := navRenderer(t, on)
	if opts.isr == nil {
		opts.isr = newIsr(nil, nil, func(string) {})
	}
	opts.trusted = trustAll
	front := newFrontHandler(apiUnderTest(), opts, u, testInternalKey, wait)
	// the table is read by the first request that could be a page
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/plain", nil))
	renders.Store(0)
	return front, renders
}

func navGet(h http.Handler, method, host, target string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://"+host+target, nil)
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func isAnswer(w *httptest.ResponseRecorder) bool {
	return w.Header().Get("Content-Type") == navigationType && strings.HasPrefix(w.Body.String(), `["borgo",`)
}

// The two are kept apart in the page cache, and beside every cache that is
// told of the page: whatever the order they are asked in
func TestAnAnswerAndADocumentAreNeverTakenForEachOther(t *testing.T) {
	for _, first := range []string{"document", "answer"} {
		front, renders := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
		targets := []string{"/news", navTarget("/news")}
		if first == "answer" {
			targets = []string{targets[1], targets[0]}
		}
		for range 3 {
			for _, target := range targets {
				answer := strings.Contains(target, "__borgo=nav")
				w := navGet(front, "GET", "app.example", target, navigationHeader, "1")
				if w.Code != 200 || isAnswer(w) != answer || strings.Contains(w.Body.String(), "<html>") == answer {
					t.Fatalf("%s first, %s: %d %q %q", first, target, w.Code, w.Header().Get("Content-Type"), w.Body.String())
				}
				// (what a cdn is told: the document may be shared, the answer never)
				h := w.Header()
				if answer && (h.Get("Cache-Control") != "private, no-store" || h.Get("Cdn-Cache-Control")+h.Get(surrogateKeyHeader)+h.Get("Cache-Tag")+h.Get("Etag")+h.Get("Expires") != "") {
					t.Errorf("an answer another cache may keep: %v", h)
				}
				if !answer && !edgeShared(w) {
					t.Errorf("the document is not shared any more: %v", h)
				}
			}
		}
		if n := renders.Load(); n != 2 {
			t.Errorf("%s first: %d renders for one document and one answer", first, n)
		}
	}
}

func TestNoQueryOfADocumentIsTheNameOfAnAnswer(t *testing.T) {
	front, _ := navFront(t, true, frontOptions{})
	navGet(front, "GET", "app.example", navTarget("/news"), navigationHeader, "1")
	navGet(front, "GET", "app.example", navTarget("/query?page=1"), navigationHeader, "1")
	for _, target := range []string{
		"/news", "/news?%23nav", "/news?__borgo=nav%23nav", "/news?x=%23nav", "/news?__borgo=x&__borgo=nav&__borgo_build=" + navBuild,
		"/query?page=1", "/query?page=1%23nav", "/query?page=1&__borgo_build=" + navBuild, "/query?__borgo=&page=1&__borgo=nav",
	} {
		if w := navGet(front, "GET", "app.example", target, navigationHeader, "1"); w.Code != 200 || !strings.Contains(w.Body.String(), "<html>") {
			t.Errorf("%s: %d %q", target, w.Code, w.Body.String())
		}
	}
}

// the key says the page's own query, the build and the messages the tab holds,
// each in one spelling
func TestTheKeyOfAnAnswer(t *testing.T) {
	policy := &isrPolicy{seconds: 60, queryDeclared: true, query: []string{"page"}}
	keyQuery := func(raw string, policy *isrPolicy) string {
		r := httptest.NewRequest("GET", "/news?"+raw, nil)
		return pageQuery(withNavigation(r, queryName(raw, "__borgo") == navigationDoor), policy)
	}
	same := []string{
		"page=1&__borgo=nav&__borgo_build=b&__borgo_i18n=v", "__borgo_i18n=v&__borgo_build=b&utm=9&__borgo=nav&page=1",
		"%5F_borgo=n%61v&page=1&__borgo_build=b&__borgo_i18n=v&__borgo_from=%2Fx&__borgo_build=other",
	}
	for _, raw := range same {
		if got, want := keyQuery(raw, policy), keyQuery(same[0], policy); got != want {
			t.Errorf("%q: %q, want %q", raw, got, want)
		}
	}
	seen := map[string]string{}
	for _, raw := range []string{same[0], "page=2&__borgo=nav&__borgo_build=b&__borgo_i18n=v", "page=1&__borgo=nav&__borgo_build=c&__borgo_i18n=v", "page=1&__borgo=nav&__borgo_build=b", "page=1&__borgo=nav&__borgo_build=b%26__borgo_i18n%3Dv", "page=1", "page=1&__borgo=props", "page=1&__borgo=props&__borgo_i18n=v"} {
		key := keyQuery(raw, policy)
		if other, taken := seen[key]; taken {
			t.Errorf("%q and %q are kept under one name, %q", raw, other, key)
		}
		seen[key] = raw
	}
}

// a render that is not what was asked for - a deploy half done, a fault - is
// given to nobody but whoever asked, if at all
func TestARenderOfTheOtherKindIsNotKept(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{})
	for _, target := range []string{"/mixed", navTarget("/mixed"), navTarget("/said")} {
		before := renders.Load()
		for range 3 {
			if w := navGet(front, "GET", "app.example", target, navigationHeader, "1"); w.Header().Get("X-Borgo-Cache") == "hit" {
				t.Errorf("%s was kept", target)
			}
		}
		if renders.Load()-before < 3 {
			t.Errorf("%s: %d renders", target, renders.Load()-before)
		}
	}
	if w := navGet(front, "GET", "app.example", navTarget("/said"), navigationHeader, "1"); w.Header().Get(navigationPrivateHeader) != "" {
		t.Error("the render service's word to the front reached a visitor")
	}
}

func TestWhoMayNotAskForAnAnswerIsRefusedBeforeAnythingAnswers(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	navGet(front, "GET", "app.example", navTarget("/news"), navigationHeader, "1")
	renders.Store(0)
	for name, c := range map[string]struct {
		method string
		status int
		header []string
	}{
		"no header":         {"GET", 400, nil},
		"a header of 0":     {"GET", 400, []string{navigationHeader, "0"}},
		"another site":      {"GET", 400, []string{navigationHeader, "1", "Sec-Fetch-Site", "cross-site"}},
		"a site beside it":  {"GET", 400, []string{navigationHeader, "1", "Sec-Fetch-Site", "same-site"}},
		"opened as a page":  {"GET", 400, []string{"Sec-Fetch-Site", "none", "Sec-Fetch-Mode", "navigate"}},
		"a HEAD without it": {"HEAD", 400, nil},
		"a form":            {"POST", 405, []string{navigationHeader, "1"}},
		"a delete":          {"DELETE", 405, []string{navigationHeader, "1"}},
	} {
		// (a page that is kept, one that is not, one that moved, and one that is not there)
		for _, page := range []string{"/news", "/plain", "/old", "/nothing"} {
			w := navGet(front, c.method, "app.example", navTarget(page), c.header...)
			if w.Code != c.status || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Type") != "text/plain; charset=utf-8" || strings.Contains(w.Body.String(), "borgo\",") || w.Header().Get("Location") != "" {
				t.Errorf("%s, %s: %d %v %q", name, page, w.Code, w.Header(), w.Body.String())
			}
		}
	}
	if renders.Load() != 0 {
		t.Errorf("%d renders for who may not ask", renders.Load())
	}
	if w := navGet(front, "GET", "app.example", navTarget("/news"), navigationHeader, "1", "Sec-Fetch-Site", "same-origin"); !isAnswer(w) {
		t.Errorf("the page's own: %d %q", w.Code, w.Body.String())
	}
}

// why a tab loads a document is counted, by a word of the list and no other,
// and only of a page of this site. The list holds every word the tab has
func TestADocumentLoadedInsteadIsCountedByItsReason(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{})
	was := navigationDocuments.seen
	navigationDocuments.seen = nil
	defer func() { navigationDocuments.seen = was }()
	tell := func(why string, header ...string) int {
		w := navGet(front, "GET", "app.example", "/plain?__borgo=nav", append([]string{navigationHeader, why}, header...)...)
		if w.Code == 204 && (w.Body.Len() > 0 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get(navigationWho) != "") {
			t.Errorf("%s: %v %q", why, w.Header(), w.Body.String())
		}
		return w.Code
	}
	for _, c := range []struct {
		why, site string
		status    int
	}{{"cold", "same-origin", 204}, {"cold", "", 204}, {"build", "same-origin", 204}, {"build", "cross-site", 400}, {"build", "same-site", 400}, {"a word", "same-origin", 400}, {"Cold", "same-origin", 400}} {
		if got := tell(c.why, "Sec-Fetch-Site", c.site); got != c.status {
			t.Errorf("%s from %q: %d", c.why, c.site, got)
		}
	}
	var b strings.Builder
	navigationDocuments.write(&b)
	if got := b.String(); !strings.HasSuffix(got, "counter\nborgo_navigation_documents_total{reason=\"build\"} 1\nborgo_navigation_documents_total{reason=\"cold\"} 2\n") {
		t.Error(got)
	}
	if renders.Load() != 0 {
		t.Errorf("%d renders", renders.Load())
	}
	b.Reset()
	// (an app without navigations has no such line; and one that has counted keeps it, whatever is served next)
	navFront(t, false, frontOptions{})
	if navigationDocuments.write(&b); b.Len() == 0 {
		t.Error("the count is gone with the build")
	}
	b.Reset()
	navigationDocuments.seen = nil
	if navigationDocuments.write(&b); b.Len() > 0 {
		t.Error(b.String())
	}
	// (of a reading that takes nothing from the visitor, which loads nothing)
	quiet := []string{"anew"}
	for file, words := range map[string]string{
		"navigation-client.js": `refuse\("([a-z0-9]+)"\)`,
		"navigation-router.ts": `(?:browser\(|, push, )"([a-z]+)"\)`,
		"navigation-server.ts": `[ .]load\(req, "([a-z]+)"`,
		"navigation-writer.ts": `(?m)^export type LoadReason = (.*)$`,
	} {
		source, err := os.ReadFile("packages/borgo/src/" + file)
		if err != nil {
			t.Fatal(err)
		}
		found := regexp.MustCompile(words).FindAllStringSubmatch(string(source), -1)
		if len(found) == 0 {
			t.Errorf("%s: no word", file)
		}
		for _, m := range found {
			for _, word := range regexp.MustCompile(`[a-z0-9]+`).FindAllString(m[1], -1) {
				if !slices.Contains(documentReasons, word) && !slices.Contains(quiet, word) {
					t.Errorf("%s has %q, and the list has not", file, word)
				}
			}
		}
	}
}

// what the app's middleware closes is closed at both doors, and what it says
// of caches is of the document
func TestTheAppsMiddlewareStandsBeforeAnAnswer(t *testing.T) {
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Cookie") == "" {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			for _, name := range []string{"Cache-Control", "CDN-Cache-Control", "Cloudflare-CDN-Cache-Control", "Surrogate-Control"} {
				w.Header().Set(name, "public, s-maxage=600")
			}
			w.Header().Set("ETag", `"x"`)
			w.Header().Set("X-Of-The-App", "1")
			next.ServeHTTP(w, r)
		})
	}}
	front, renders := navFront(t, true, frontOptions{app: app})
	for _, page := range []string{"/news", "/plain", "/old"} {
		if w := navGet(front, "GET", "app.example", navTarget(page), navigationHeader, "1"); w.Code != 403 || w.Body.String() != "forbidden\n" {
			t.Errorf("%s: %d %q", page, w.Code, w.Body.String())
		}
		w := navGet(front, "GET", "app.example", navTarget(page), navigationHeader, "1", "Cookie", "a=1")
		h := w.Header()
		if w.Code != 200 || h.Get("Content-Type") != navigationType || h.Get("Cache-Control") != "private, no-store" || h.Get("X-Of-The-App") != "1" {
			t.Errorf("%s: %d %v", page, w.Code, h)
		}
		if h.Get("Cdn-Cache-Control")+h.Get("Cloudflare-Cdn-Cache-Control")+h.Get("Surrogate-Control")+h.Get("Etag") != "" {
			t.Errorf("%s: what the app said of the page's caches is on the answer: %v", page, h)
		}
	}
	if renders.Load() == 0 {
		t.Error("nothing was rendered, and nothing was tested")
	}
}

func TestAMovedAddressSendsANavigationOn(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{})
	for target, want := range map[string]string{
		"/old":             `["go",%q,"/new"]`,
		"/posts/hello?x=1": `["go",%q,"/blog/hello?x=1"]`,
		"/people/ana?a=1":  `["go",%q,"https://team.example.com/ana?a=1"]`,
	} {
		w := navGet(front, "GET", "app.example", navTarget(target)+"&__borgo_i18n=v2&%5F_borgo_from=%2F", navigationHeader, "1")
		lines := strings.Split(strings.TrimSuffix(w.Body.String(), "\n"), "\n")
		var first []any
		if len(lines) != 2 || json.Unmarshal([]byte(lines[0]), &first) != nil || len(first) != 6 || first[3] != navBuild || first[4] != "" {
			t.Fatalf("%s: %q", target, w.Body.String())
		}
		if w.Code != 200 || w.Header().Get("Location") != "" || lines[1] != fmt.Sprintf(want, first[2]) {
			t.Errorf("%s: %d %q", target, w.Code, lines[1])
		}
	}
	if w := navGet(front, "HEAD", "app.example", navTarget("/old"), navigationHeader, "1"); w.Code != 200 || w.Body.Len() != 0 {
		t.Errorf("HEAD: %d %q", w.Code, w.Body.String())
	}
	// a build that is none is not said back, and nothing of it is
	if w := navGet(front, "GET", "app.example", `/old?__borgo=nav&__borgo_build=%22%5D%0A%5B%22go%22`, navigationHeader, "1"); strings.Count(w.Body.String(), "\n") != 2 || !strings.Contains(w.Body.String(), `,"","",{}]`) {
		t.Errorf("%q", w.Body.String())
	}
	if renders.Load() != 0 {
		t.Error("a moved address was rendered")
	}
	for to, want := range map[string]bool{"/a": true, "https://a.example/": true, "HTTP://a.example": true, "//a.example": false, "javascript:alert(1)": false, "data:text/html,x": false, "/a\nb": false, `/\a.example`: false, "a": false, "": false} {
		if sentTo(to) != want {
			t.Errorf("sentTo(%q) is %v", to, !want)
		}
	}
}

// what the reader refuses is not said: the document's own redirect goes there, or not
func TestWhereAnAnswerMaySendIsWhatTheFormatSays(t *testing.T) {
	r := httptest.NewRequest("GET", "http://app.example"+navTarget("/old"), nil)
	for location, goes := range map[string]bool{
		"/": true, "/a?b=1#c": true, "https://elsewhere.test/a": true, "HTTP://elsewhere.test": true,
		"": false, "//elsewhere.test": false, "a/b": false, "/a b": false, "/\\elsewhere.test": false, "/a\nb": false,
		"javascript:alert(1)": false, "data:text/html,x": false, "https:/elsewhere.test": false,
	} {
		w := httptest.NewRecorder()
		goNavigation(w, r, location)
		_, second, _ := strings.Cut(w.Body.String(), "\n")
		if got := strings.HasPrefix(second, `["go",`); got != goes || !goes && !strings.HasPrefix(second, `["load",`) {
			t.Errorf("%q: %q, sent there should be %v", location, second, goes)
		}
	}
}

// Every door of a page, asked as B when A's copy is there; an unknown name, and
// one whose tenant the app could not say
func TestAnAnswerIsItsTenants(t *testing.T) {
	s := withShops(t)
	front, renders := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	for _, target := range []string{navTarget("/news"), "/news", navTarget("/query?page=1"), navTarget("/plain")} {
		for range 3 {
			for _, id := range []string{"a", "b"} {
				w := navGet(front, "GET", id+".example", target, navigationHeader, "1")
				if w.Code != 200 || !strings.Contains(w.Body.String(), "id="+id+" ") || isAnswer(w) != strings.Contains(target, "nav") {
					t.Errorf("%s asked as %s: %d %q", target, id, w.Code, w.Body.String())
				}
			}
		}
	}
	if w := navGet(front, "GET", "b.example", navTarget("/news"), navigationHeader, "1"); w.Header().Get("X-Borgo-Cache") != "hit" {
		t.Error("nothing was kept, and nothing was tested")
	}
	same := func(what, host string, status int) {
		t.Helper()
		before := renders.Load()
		for _, page := range []string{"/news", "/plain", "/old"} {
			document := navGet(front, "GET", host, page)
			answer := navGet(front, "GET", host, navTarget(page), navigationHeader, "1")
			if document.Code != status || answer.Code != status || isAnswer(answer) || answer.Body.String() != document.Body.String() {
				t.Errorf("%s, %s: the document %d, the answer %d %q", what, page, document.Code, answer.Code, answer.Body.String())
			}
		}
		if renders.Load() != before {
			t.Errorf("%s: something was rendered", what)
		}
	}
	same("a name of nobody's", "nobody.example", 404)
	s.mu.Lock()
	s.down = io.ErrUnexpectedEOF
	s.mu.Unlock()
	same("a tenant nobody could say", "c.example", 503)
	s.mu.Lock()
	s.down = nil
	s.mu.Unlock()
	// a domain that moved: what was kept of the one is not the other's
	ForgetTenant("a")
	s.set("a.example", "b")
	if w := navGet(front, "GET", "a.example", navTarget("/news"), navigationHeader, "1"); !strings.Contains(w.Body.String(), "id=b ") {
		t.Errorf("a domain that moved: %q", w.Body.String())
	}
	// and one that is no more
	s.set("b.example", "")
	ForgetTenant("b")
	same("a tenant that is gone", "b.example", 404)
}

// Whose an answer is, in a word nobody can read: the tab draws a page anew where
// the one on screen was somebody else's
func TestAnAnswerSaysWhoseItIs(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("k", 40))
	front, _ := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	signed := func(name string, age time.Duration) string {
		w := httptest.NewRecorder()
		if err := SetSession(w, map[string]string{"name": name}, age); err != nil {
			t.Fatal(err)
		}
		c := w.Result().Cookies()[0]
		return c.Name + "=" + c.Value
	}
	who := func(host, target string, header ...string) string {
		t.Helper()
		w := navGet(front, "GET", host, target, append([]string{navigationHeader, "1"}, header...)...)
		if w.Code != 200 {
			t.Fatalf("%s: %d", target, w.Code)
		}
		return w.Header().Get(navigationWho)
	}
	for _, page := range []string{"/news", "/plain", "/news"} {
		at := navTarget(page)
		ada, bob := who("app.example", at, "Cookie", signed("ada", time.Hour)), who("app.example", at, "Cookie", signed("bob", time.Hour))
		if len(ada) != 18 || ada == bob {
			t.Errorf("%s: ada is %q and bob %q", page, ada, bob)
		}
		// (a session written again is the same visitor's)
		if again := who("app.example", at, "Cookie", signed("ada", 2*time.Hour)); again != ada {
			t.Errorf("%s: ada is %q, and %q after a renewal", page, ada, again)
		}
		if nobody := who("app.example", at); nobody != "" {
			t.Errorf("%s: nobody is %q", page, nobody)
		}
		if forged := who("app.example", at, "Cookie", signed("ada", time.Hour)+"x"); forged == ada {
			t.Errorf("%s: a cookie nobody signed is ada's", page)
		}
	}
	// (the app's word on who asks, for a request that brings another's cookie too)
	as := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		front.ServeHTTP(w, WithSession(r, map[string]string{"name": "bot"}))
	})
	w := navGet(as, "GET", "app.example", navTarget("/plain"), navigationHeader, "1", "Cookie", signed("ada", time.Hour))
	if got := w.Header().Get(navigationWho); got == "" || got == who("app.example", navTarget("/plain"), "Cookie", signed("ada", time.Hour)) {
		t.Errorf("the app said who it is, and the answer says %q", got)
	}
	// a document and a file say nothing of it
	if w := navGet(front, "GET", "app.example", "/plain", "Cookie", signed("ada", time.Hour)); w.Header().Get(navigationWho) != "" {
		t.Error("a document says whose it is")
	}
	s := withShops(t)
	shops, _ := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	of := func(host string) string {
		return navGet(shops, "GET", host, navTarget("/news"), navigationHeader, "1").Header().Get(navigationWho)
	}
	a, b := of("a.example"), of("b.example")
	if a == "" || a == b {
		t.Errorf("two tenants: %q and %q", a, b)
	}
	// a name that another tenant has now
	ForgetTenant("a")
	s.set("a.example", "b")
	if now := of("a.example"); now != b {
		t.Errorf("a domain that moved says %q, and its tenant is %q", now, b)
	}
}

// many at once, for one page of two tenants: a render in flight is shared by
// the visitors of one name and door and by nobody else
func TestAnswersInFlightAreSharedWithinATenantAlone(t *testing.T) {
	withShops(t)
	front, _ := navFront(t, true, frontOptions{})
	wrong := make(chan string, 200)
	for i := range 200 {
		go func() {
			id, target, answer := "ab"[i%2:i%2+1], "/news", i%4 < 2
			if answer {
				target = navTarget(target)
			}
			w := navGet(front, "GET", id+".example", target, navigationHeader, "1")
			if w.Code != 200 || !strings.Contains(w.Body.String(), "id="+id+" ") || isAnswer(w) != answer {
				wrong <- fmt.Sprintf("%s %s: %d %q", id, target, w.Code, w.Body.String())
				return
			}
			wrong <- ""
		}()
	}
	for range 200 {
		if said := <-wrong; said != "" {
			t.Error(said)
		}
	}
}

// An edge that keeps by the address alone, whatever Vary says, and what a
// cache that shares by mistake is told: the answer has an address of its own
// and is never to be shared
func TestACacheThatIgnoresVaryGivesNeitherForTheOther(t *testing.T) {
	front, _ := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	type copyOf struct{ body, kind string }
	edge := map[string]copyOf{}
	ask := func(target string, header ...string) copyOf {
		if c, ok := edge[target]; ok {
			return c
		}
		w := navGet(front, "GET", "app.example", target, header...)
		c := copyOf{w.Body.String(), w.Header().Get("Content-Type")}
		if said := w.Header().Get("Cache-Control"); !strings.Contains(said, "private") && !strings.Contains(said, "no-store") {
			edge[target] = c
		}
		return c
	}
	for range 2 {
		for _, c := range []struct {
			target, kind string
			header       []string
		}{
			// (somebody opens the address of an answer first: a refusal, that stays with him)
			{navTarget("/news"), "text/plain; charset=utf-8", nil},
			{navTarget("/news"), navigationType, []string{navigationHeader, "1"}},
			{"/news", "text/html; charset=utf-8", []string{navigationHeader, "1"}},
			{"/news", "text/html; charset=utf-8", nil},
		} {
			if got := ask(c.target, c.header...); got.kind != c.kind {
				t.Errorf("%s %v: %q %q", c.target, c.header, got.kind, got.body)
			}
		}
	}
	if len(edge) != 1 {
		t.Errorf("the edge kept %d, want the document alone", len(edge))
	}
}

// a mirror (mirror.go) is such an edge of borgo's own
func TestAMirrorKeepsNoAnswer(t *testing.T) {
	h := http.Header{"Cache-Control": {"private, no-store"}, "Content-Type": {navigationType}}
	kept := httptest.NewRecorder()
	maps.Copy(kept.Header(), h)
	if edgeShared(kept) {
		t.Error("shared")
	}
	rig := newMirrorRig(t)
	rig.get("/plain")
	// (the origin's pages answer navigations)
	frontPolicies.Load().current.Load().navigation = true
	for range 3 {
		if res, body := rig.get(navTarget("/news")); res.StatusCode != 400 || state(res) == "hit" {
			t.Errorf("%d %s %q", res.StatusCode, state(res), body)
		}
	}
}

func TestThePageThatDrawsNothingEndsLikeItsDocument(t *testing.T) {
	// a second for a render that would take three
	front, _ := navFrontFor(t, true, frontOptions{}, time.Second)
	document, answer := navGet(front, "GET", "app.example", "/slow"), navGet(front, "GET", "app.example", navTarget("/slow"), navigationHeader, "1")
	if document.Code < 500 || answer.Code != document.Code || isAnswer(answer) {
		t.Errorf("a render past its time: the document %d, the answer %d %q", document.Code, answer.Code, answer.Body.String())
	}
}

// BORGO_MAX_RENDERS counts an answer as it counts a document, in one number
func TestAnswersAndDocumentsAreCountedTogetherAgainstTheLimitOfRenders(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{maxRenders: 2, renderWait: 50 * time.Millisecond})
	codes := make(chan int, 8)
	var all sync.WaitGroup
	for n := range 8 {
		all.Go(func() {
			// (each from an address of its own: one has a share)
			from := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				r.RemoteAddr = fmt.Sprintf("192.0.2.%d:9", n)
				front.ServeHTTP(w, r)
			})
			if n%2 == 0 {
				codes <- navGet(from, "GET", "app.example", "/slow").Code
			} else {
				codes <- navGet(from, "GET", "app.example", navTarget("/slow"), navigationHeader, "1").Code
			}
		})
	}
	all.Wait()
	close(codes)
	busy := 0
	for code := range codes {
		if code == http.StatusServiceUnavailable {
			busy++
		}
	}
	if renders.Load() != 2 || busy != 6 {
		t.Errorf("8 asked at once with a limit of 2: %d rendered and %d refused, want 2 and 6", renders.Load(), busy)
	}
}

func TestTheKindOfAnAnswerIsThePropsOne(t *testing.T) {
	front, _ := navFront(t, true, frontOptions{access: true})
	kindsLogged(t, front, []kindCase{
		{"GET", navTarget("/plain"), map[string]string{navigationHeader: "1"}, kindProps},
		{"GET", navTarget("/plain"), map[string]string{navigationHeader: "1", prefetchHeader: "1"}, kindPrefetch},
		{"GET", navTarget("/old"), map[string]string{navigationHeader: "1"}, kindRedirect},
		{"GET", "/plain", map[string]string{navigationHeader: "1"}, kindDocument},
	})
}

// a render service that says nothing of navigations: every answer of the front
// is what it was, whatever the address says and whoever writes the header
func TestWithoutNavigationTheNameMeansNothing(t *testing.T) {
	front, _ := navFront(t, false, frontOptions{cdn: true, ownCSP: true, access: true})
	for _, method := range []string{"GET", "HEAD", "POST"} {
		w := navGet(front, method, "app.example", navTarget("/news"))
		if w.Code != 200 || w.Header().Get("Content-Type") != "text/html; charset=utf-8" {
			t.Errorf("%s: %d %v %q", method, w.Code, w.Header(), w.Body.String())
		}
	}
	if w := navGet(front, "GET", "app.example", navTarget("/old")); w.Code != 308 || w.Header().Get("Location") != "/new?__borgo=nav&__borgo_build="+navBuild {
		t.Errorf("%d %q", w.Code, w.Header().Get("Location"))
	}
	policy := &isrPolicy{seconds: 60, queryDeclared: true, query: []string{"page"}}
	if key := keyQuery("page=1&__borgo=nav&__borgo_build=b", policy); key != "page=1" {
		t.Errorf("key %q", key)
	}
	kindsLogged(t, front, []kindCase{{"GET", navTarget("/plain"), nil, kindDocument}})
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestQueryNameReadsAsTheRenderServiceDoes(t *testing.T) {
	raw, err := os.ReadFile("packages/borgo/test/fixtures/navigation-query.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct{ Cases [][3]*string }
	if err := json.Unmarshal(raw, &file); err != nil || len(file.Cases) < 30 {
		t.Fatalf("%d cases, %v", len(file.Cases), err)
	}
	// what the render service is sent, by the proxy the front has
	var got string
	proxy := &httputil.ReverseProxy{
		Rewrite: func(*httputil.ProxyRequest) {},
		Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			got = r.URL.RawQuery
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: http.NoBody, Request: r}, nil
		}),
	}
	send := func(query string) string {
		r := httptest.NewRequest("GET", "http://render/", nil)
		r.URL.RawQuery = query
		proxy.ServeHTTP(httptest.NewRecorder(), r)
		return got
	}
	for _, c := range file.Cases {
		query, sent, want := *c[0], *c[0], *c[2]
		if c[1] != nil {
			sent = *c[1]
		}
		if got := send(query); got != sent {
			t.Errorf("%q is sent as %q, want %q", query, got, sent)
		}
		if got := queryName(query, "__borgo"); got != want {
			t.Errorf("%q: %q, want %q", query, got, want)
		}
	}
	// more pairs than are read at all: none is
	many := "__borgo=nav" + strings.Repeat("&a", 20_000)
	first, _ := url.ParseQuery(send(many))
	if got := queryName(many, "__borgo"); got != first.Get("__borgo") {
		t.Errorf("of too many pairs %q, and %q is sent", got, first.Get("__borgo"))
	}
}

// a client of its own can write one, which no browser sends: this process kept it in the query and the render service cut
// it off, so the first took "__borgo=nav#x" for a document's address and the second for an answer's
func TestAnAddressWithAHashIsRefused(t *testing.T) {
	front, renders := navFront(t, true, frontOptions{cdn: true, ownCSP: true})
	server := httptest.NewServer(front)
	defer server.Close()
	for _, target := range []string{"/news?__borgo=nav#x", navTarget("/news") + "#x", "/news?a=1#", "/plain?a#b"} {
		conn, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: app.example\r\n%s: 1\r\nConnection: close\r\n\r\n", target, navigationHeader)
		said, _ := io.ReadAll(conn)
		conn.Close()
		if !strings.HasPrefix(string(said), "HTTP/1.1 400 ") {
			t.Errorf("%s: %.200q", target, said)
		}
	}
	if renders.Load() != 0 {
		t.Errorf("%d renders for an address that is none", renders.Load())
	}
}
