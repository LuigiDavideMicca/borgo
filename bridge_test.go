package borgo

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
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
func bridgedFront(t *testing.T, own string, grace time.Duration, there func() string) (ask func(path string) *httptest.ResponseRecorder, logged func() string) {
	t.Helper()
	return bridgedFrontOf(t, own, grace, there, frontOptions{})
}

func bridgedFrontOf(t *testing.T, own string, grace time.Duration, there func() string, opts frontOptions) (ask func(path string) *httptest.ResponseRecorder, logged func() string) {
	t.Helper()
	wasBridge, wasGrace, wasEvery, wasCheck := bridge, bridgeGrace, bridgeEvery, frontBridge.Load()
	bridge, bridgeGrace, bridgeEvery = own, grace, 20*time.Millisecond
	var out bytes.Buffer
	var mu sync.Mutex
	log.SetOutput(&syncWriter{w: &out, mu: &mu})
	t.Cleanup(func() {
		bridge, bridgeGrace, bridgeEvery = wasBridge, wasGrace, wasEvery
		frontBridge.Store(wasCheck)
		log.SetOutput(os.Stderr)
	})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// one boot throughout: the way back is not to hang on a stamp
		w.Header().Set(bootHeader, "1")
		switch r.URL.Path {
		case routesPath:
			said := there()
			if said == "down" {
				w.WriteHeader(500)
			}
			fmt.Fprintf(w, `{"boot":1,"routes":[{"pattern":"/about"}]%s}`, said)
		case "/healthz":
			io.WriteString(w, `{"status":"ok"}`)
		default:
			io.WriteString(w, "a page")
		}
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), opts, u, testInternalKey, testRenderWait)
	return func(path string) *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.test"+path, nil))
			return w
		}, func() string {
			mu.Lock()
			defer mu.Unlock()
			return out.String()
		}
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
	if n := strings.Count(logged(), "from another build"); n != 1 || !strings.Contains(logged(), ownBridge) || !strings.Contains(logged(), otherBridge) {
		t.Errorf("said %d times:\n%s", n, logged())
	}

	// the other half replaced: seen with no page ever reaching it
	there.Store(states(ownBridge))
	eventually(t, func() bool { return ask("/readyz").Code == 200 })
	if w := ask("/about"); w.Code != 200 || w.Body.String() != "a page" {
		t.Errorf("together again: %d %s", w.Code, w.Body)
	}
}

// While the two are apart the table is read again by the watch, one reading
// at a time, and by no visitor
func TestApartTheTableIsReadByNoVisitor(t *testing.T) {
	var reads, at, most atomic.Int64
	ask, _ := bridgedFront(t, ownBridge, 0, func() string {
		most.Store(max(most.Load(), at.Add(1)))
		defer at.Add(-1)
		if reads.Add(1) > 1 {
			time.Sleep(100 * time.Millisecond)
		}
		return states(otherBridge)
	})
	begun := time.Now()
	for range 500 {
		if w := ask("/about"); w.Code != 503 {
			t.Fatal(w.Code)
		}
	}
	if n := reads.Load(); n > 2+int64(time.Since(begun)/(100*time.Millisecond)) || most.Load() > 1 {
		t.Errorf("500 pages read the table %d times, %d at once", n, most.Load())
	}
}

// The watch is its front's: with another front, or none, nothing is read
func TestTheWatchEndsWithItsFront(t *testing.T) {
	var reads atomic.Int64
	ask, _ := bridgedFront(t, ownBridge, 0, func() string { reads.Add(1); return states(otherBridge) })
	ask("/about")
	eventually(t, func() bool { return reads.Load() > 2 })
	frontBridge.Store(nil)
	time.Sleep(time.Second) // for the reading that was under way
	was := reads.Load()
	time.Sleep(200 * time.Millisecond)
	if n := reads.Load(); n != was {
		t.Errorf("%d readings after the front was gone", n-was)
	}
}

// A pool of two builds changes its mind at every reading, and says so once
func TestAPoolOfTwoBuildsDoesNotFillTheLog(t *testing.T) {
	was := bridge
	bridge = "" // no watch: the readings are made here
	defer func() { bridge = was }()
	defer frontBridge.Store(frontBridge.Load())
	b := newBridgeCheck(nil)
	b.own = ownBridge
	said := captureLog(t, func() {
		for range 500 {
			b.heard([]byte(`{"bridge":"` + otherBridge + `"}`))
			b.heard([]byte(`{"bridge":"` + ownBridge + `"}`))
		}
	})
	if n := strings.Count(said, "\n"); n != 2 || !strings.Contains(said, "again from a build") {
		t.Errorf("%d lines:\n%s", n, said)
	}
}

// A page's own first reading of a restarted render service's table is the one
// there is: the watch does not start a second beside it
func TestApartTheWatchJoinsNoReading(t *testing.T) {
	var reads atomic.Int64
	asked, answer := make(chan struct{}), make(chan struct{})
	p := &policySource{fetch: func() (string, []policyEntry, []redirectRule, error) {
		if reads.Add(1) == 1 {
			close(asked)
			<-answer
		}
		return "b1", nil, nil, nil
	}}
	done := make(chan struct{})
	go func() { p.routes(); close(done) }()
	<-asked
	p.reread()
	close(answer)
	<-done
	if n := reads.Load(); n != 1 {
		t.Errorf("%d readings at once", n)
	}
}

// The grace is counted from the first table that did not match, not from the
// last: read again and again, it is over all the same, and stays over
func TestTheGraceEndsOnce(t *testing.T) {
	var reads atomic.Int64
	ask, _ := bridgedFront(t, ownBridge, 2*time.Second, func() string { reads.Add(1); return states(otherBridge) })
	if w := ask("/about"); w.Code != 200 {
		t.Fatalf("within the grace: %d", w.Code)
	}
	eventually(t, func() bool { return ask("/about").Code == 503 })
	for was := reads.Load(); reads.Load() < was+20; time.Sleep(5 * time.Millisecond) {
		if w := ask("/about"); w.Code != 503 {
			t.Fatalf("after it: %d", w.Code)
		}
	}
}

// A deploy that took less than the grace, and nobody came by meanwhile: the
// first visitors after it are served, all of them
func TestAfterAGoodDeployNoPageIsRefused(t *testing.T) {
	var there atomic.Value
	there.Store(states(otherBridge))
	ask, _ := bridgedFront(t, ownBridge, 400*time.Millisecond, func() string { return there.Load().(string) })
	ask("/about")
	apart := func() bool { return frontBridge.Load().since.Load() != 0 }
	eventually(t, apart)
	there.Store(states(ownBridge))
	eventually(t, func() bool { return !apart() }) // the watch read it again
	time.Sleep(600 * time.Millisecond)
	var refused atomic.Int64
	var wg sync.WaitGroup
	for range 50 {
		wg.Go(func() {
			if ask("/about").Code != 200 {
				refused.Add(1)
			}
		})
	}
	wg.Wait()
	if n := refused.Load(); n != 0 {
		t.Errorf("%d of 50 pages were refused with the two halves of one build", n)
	}
}

// Apart, and then the render service answers no more, or not at all: the
// table that was read goes on saying which paths are files
func TestApartTheKnownTableIsKept(t *testing.T) {
	root, outputs := publicTree(t)
	os.MkdirAll(filepath.Join(root, ".well-known", "acme-challenge"), 0o755)
	os.WriteFile(filepath.Join(root, ".well-known", "acme-challenge", "tok"), []byte("proof"), 0o644)
	for _, name := range []string{"fails", "hangs"} {
		t.Run(name, func(t *testing.T) {
			var reads atomic.Int64
			hang := make(chan struct{})
			ask, _ := bridgedFrontOf(t, ownBridge, 0, func() string {
				if reads.Add(1) == 1 {
					return states(otherBridge)
				}
				if name == "hangs" {
					<-hang
				}
				return "down"
			}, frontOptions{assets: newAssetIndex(root, outputs, false)})
			t.Cleanup(func() { close(hang) }) // before the server is closed, which waits for it
			ask("/about")
			eventually(t, func() bool { return reads.Load() > 1 })
			slowest := time.Duration(0)
			for range 20 {
				for path, want := range map[string]int{"/.well-known/acme-challenge/tok": 200, "/assets/none.js": 404, "/about": 503, "/api/hello": 200} {
					begun := time.Now()
					if w := ask(path); w.Code != want {
						t.Fatalf("%s: %d, want %d", path, w.Code, want)
					}
					slowest = max(slowest, time.Since(begun))
				}
			}
			// (whoever waits for a table that does not come waits policyFetchWait)
			if slowest >= policyFetchWait {
				t.Errorf("a request took %s: it waited for the table", slowest)
			}
		})
	}
}

func TestADeployIsNotAMismatch(t *testing.T) {
	for name, c := range map[string]struct {
		own, there string
		grace      time.Duration
	}{
		"one half replaced a moment before the other": {ownBridge, states(otherBridge), time.Minute},
		// and with no grace at all, where there is nothing to compare
		"a binary borgo build did not make":  {"", states(otherBridge), 0},
		"a render service of an older borgo": {ownBridge, "", 0},
		"what is no bridge":                  {ownBridge, states("<script>alert(1)</script>"), 0},
		"a bridge that is no text":           {ownBridge, `,"bridge":{"a":[1]}`, 0},
		"one build":                          {ownBridge, states(ownBridge), 0},
	} {
		t.Run(name, func(t *testing.T) {
			ask, logged := bridgedFront(t, c.own, c.grace, func() string { return c.there })
			for _, path := range []string{"/readyz", "/about", "/readyz"} {
				if w := ask(path); w.Code != 200 {
					t.Errorf("%s: %d %s", path, w.Code, w.Body)
				}
			}
			if strings.Contains(logged(), "script") {
				t.Errorf("the log has what the table said:\n%s", logged())
			}
		})
	}
}

// Both ways of serving count: the front, and an api alone on its port
func TestCallsOfAnotherBuildAreCountedWhereTheyAreServed(t *testing.T) {
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	restoreRegistry(t)
	for name, vars := range map[string]map[string]string{
		"front":     {"BORGO_RENDER_URL": renderer.URL, "BORGO_INTERNAL_KEY": testInternalKey},
		"api alone": {"BORGO_RENDER_URL": ""},
	} {
		t.Run(name, func(t *testing.T) {
			was, wasCounted := bridge, bridgeSkew.n
			bridge, bridgeSkew.n = ownBridge, nil
			port, private := freePort(t), freePort(t)
			if name == "api alone" {
				private = port
			}
			for k, v := range map[string]string{"PORT": port, "API_PORT": private, "BORGO_HOST": "127.0.0.1", "BORGO_SHUTDOWN_TIMEOUT": "2s"} {
				t.Setenv(k, v)
			}
			for k, v := range vars {
				t.Setenv(k, v)
			}
			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan error, 1)
			go func() { done <- ServeContext(ctx) }()
			defer func() {
				cancel()
				if err := <-done; err != nil {
					t.Error(err)
				}
				routesMu.Lock()
				served = false
				routesMu.Unlock()
				bridge, bridgeSkew.n = was, wasCounted
			}()
			eventually(t, func() bool {
				r, _ := http.NewRequest("GET", "http://127.0.0.1:"+port+"/api/nothing", nil)
				r.Header.Set(bridgeHeader, otherBridge)
				res, err := http.DefaultClient.Do(r)
				if err == nil {
					res.Body.Close()
				}
				return err == nil
			})
			bridgeSkew.mu.Lock()
			defer bridgeSkew.mu.Unlock()
			if bridgeSkew.n["other"] != 1 {
				t.Errorf("counted: %v", bridgeSkew.n)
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
