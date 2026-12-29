package borgo

import (
	"bytes"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	ownBridge   = "0123456789ab"
	otherBridge = "ba9876543210"
)

// bridgedFront is a front of the bridge own before a render service that
// states what there says, and the log of the two
func bridgedFront(t *testing.T, own string, grace time.Duration, there func() string) (ask func(path string) *httptest.ResponseRecorder, logged *bytes.Buffer) {
	t.Helper()
	wasBridge, wasGrace, wasCheck := bridge, bridgeGrace, frontBridge.Load()
	bridge, bridgeGrace = own, grace
	logged = &bytes.Buffer{}
	log.SetOutput(logged)
	t.Cleanup(func() {
		bridge, bridgeGrace = wasBridge, wasGrace
		frontBridge.Store(wasCheck)
		log.SetOutput(os.Stderr)
	})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// one boot throughout: the way back is not to hang on a stamp
		w.Header().Set(bootHeader, "1")
		switch r.URL.Path {
		case routesPath:
			fmt.Fprintf(w, `{"boot":1,"routes":[{"pattern":"/about"}]%s}`, there())
		case "/healthz":
			io.WriteString(w, `{"status":"ok"}`)
		default:
			io.WriteString(w, "a page")
		}
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{}, u, testInternalKey, time.Second)
	return func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.test"+path, nil))
		return w
	}, logged
}

func states(bridge string) string { return `,"bridge":"` + bridge + `"` }

func TestTwoBuildsApartStopPagesAndNothingElse(t *testing.T) {
	var there atomic.Value
	there.Store(states(otherBridge))
	ask, logged := bridgedFront(t, ownBridge, 0, func() string { return there.Load().(string) })

	// the first look finds it, whoever asks: here the balancer
	if w := ask("/readyz"); w.Code != 503 || !strings.Contains(w.Body.String(), `"failed":["bridge"]`) {
		t.Errorf("/readyz: %d %s", w.Code, w.Body)
	}
	for range 5 {
		w := ask("/about")
		if w.Code != 503 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Retry-After") == "" {
			t.Errorf("a page: %d %v", w.Code, w.Header())
		}
		if strings.Contains(w.Body.String(), otherBridge) {
			t.Error("the page says the bridges")
		}
	}
	if w := ask("/api/hello"); w.Code >= 500 {
		t.Errorf("the api: %d", w.Code)
	}
	if w := ask("/healthz"); w.Code != 200 {
		t.Errorf("/healthz: %d", w.Code)
	}
	if n := strings.Count(logged.String(), "from another build"); n != 1 || !strings.Contains(logged.String(), ownBridge) || !strings.Contains(logged.String(), otherBridge) {
		t.Errorf("said %d times:\n%s", n, logged)
	}

	// the other half replaced: seen with no page ever reaching it
	there.Store(states(ownBridge))
	frontBridge.Load().asked.Store(0)
	if w := ask("/about"); w.Code != 200 || w.Body.String() != "a page" {
		t.Errorf("together again: %d %s", w.Code, w.Body)
	}
	if w := ask("/readyz"); w.Code != 200 {
		t.Errorf("/readyz: %d %s", w.Code, w.Body)
	}
}

// The table is asked again once a second while the two are apart, and not by
// every visitor
func TestApartTheTableIsReadOnceASecond(t *testing.T) {
	var reads atomic.Int64
	ask, _ := bridgedFront(t, ownBridge, 0, func() string { reads.Add(1); return states(otherBridge) })
	for range 200 {
		ask("/about")
	}
	if n := reads.Load(); n < 1 || n > 4 {
		t.Errorf("200 pages read the table %d times", n)
	}
}

func TestADeployIsNotAMismatch(t *testing.T) {
	for name, c := range map[string]struct{ own, there string }{
		"one half replaced a moment before the other": {ownBridge, states(otherBridge)},
		"a binary borgo build did not make":           {"", states(otherBridge)},
		"a render service of an older borgo":          {ownBridge, ""},
		"what is no bridge":                           {ownBridge, states("<script>alert(1)</script>")},
		"a bridge that is no text":                    {ownBridge, `,"bridge":{"a":[1]}`},
		"one build":                                   {ownBridge, states(ownBridge)},
	} {
		t.Run(name, func(t *testing.T) {
			ask, logged := bridgedFront(t, c.own, time.Minute, func() string { return c.there })
			for _, path := range []string{"/readyz", "/about", "/readyz"} {
				if w := ask(path); w.Code != 200 {
					t.Errorf("%s: %d %s", path, w.Code, w.Body)
				}
			}
			if strings.Contains(logged.String(), "script") {
				t.Errorf("the log has what the table said:\n%s", logged)
			}
		})
	}
}

// A visitor cannot put the front in that state, nor hold it there
func TestAVisitorsBridgeHeaderCountsAndDoesNothingElse(t *testing.T) {
	was := bridgeSkew.n
	bridgeSkew.n = nil
	defer func() { bridgeSkew.n = was }()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/tasks/{id}", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "task "+r.PathValue("id")) })
	h := countBridgeSkew(ownBridge, mux)
	call := func(path string, said ...string) string {
		r := httptest.NewRequest("GET", path, nil)
		if said != nil {
			r.Header[bridgeHeader] = said
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return fmt.Sprint(w.Code, w.Header(), w.Body)
	}
	plain := call("/api/tasks/1")
	for _, said := range [][]string{
		{ownBridge}, {""}, {}, {strings.Repeat("a", 1<<20)}, {"0123456789AB"}, {"0123456789a\n"}, {`"} 1`}, {ownBridge, otherBridge},
	} {
		if got := call("/api/tasks/1", said...); got != plain {
			t.Errorf("%.40q: %s", said, got)
		}
	}
	if len(bridgeSkew.n) != 0 {
		t.Errorf("counted: %v", bridgeSkew.n)
	}
	for i := range 500 {
		if got := call("/api/tasks/1", fmt.Sprintf("%012x", i)); got != plain {
			t.Fatal(got)
		}
		call(fmt.Sprintf("/api/nothing/%d", i), otherBridge)
	}
	if n := bridgeSkew.n; len(n) != 2 || n["GET /api/tasks/{id}"] != 500 || n["other"] != 500 {
		t.Errorf("counted: %v", n)
	}
	var b strings.Builder
	bridgeSkew.write(&b, "borgo_bridge_skew_total", "h")
	if !strings.Contains(b.String(), `borgo_bridge_skew_total{route="GET /api/tasks/{id}"} 500`) {
		t.Error(b.String())
	}
	// a binary of no bridge is not even in the way
	if h := countBridgeSkew("", mux); h != http.Handler(mux) {
		t.Error("wrapped")
	}
}
