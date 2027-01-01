package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// docs/design/security-tests.md, group 3: a copy the front keeps for
// everybody is the answer to its key and to nothing else. Whatever a request
// carries beside what is in the key - a header, a cookie, a spelling - must
// neither change the copy nor choose another one.

// a render service that writes into the page everything it was sent, so that
// a copy made from one visitor's request shows it to the next
type echoRenderer struct {
	url     *url.URL
	mu      sync.Mutex
	shared  []http.Header
	renders int32
	// what a shared render answers with beside the page
	setCookie string
}

func newEchoRenderer(t *testing.T, routes []map[string]any) *echoRenderer {
	t.Helper()
	e := &echoRenderer{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": routes})
			return
		}
		atomic.AddInt32(&e.renders, 1)
		if r.Header.Get(sharedRenderHeader) == "1" {
			e.mu.Lock()
			e.shared = append(e.shared, r.Header.Clone())
			e.mu.Unlock()
			if e.setCookie != "" {
				w.Header().Set("Set-Cookie", e.setCookie)
			}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		var names []string
		for name := range r.Header {
			names = append(names, name)
		}
		slices.Sort(names)
		io.WriteString(w, "<html>path="+r.URL.Path+" query="+r.URL.RawQuery+" proto="+r.Header.Get("X-Forwarded-Proto")+" lang="+r.Header.Get("Accept-Language")+" cookie="+r.Header.Get("Cookie"))
		for _, name := range names {
			fmt.Fprintf(w, " [%s: %s]", name, strings.Join(r.Header.Values(name), ","))
		}
		io.WriteString(w, "</html>")
	}))
	t.Cleanup(server.Close)
	e.url, _ = url.Parse(server.URL)
	return e
}

var cachedRoutes = []map[string]any{
	{"pattern": "/"},
	{"pattern": "/news", "seconds": 600},
	{"pattern": "/account"},
	{"pattern": "/posts/:slug", "seconds": 600},
	{"pattern": "/themed", "seconds": 600, "theme": "system"},
	{"pattern": "/spoken", "seconds": 600, "languages": []string{"en", "it"}},
}

func askWith(front http.Handler, target string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", target, nil)
	r.Host = "app.example"
	r.RemoteAddr = "203.0.113.7:4000"
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	return w
}

const secretOfOne = "s3cret-of-one-visitor"

// 3a. Nothing a visitor sends reaches the render of a copy for everybody but
// what the copy is keyed on, and whatever the next visitor sends, the copy
// they are given is the same.
func TestNoHeaderOrCookieOfAVisitorIsInACopyForEverybody(t *testing.T) {
	renderer := newEchoRenderer(t, cachedRoutes)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	personal := []string{
		"Cookie", "session=" + secretOfOne + "; borgo_csrf=" + secretOfOne + "; cart=" + secretOfOne,
		"Authorization", "Bearer " + secretOfOne,
		"X-Api-Key", secretOfOne, "X-Tenant", secretOfOne, "X-Original-Url", "/admin/" + secretOfOne, "X-Rewrite-Url", "/admin/" + secretOfOne,
		"X-Forwarded-Host", secretOfOne + ".example", "X-Forwarded-Scheme", "nothttps", "X-Forwarded-Prefix", "/" + secretOfOne, "X-Forwarded-Port", "4443",
		"X-Http-Method-Override", "DELETE", "Origin", "https://" + secretOfOne + ".example", "Referer", "https://example.net/?t=" + secretOfOne,
		"Accept-Language", "xx-" + secretOfOne, "Accept-Charset", secretOfOne, "Range", "bytes=0-10", "If-None-Match", `"` + secretOfOne + `"`,
		"Sec-Ch-Ua-Platform", secretOfOne, "Save-Data", "on", "Dnt", "1", "Purpose", "prefetch-" + secretOfOne,
		localsHeader, secretOfOne, sessionHeader, secretOfOne, "X-Request-Id", secretOfOne, "Tracestate", "x=" + secretOfOne,
	}
	first := askWith(front, "/news", personal...)
	if first.Code != 200 {
		t.Fatalf("%d", first.Code)
	}
	// the next visitor sends nothing, and is given the copy
	second := askWith(front, "/news")
	if second.Header().Get("X-Borgo-Cache") != "hit" {
		t.Fatalf("the page was not kept: %q", second.Header().Get("X-Borgo-Cache"))
	}
	for _, w := range []*httptest.ResponseRecorder{first, second} {
		if strings.Contains(w.Body.String(), secretOfOne) || strings.Contains(strings.Join(w.Header().Values("Set-Cookie"), ";"), secretOfOne) {
			t.Errorf("a copy for everybody holds what one visitor sent: %.300q", w.Body.String())
		}
	}
	renderer.mu.Lock()
	for _, h := range renderer.shared {
		for name, values := range h {
			if strings.Contains(strings.Join(values, ","), secretOfOne) {
				t.Errorf("the shared render was sent a visitor's %s", name)
			}
		}
		for _, name := range []string{"Cookie", "Authorization", "Origin", "Referer", "Range", "If-None-Match"} {
			if h.Get(name) != "" {
				t.Errorf("the shared render was sent %s: %q", name, h.Get(name))
			}
		}
	}
	renderer.mu.Unlock()
	// and every header of the next visitors chooses the same copy: no render more
	before := atomic.LoadInt32(&renderer.renders)
	for i := range 40 {
		w := askWith(front, "/news", "Cookie", fmt.Sprintf("session=%d; other=%d", i, i), "X-Anything", fmt.Sprint(i), "Accept-Language", fmt.Sprintf("l%d", i), "User-Agent", fmt.Sprintf("agent/%d", i), "Accept", "text/html;q=0."+fmt.Sprint(i%9+1))
		if w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Fatalf("request %d: %q", i, w.Header().Get("X-Borgo-Cache"))
		}
	}
	if got := atomic.LoadInt32(&renderer.renders); got != before {
		t.Errorf("%d renders more: a header outside the key chose a copy", got-before)
	}
}

// 3b, 3c. The theme and the language of a copy are words of a short list: a
// cookie or a header that holds anything else chooses the default's copy, and
// makes none of its own.
func TestAThemeOrALanguageThatIsNoneChoosesTheDefaultsCopy(t *testing.T) {
	renderer := newEchoRenderer(t, cachedRoutes)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	askWith(front, "/themed")
	before := atomic.LoadInt32(&renderer.renders)
	for _, cookie := range []string{
		"borgo_theme=sepia", "borgo_theme=DARK", "borgo_theme=dark%0d%0aX: y", "borgo_theme=" + strings.Repeat("d", 4000), "borgo_theme=", `borgo_theme="sepia"`,
		"borgo_theme=system", "borgo_theme=dark; Path=/", "borgo_theme=<script>alert(1)</script>", "borgo_theme=..%2f..%2fetc", "BORGO_THEME=dark", "xborgo_theme=dark",
	} {
		w := askWith(front, "/themed", "Cookie", cookie)
		if w.Header().Get("X-Borgo-Cache") != "hit" && !strings.Contains(cookie, "dark; Path") {
			t.Errorf("Cookie %.40q: %q - a theme that is none made a copy of its own", cookie, w.Header().Get("X-Borgo-Cache"))
		}
		if strings.Contains(w.Body.String(), "sepia") || strings.Contains(w.Body.String(), "<script>alert") || strings.Contains(w.Body.String(), "dddd") {
			t.Errorf("Cookie %.40q is in the copy: %.200q", cookie, w.Body.String())
		}
	}
	// "borgo_theme=dark; Path=/" is the theme dark, a real one: one render, and no more than three in all
	if got := atomic.LoadInt32(&renderer.renders) - before; got > 1 {
		t.Errorf("%d renders for themes that are none", got)
	}
	for _, theme := range []string{"light", "dark", "system", "light", "dark"} {
		askWith(front, "/themed", "Cookie", "borgo_theme="+theme)
	}
	if got := atomic.LoadInt32(&renderer.renders) - before; got > 2 {
		t.Errorf("%d copies of one page past the default's: three themes are three copies", got+1)
	}
	// every answer of a themed page says what it varies on
	if w := askWith(front, "/themed"); !slices.Contains(strings.Split(strings.ReplaceAll(strings.Join(w.Header().Values("Vary"), ","), " ", ""), ","), "Cookie") {
		t.Errorf("a themed page's Vary: %q", w.Header().Values("Vary"))
	}

	// a language the page is not written in: the first of its own
	askWith(front, "/spoken", "Accept-Language", "en")
	askWith(front, "/spoken", "Accept-Language", "it")
	before = atomic.LoadInt32(&renderer.renders)
	for _, language := range []string{"xx", "*", "", "de-DE,fr;q=0.9", "it-evil<script>", strings.Repeat("a", 5000), "en;q=NaN", "EN", "en-US,en;q=0.5", "../../etc", "it\r\nX: y"} {
		w := askWith(front, "/spoken", "Accept-Language", language)
		if w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("Accept-Language %.30q: %q", language, w.Header().Get("X-Borgo-Cache"))
		}
		if strings.Contains(w.Body.String(), "<script>") || strings.Contains(w.Body.String(), "aaaa") || strings.Contains(w.Body.String(), "etc") {
			t.Errorf("Accept-Language %.30q is in the copy: %.200q", language, w.Body.String())
		}
		if cl := w.Header().Get("Content-Language"); cl != "en" && cl != "it" {
			t.Errorf("Accept-Language %.30q: Content-Language %q", language, cl)
		}
	}
	if got := atomic.LoadInt32(&renderer.renders); got != before {
		t.Errorf("%d renders for languages the page does not have", got-before)
	}
}

// 3d. A copy is the answer of one address in its one spelling. Another
// spelling is redirected to it or is another page; a suffix that makes the
// address look like a file is another address, and is never answered with
// the page's copy nor marked as one a cache may keep.
func TestACopyIsOneAddressAndNoOtherSpellingOfIt(t *testing.T) {
	renderer := newEchoRenderer(t, cachedRoutes)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {}), cdn: true}, renderer.url, testInternalKey, testRenderWait)
	askWith(front, "/news")
	askWith(front, "/account", "Cookie", "session="+secretOfOne)
	// spellings of /news: the copy, by a redirect to its one name, and nothing else
	for _, target := range []string{"/news/", "/news//", "/news/.", "/x/../news", "//news", "/./news"} {
		w := askWith(front, target)
		if w.Code != http.StatusPermanentRedirect && w.Code != http.StatusTemporaryRedirect {
			t.Errorf("%s: %d, want a redirect to the one spelling", target, w.Code)
			continue
		}
		if loc := w.Header().Get("Location"); loc != "/news" {
			t.Errorf("%s: Location %q", target, loc)
		}
	}
	// what looks like /news and is not: another address, rendered for itself, never /news's copy
	for _, target := range []string{"/News", "/NEWS", "/news.css", "/news.js", "/news/style.css", "/news/x.png", "/news;.css", "/news%2Ecss", "/news%00.css", "/news.html", "/news%20", "/news%3Fx.css"} {
		w := askWith(front, target)
		if w.Header().Get("X-Borgo-Cache") == "hit" || strings.Contains(w.Body.String(), "path=/news query=") && w.Code == 200 && target != "/news" && strings.HasSuffix(strings.SplitN(w.Body.String(), " ", 2)[0], "path=/news") {
			t.Errorf("%s was answered with the copy of /news", target)
		}
	}
	// a page that is somebody's, asked under a name that looks like a file: never one a cache may keep
	for _, target := range []string{"/account", "/account/x.css", "/account.css", "/account/logo.png", "/account;x.js", "/account/..%2Fnews.css"} {
		w := askWith(front, target, "Cookie", "session="+secretOfOne)
		cc := w.Header().Get("Cache-Control")
		if strings.Contains(cc, "public") || strings.Contains(cc, "s-maxage") || (strings.Contains(cc, "max-age") && !strings.Contains(cc, "no-store") && !strings.Contains(cc, "private")) {
			t.Errorf("%s: Cache-Control %q on an answer that is one visitor's", target, cc)
		}
		if w.Header().Get("X-Borgo-Cache") == "hit" {
			t.Errorf("%s: an uncached page was answered from the cache", target)
		}
	}
	// a query is part of the address: its own copy, rendered with the query it is keyed on
	a := askWith(front, "/news?page=2")
	b := askWith(front, "/news?page=3")
	if !strings.Contains(a.Body.String(), "query=page=2") || !strings.Contains(b.Body.String(), "query=page=3") {
		t.Errorf("a query's copy is not its own: %.80q %.80q", a.Body.String(), b.Body.String())
	}
	if w := askWith(front, "/news"); strings.Contains(w.Body.String(), "page=") {
		t.Errorf("the page's own copy holds a query: %.80q", w.Body.String())
	}
}

// 3e, 3f. What a copy varies on is said, exactly; and an answer that is
// somebody's - it set a cookie, it was rendered for a session - is never kept
// and never marked as one a cache may keep.
func TestAnAnswerThatIsSomebodysIsNeverKept(t *testing.T) {
	renderer := newEchoRenderer(t, cachedRoutes)
	renderer.setCookie = "session=fresh-for-one; Path=/"
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {}), cdn: true}, renderer.url, testInternalKey, testRenderWait)
	for i := range 4 {
		w := askWith(front, "/news")
		if w.Header().Get("X-Borgo-Cache") == "hit" {
			t.Fatalf("request %d: a page whose render set a cookie was kept", i)
		}
		cc := w.Header().Get("Cache-Control")
		if strings.Contains(cc, "public") || strings.Contains(cc, "s-maxage") {
			t.Errorf("request %d: Cache-Control %q on an answer that sets a cookie", i, cc)
		}
		if strings.Contains(strings.Join(w.Header().Values("Set-Cookie"), ";"), "fresh-for-one") && w.Header().Get("X-Borgo-Cache") == "hit" {
			t.Errorf("request %d: a cookie made for one visitor was replayed", i)
		}
	}
	// the page that is kept says what it varies on, and nothing it does not
	plain := newEchoRenderer(t, cachedRoutes)
	front = newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, plain.url, testInternalKey, testRenderWait)
	askWith(front, "/news")
	w := askWith(front, "/news", "Accept-Encoding", "gzip")
	vary := strings.Split(strings.ReplaceAll(strings.Join(w.Header().Values("Vary"), ","), " ", ""), ",")
	slices.Sort(vary)
	if w.Header().Get("X-Borgo-Cache") != "hit" || !slices.Equal(vary, []string{"Accept-Encoding"}) {
		t.Errorf("a plain cached page varies on %q (cache %q), want the coding alone", vary, w.Header().Get("X-Borgo-Cache"))
	}
	askWith(front, "/spoken", "Accept-Language", "en")
	w = askWith(front, "/spoken", "Accept-Language", "it")
	if !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Accept-Language") {
		t.Errorf("a page kept per language: Vary %q", w.Header().Values("Vary"))
	}
}

// A copy asked for through a mirror is keyed on the scheme the visitor used,
// and rendered for it: the mirror's word was in the key and not in what the
// render service was told, so the https copy was written with http addresses
// and given to every https visitor after.
func TestACopyAskedThroughAMirrorIsRenderedForTheSchemeItIsKeyedOn(t *testing.T) {
	renderer := newEchoRenderer(t, cachedRoutes)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	r := httptest.NewRequest("GET", "/news", nil)
	r.Host = "app.example"
	r.RemoteAddr = "198.51.100.9:0"
	// what acceptMirrors leaves of a request a mirror vouched for: the facts, and no X-Forwarded-Proto
	r = r.WithContext(context.WithValue(r.Context(), mirrorFactsKey{}, &mirrorFacts{name: "fra", proto: "https"}))
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "proto=https") {
		t.Errorf("the copy keyed as https was rendered as: %.80q", w.Body.String())
	}
	renderer.mu.Lock()
	defer renderer.mu.Unlock()
	if len(renderer.shared) != 1 || renderer.shared[0].Get("X-Forwarded-Proto") != "https" {
		t.Errorf("the shared render was told %q", renderer.shared)
	}
	for _, h := range renderer.shared {
		for _, name := range []string{mirrorClientHeader, mirrorKeyHeader, peerHeader, "X-Forwarded-For"} {
			if h.Get(name) != "" {
				t.Errorf("the shared render of a mirror's request was sent %s: %q", name, h.Get(name))
			}
		}
	}
}
