package borgo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Two limits on the app's own handlers, both off unless asked for.
//
// BORGO_MAX_INFLIGHT is how many api requests are served at once. Past it a
// request is answered 503 with Retry-After at once, instead of joining a
// queue that makes every request slow and the process large: a database
// with a hundred connections is not helped by a thousand handlers waiting
// for one.
//
// BORGO_HANDLER_TIMEOUT is how long a handler has. When it passes, the
// request's context ends - a query or an outgoing call made with it returns
// - and if the handler then wrote nothing, the client is answered 503. A
// handler that ignores its context is not stopped: nothing in go can stop
// one, and the answer it writes late is still its own.
//
// An event stream is neither: borgo.SSE gives its place back and stops its
// clock, and has BORGO_MAX_STREAMS for a limit of its own. /ws never comes
// through here.

type guardConfig struct {
	max     int64
	timeout time.Duration
}

var (
	apiGuard       atomic.Pointer[guardConfig]
	guardServing   atomic.Int64
	overloadsTotal atomic.Int64
	timeoutsTotal  atomic.Int64
)

var errHandlerTimeout = errors.New("borgo: the handler ran past BORGO_HANDLER_TIMEOUT")

// guardFromEnv reads the two variables; called by Serve before it listens,
// and by CheckEnv.
func guardFromEnv() (*guardConfig, error) {
	cfg := &guardConfig{}
	if v := os.Getenv("BORGO_MAX_INFLIGHT"); v != "" {
		if strings.Trim(v, "0123456789") != "" {
			return nil, fmt.Errorf(`borgo: BORGO_MAX_INFLIGHT: invalid value %q (want a whole number of requests; 0 or unset means no limit)`, v)
		}
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return nil, fmt.Errorf(`borgo: BORGO_MAX_INFLIGHT: invalid value %q (want a whole number of requests; 0 or unset means no limit)`, v)
		}
		cfg.max = n
	}
	timeout, err := envDuration("BORGO_HANDLER_TIMEOUT", 0)
	if err != nil {
		return nil, err
	}
	cfg.timeout = timeout
	return cfg, nil
}

type guardKey struct{}

// what one request holds: given back, and its clock stopped, once
type guardHold struct {
	once  sync.Once
	slot  bool
	timer *time.Timer
}

func (h *guardHold) release() {
	h.once.Do(func() {
		if h.timer != nil {
			h.timer.Stop()
		}
		if h.slot {
			guardServing.Add(-1)
		}
	})
}

// longLived is called by what holds a connection open on purpose: its place
// among the requests in flight is given back and its clock stopped.
func longLived(r *http.Request) {
	if hold, ok := r.Context().Value(guardKey{}).(*guardHold); ok {
		hold.release()
	}
}

func guardRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cfg := apiGuard.Load()
		// the probes are how the limit is seen from outside: an api at its
		// limit is busy, not dead, and says so on /healthz
		if cfg == nil || (cfg.max <= 0 && cfg.timeout <= 0) || r.URL.Path == "/ws" || r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
			next.ServeHTTP(w, r)
			return
		}
		hold := &guardHold{}
		if cfg.max > 0 {
			if guardServing.Add(1) > cfg.max {
				guardServing.Add(-1)
				overloadsTotal.Add(1)
				w.Header().Set("Retry-After", "1")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "the server is at its limit, try again in a moment"})
				return
			}
			hold.slot = true
		}
		defer hold.release()
		ctx := context.WithValue(r.Context(), guardKey{}, hold)
		if cfg.timeout <= 0 {
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		ctx, cancel := context.WithCancelCause(ctx)
		defer cancel(nil)
		hold.timer = time.AfterFunc(cfg.timeout, func() { cancel(errHandlerTimeout) })
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r.WithContext(ctx))
		if context.Cause(ctx) == errHandlerTimeout {
			timeoutsTotal.Add(1)
			Log(r).Warn("borgo: a handler ran past BORGO_HANDLER_TIMEOUT", "method", r.Method, "path", r.URL.Path, "timeout", cfg.timeout.String())
			if sw.status == 0 {
				writeJSON(sw, http.StatusServiceUnavailable, map[string]string{"error": "this took too long, and was stopped"})
			}
		}
	})
}
