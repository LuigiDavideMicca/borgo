package borgo

import (
	"crypto/subtle"
	"fmt"
	"maps"
	"net"
	"net/http"
	"os"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2/internal/exposition"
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

// appMetrics is what the app made with NewCounter, NewGauge, NewGauges and
// NewHistogram
var appMetrics struct {
	mu sync.Mutex
	// every series' name, a histogram's three included: one written twice is
	// a page Prometheus refuses whole
	names      map[string]bool
	counters   []*Counter
	gauges     []*appGauge
	histograms []*Histogram
}

// lateCaller is the package whose code makes a metric after Serve, read
// from the stack as every owner is. A variable, for the tests.
var lateCaller = callerOwner

// registerMetric keeps a metric under the names it writes, the first its own;
// by is the function the app called
func registerMetric(by, kind string, metric any, names ...string) {
	name := names[0]
	if !metricName.MatchString(name) || strings.HasPrefix(name, "borgo_") {
		panic("borgo." + by + ": " + name + " is not a name for an app's " + kind + " (lower case, digits and underscores, not starting with borgo_)")
	}
	// whose a name in /metrics is is judged when Serve starts: one made
	// later would be recorded and never judged. So it is judged here, in the
	// hold of the lock that reads the latch: the app's own code makes a
	// metric when it likes, as it did before packages (the first time a
	// handler needs it), and anybody else's is refused, as a route is. A
	// package the app allowed is not asked about: who is allowed was settled
	// at Serve. A binary that does not say which module is the app's judges
	// nobody at Serve, and nobody here.
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		if app := appModule(); app != "" {
			if owner, _ := lateCaller(); owner != "main" && !within(owner, app) && !borgoOwn(owner) {
				panic("borgo." + by + ": " + name + " made after borgo.Serve by the package " + owner + ", which is not of the app's module " + app + ": whose the names in /metrics are is settled when serving starts - make the " + kind + " in a package-level var, in init() or before the app calls Serve")
			}
		}
	}
	appMetrics.mu.Lock()
	defer appMetrics.mu.Unlock()
	for _, n := range names {
		if appMetrics.names[n] {
			panic("borgo." + by + ": " + n + " is made twice")
		}
	}
	if appMetrics.names == nil {
		appMetrics.names = map[string]bool{}
	}
	for _, n := range names {
		appMetrics.names[n] = true
	}
	// a name in /metrics is the app's to give: whose it is is held to the
	// rule of routes at Serve (owners.go)
	recordOwner("metric", name, "")
	switch m := metric.(type) {
	case *Counter:
		appMetrics.counters = append(appMetrics.counters, m)
	case *appGauge:
		appMetrics.gauges = append(appMetrics.gauges, m)
	case *Histogram:
		appMetrics.histograms = append(appMetrics.histograms, m)
	}
}

// helpEscaper writes a help text on its one line
var helpEscaper = strings.NewReplacer(`\`, `\\`, "\n", " ")

func escapeHelp(s string) string { return helpEscaper.Replace(s) }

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
	c := &Counter{name: name, help: help}
	registerMetric("NewCounter", "counter", c, name)
	return c
}

// renderGauges is the second half of /metrics
func renderGauges() string {
	var b strings.Builder
	if t := liveTLS.Load(); t != nil {
		b.WriteString(t.render())
	}
	b.WriteString(renderLinkMetrics())
	b.WriteString(renderReloadMetrics())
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
	gauge("borgo_hijacked_connections", "connections handlers took and have not closed", hijackedConns.held.Load())
	gauge("borgo_hijacked_connections_max", "BORGO_MAX_HIJACKED, 0 for no limit", hijackedConns.max.Load())
	fmt.Fprint(&b, "# HELP borgo_hijacks_total attempts of a handler to take its connection, by how each ended\n# TYPE borgo_hijacks_total counter\n")
	for _, r := range hijackResults() {
		fmt.Fprintf(&b, "borgo_hijacks_total{result=%q} %d\n", r.result, r.n)
	}
	counter("borgo_panics_total", "handlers that panicked and were answered 500", panicsTotal.Load())
	gauge("borgo_api_requests_in_flight", "api requests counted against BORGO_MAX_INFLIGHT", guardServing.Load())
	counter("borgo_overload_refusals_total", "api requests answered 503 past BORGO_MAX_INFLIGHT", overloadsTotal.Load())
	counter("borgo_handler_timeouts_total", "handlers that ran past BORGO_HANDLER_TIMEOUT", timeoutsTotal.Load())
	counter("borgo_untrusted_forwarded_requests_total", "requests carrying X-Forwarded-For or Forwarded from a peer, public or private, that is not in BORGO_TRUSTED_PROXIES", untrustedForwarded.total.Load())
	counter("borgo_ws_handshake_refusals_total", "websocket handshakes answered 429 past BORGO_WS_HANDSHAKES_PER_CLIENT or BORGO_WS_HANDSHAKES_PER_SESSION", wsHandshakes.refused.Load())
	counter("borgo_ws_refusals_unlogged_total", "refused /ws handshakes whose log line was not written: one a client in 10 s, 10 a second in all", wsRefusals.unlogged.Load())
	labelled := func(name, help, label string, values map[string]int64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s counter\n", name, help, name)
		for _, value := range slices.Sorted(maps.Keys(values)) {
			fmt.Fprintf(&b, "%s{%s=%q} %d\n", name, label, value, values[value])
		}
	}
	keepMetrics(gauge, counter, labelled)
	renderLiveMetrics(counter, labelled)
	navigationDocuments.write(&b)
	bridgeSkew.write(&b, "borgo_bridge_skew_total", "api calls from a page or a render service whose build has another bridge than this one")
	counter("borgo_render_refusals_total", "requests answered 503 past BORGO_MAX_RENDERS: pages, and routes written in TypeScript", rendersRefused.Load())
	counter("borgo_login_refusals_total", "sign-ins answered 429 by the attempt limit", loginRefusals.Load())
	gauge("borgo_go_goroutines", "goroutines in the process", int64(runtime.NumGoroutine()))
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	gauge("borgo_go_heap_bytes", "bytes of heap in use", int64(mem.HeapAlloc))

	appMetrics.mu.Lock()
	counters, gauges, histograms := slices.Clone(appMetrics.counters), slices.Clone(appMetrics.gauges), slices.Clone(appMetrics.histograms)
	appMetrics.mu.Unlock()
	slices.SortFunc(counters, func(a, b *Counter) int { return strings.Compare(a.name, b.name) })
	slices.SortFunc(gauges, func(a, b *appGauge) int { return strings.Compare(a.name, b.name) })
	slices.SortFunc(histograms, func(a, b *Histogram) int { return strings.Compare(a.name, b.name) })
	for _, c := range counters {
		counter(c.name, escapeHelp(c.help), c.n.Load())
	}
	renderAppGauges(&b, gauges)
	for _, h := range histograms {
		h.write(&b)
	}
	// the fetches of pictures of other sites, once /_image made one
	renderRemoteImageMetrics(&b)
	// the cron jobs' series, when the app has any
	exposition.Write(&b)
	return b.String()
}

// mayReadMetrics decides who /metrics answers. It lists every route of the
// app and what each one is doing, which is the operator's to read and not
// the internet's:
//
//   - with BORGO_METRICS_TOKEN set, whoever sends it as a bearer token, and
//     nobody else;
//   - without it, a scraper that reaches the port itself, and not a request
//     a trusted proxy forwarded - that one came from outside. With
//     BORGO_TRUSTED_PROXIES set, that is every request from one of them;
//     unset, every request from a private peer that carries a header a
//     proxy adds. A proxy that adds none cannot be told from a scraper:
//     behind one, set the token.
func mayReadMetrics(r *http.Request, trusted []*net.IPNet) bool {
	// forwarded by a mirror: from outside, whatever address it states
	if fromMirror(r) != nil {
		return false
	}
	if token := os.Getenv("BORGO_METRICS_TOKEN"); token != "" {
		sent, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		return ok && subtle.ConstantTimeCompare([]byte(sent), []byte(token)) == 1
	}
	// the operator named the proxies: what comes from one of them came
	// through it, whatever it carries
	if !trustUnset() {
		return !peerTrusted(r.RemoteAddr, trusted)
	}
	// unset, loopback alone is believed for its headers (1.5.0), but a
	// private peer may still be a proxy nobody named - a Caddy in the next
	// container - forwarding the internet's requests: judged as before
	// 1.5.0, by what a proxy adds, on loopback and the private ranges alike
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		if ip := net.ParseIP(host); ip == nil || !privatePeer(ip) {
			return true
		}
	} else {
		return true
	}
	// by default every private peer may be a proxy, and a scraper is a
	// private peer too. What tells them apart is what a proxy adds - any
	// line of it, an empty one included: read with Get, an empty first
	// line hid the proxy's own second one (found by the verifier of 1.1)
	for _, name := range forwardingHeaders {
		if len(r.Header.Values(name)) > 0 {
			return false
		}
	}
	return true
}

var forwardingHeaders = []string{
	"X-Forwarded-For", "Forwarded", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Forwarded-Port",
	"X-Real-Ip", "Via", "Cf-Connecting-Ip", "True-Client-Ip", "X-Client-Ip", "Fly-Client-Ip", "X-Envoy-External-Address",
}
