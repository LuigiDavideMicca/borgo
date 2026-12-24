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

// Two limits on the app's own handlers.
//
// BORGO_MAX_INFLIGHT is how many api requests are served at once, 1024
// unless the operator says (0 for no limit; unset meant none before 1.4.2). Past it a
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

// defaultMaxInflight is BORGO_MAX_INFLIGHT when nobody set it: far more
// than an app's handlers serve at once from a database, and a bound on the
// memory a flood of slow requests from many addresses can hold (1.4.2; before,
// unset meant no limit)
const defaultMaxInflight = 1024

var errHandlerTimeout = errors.New("borgo: the handler ran past BORGO_HANDLER_TIMEOUT")

// guardFromEnv reads the two variables; called by Serve before it listens,
// and by CheckEnv.
func guardFromEnv() (*guardConfig, error) {
	cfg := &guardConfig{max: defaultMaxInflight}
	if v := os.Getenv("BORGO_MAX_INFLIGHT"); v != "" {
		if strings.Trim(v, "0123456789") != "" {
			return nil, fmt.Errorf(`borgo: BORGO_MAX_INFLIGHT: invalid value %q (want a whole number of requests; 0 means no limit, unset is 1024)`, v)
		}
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return nil, fmt.Errorf(`borgo: BORGO_MAX_INFLIGHT: invalid value %q (want a whole number of requests; 0 means no limit, unset is 1024)`, v)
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
	// the place among its client's requests in flight
	leave func()
}

func (h *guardHold) release() {
	h.once.Do(func() {
		if h.timer != nil {
			h.timer.Stop()
		}
		if h.slot {
			guardServing.Add(-1)
		}
		if h.leave != nil {
			h.leave()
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

// guardClients counts the requests in flight by client, as every limit by
// client does (ByClient: the address, an IPv6 /64 as one)
var guardClients = newClientCap(0)

// inflightPerClient is one client's share of a limit on what is in flight:
// a quarter and eight more, and never more than the limit. 264 of the
// default 1,024 of BORGO_MAX_INFLIGHT: more than the 100 streams one HTTP/2
// connection carries and than the six connections a browser opens over
// HTTP/1.1, so no browser meets it, and four addresses are needed to do what
// one did. The eight are for small limits: a browser's six connections fit
// in the share of any limit, and a limit of ten or less has no share at all -
// it is its operator's own measure.
func inflightPerClient(max int64) int64 {
	return min(max, (max+3)/4+inflightClientFloor)
}

const inflightClientFloor = 8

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
			// one address holds a share of the places and never all of
			// them: a client that does not read its answers - over HTTP/2,
			// a hundred streams of one connection with their windows shut -
			// kept every handler in its write and every place taken
			// (a share that is the whole limit is the limit's to refuse)
			leave := func() {}
			if share := inflightPerClient(cfg.max); share < cfg.max {
				var ok bool
				if leave, ok = guardClients.takeUpTo(r, share); !ok {
					overloadsTotal.Add(1)
					w.Header().Set("Retry-After", "1")
					writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many requests are in flight from this address, try again in a moment"})
					return
				}
			}
			hold.leave = leave
			if guardServing.Add(1) > cfg.max {
				leave()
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
		// the handler gets a copy, and the mux writes the pattern it matched
		// on the copy: given back, or the front counts every api request
		// under /api/* - which the default limit of 1.4.2 made everybody's
		inner := r.WithContext(ctx)
		defer func() { r.Pattern = inner.Pattern }()
		if cfg.timeout <= 0 {
			next.ServeHTTP(w, inner)
			return
		}
		ctx, cancel := context.WithCancelCause(ctx)
		defer cancel(nil)
		hold.timer = time.AfterFunc(cfg.timeout, func() { cancel(errHandlerTimeout) })
		sw := &statusWriter{ResponseWriter: w}
		inner = r.WithContext(ctx)
		next.ServeHTTP(sw, inner)
		if context.Cause(ctx) == errHandlerTimeout {
			timeoutsTotal.Add(1)
			Log(r).Warn("borgo: a handler ran past BORGO_HANDLER_TIMEOUT", "method", r.Method, "path", r.URL.Path, "timeout", cfg.timeout.String())
			if sw.status == 0 {
				writeJSON(sw, http.StatusServiceUnavailable, map[string]string{"error": "this took too long, and was stopped"})
			}
		}
	})
}
