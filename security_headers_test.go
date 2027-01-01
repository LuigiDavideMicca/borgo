package borgo

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// docs/design/security-tests.md, group 2: the names the two processes state
// to each other, and the facts a proxy states of a client. A client that
// sends one is a client forging it, and it is gone at the door: before the
// app's middleware, before a handler of the api, before the render service,
// before the access log and before any key.

// every name borgo states between its own processes
var statedNames = []string{internalKeyHeader, sessionHeader, peerHeader, countryHeader, languageHeader, siteHeader, localsHeader, sharedRenderHeader}

func forgeEverything(r *http.Request) {
	for _, name := range statedNames {
		r.Header.Set(name, "forged")
	}
	r.Header.Set("X-Request-Id", "forged-request-id-0001")
	r.Header.Set("Traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	r.Header.Set("Tracestate", "evil=1")
	r.Header.Set("X-Forwarded-For", "6.6.6.6")
	r.Header.Set("X-Real-IP", "6.6.6.6")
	r.Header.Set("Forwarded", "for=6.6.6.6;host=evil.example;proto=https")
	r.Header.Set("X-Forwarded-Host", "evil.example")
	r.Header.Set("X-Forwarded-Proto", "https")
}

// 2a. A handler of the api, and api/middleware.go in front of it, read none
// of borgo's own names from a client - on the front and on the port of an api
// that runs alone. Four of the eight were deleted at the door; the key, the
// session, the locals and the shared-render mark were only deleted on the way
// to the render service, so a handler in this process read a client's.
func TestNoStatedNameOfAClientReachesAHandlerOrTheMiddleware(t *testing.T) {
	renderer := newSecurityRenderer(t)
	seen := map[string]http.Header{}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen["handler "+r.URL.Path] = r.Header.Clone() })
	app := &appMiddleware{matcher: []string{"/*"}, wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seen["middleware "+r.URL.Path] = r.Header.Clone()
			next.ServeHTTP(w, r)
		})
	}}
	doors := map[string]http.Handler{
		"the front":    newFrontHandler(api, frontOptions{trusted: nil, app: app}, renderer.url, testInternalKey, testRenderWait),
		"an api alone": apiOnlyHandler(nil, 0, app, api, nil),
	}
	for name, door := range doors {
		clear(seen)
		for _, method := range []string{"GET", "POST"} {
			r := httptest.NewRequest(method, "/api/hello", strings.NewReader("{}"))
			r.RemoteAddr = "203.0.113.7:4000"
			forgeEverything(r)
			door.ServeHTTP(httptest.NewRecorder(), r)
		}
		for _, who := range []string{"handler /api/hello", "middleware /api/hello"} {
			h, ok := seen[who]
			if !ok {
				t.Errorf("%s: the %s never ran", name, who)
				continue
			}
			for _, stated := range statedNames {
				if got := h.Get(stated); got != "" {
					t.Errorf("%s: the %s read a client's %s: %q", name, who, stated, got)
				}
			}
		}
	}
}

// 2b, 2c. What a client outside BORGO_TRUSTED_PROXIES says of itself - an id
// for its request, a trace it belongs to, the address it came from - is not
// believed anywhere: not by a handler, not by the render service, not by the
// access log.
func TestWhatAnUntrustedClientSaysOfItselfIsBelievedNowhere(t *testing.T) {
	renderer := newSecurityRenderer(t)
	var handler http.Header
	var client string
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler = r.Header.Clone()
		client = ClientIP(r)
		io.WriteString(w, RequestID(r))
	})
	front := newFrontHandler(api, frontOptions{trusted: nil, access: true, isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	buf := captured(t)
	for _, target := range []string{"/api/hello", "/", "/news", "/news?b=2&a=1"} {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		r.RemoteAddr = "203.0.113.7:4000"
		forgeEverything(r)
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if id := w.Header().Get("X-Request-Id"); id == "forged-request-id-0001" || id == "" {
			t.Errorf("%s: the response carries the request id %q", target, id)
		}
	}
	// a handler of the api
	if got := handler.Get("X-Request-Id"); got == "forged-request-id-0001" || got == "" {
		t.Errorf("a handler read the request id %q", got)
	}
	if got := handler.Get("Traceparent"); strings.Contains(got, "0af7651916cd43dd8448eb211c80319c") || got == "" {
		t.Errorf("a handler read the traceparent %q", got)
	}
	if got := handler.Get("Tracestate"); got != "" {
		t.Errorf("a handler read a client's tracestate %q", got)
	}
	if client != "203.0.113.7" {
		t.Errorf("ClientIP is %q, want the peer's address", client)
	}
	// the render service: every request it was sent, the shared render of the cached page among them
	renderer.mu.Lock()
	if len(renderer.seen) < 3 {
		t.Fatalf("the render service saw %d requests", len(renderer.seen))
	}
	for what, h := range renderer.seen {
		for _, name := range []string{"X-Real-Ip", "Forwarded", "Tracestate"} {
			if got := h.Get(name); got != "" {
				t.Errorf("%s: the render service was sent a client's %s: %q", what, name, got)
			}
		}
		for name, forged := range map[string]string{"X-Forwarded-For": "6.6.6.6", "X-Forwarded-Host": "evil.example", "X-Request-Id": "forged-request-id-0001", "Traceparent": "0af7651916cd43dd8448eb211c80319c"} {
			if got := h.Get(name); strings.Contains(got, forged) {
				t.Errorf("%s: the render service was sent a client's %s: %q", what, name, got)
			}
		}
		if got := h.Get("X-Forwarded-Proto"); got == "https" {
			t.Errorf("%s: the render service was told https on a plain connection", what)
		}
		if got := h.Get(peerHeader); !strings.HasSuffix(what, "shared=1") && got != "203.0.113.7:4000" {
			t.Errorf("%s: the peer stated is %q", what, got)
		}
	}
	renderer.mu.Unlock()
	// the access log
	logged := 0
	for _, rec := range records(t, buf) {
		if rec["msg"] != "request" {
			continue
		}
		logged++
		if rec["client"] != "203.0.113.7" {
			t.Errorf("%v: logged client %v", rec["path"], rec["client"])
		}
		if rec["request_id"] == "forged-request-id-0001" || rec["trace_id"] == "0af7651916cd43dd8448eb211c80319c" {
			t.Errorf("%v: logged a client's id or trace: %v %v", rec["path"], rec["request_id"], rec["trace_id"])
		}
		for key, value := range rec {
			if s, ok := value.(string); ok && (strings.Contains(s, "6.6.6.6") || strings.Contains(s, "evil.example")) {
				t.Errorf("%v: the record's %s holds what the client claimed: %q", rec["path"], key, s)
			}
		}
	}
	if logged != 4 {
		t.Errorf("%d records, want 4", logged)
	}
}

// and none of it is in a key: a page asked with every forged header is the
// copy of the page asked with none, and a limit counts the peer, whatever
// address the client names for itself
func TestNoForgedHeaderIsInACacheKeyOrALimitsKey(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: nil, isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	ask := func(forge bool, from string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/news", nil)
		r.Host = "app.example"
		r.RemoteAddr = from
		if forge {
			forgeEverything(r)
			r.Header.Set("X-Forwarded-Proto", "http")
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	ask(true, "203.0.113.7:4000")
	before := renderer.count()
	for i := range 20 {
		w := ask(i%2 == 0, "198.51.100.9:5000")
		if w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Fatalf("request %d: %q - a header a client sent made a copy of its own", i, w.Header().Get("X-Borgo-Cache"))
		}
	}
	if got := renderer.count(); got != before {
		t.Errorf("%d renders more for one page: a forged header is in the key", got-before)
	}

	// borgo.Limit by client: twenty addresses claimed from one peer are one client
	limited := Limit(3, time.Minute, ByClient)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	refused := 0
	for i := range 20 {
		r := httptest.NewRequest("POST", "/api/login", nil)
		r.RemoteAddr = "203.0.113.7:4000"
		r.Header.Set("X-Forwarded-For", net.IPv4(6, 6, 6, byte(i)).String())
		r.Header.Set("X-Real-IP", net.IPv4(7, 7, 7, byte(i)).String())
		w := httptest.NewRecorder()
		limited.ServeHTTP(w, r)
		if w.Code == http.StatusTooManyRequests {
			refused++
		}
	}
	if refused != 17 {
		t.Errorf("%d of 20 refused, want 17: a client-sent address moved the limit's key", refused)
	}

	// the vitals door's limit, the same: its key is the peer's address
	vitals := vitalsHandler(newVitalsBook(), nil, func(r *http.Request, p string) (string, string) { return "/", "" })
	limitedAt := 0
	for i := range 60 {
		r := httptest.NewRequest("POST", vitalsPath, strings.NewReader(`{"path":"/","device":"mobile","LCP":1200}`))
		r.RemoteAddr = "203.0.113.7:4000"
		r.Header.Set("X-Forwarded-For", net.IPv4(6, 6, 6, byte(i)).String())
		r.Header.Set("X-Real-IP", net.IPv4(7, 7, 7, byte(i)).String())
		w := httptest.NewRecorder()
		vitals.ServeHTTP(w, r)
		if w.Code == http.StatusTooManyRequests && limitedAt == 0 {
			limitedAt = i + 1
		}
	}
	if limitedAt == 0 {
		t.Error("sixty reports from one peer, each naming another address, were all taken: the limit is keyed on what the client says")
	}
}

// from a proxy the app trusts the same headers are the proxy's word: kept
// for the render service, and the address the proxy names is the client's
func TestATrustedProxysWordIsKept(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trustAll}, renderer.url, testInternalKey, testRenderWait)
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "app.example"
	r.RemoteAddr = "10.0.0.2:4000"
	r.Header.Set("X-Forwarded-For", "198.51.100.9")
	r.Header.Set("X-Real-IP", "198.51.100.9")
	r.Header.Set("X-Forwarded-Proto", "https")
	// borgo's own names are nobody's to state on the public port, a proxy's neither
	for _, name := range statedNames {
		r.Header.Set(name, "forged")
	}
	front.ServeHTTP(httptest.NewRecorder(), r)
	renderer.mu.Lock()
	defer renderer.mu.Unlock()
	h := renderer.seen["GET / shared="]
	if h == nil {
		t.Fatalf("the render service saw %v", renderer.seen)
	}
	if got := h.Get("X-Forwarded-For"); !strings.HasPrefix(got, "198.51.100.9") {
		t.Errorf("the chain a trusted proxy handed over: %q", got)
	}
	if h.Get("X-Real-Ip") != "198.51.100.9" || h.Get("X-Forwarded-Proto") != "https" {
		t.Errorf("a trusted proxy's word was dropped: %q %q", h.Get("X-Real-Ip"), h.Get("X-Forwarded-Proto"))
	}
	if h.Get(internalKeyHeader) != testInternalKey || h.Get(sessionHeader) == "forged" || h.Get(localsHeader) == "forged" || h.Get(siteHeader) == "forged" || h.Get(sharedRenderHeader) == "forged" {
		t.Errorf("a stated name crossed from a proxy: %v", h)
	}
}
