package borgo

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// the registry and the drain flag are process state: each test starts clean
func cleanReadiness(t *testing.T) {
	t.Helper()
	openRegistries(t)
	reset := func() {
		readiness.mu.Lock()
		readiness.checks, readiness.failing = nil, nil
		readiness.mu.Unlock()
		draining.Store(false)
	}
	reset()
	t.Cleanup(reset)
}

func askReady(t *testing.T, render func() string) (int, map[string]any, string) {
	t.Helper()
	w := httptest.NewRecorder()
	readyz(render).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("/readyz is not json: %q", w.Body.String())
	}
	return w.Code, body, w.Body.String()
}

// A load balancer reads a status, not a body: 200 means send requests, 503
// means do not. It says what failed and never why, since it answers anyone.
func TestReadyzAnswersWithAStatusABalancerCanRead(t *testing.T) {
	cleanReadiness(t)
	if code, body, _ := askReady(t, nil); code != 200 || body["status"] != "ready" {
		t.Fatalf("with nothing to wait for: %d %v", code, body)
	}

	var down atomic.Bool
	Ready("database", func(ctx context.Context) error {
		if down.Load() {
			return errors.New("dial tcp 10.0.0.5:5432: connection refused, password=hunter2")
		}
		return nil
	})
	Ready("cache", func(ctx context.Context) error { return nil })
	if code, body, _ := askReady(t, nil); code != 200 || body["failed"] != nil {
		t.Fatalf("every check passing: %d %v", code, body)
	}

	down.Store(true)
	out := captureLog(t, func() {
		code, body, raw := askReady(t, nil)
		if code != http.StatusServiceUnavailable || body["status"] != "unready" {
			t.Fatalf("a failing check: %d %v", code, body)
		}
		if failed, _ := body["failed"].([]any); len(failed) != 1 || failed[0] != "database" {
			t.Fatalf("it names what failed and nothing else: %v", body["failed"])
		}
		if strings.Contains(raw, "hunter2") || strings.Contains(raw, "10.0.0.5") {
			t.Fatalf("the reason reached the answer: %s", raw)
		}
		// a second probe of the same failure is not a second line
		askReady(t, nil)
	})
	if strings.Count(out, "not ready: database") != 1 || !strings.Contains(out, "connection refused") {
		t.Errorf("the reason is logged, once, when the failure begins:\n%s", out)
	}
	down.Store(false)
	out = captureLog(t, func() {
		if code, _, _ := askReady(t, nil); code != 200 {
			t.Fatalf("recovered: %d", code)
		}
	})
	if !strings.Contains(out, "ready again: database") {
		t.Errorf("the recovery is logged:\n%s", out)
	}
}

func TestReadyzCountsTheRenderServiceAndAChecksPanicOrSilence(t *testing.T) {
	cleanReadiness(t)
	if code, body, _ := askReady(t, func() string { return "down" }); code != 503 || body["failed"].([]any)[0] != "render" {
		t.Fatalf("pages cannot be rendered: %d %v", code, body)
	}
	if code, _, _ := askReady(t, func() string { return "reachable" }); code != 200 {
		t.Fatalf("the render service answering: %d", code)
	}

	before := readyCheckTimeout
	readyCheckTimeout = 60 * time.Millisecond
	t.Cleanup(func() { readyCheckTimeout = before })
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	Ready("hangs", func(ctx context.Context) error { <-release; return nil })
	Ready("panics", func(ctx context.Context) error { panic("nil map") })
	started := time.Now()
	var code int
	var body map[string]any
	captureLog(t, func() { code, body, _ = askReady(t, nil) })
	if code != 503 || time.Since(started) > 2*time.Second {
		t.Fatalf("a check that never answers must not hold the probe: %d after %s", code, time.Since(started))
	}
	if failed, _ := body["failed"].([]any); len(failed) != 2 || failed[0] != "hangs" || failed[1] != "panics" {
		t.Fatalf("both are failures, named in order: %v", body["failed"])
	}
}

func TestReadyRefusesAnUnnamedOrRepeatedCheck(t *testing.T) {
	cleanReadiness(t)
	ok := func(ctx context.Context) error { return nil }
	Ready("database", ok)
	for name, register := range map[string]func(){
		"twice":    func() { Ready("database", ok) },
		"no name":  func() { Ready("", ok) },
		"no check": func() { Ready("x", nil) },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: registered without a word", name)
				}
			}()
			register()
		}()
	}
}

// Told to stop, the process says so on /readyz at once and goes on serving
// for the delay: the balancer needs that long to stop sending.
func TestDrainTurnsReadyzBeforeTheListenersClose(t *testing.T) {
	cleanReadiness(t)
	// on a clock that moves only when everybody waits for it: the delay is
	// neither over before the questions nor longer than it says
	synctest.Test(t, func(t *testing.T) {
		stop := make(chan error, 1)
		done := make(chan error, 1)
		started := time.Now()
		go func() { captureLog(t, func() { done <- drain(150*time.Millisecond, stop) }) }()
		synctest.Wait()
		if code, body, _ := askReady(t, nil); code != 503 || body["status"] != "draining" {
			t.Fatalf("during the delay: %d %v", code, body)
		}
		select {
		case <-done:
			t.Fatalf("drain returned after %s, before its delay", time.Since(started))
		case <-time.After(60 * time.Millisecond):
		}
		if err := <-done; err != nil || time.Since(started) != 150*time.Millisecond {
			t.Fatalf("drain: %v after %s", err, time.Since(started))
		}

		// a listener that died is not waited for
		draining.Store(false)
		stop <- errors.New("accept: closed")
		started = time.Now()
		var err error
		captureLog(t, func() { err = drain(5*time.Second, stop) })
		if err == nil || time.Since(started) != 0 {
			t.Fatalf("a dead listener: %v after %s", err, time.Since(started))
		}
		// no delay, which is the default: the flag is set and nothing waits
		draining.Store(false)
		if err := drain(0, stop); err != nil || !draining.Load() {
			t.Fatalf("without a delay: %v, draining %v", err, draining.Load())
		}
	})
}

// captureLog runs f and returns what it wrote through the standard logger.
// Safe to call from more than one goroutine of a test at a time.
var captureLogMu sync.Mutex

func captureLog(t *testing.T, f func()) string {
	t.Helper()
	captureLogMu.Lock()
	defer captureLogMu.Unlock()
	// read under the lock it is written under: a goroutine of the server -
	// the one that logs a handler's panic - may still be writing when f returns
	var buf syncBuffer
	before := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(before)
	f()
	return buf.String()
}
