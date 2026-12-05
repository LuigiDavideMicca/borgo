package borgo

import (
	"crypto/subtle"
	"fmt"
	"net"
	"net/http"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

// What the three series of metrics.go do not say: how close the process is
// to its limits. Requests being served now, sockets and streams held
// against their caps, how many sign-ins were turned away, how many handlers
// panicked - the numbers an alert is written on - and counters of the app's
// own beside them.

var (
	inFlight      atomic.Int64
	panicsTotal   atomic.Int64
	loginRefusals atomic.Int64
)

// Counter is a number that only goes up, exposed on /metrics under the name
// it was made with.
type Counter struct {
	name, help string
	n          atomic.Int64
}

// Add counts n more. A negative n is ignored: a counter does not go down.
func (c *Counter) Add(n int64) {
	if n > 0 {
		c.n.Add(n)
	}
}

// Inc counts one more.
func (c *Counter) Inc() { c.n.Add(1) }

var appCounters struct {
	mu   sync.Mutex
	list []*Counter
}

var metricName = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)

// NewCounter makes a counter of the app's own, written out with borgo's on
// /metrics when BORGO_METRICS is on. Called once per name, from a package
// variable or init:
//
//	var ordersPlaced = borgo.NewCounter("orders_placed_total", "orders that reached payment")
//
// The name is lower case, digits and underscores; one that borgo uses, or
// that is made twice, panics at start, where a typo is cheap.
func NewCounter(name, help string) *Counter {
	if !metricName.MatchString(name) || strings.HasPrefix(name, "borgo_") {
		panic("borgo.NewCounter: " + name + " is not a name for an app's counter (lower case, digits and underscores, not starting with borgo_)")
	}
	appCounters.mu.Lock()
	defer appCounters.mu.Unlock()
	for _, c := range appCounters.list {
		if c.name == name {
			panic("borgo.NewCounter: " + name + " is made twice")
		}
	}
	c := &Counter{name: name, help: help}
	appCounters.list = append(appCounters.list, c)
	return c
}

// renderGauges is the second half of /metrics
func renderGauges() string {
	var b strings.Builder
	gauge := func(name, help string, value int64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s gauge\n%s %d\n", name, help, name, name, value)
	}
	counter := func(name, help string, value int64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s counter\n%s %d\n", name, help, name, name, value)
	}
	gauge("borgo_http_requests_in_flight", "requests being served now, open streams included", inFlight.Load())
	gauge("borgo_websocket_connections", "websockets the relay holds", wsSockets.held.Load())
	gauge("borgo_websocket_connections_max", "BORGO_MAX_SOCKETS, 0 for no limit", wsSockets.max.Load())
	gauge("borgo_event_streams", "event streams borgo.SSE holds", sseStreams.held.Load())
	gauge("borgo_event_streams_max", "BORGO_MAX_STREAMS, 0 for no limit", sseStreams.max.Load())
	counter("borgo_panics_total", "handlers that panicked and were answered 500", panicsTotal.Load())
	gauge("borgo_api_requests_in_flight", "api requests counted against BORGO_MAX_INFLIGHT", guardServing.Load())
	counter("borgo_overload_refusals_total", "api requests answered 503 past BORGO_MAX_INFLIGHT", overloadsTotal.Load())
	counter("borgo_handler_timeouts_total", "handlers that ran past BORGO_HANDLER_TIMEOUT", timeoutsTotal.Load())
	counter("borgo_login_refusals_total", "sign-ins answered 429 by the attempt limit", loginRefusals.Load())
	gauge("borgo_go_goroutines", "goroutines in the process", int64(runtime.NumGoroutine()))
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	gauge("borgo_go_heap_bytes", "bytes of heap in use", int64(mem.HeapAlloc))

	appCounters.mu.Lock()
	list := append([]*Counter(nil), appCounters.list...)
	appCounters.mu.Unlock()
	sort.Slice(list, func(i, j int) bool { return list[i].name < list[j].name })
	for _, c := range list {
		counter(c.name, strings.ReplaceAll(c.help, "\n", " "), c.n.Load())
	}
	return b.String()
}

// mayReadMetrics decides who /metrics answers. It lists every route of the
// app and what each one is doing, which is the operator's to read and not
// the internet's:
//
//   - with BORGO_METRICS_TOKEN set, whoever sends it as a bearer token, and
//     nobody else;
//   - without it, a scraper that reaches the port itself, and not a request
//     a trusted proxy forwarded - that one came from outside.
func mayReadMetrics(r *http.Request, trusted []*net.IPNet) bool {
	if token := os.Getenv("BORGO_METRICS_TOKEN"); token != "" {
		sent, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		return ok && subtle.ConstantTimeCompare([]byte(sent), []byte(token)) == 1
	}
	forwarded := r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != ""
	return !(forwarded && peerTrusted(r.RemoteAddr, trusted))
}
