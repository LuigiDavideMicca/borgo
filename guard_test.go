package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func withGuard(t *testing.T, cfg guardConfig) {
	t.Helper()
	before := apiGuard.Load()
	apiGuard.Store(&cfg)
	t.Cleanup(func() { apiGuard.Store(before) })
}

// past the count a request is answered at once, not queued; a place given
// back is a place for the next
func TestMaxInflightAnswers503PastTheCountAndGivesThePlaceBack(t *testing.T) {
	withGuard(t, guardConfig{max: 2})
	inside := make(chan struct{}, 2)
	leave := make(chan struct{})
	h := guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inside <- struct{}{}
		<-leave
		JSON(w, 200, map[string]string{"ok": "yes"})
	}))
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/slow", nil))
		}()
	}
	<-inside
	<-inside
	before := overloadsTotal.Load()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/slow", nil))
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "1" || !strings.Contains(w.Body.String(), "limit") {
		t.Fatalf("the third of two: %d %q %s", w.Code, w.Header().Get("Retry-After"), w.Body.String())
	}
	if overloadsTotal.Load() != before+1 {
		t.Error("the refusal was not counted")
	}
	// /ws is not a request in flight
	wsw := httptest.NewRecorder()
	guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })).ServeHTTP(wsw, httptest.NewRequest("GET", "/ws", nil))
	if wsw.Code != 204 {
		t.Errorf("/ws was held to the limit: %d", wsw.Code)
	}
	close(leave)
	wg.Wait()
	if guardServing.Load() != 0 {
		t.Fatalf("places not given back: %d", guardServing.Load())
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/slow", nil))
	if w.Code != 200 {
		t.Fatalf("after the two left: %d", w.Code)
	}
	// a handler that panics gives its place back too
	func() {
		defer func() { _ = recover() }()
		guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { panic("x") })).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/x", nil))
	}()
	if guardServing.Load() != 0 {
		t.Fatalf("a panic kept its place: %d", guardServing.Load())
	}
}

func TestHandlerTimeoutEndsTheContextAndAnswersWhenNothingWasWritten(t *testing.T) {
	withGuard(t, guardConfig{timeout: 40 * time.Millisecond})
	// a handler that heeds its context and writes nothing: 503
	var cause error
	w := httptest.NewRecorder()
	started := time.Now()
	captureLog(t, func() {
		guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
			cause = context.Cause(r.Context())
		})).ServeHTTP(w, httptest.NewRequest("GET", "/api/slow", nil))
	})
	if took := time.Since(started); took > 2*time.Second {
		t.Fatalf("a 40ms timeout took %v", took)
	}
	if w.Code != http.StatusServiceUnavailable || cause != errHandlerTimeout {
		t.Fatalf("a handler stopped by its context: %d, cause %v", w.Code, cause)
	}
	// one that answered late keeps its own answer
	w = httptest.NewRecorder()
	captureLog(t, func() {
		guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
			JSON(w, http.StatusGatewayTimeout, map[string]string{"error": "the supplier did not answer"})
		})).ServeHTTP(w, httptest.NewRequest("GET", "/api/slow", nil))
	})
	if w.Code != http.StatusGatewayTimeout || strings.Contains(w.Body.String(), "too long") || !strings.Contains(w.Body.String(), "supplier") {
		t.Fatalf("the handler's own late answer was replaced: %d", w.Code)
	}
	// one that finishes in time is not touched, and its context was alive
	w = httptest.NewRecorder()
	guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Context().Err() != nil {
			t.Error("the context of a handler in time had ended")
		}
		JSON(w, 200, map[string]string{"ok": "yes"})
	})).ServeHTTP(w, httptest.NewRequest("GET", "/api/fast", nil))
	if w.Code != 200 {
		t.Fatalf("in time: %d", w.Code)
	}
}

// an event stream is neither a request in flight nor one with a time to
// finish in: borgo.SSE gives the place back and stops the clock
func TestAnEventStreamHoldsNoPlaceAndHasNoTimeout(t *testing.T) {
	withGuard(t, guardConfig{max: 1, timeout: 30 * time.Millisecond})
	opened := make(chan struct{})
	done := make(chan struct{})
	var ended error
	h := guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := SSE(w, r); err != nil {
			t.Error(err)
			return
		}
		close(opened)
		select {
		case <-r.Context().Done():
			ended = context.Cause(r.Context())
		case <-done:
		}
	}))
	ctx, cancel := context.WithCancel(context.Background())
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/events", nil).WithContext(ctx))
	}()
	<-opened
	if guardServing.Load() != 0 {
		t.Errorf("an open stream holds a place: %d", guardServing.Load())
	}
	// the one place is free for a request while the stream is open
	w := httptest.NewRecorder()
	guardRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, httptest.NewRequest("GET", "/api/x", nil))
	if w.Code != 204 {
		t.Errorf("a request beside an open stream: %d", w.Code)
	}
	time.Sleep(90 * time.Millisecond) // three timeouts
	close(done)
	<-finished
	cancel()
	if ended != nil {
		t.Errorf("the stream's context ended: %v", ended)
	}
	if guardServing.Load() != 0 {
		t.Errorf("after the stream: %d places held", guardServing.Load())
	}
}

func TestTheGuardReadsItsEnvironmentAndRefusesWhatItCannot(t *testing.T) {
	t.Setenv("BORGO_MAX_INFLIGHT", "200")
	t.Setenv("BORGO_HANDLER_TIMEOUT", "30s")
	cfg, err := guardFromEnv()
	if err != nil || cfg.max != 200 || cfg.timeout != 30*time.Second {
		t.Fatalf("%+v %v", cfg, err)
	}
	// 1.4.2: unset is a bound, as the other limits of 1.4.1 are; 0 is none
	t.Setenv("BORGO_MAX_INFLIGHT", "")
	t.Setenv("BORGO_HANDLER_TIMEOUT", "")
	if cfg, err = guardFromEnv(); err != nil || cfg.max != defaultMaxInflight || cfg.timeout != 0 {
		t.Fatalf("unset: %+v %v", cfg, err)
	}
	t.Setenv("BORGO_MAX_INFLIGHT", "0")
	if cfg, err = guardFromEnv(); err != nil || cfg.max != 0 {
		t.Fatalf("0: %+v %v", cfg, err)
	}
	for _, bad := range []string{"-1", "1.5", "many"} {
		t.Setenv("BORGO_MAX_INFLIGHT", bad)
		if _, err := guardFromEnv(); err == nil {
			t.Errorf("BORGO_MAX_INFLIGHT=%q accepted", bad)
		}
		if err := CheckEnv(); err == nil {
			t.Errorf("CheckEnv let BORGO_MAX_INFLIGHT=%q through", bad)
		}
	}
	t.Setenv("BORGO_MAX_INFLIGHT", "")
	t.Setenv("BORGO_HANDLER_TIMEOUT", "soon")
	if _, err := guardFromEnv(); err == nil {
		t.Error("BORGO_HANDLER_TIMEOUT=soon accepted")
	}
}
