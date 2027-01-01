package borgo

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// id whoever the visitor is.
func TestLoaderApiCallKeepsTheTraceWhenThePeerIsRestated(t *testing.T) {
	api := http.NewServeMux()
	api.HandleFunc("GET /api/posts/{id}", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(5 * time.Millisecond)
		writeJSON(w, 200, map[string]string{"trace": TraceID(r), "id": RequestID(r), "client": r.RemoteAddr})
	})
	internal := httptest.NewServer(internalHandler(testInternalKey, nil, Middleware(api), nil))
	defer internal.Close()

	var got map[string]string
	var pageID string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/posts/7" {
			http.NotFound(w, r)
			return
		}
		pageID = r.Header.Get("X-Request-Id")
		call, _ := http.NewRequest("GET", internal.URL+"/api/posts/7", nil)
		call.Header.Set(internalKeyHeader, testInternalKey)
		// exactly the names util.ts's forwardedClient restates
		for _, name := range []string{peerHeader, "X-Forwarded-For", "X-Forwarded-Proto", "X-Request-Id", "traceparent", "tracestate"} {
			if v := r.Header.Get(name); v != "" {
				call.Header.Set(name, v)
			}
		}
		res, err := http.DefaultClient.Do(call)
		if err != nil {
			t.Error(err)
			return
		}
		json.NewDecoder(res.Body).Decode(&got)
		res.Body.Close()
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, "<html>post</html>")
	}))
	defer renderer.Close()

	front := frontWith(t, renderer, frontOptions{trusted: trustAll, timing: true})
	req := httptest.NewRequest("GET", "/posts/7", nil)
	// a visitor that is not on this machine: every production visitor
	req.RemoteAddr = "203.0.113.7:4000"
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	rec := httptest.NewRecorder()
	front.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if got["client"] != "203.0.113.7:4000" {
		t.Fatalf("the api did not see the visitor: %q", got["client"])
	}
	if got["trace"] != "0af7651916cd43dd8448eb211c80319c" {
		t.Errorf("the loader's api call is in trace %q, not the page's 0af7651916cd43dd8448eb211c80319c", got["trace"])
	}
	if got["id"] != pageID {
		t.Errorf("the loader's api call has request id %q, the page's is %q", got["id"], pageID)
	}
	if timing := rec.Header().Get("Server-Timing"); !strings.Contains(timing, "api;dur=") {
		t.Errorf("Server-Timing has no api time for the loader's call: %q", timing)
	}
}

// address the visitor has.
func TestTheTraceCrossesTheMirrorHop(t *testing.T) {
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	var sent, seen string
	var mu sync.Mutex
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		sent = r.Header.Get("traceparent")
		mu.Unlock()
		// the mirror's address (loopback here) is a proxy the origin trusts
		acceptMirrors(testMirrors, observeRequests(nil, false, observation{trusted: []*net.IPNet{loopback}}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			seen = TraceID(r)
			mu.Unlock()
			w.Header().Set("Cache-Control", "no-store")
			io.WriteString(w, "ok")
		}))).ServeHTTP(w, r)
	}))
	defer origin.Close()
	originURL, _ := url.Parse(origin.URL)
	cfg := &mirrorConfig{origin: originURL, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey,
		memMax: 1 << 20, diskMax: 1 << 20, staleIfError: time.Hour, timeout: 2 * time.Second}
	cache, err := newMirrorCache(t.TempDir(), cfg.memMax, cfg.diskMax, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	m := newMirror(cfg, cache, []*net.IPNet{loopback}, nil)
	mirror := httptest.NewServer(observeRequests(nil, false, observation{trusted: []*net.IPNet{loopback}}, m))
	defer mirror.Close()

	for _, visitor := range []string{"", "203.0.113.7"} {
		req, _ := http.NewRequest("GET", mirror.URL+"/page", nil)
		req.Host = "www.example.com"
		req.Header.Set("X-Forwarded-Proto", "https")
		if visitor != "" {
			// what a proxy in front of the mirror says of a visitor on the internet
			req.Header.Set("X-Forwarded-For", visitor)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		mu.Lock()
		s, o := sent, seen
		mu.Unlock()
		if len(s) != 55 {
			t.Fatalf("visitor %q: the mirror sent traceparent %q", visitor, s)
		}
		if mirrorTrace := s[3:35]; o != mirrorTrace {
			t.Errorf("visitor %q: the mirror's trace is %s and the origin answered in %s", visitor, mirrorTrace, o)
		}
	}
}

// the origin's timing of the fetch that filled it to every later visitor.
func TestMirrorDoesNotReplayTheOriginsServerTiming(t *testing.T) {
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	origin := httptest.NewServer(acceptMirrors(testMirrors, observeRequests(nil, false, observation{timing: true}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, s-maxage=60")
		w.Header().Set(cacheStateHeader, "miss")
		io.WriteString(w, "page")
	}))))
	defer origin.Close()
	originURL, _ := url.Parse(origin.URL)
	cfg := &mirrorConfig{origin: originURL, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey,
		memMax: 1 << 20, diskMax: 1 << 20, staleIfError: time.Hour, timeout: 2 * time.Second}
	cache, err := newMirrorCache(t.TempDir(), cfg.memMax, cfg.diskMax, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	m := newMirror(cfg, cache, []*net.IPNet{loopback}, nil)
	mirror := httptest.NewServer(observeRequests(nil, false, observation{}, m))
	defer mirror.Close()
	get := func() *http.Response {
		req, _ := http.NewRequest("GET", mirror.URL+"/page", nil)
		req.Host = "www.example.com"
		req.Header.Set("X-Forwarded-Proto", "https")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		return res
	}
	first := get()
	// the origin writes no timing on an answer a cache may store, and the
	// mirror keeps none with a copy: neither the fill nor a hit carries one
	if state(first) != mirrorMiss || first.Header.Get("Server-Timing") != "" {
		t.Fatalf("the fill: %q %q", state(first), first.Header.Get("Server-Timing"))
	}
	var second *http.Response
	for range 500 {
		if second = get(); state(second) == mirrorHit {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if state(second) != mirrorHit {
		t.Fatalf("no hit: %q", state(second))
	}
	if st := second.Header.Get("Server-Timing"); st != "" {
		t.Errorf("a hit of the mirror replays the origin's timing of another exchange: Server-Timing: %s (the fill's was %s)", st, first.Header.Get("Server-Timing"))
	}
}

// as the client wrote it.
func TestNoInternalNameOfAClientReachesTheRenderService(t *testing.T) {
	site := bootSites(t, nil)
	var mu sync.Mutex
	seen := map[string]http.Header{}
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/"}, {"pattern": "/news", "seconds": 60}, {"pattern": "/form"}}})
			return
		}
		mu.Lock()
		seen[r.Method+" "+r.URL.RequestURI()+" shared="+r.Header.Get(sharedRenderHeader)] = r.Header.Clone()
		mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>ok</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: nil, site: site, isr: pages, timing: true}, u, testInternalKey, testRenderWait)
	forged := map[string]string{
		internalKeyHeader:   "forged-key",
		sessionHeader:       "eyJ1c2VyIjoiYWRtaW4ifQ",
		peerHeader:          "6.6.6.6:1",
		countryHeader:       "ZZ",
		languageHeader:      "xx",
		siteHeader:          "family",
		localsHeader:        "eyJhZG1pbiI6dHJ1ZX0",
		sharedRenderHeader:  "1",
		mirrorClientHeader:  "6.6.6.6",
		mirrorProtoHeader:   "https",
		"Traceparent":       "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
		"Tracestate":        "evil=1",
		"X-Request-Id":      "forged-request-id-0001",
		"X-Forwarded-For":   "6.6.6.6",
		"X-Forwarded-Host":  "evil.example",
		"X-Forwarded-Proto": "https",
	}
	cases := []struct{ method, target string }{
		{"GET", "/"},
		{"GET", "/news"},           // the page cache's shared render
		{"GET", "/news?__borgo=1"}, // loader data of a client navigation
		{"POST", "/form"},          // an action
		{"POST", "/_theme"},        // theme.ts's door
		{"GET", "/nothing-here"},   // a 404
		{"GET", "/ws-like"},        // an upgrade the proxy carries
		{"GET", "/favicon.ico"},    // a file the render service answers
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.target, strings.NewReader("a=1"))
		r.Host = "react.example"
		r.RemoteAddr = "203.0.113.7:4000"
		for k, v := range forged {
			r.Header.Set(k, v)
		}
		if c.target == "/ws-like" {
			r.Header.Set("Upgrade", "websocket")
			r.Header.Set("Connection", "Upgrade")
		}
		front.ServeHTTP(httptest.NewRecorder(), r)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) < len(cases) {
		t.Fatalf("the render service saw %d requests of %d: %v", len(seen), len(cases), keysOf(seen))
	}
	for what, h := range seen {
		shared := strings.HasSuffix(what, "shared=1")
		if h.Get(internalKeyHeader) != testInternalKey {
			t.Errorf("%s: key %q", what, h.Get(internalKeyHeader))
		}
		if h.Get(siteHeader) != "react" {
			t.Errorf("%s: site %q", what, h.Get(siteHeader))
		}
		for _, name := range []string{sessionHeader, countryHeader, languageHeader, localsHeader, mirrorClientHeader, mirrorProtoHeader, mirrorKeyHeader, "Tracestate"} {
			if v := h.Get(name); v != "" {
				t.Errorf("%s: %s reached the render service as %q", what, name, v)
			}
		}
		if !shared && h.Get(sharedRenderHeader) != "" {
			t.Errorf("%s: a client asked for a shared render and got one", what)
		}
		if !shared && h.Get(peerHeader) != "203.0.113.7:4000" {
			t.Errorf("%s: peer %q", what, h.Get(peerHeader))
		}
		if shared && h.Get(peerHeader) != "" {
			t.Errorf("%s: a shared render names a peer %q", what, h.Get(peerHeader))
		}
		if strings.Contains(h.Get("Traceparent"), "0af7651916cd43dd8448eb211c80319c") {
			t.Errorf("%s: the client's trace was believed: %q", what, h.Get("Traceparent"))
		}
		if h.Get("X-Request-Id") == "forged-request-id-0001" {
			t.Errorf("%s: the client's request id was believed", what)
		}
		if strings.Contains(h.Get("X-Forwarded-For"), "6.6.6.6") || h.Get("X-Forwarded-Host") == "evil.example" || (!shared && h.Get("X-Forwarded-Proto") != "http") {
			t.Errorf("%s: forwarded facts of the client's own: %q %q %q", what, h.Get("X-Forwarded-For"), h.Get("X-Forwarded-Host"), h.Get("X-Forwarded-Proto"))
		}
	}
}

func keysOf(m map[string]http.Header) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

// asking request's trace to the render service, as the proxy's hop does.
func TestASharedRenderIsPartOfTheTraceOfTheRequestThatAskedForIt(t *testing.T) {
	var mu sync.Mutex
	var sharedParent, sharedID string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/news", "seconds": 60}}})
			return
		}
		if r.Header.Get(sharedRenderHeader) == "1" {
			mu.Lock()
			sharedParent, sharedID = r.Header.Get("traceparent"), r.Header.Get("X-Request-Id")
			mu.Unlock()
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>news</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll, isr: pages, timing: true}, u, testInternalKey, testRenderWait)
	req := httptest.NewRequest("GET", "/news", nil)
	req.RemoteAddr = "10.0.0.2:4000"
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	rec := httptest.NewRecorder()
	front.ServeHTTP(rec, req)
	if rec.Code != 200 || rec.Header().Get(cacheStateHeader) != "miss" {
		t.Fatalf("%d %q", rec.Code, rec.Header().Get(cacheStateHeader))
	}
	mu.Lock()
	defer mu.Unlock()
	if !strings.HasPrefix(sharedParent, "00-0af7651916cd43dd8448eb211c80319c-") {
		t.Errorf("the shared render of a cold page carried traceparent %q, not the trace of the request that asked for it", sharedParent)
	}
	t.Logf("Server-Timing of the miss: %q; X-Request-Id on the shared render: %q", rec.Header().Get("Server-Timing"), sharedID)
}

// Server-Timing is one exchange's. An answer a CDN or a browser's shared
// cache may store - public, or with s-maxage - is replayed to every later
// visitor with it: it is not written on one. X-Request-Id is, as on every
// response: the access log is joined by it
func TestAnAnswerACacheMayStoreCarriesNoTimingOfItsOwnExchange(t *testing.T) {
	for policy, stored := range map[string]bool{
		"public, max-age=0, s-maxage=60, stale-while-revalidate=60": true,
		"public, max-age=31536000, immutable":                       true,
		"s-maxage=10":                                               true,
		"private, no-store":                                         false,
		"private, max-age=3600":                                     false,
		"no-cache":                                                  false,
		"":                                                          false,
	} {
		h := observeRequests(nil, false, observation{timing: true}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if policy != "" {
				w.Header().Set("Cache-Control", policy)
			}
			io.WriteString(w, "ok")
		}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", "/page", nil))
		timing, id := rec.Header().Get("Server-Timing"), rec.Header().Get("X-Request-Id")
		if stored && (timing != "" || id == "") {
			t.Errorf("%q: Server-Timing %q would be stored and replayed (X-Request-Id %q)", policy, timing, id)
		}
		if !stored && (timing == "" || id == "") {
			t.Errorf("%q: Server-Timing %q, X-Request-Id %q: one visitor's answer says both", policy, timing, id)
		}
	}
}
