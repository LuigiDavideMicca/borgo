package borgo

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

type kindCase struct {
	method, target string
	header         map[string]string
	kind           string
}

// kindsLogged sends each request through handler and reads back the kind
// of the one record each wrote, in order
func kindsLogged(t *testing.T, handler http.Handler, cases []kindCase) {
	t.Helper()
	buf := captured(t)
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.target, nil)
		for k, v := range c.header {
			r.Header.Set(k, v)
		}
		handler.ServeHTTP(httptest.NewRecorder(), r)
	}
	var logged []map[string]any
	for _, rec := range records(t, buf) {
		if rec["msg"] == "request" {
			logged = append(logged, rec)
		}
	}
	if len(logged) != len(cases) {
		t.Fatalf("want one record per request, %d, got %d:\n%s", len(cases), len(logged), buf.String())
	}
	for i, c := range cases {
		if logged[i]["kind"] != c.kind {
			t.Errorf("%s %s %v: kind %v, want %q (status %v)", c.method, c.target, c.header, logged[i]["kind"], c.kind, logged[i]["status"])
		}
	}
}

// a front with a page table, a redirect table, public/, a relay and
// metrics: every door a request can be answered by
func kindFront(t *testing.T, app *appMiddleware) http.Handler {
	t.Helper()
	var renders int32
	renderer := redirectRenderer(t, &renders)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "logo.svg"), []byte("<svg/>"), 0o644); err != nil {
		t.Fatal(err)
	}
	ws := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusSwitchingProtocols) })
	front := newFrontHandler(apiUnderTest(), frontOptions{
		access: true, trusted: trustAll, app: app, ws: ws,
		metrics: newMetrics(time.Now()), assets: newAssetIndex(root, buildOutputs{}, false),
		apiPatterns: []string{"GET /api/hello", "POST /api/tasks"},
	}, renderer, testInternalKey, time.Second)
	// the tables are read by the first request that could be a page
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/blog/warm", nil))
	return front
}

func TestTheAccessLogSaysWhatEachRequestWas(t *testing.T) {
	front := kindFront(t, nil)
	kindsLogged(t, front, []kindCase{
		{"GET", "/blog/x", nil, kindDocument},
		{"HEAD", "/blog/x", nil, kindDocument},
		{"GET", "/no-such-page", nil, kindDocument},
		{"GET", "/blog/x?__borgo=other", nil, kindDocument},
		{"GET", "/blog/x?__borgo=props", nil, kindProps},
		{"GET", "/blog/x?page=2&__borgo=props&__borgo_i18n=v1", nil, kindProps},
		{"GET", "/blog/x?%5F_borgo=props", nil, kindProps},
		{"GET", "/blog/x?__borgo=PROPS", nil, kindDocument},
		{"POST", "/blog/x", nil, kindAction},
		{"POST", "/blog/x", map[string]string{"X-Borgo-Action": "1"}, kindAction},
		{"POST", "/blog/x?__borgo=props", nil, kindAction},
		{"DELETE", "/blog/x", nil, kindAction},
		{"GET", "/api/hello", nil, kindAPI},
		{"POST", "/api/tasks", nil, kindAPI},
		{"GET", "/api/nothing", nil, kindAPI},
		{"GET", "/api/hello?__borgo=props", nil, kindAPI},
		{"GET", "/ws", nil, kindWebSocket},
		{"GET", "/logo.svg", nil, kindAsset},
		{"GET", "/old", nil, kindRedirect},
		{"GET", "/old?__borgo=props", nil, kindRedirect},
		{"POST", "/old", map[string]string{"X-Borgo-Action": "1"}, kindRedirect},
		{"GET", "/blog/x/", nil, kindRedirect},
		{"GET", "/healthz", nil, kindMonitor},
		{"GET", "/readyz", nil, kindMonitor},
		{"GET", "/metrics", nil, kindMonitor},
		{"GET", "/__borgo/routes", nil, kindOther},
		{"GET", "/x/%2e%2e/api/hello", nil, kindOther},
	})
}

// the app's middleware answering in the request's place does not change
// what the request was
func TestARefusalOfTheAppsMiddlewareKeepsTheKind(t *testing.T) {
	refuse := &appMiddleware{wrap: func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
		})
	}}
	front := kindFront(t, refuse)
	kindsLogged(t, front, []kindCase{
		{"GET", "/blog/x", nil, kindDocument},
		{"GET", "/blog/x?__borgo=props", nil, kindProps},
		{"GET", "/blog/x?__borgo=props", map[string]string{"X-Borgo-Prefetch": "1"}, kindPrefetch},
		{"GET", "/blog/x?__borgo=view", nil, kindView},
		{"POST", "/blog/x", nil, kindAction},
		{"GET", "/api/hello", nil, kindAPI},
	})
}

// props asked for on hover are marked by the runtime; a document the
// browser fetched speculatively is marked by the browser. Neither is a page
// somebody went to
func TestAPrefetchIsToldApartFromANavigation(t *testing.T) {
	front := kindFront(t, nil)
	marked := map[string]string{"X-Borgo-Prefetch": "1"}
	purpose := func(v string) map[string]string { return map[string]string{"Sec-Purpose": v} }
	kindsLogged(t, front, []kindCase{
		{"GET", "/blog/x?__borgo=props", marked, kindPrefetch},
		{"GET", "/blog/x?__borgo=props&__borgo_i18n=v1", marked, kindPrefetch},
		{"GET", "/blog/x?__borgo=props", map[string]string{"X-Borgo-Prefetch": "0"}, kindProps},
		{"GET", "/blog/x?__borgo=props", map[string]string{"X-Borgo-Prefetch": ""}, kindProps},
		{"GET", "/blog/x?__borgo=props", map[string]string{"X-Borgo-Prefetch": "true"}, kindProps},
		{"GET", "/blog/x", marked, kindDocument},
		{"POST", "/blog/x?__borgo=props", marked, kindAction},
		{"GET", "/old?__borgo=props", marked, kindRedirect},
		{"GET", "/api/hello", marked, kindAPI},
		{"GET", "/blog/x", purpose("prefetch"), kindPrefetch},
		{"GET", "/blog/x", purpose("prefetch;prerender"), kindPrefetch},
		{"GET", "/blog/x", purpose("prefetch;anonymous-client-ip"), kindPrefetch},
		{"GET", "/blog/x", purpose("anonymous, prefetch"), kindPrefetch},
		{"GET", "/blog/x", purpose("Prefetch"), kindDocument},
		{"GET", "/blog/x", purpose("prefetched"), kindDocument},
		{"GET", "/blog/x", purpose(""), kindDocument},
		{"POST", "/blog/x", purpose("prefetch"), kindAction},
		{"GET", "/logo.svg", purpose("prefetch"), kindAsset},
	})
	if !speculative(http.Header{"Sec-Purpose": {"anonymous", "prefetch"}}) {
		t.Error("a purpose on the second of two header lines was not read")
	}
}

func TestAnAPIServedAloneSaysWhatEachRequestWas(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/hello", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") })
	mux.HandleFunc("GET /healthz", healthz)
	var upgraded atomic.Int32
	ws := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { upgraded.Add(1) })
	h := observeRequests(nil, false, observation{accessLog: true}, apiOnlyHandler(&securityConfig{}, 0, nil, mux, ws))
	kindsLogged(t, h, []kindCase{
		{"GET", "/api/hello", nil, kindAPI},
		{"GET", "/api/hello?__borgo=props", nil, kindAPI},
		{"GET", "/elsewhere", nil, kindAPI},
		{"GET", "/healthz", nil, kindMonitor},
		{"GET", "/ws", nil, kindWebSocket},
		{"GET", "/x/%2e%2e/api/hello", nil, kindOther},
	})
	if upgraded.Load() != 1 {
		t.Fatal("the relay was not reached")
	}
	// without a relay /ws is a path like any other
	h = observeRequests(nil, false, observation{accessLog: true}, apiOnlyHandler(&securityConfig{}, 0, nil, mux, nil))
	kindsLogged(t, h, []kindCase{{"GET", "/ws", nil, kindAPI}})
}

// The runtime's note of a page it showed is answered by the front alone:
// no render, nothing cached on the way, and a 404 for an address that is
// no page, so a forged note for one is not counted as a view
func TestAViewNoteIsAnsweredWithoutARender(t *testing.T) {
	buf := captured(t)
	var renders int32
	front := newFrontHandler(apiUnderTest(), frontOptions{access: true, trusted: trustAll}, redirectRenderer(t, &renders), testInternalKey, time.Second)
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/blog/warm", nil))
	atomic.StoreInt32(&renders, 0)
	buf.Reset()

	cases := []struct {
		method, target string
		status         int
		kind           string
		rendered       bool
	}{
		{"GET", "/blog/x?__borgo=view", http.StatusNoContent, kindView, false},
		{"HEAD", "/blog/x?__borgo=view", http.StatusNoContent, kindView, false},
		{"GET", "/en/blog/x?__borgo=view&from=nav", http.StatusNoContent, kindView, false},
		{"GET", "/no-such-page?__borgo=view", http.StatusNotFound, kindView, false},
		{"GET", "/old?__borgo=view", http.StatusNotFound, kindView, false},
		{"GET", "/api/hello?__borgo=view", http.StatusOK, kindAPI, false},
		{"POST", "/blog/x?__borgo=view", http.StatusOK, kindAction, true},
		{"GET", "/blog/x?__borgo=props&__borgo=view", http.StatusOK, kindProps, true},
		{"GET", "/blog/x?__borgo=view&__borgo=props", http.StatusNoContent, kindView, false},
	}
	for _, c := range cases {
		before := atomic.LoadInt32(&renders)
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest(c.method, c.target, nil))
		if w.Code != c.status {
			t.Errorf("%s %s answered %d, want %d", c.method, c.target, w.Code, c.status)
		}
		if rendered := atomic.LoadInt32(&renders) != before; rendered != c.rendered {
			t.Errorf("%s %s rendered: %v, want %v", c.method, c.target, rendered, c.rendered)
		}
		if c.kind == kindView {
			if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
				t.Errorf("%s %s: Cache-Control %q", c.method, c.target, cc)
			}
			if w.Body.Len() != 0 {
				t.Errorf("%s %s: a body %q", c.method, c.target, w.Body.String())
			}
		}
	}
	var logged []map[string]any
	for _, rec := range records(t, buf) {
		if rec["msg"] == "request" {
			logged = append(logged, rec)
		}
	}
	if len(logged) != len(cases) {
		t.Fatalf("want %d records, got %d:\n%s", len(cases), len(logged), buf.String())
	}
	for i, c := range cases {
		if logged[i]["kind"] != c.kind || logged[i]["status"] != float64(c.status) {
			t.Errorf("%s %s logged %v %v", c.method, c.target, logged[i]["kind"], logged[i]["status"])
		}
	}
	if logged[0]["route"] != "/blog/:slug" || logged[0]["path"] != "/blog/[slug]" {
		t.Errorf("a view is named by the page it is of: %v", logged[0])
	}
}

// while the page table is unread the front cannot say the address is no
// page, and the runtime only notes pages it rendered
func TestAViewNoteBeforeThePageTableIsRead(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "starting", http.StatusServiceUnavailable)
	}))
	defer renderer.Close()
	front := frontWith(t, renderer, frontOptions{trusted: trustAll})
	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/blog/x?__borgo=view", nil))
	if w.Code != http.StatusNoContent {
		t.Fatalf("answered %d", w.Code)
	}
}
