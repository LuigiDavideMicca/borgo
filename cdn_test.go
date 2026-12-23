package borgo

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/jobs"
)

// the nonce the fake render service writes, and the inline script it nonces
const (
	cdnTestNonce  = "rendernonce0123456789"
	cdnTestScript = "window.__PROPS__={\"n\":1}"
)

// a render service with one page of every kind the cdn headers decide on
func cdnRenderService(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/news", "seconds": 60, "tags": []string{"posts", "front page"}},
				{"pattern": "/about", "seconds": 300, "tags": []string{}},
				{"pattern": "/manual", "seconds": "manual", "tags": []string{"x"}},
				{"pattern": "/manual-untagged", "seconds": "manual", "tags": []string{}},
				{"pattern": "/spoken", "seconds": 60, "tags": []string{}, "languages": []string{"en", "it"}},
				{"pattern": "/one-language", "seconds": 60, "tags": []string{}, "languages": []string{"en"}},
				{"pattern": "/admin/report", "seconds": 60, "tags": []string{}},
				{"pattern": "/nonced", "seconds": 60, "tags": []string{}},
				{"pattern": "/third-party", "seconds": 60, "tags": []string{}},
				{"pattern": "/og/news.png", "seconds": 86400, "tags": []string{"posts"}, "anyHost": true},
				{"pattern": "/llms.txt", "seconds": 3600, "tags": []string{"docs"}},
				{"pattern": "/plain", "seconds": nil, "tags": []string{}},
				// a page of an app with theme.ts: kept per borgo_theme, never at the edge
				{"pattern": "/themed", "seconds": 60, "tags": []string{}, "theme": "system"},
			}})
			return
		}
		if r.URL.Query().Get("__borgo") == "props" {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "private, no-store")
			io.WriteString(w, `{"props":{}}`)
			return
		}
		if r.URL.Path == "/llms.txt" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("Cache-Control", "private, no-store")
			io.WriteString(w, "# site")
			return
		}
		if r.URL.Path == "/og/news.png" {
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Cache-Control", "private, no-store")
			w.Write([]byte("\x89PNG card"))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("Vary", "Accept-Encoding")
		switch r.URL.Path {
		case "/nonced":
			w.Header().Set("Content-Security-Policy", cspDefault+" 'nonce-"+cdnTestNonce+"'")
			io.WriteString(w, `<html><script nonce="`+cdnTestNonce+`">`+cdnTestScript+`</script><script nonce="`+cdnTestNonce+`" type="module" src="https://cdn.example.com/assets/client-abc.js"></script></html>`)
		case "/third-party":
			w.Header().Set("Content-Security-Policy", cspDefault+" 'nonce-"+cdnTestNonce+"'")
			io.WriteString(w, `<html><script nonce="`+cdnTestNonce+`" src="https://stats.example.org/s.js"></script></html>`)
		default:
			io.WriteString(w, "<html>"+r.URL.Path+" "+r.Header.Get("Accept-Language")+"</html>")
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func cdnFront(t *testing.T, opts frontOptions) http.Handler {
	t.Helper()
	u, _ := url.Parse(cdnRenderService(t).URL)
	if opts.isr == nil {
		opts.isr = newIsr(nil, nil, func(string) {})
	}
	opts.trusted = trustAll
	return newFrontHandler(apiUnderTest(), opts, u, testInternalKey, time.Second)
}

func cdnGet(h http.Handler, target string, header ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "http://app.example"+target, nil)
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func edgeShared(w *httptest.ResponseRecorder) bool {
	return strings.Contains(w.Header().Get("Cache-Control"), "s-maxage")
}

func TestCdnHeadersOnEveryKindOfResponse(t *testing.T) {
	guard := &appMiddleware{matcher: []string{"/admin/*"}, wrap: func(next http.Handler) http.Handler { return next }}
	front := cdnFront(t, frontOptions{cdn: true, ownCSP: true, assetOrigin: "https://cdn.example.com", app: guard,
		security: &securityConfig{enabled: true, cdn: true, csp: cspDefault, ownCSP: true}})

	t.Run("a cached page is public for a shared cache and nothing for a browser", func(t *testing.T) {
		for _, state := range []string{"miss", "hit"} {
			w := cdnGet(front, "/news")
			if got := w.Header().Get(cacheStateHeader); got != state {
				t.Fatalf("state %q, want %q", got, state)
			}
			if got := w.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=60, stale-while-revalidate=60" {
				t.Errorf("%s: Cache-Control %q", state, got)
			}
			if len(w.Header().Values("Cache-Control")) != 1 {
				t.Errorf("%s: the render's own Cache-Control is still there: %q", state, w.Header().Values("Cache-Control"))
			}
			if got := w.Header().Get("Surrogate-Key"); got != "posts front%20page" {
				t.Errorf("Surrogate-Key %q", got)
			}
			if got := w.Header().Get("Cache-Tag"); got != "posts,front%20page" {
				t.Errorf("Cache-Tag %q", got)
			}
			if got := w.Header().Get("CDN-Tag"); got != "posts,front%20page" {
				t.Errorf("CDN-Tag %q", got)
			}
		}
	})

	t.Run("a page with a session cookie in the request still gets the shared copy, shareable", func(t *testing.T) {
		w := cdnGet(front, "/about", "Cookie", "borgo_session=abc")
		if !edgeShared(w) || w.Header().Get("Set-Cookie") != "" {
			t.Errorf("%q %q", w.Header().Get("Cache-Control"), w.Header().Get("Set-Cookie"))
		}
	})

	t.Run("a cached page the app's middleware stands in front of is never shared at the edge", func(t *testing.T) {
		for range 2 {
			w := cdnGet(front, "/admin/report")
			if edgeShared(w) || !strings.Contains(w.Header().Get("Cache-Control"), "private") {
				t.Errorf("Cache-Control %q (%s)", w.Header().Get("Cache-Control"), w.Header().Get(cacheStateHeader))
			}
			if w.Header().Get("Surrogate-Key") != "" {
				t.Error("tags on a page that is not shared")
			}
		}
	})

	t.Run("a page negotiated by Accept-Language is never shared at the edge", func(t *testing.T) {
		w := cdnGet(front, "/spoken", "Accept-Language", "it")
		if edgeShared(w) || w.Header().Get("Content-Language") != "it" {
			t.Errorf("%q %q", w.Header().Get("Cache-Control"), w.Header().Get("Content-Language"))
		}
		// one language is one copy: nothing for a cache to tell apart
		if w := cdnGet(front, "/one-language", "Accept-Language", "it"); !edgeShared(w) {
			t.Errorf("one language: %q", w.Header().Get("Cache-Control"))
		}
	})

	t.Run("a manual page is not shared while no purge leaves the process", func(t *testing.T) {
		if w := cdnGet(front, "/manual"); edgeShared(w) {
			t.Errorf("%q", w.Header().Get("Cache-Control"))
		}
	})

	t.Run("an uncached page stays private", func(t *testing.T) {
		w := cdnGet(front, "/plain")
		if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
			t.Errorf("%q", got)
		}
	})

	t.Run("props json for a client navigation stays private", func(t *testing.T) {
		w := cdnGet(front, "/news?__borgo=props")
		if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
			t.Errorf("%q", got)
		}
	})

	t.Run("a card is shared for its window, whatever host asked", func(t *testing.T) {
		w := cdnGet(front, "/og/news.png")
		if got := w.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=86400, stale-while-revalidate=86400" {
			t.Errorf("%q", got)
		}
	})

	t.Run("llms.txt is shared for its window, with its tags, as a sitemap is", func(t *testing.T) {
		w := cdnGet(front, "/llms.txt")
		if got := w.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=3600, stale-while-revalidate=3600" || w.Header().Get("Cache-Tag") != "docs" {
			t.Errorf("%q %q", got, w.Header().Get("Cache-Tag"))
		}
	})

	t.Run("an api answer that says nothing of caching is private", func(t *testing.T) {
		w := cdnGet(front, "/api/hello")
		if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
			t.Errorf("%q", got)
		}
	})

	t.Run("a 404 is private", func(t *testing.T) {
		w := cdnGet(front, "/api/nothing-here")
		if w.Code != 404 || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("%d %q", w.Code, w.Header().Get("Cache-Control"))
		}
	})
}

// borgo.Cache on a route is the route's word, and the edge default does not
// overrule it
func TestCdnLeavesWhatAResponseSaidOfItself(t *testing.T) {
	api := http.NewServeMux()
	api.HandleFunc("GET /api/list", func(w http.ResponseWriter, _ *http.Request) {
		Cache(w, time.Minute)
		WriteJSON(w, 200, []int{1})
	})
	u, _ := url.Parse(cdnRenderService(t).URL)
	front := newFrontHandler(Middleware(api), frontOptions{cdn: true, trusted: trustAll,
		security: &securityConfig{cdn: true}}, u, testInternalKey, time.Second)
	w := cdnGet(front, "/api/list")
	if got := w.Header().Get("Cache-Control"); got != "public, max-age=60" {
		t.Errorf("%q", got)
	}
}

func TestWithoutBorgoCdnACachedPageStaysPrivate(t *testing.T) {
	front := cdnFront(t, frontOptions{})
	for range 2 {
		w := cdnGet(front, "/news")
		if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
			t.Errorf("%q", got)
		}
		if w.Header().Get("Surrogate-Key") != "" || w.Header().Get("Cache-Tag") != "" {
			t.Error("tags without BORGO_CDN")
		}
	}
	if w := cdnGet(front, "/api/hello"); w.Header().Get("Cache-Control") != "" {
		t.Errorf("an api answer was given a Cache-Control without BORGO_CDN: %q", w.Header().Get("Cache-Control"))
	}
}

// a page kept by a cdn is one response for everyone, so it cannot carry a
// nonce: its inline scripts are allowed by their hashes instead
func TestACdnCopyTradesItsNonceForHashes(t *testing.T) {
	front := cdnFront(t, frontOptions{cdn: true, ownCSP: true, assetOrigin: "https://cdn.example.com"})
	sum := sha256.Sum256([]byte(cdnTestScript))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	for _, state := range []string{"miss", "hit"} {
		w := cdnGet(front, "/nonced")
		csp := w.Header().Get("Content-Security-Policy")
		if !edgeShared(w) {
			t.Fatalf("%s: not shared: %q", state, w.Header().Get("Cache-Control"))
		}
		if strings.Contains(csp, "'nonce-") || !strings.Contains(csp, hash) {
			t.Errorf("%s: csp %q, want %s and no nonce", state, csp, hash)
		}
		if strings.Contains(w.Body.String(), cdnTestNonce) {
			t.Errorf("%s: the stored nonce shipped", state)
		}
	}

	// a policy of the operator's is not borgo's to rewrite: private
	custom := cdnFront(t, frontOptions{cdn: true, ownCSP: false})
	if w := cdnGet(custom, "/nonced"); edgeShared(w) || !strings.Contains(w.Header().Get("Content-Security-Policy"), "'nonce-") {
		t.Errorf("custom policy: %q %q", w.Header().Get("Cache-Control"), w.Header().Get("Content-Security-Policy"))
	}
	// a nonced script of a third party would be blocked once the nonce goes
	if w := cdnGet(front, "/third-party"); edgeShared(w) || !strings.Contains(w.Header().Get("Content-Security-Policy"), "'nonce-") {
		t.Errorf("third party: %q %q", w.Header().Get("Cache-Control"), w.Header().Get("Content-Security-Policy"))
	}
}

func TestScriptHashesReadTheTextAsTheParserDoes(t *testing.T) {
	page := &cachedPage{nonce: "n", body: []byte("<script nonce=\"n\">a\r\nb</script><SCRIPT nonce=n>c</script >" +
		"<script>not nonced</script><script nonce=\"n\" src=\"/assets/x.js\"></script>")}
	got, ok := page.scriptHashes("")
	if !ok {
		t.Fatal("refused")
	}
	var want []string
	for _, text := range []string{"a\nb", "c"} {
		sum := sha256.Sum256([]byte(text))
		want = append(want, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'")
	}
	if got != strings.Join(want, " ") {
		t.Errorf("got %q\nwant %q", got, strings.Join(want, " "))
	}
}

// the head clientEntryTags writes for a page with entries of client/ (the
// stylesheet, a modulepreload and the module scripts, each nonced, on this
// origin or on the asset origin): a src is allowed by where it comes from,
// so the copy is shared with the inline scripts' hashes alone, and an entry
// named from a third host is refused as any nonced src is
func TestAPageWithClientEntriesIsSharedByItsInlineHashes(t *testing.T) {
	const n = "rendernonce"
	head := `<link rel="stylesheet" href="/assets/widgets-3.css">` +
		`<link rel="modulepreload" href="https://cdn.example.com/assets/shared-9.js" nonce="` + n + `">` +
		`<script type="module" src="https://cdn.example.com/assets/widgets-1.js" data-borgo-entry="widgets" nonce="` + n + `"></script>` +
		`<script type="module" src="/assets/vue-2.js" data-borgo-entry="vue" nonce="` + n + `"></script>`
	inline := `window.__PROPS__={}`
	page := &cachedPage{nonce: n, body: []byte("<html><head>" + head + "</head><body><script nonce=\"" + n + "\">" + inline + "</script></body></html>")}
	hashes, ok := page.scriptHashes("https://cdn.example.com")
	if !ok {
		t.Fatal("a page with client entries was refused at the edge")
	}
	sum := sha256.Sum256([]byte(inline))
	if want := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"; hashes != want {
		t.Errorf("hashes %q, want %q", hashes, want)
	}
	// without the asset origin, an entry named from the cdn is another host
	page = &cachedPage{nonce: n, body: []byte("<html><head>" + head + "</head></html>")}
	if _, ok := page.scriptHashes(""); ok {
		t.Error("an entry from a host that is neither this one nor the asset origin was shared")
	}
}

func TestEdgeTagSpellsATagAsOne(t *testing.T) {
	for in, want := range map[string]string{
		"posts":        "posts",
		"user:42/feed": "user:42/feed",
		"a b,c":        "a%20b%2Cc",
		"città":        "citt%C3%A0",
	} {
		if got := edgeTag(in); got != want {
			t.Errorf("edgeTag(%q) = %q, want %q", in, got, want)
		}
	}
	if got := edgeTags([]string{"ok", strings.Repeat("x", edgeTagMax+1)}); len(got) != 1 {
		t.Errorf("an over-long tag was kept: %d", len(got))
	}
}

// --- the asset origin -------------------------------------------------------

func TestParseOrigin(t *testing.T) {
	for in, want := range map[string]string{
		"https://cdn.example.com":      "https://cdn.example.com",
		"https://CDN.Example.com/":     "https://cdn.example.com",
		"https://cdn.example.com:443":  "https://cdn.example.com",
		"http://127.0.0.1:8080":        "http://127.0.0.1:8080",
		"HTTPS://b-cdn.net:8443":       "https://b-cdn.net:8443",
		"https://[::1]:9000":           "https://[::1]:9000",
		"http://assets.example.com:80": "http://assets.example.com",
	} {
		got, err := parseOrigin(assetOriginEnv, in)
		if err != nil || got != want {
			t.Errorf("%q: %q %v, want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		"cdn.example.com", "https://cdn.example.com/assets", "https://user:pw@cdn.example.com",
		"https://cdn.example.com?x=1", "ftp://cdn.example.com", "https://*.example.com", "https://cdn.example.com:0",
		"https://cdn.example.com:99999", "https://città.example", "https://cdn.example.com\r", "https://...",
	} {
		if _, err := parseOrigin(assetOriginEnv, in); err == nil {
			t.Errorf("%q accepted", in)
		}
	}
}

func TestTheAssetOriginIsInTheDefaultPolicyAlone(t *testing.T) {
	got := cspWithAssetOrigin(cspDefault, "https://cdn.example.com")
	want := "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; " +
		"img-src 'self' data: blob: https://cdn.example.com; font-src 'self' data: https://cdn.example.com; " +
		"style-src 'self' 'unsafe-inline' https://cdn.example.com; connect-src 'self'; script-src 'self' https://cdn.example.com"
	if got != want {
		t.Errorf("got  %q\nwant %q", got, want)
	}

	t.Setenv("BORGO_CSP", "default-src 'self'; script-src 'self' {nonce}")
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	cfg.useAssetOrigin("https://cdn.example.com")
	if strings.Contains(cfg.csp, "cdn.example.com") {
		t.Errorf("an operator's policy was rewritten: %q", cfg.csp)
	}
	t.Setenv("BORGO_CSP", "")
	cfg, _ = securityFromEnv()
	cfg.useAssetOrigin("https://cdn.example.com")
	if cfg.csp != want {
		t.Errorf("borgo's own policy: %q", cfg.csp)
	}
}

func TestBuildAssetsAnswerAnotherOriginWhenOneServesThem(t *testing.T) {
	root, outputs := publicTree(t)
	for _, name := range []string{"app-abc12345.js.map", "precache.json"} {
		if err := os.WriteFile(filepath.Join(root, "assets", name), []byte("{}"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ix := newAssetIndex(root, outputs, false)
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		ix.tryServe(w, httptest.NewRequest("GET", target, nil))
		return w
	}
	if w := get("/assets/app-abc12345.js"); w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("a cors header without BORGO_ASSET_ORIGIN")
	}
	ix.crossOrigin = true
	w := get("/assets/app-abc12345.js")
	if w.Header().Get("Access-Control-Allow-Origin") != "*" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Errorf("%q %q", w.Header().Get("Access-Control-Allow-Origin"), w.Header().Get("Cache-Control"))
	}
	// only what a page loads from there: not a source map, not a manifest
	for _, name := range []string{"app-abc12345.js.map", "precache.json"} {
		if w := get("/assets/" + name); w.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("%s (%d) answers another origin", name, w.Code)
		}
	}
	if w := get("/logo.png"); w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("a file outside /assets answers another origin: %d %q", w.Code, w.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestCdnSettingsAreRefusedAtBoot(t *testing.T) {
	t.Setenv(assetOriginEnv, "https://cdn.example.com/assets")
	if _, err := assetOriginFromEnv(); err == nil {
		t.Error("an origin with a path accepted")
	}
	t.Setenv(cdnEnv, "maybe")
	if _, err := cdnFromEnv(); err == nil {
		t.Error("BORGO_CDN=maybe accepted")
	}
}

// a page only an invalidation drops is kept outside only while one reaches out
func TestAManualPageIsSharedWhereAPurgeReaches(t *testing.T) {
	front := cdnFront(t, frontOptions{cdn: true, ownCSP: true})
	both := &purgeConfig{path: &purgeTemplate{}, tag: &purgeTemplate{}}
	stop := startPurges(context.Background(), both)
	w := cdnGet(front, "/manual")
	stop()
	if got := w.Header().Get("Cache-Control"); got != "public, max-age=0, s-maxage=86400" {
		t.Errorf("%q", got)
	}
}

// a manual page with tags is dropped by RevalidateTag: with no tag template
// that drop never reached the cdn, which kept the page for a day, silently
func TestAManualPageIsNotSharedWhereOneOfItsPurgesGoesNowhere(t *testing.T) {
	pathOnly := &purgeConfig{path: &purgeTemplate{}}
	stop := startPurges(context.Background(), pathOnly)
	defer stop()
	front := cdnFront(t, frontOptions{cdn: true, ownCSP: true})
	if w := cdnGet(front, "/manual"); edgeShared(w) {
		t.Errorf("a tagged manual page shared with no tag purge: %q", w.Header().Get("Cache-Control"))
	}
	if w := cdnGet(front, "/manual-untagged"); !edgeShared(w) {
		t.Errorf("an untagged manual page, which its path purge covers: %q", w.Header().Get("Cache-Control"))
	}
	if gaps := purgeGaps(pathOnly, false); !strings.Contains(gaps, purgeTagEnv) {
		t.Errorf("the boot line: %q", gaps)
	}
	if gaps := purgeGaps(nil, false); gaps == "" {
		t.Error("BORGO_CDN with no purge at all said nothing")
	}
	if purgeGaps(pathOnly, true) != "" || purgeGaps(&purgeConfig{path: &purgeTemplate{}, tag: &purgeTemplate{}}, false) != "" {
		t.Error("a gap where there is none")
	}
	// and a job queue's SendPurge says so, instead of nil
	if err := pathOnly.send(context.Background(), Purge{Kind: purgeKindTag, Value: "x"}); !jobs.IsPermanent(err) || !strings.Contains(err.Error(), purgeTagEnv) {
		t.Errorf("%v", err)
	}
}

func TestAnEdgeWindowIsAYearAtMost(t *testing.T) {
	for _, seconds := range []float64{1e300, 400 * 86400} {
		e := edgeFor(&isrPolicy{seconds: seconds}, false, false, "", true, purgeReaches)
		if e.seconds != maxEdgeSeconds || e.stale != maxEdgeSeconds {
			t.Errorf("%g: %d %d", seconds, e.seconds, e.stale)
		}
	}
}

func TestTheAssetOriginSlotOfAnOperatorsPolicy(t *testing.T) {
	t.Setenv("BORGO_CSP", "default-src 'self'; script-src 'self' {asset-origin} {nonce}; img-src {asset-origin}")
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.csp != "default-src 'self'; script-src 'self' ; img-src" {
		t.Errorf("unfilled: %q", cfg.csp)
	}
	cfg.useAssetOrigin("https://cdn.example.com")
	if cfg.csp != "default-src 'self'; script-src 'self' https://cdn.example.com ; img-src https://cdn.example.com" {
		t.Errorf("filled: %q", cfg.csp)
	}
}

// the copy at the edge lives no longer than the copy here: what is left of
// the window, and a stale answer is kept by nobody
func TestTheEdgeKeepsWhatIsLeftOfTheWindow(t *testing.T) {
	pages := newIsr(nil, nil, func(string) {})
	now := time.Now()
	pages.now = func() time.Time { return now }
	front := cdnFront(t, frontOptions{cdn: true, ownCSP: true, isr: pages})
	cdnGet(front, "/news")
	now = now.Add(45 * time.Second)
	w := cdnGet(front, "/news")
	if got := w.Header().Get("Cache-Control"); w.Header().Get(cacheStateHeader) != "hit" || got != "public, max-age=0, s-maxage=15, stale-while-revalidate=60" {
		t.Errorf("%s %q", w.Header().Get(cacheStateHeader), got)
	}
	now = now.Add(30 * time.Second)
	w = cdnGet(front, "/news")
	if w.Header().Get(cacheStateHeader) != "stale" || edgeShared(w) {
		t.Errorf("%s %q", w.Header().Get(cacheStateHeader), w.Header().Get("Cache-Control"))
	}
}

// a script whose nonce is not the render's was blocked by the policy it came
// with: a hash must not let it run where a cdn keeps the page. Content a
// loader passes through - a cms's html - is where one would come from
func TestAScriptTheNonceDidNotAllowIsNeverHashed(t *testing.T) {
	const n = "rendernonce"
	allowed := `<script nonce="` + n + `">ok()</script>`
	for _, injected := range []string{
		`<script nonce="x">evil()</script>`,
		`<script NONCE='x'>evil()</script>`,
		`<script nonce=x>evil()</script>`,
		`<SCRIPT Nonce = "x" >evil()</SCRIPT>`,
		`<script nonce>evil()</script>`,
		`<script title=">" nonce="x">evil()</script>`,
		`<style nonce="x">*{}</style>`,
		`<script nonce="` + n + `" nonce="x">ok2()</script><script nonce="x" nonce="` + n + `">evil()</script>`,
	} {
		page := &cachedPage{nonce: n, body: []byte("<html>" + allowed + injected + "</html>")}
		if hashes, ok := page.scriptHashes(""); ok {
			t.Errorf("%s: shared at the edge with %s", injected, hashes)
		}
	}
	// the nonce in a script's own text is swapped per answer, so its hash
	// would not be the hash of what is served
	page := &cachedPage{nonce: n, body: []byte(`<script nonce="` + n + `">var n="` + n + `"</script>`)}
	if _, ok := page.scriptHashes(""); ok {
		t.Error("a script whose text carries the nonce was hashed")
	}
	// the render's own spellings, in every quoting, are its own
	page = &cachedPage{nonce: n, body: []byte(`<script nonce='` + n + `'>a()</script><script NONCE=` + n + `>b()</script>`)}
	if hashes, ok := page.scriptHashes(""); !ok || strings.Count(hashes, "sha256-") != 2 {
		t.Errorf("%v %q", ok, hashes)
	}
}

// the storability guard reads a nonce in every spelling a browser does
func TestANonceInAnotherSpellingIsNotRemintable(t *testing.T) {
	h := http.Header{"Content-Security-Policy": {"script-src 'nonce-good'"}}
	for _, body := range []string{
		`<script nonce="good"></script><script NONCE="bad"></script>`,
		`<script nonce="good"></script><script nonce='bad'></script>`,
		`<script nonce="good"></script><script nonce=bad></script>`,
	} {
		if got := remintableNonce(h, body); got != "" {
			t.Errorf("%s: remintable as %q", body, got)
		}
		if unstorable(200, h, body) == "" {
			t.Errorf("%s: stored", body)
		}
	}
	if got := remintableNonce(h, `<script NONCE='good'></script>`); got != "good" {
		t.Errorf("%q", got)
	}
}

// where i18n.ts may take the language from a cookie, no page is the cdn's:
// a cdn keys on neither Cookie nor Accept-Language, whatever Vary says
func TestAPageWhoseLanguageACookieChoosesIsNotShared(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1,
				"routes": []map[string]any{{"pattern": "/about", "seconds": 60, "tags": []string{}}},
				"i18n":   map[string]any{"languages": []string{"en", "it"}, "defaultLanguage": "en", "cookie": "borgo_lang"}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		io.WriteString(w, "<html>about</html>")
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{cdn: true, ownCSP: true, trusted: trustAll, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, time.Second)
	for _, cookie := range []string{"", "borgo_lang=it"} {
		w := cdnGet(front, "/about", "Cookie", cookie)
		if edgeShared(w) {
			t.Errorf("cookie %q: shared at the edge: %q", cookie, w.Header().Get("Cache-Control"))
		}
	}
	if e := edgeFor(&isrPolicy{seconds: 60}, false, true, "", true, purgeReaches); e != nil {
		t.Error("edgeFor kept a page whose language a cookie chooses")
	}
}

// a page of an app with theme.ts is kept here in one copy per borgo_theme
// cookie, and no common cdn keys on Cookie: shared at the edge, the first
// visitor's theme would be everybody's. Never the cdn's, whichever copy is
// asked for, the default's included - and a page without a theme still is
func TestAThemedPageIsNotShared(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1,
				"routes": []map[string]any{
					{"pattern": "/about", "seconds": 60, "tags": []string{}, "theme": "system"},
					{"pattern": "/plain", "seconds": 60, "tags": []string{}},
					{"pattern": "/live", "seconds": nil, "tags": []string{}},
				}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		io.WriteString(w, "<html>"+r.Header.Get("Cookie")+"</html>")
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{cdn: true, ownCSP: true, trusted: trustAll, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, time.Second)
	for _, cookie := range []string{"", "borgo_theme=dark", "borgo_theme=light", "borgo_theme=system"} {
		for range 2 {
			w := cdnGet(front, "/about", "Cookie", cookie)
			if edgeShared(w) {
				t.Errorf("cookie %q: a themed page shared at the edge: %q", cookie, w.Header().Get("Cache-Control"))
			}
			if !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Cookie") {
				t.Errorf("cookie %q: Vary %q", cookie, w.Header().Values("Vary"))
			}
		}
	}
	// a page of the themed app with no policy of its own is rendered per
	// visitor, and says so: private, whatever the cookie
	for _, cookie := range []string{"", "borgo_theme=dark"} {
		w := cdnGet(front, "/live", "Cookie", cookie)
		if edgeShared(w) || !strings.Contains(w.Header().Get("Cache-Control"), "private") {
			t.Errorf("an uncached page, cookie %q: %q", cookie, w.Header().Get("Cache-Control"))
		}
	}
	if w := cdnGet(front, "/plain"); !edgeShared(w) {
		t.Errorf("a page without a theme is still the cdn's: %q", w.Header().Get("Cache-Control"))
	}
	if e := edgeFor(&isrPolicy{seconds: 60, theme: "system"}, false, false, "", true, purgeReaches); e != nil {
		t.Error("edgeFor kept a themed page")
	}
	if e := edgeFor(&isrPolicy{manual: true, theme: "dark", tags: []string{"posts"}}, false, false, "", true, purgeReaches); e != nil {
		t.Error("edgeFor kept a manual themed page")
	}
}

// An invalidation while a page renders: its purge leaves at once, and the
// answer of that render, written after it, is the page from before. Kept
// outside it would be served for a whole window with nothing left to drop it.
func TestARenderAnInvalidationOvertookIsKeptByNobody(t *testing.T) {
	entered, release := make(chan struct{}, 4), make(chan struct{})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			io.WriteString(w, `{"boot":1,"routes":[{"pattern":"/news","seconds":60,"tags":["posts"]}]}`)
			return
		}
		entered <- struct{}{}
		<-release
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>news</html>")
	}))
	t.Cleanup(renderer.Close)
	for name, drop := range map[string]func(*isr){
		"by tag":  func(i *isr) { i.invalidateTag("posts") },
		"by path": func(i *isr) { i.invalidatePath("/news") },
		"":        func(*isr) {},
	} {
		pages := newIsr(nil, nil, func(string) {})
		front := frontWith(t, renderer, frontOptions{isr: pages, cdn: true, ownCSP: true})
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- cdnGet(front, "/news") }()
		<-entered
		drop(pages)
		release <- struct{}{}
		w := <-done
		if w.Code != 200 || w.Header().Get(cacheStateHeader) != "miss" {
			t.Fatalf("%q: %d %q", name, w.Code, w.Header().Get(cacheStateHeader))
		}
		if name == "" {
			if !edgeShared(w) || w.Header().Get(cacheTagHeader) != "posts" {
				t.Errorf("a render nothing overtook: %q, tags %q", w.Header().Get("Cache-Control"), w.Header().Get(cacheTagHeader))
			}
			continue
		}
		if edgeShared(w) || strings.Contains(w.Header().Get("Cache-Control"), "public") {
			t.Errorf("dropped %s while it rendered: %q", name, w.Header().Get("Cache-Control"))
		}
		for _, h := range []string{surrogateKeyHeader, cacheTagHeader, cdnTagHeader} {
			if got := w.Header().Get(h); got != "" {
				t.Errorf("dropped %s while it rendered: %s %q", name, h, got)
			}
		}
	}
}
