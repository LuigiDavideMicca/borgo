package borgo

import (
	"cmp"
	"context"
	"fmt"
	"log"
	"maps"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Prometheus text exposition on the go front, enabled with BORGO_METRICS=1:
// the same three series the bun front server exposed, under the same names
// and help strings so a dashboard built on 0.2x keeps reading, with one
// difference the topology makes possible - an api request is labelled with
// its own route pattern, where the old front folded every api call into
// "/api/*" because it never saw the mux. Patterns keep the cardinality
// bounded by the route table; past maxRoutes the rest fold into "other".
//
// The per-request line the old front printed in dev (METHOD path status ms)
// is printed here too, in dev only, from the same wrapper.

var histogramBuckets = [...]float64{0.005, 0.025, 0.1, 0.5, 1, 5}

const maxMetricRoutes = 100

type series struct {
	count   int64
	sum     float64
	buckets [len(histogramBuckets)]int64
}

// answered is what the requests are counted by
type answered struct {
	route  string
	status int
	// "1.1" or "2" when the front serves TLS, "" otherwise: see metrics.proto
	proto string
}

type metrics struct {
	mu        sync.Mutex
	start     time.Time
	requests  map[answered]int64
	durations map[string]*series
	order     []string // routes in first-seen order, for a stable exposition
	// BORGO_VITALS: the visitors' web vitals, written after the gauges; nil when off
	vitals *vitalsBook
	// the front answers https itself, so a request is HTTP/1.1 or HTTP/2:
	// borgo_http_requests_total says which. Behind a proxy every request is
	// HTTP/1.1 and the series stay the ones 1.x wrote, label for label
	proto bool
}

func newMetrics(start time.Time) *metrics {
	return &metrics{start: start, requests: map[answered]int64{}, durations: map[string]*series{}}
}

// metricsEnabled reads BORGO_METRICS with the ParseBool grammar; the pre-0.21
// name METRICS is deliberately not aliased, as on the bun side.
func metricsEnabled() (bool, error) {
	v := os.Getenv("BORGO_METRICS")
	if v == "" {
		return false, nil
	}
	on, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf(`borgo: BORGO_METRICS: invalid value %q (want "1"/"true" or "0"/"false"; unset means off)`, v)
	}
	return on, nil
}

func (m *metrics) observe(route string, status int, seconds float64) {
	m.observeProto(route, status, seconds, "")
}

// observeProto is observe with the protocol the request came over
func (m *metrics) observeProto(route string, status int, seconds float64, proto string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, known := m.durations[route]; !known && len(m.durations) >= maxMetricRoutes {
		route = "other"
	}
	if !m.proto {
		proto = ""
	}
	m.requests[answered{route, status, proto}]++
	s := m.durations[route]
	if s == nil {
		s = &series{}
		m.durations[route] = s
		m.order = append(m.order, route)
	}
	s.count++
	s.sum += seconds
	for i, b := range histogramBuckets {
		if seconds <= b {
			s.buckets[i]++
		}
	}
}

var labelEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)

func escapeLabel(s string) string { return labelEscaper.Replace(s) }

func (m *metrics) render(now time.Time) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var b strings.Builder
	b.WriteString("# HELP borgo_http_requests_total requests handled by the front server\n")
	b.WriteString("# TYPE borgo_http_requests_total counter\n")
	keys := slices.SortedFunc(maps.Keys(m.requests), func(a, b answered) int {
		return cmp.Or(strings.Compare(a.route, b.route), cmp.Compare(a.status, b.status), strings.Compare(a.proto, b.proto))
	})
	for _, k := range keys {
		if k.proto != "" {
			fmt.Fprintf(&b, "borgo_http_requests_total{route=\"%s\",status=\"%d\",proto=\"%s\"} %d\n", escapeLabel(k.route), k.status, k.proto, m.requests[k])
			continue
		}
		fmt.Fprintf(&b, "borgo_http_requests_total{route=\"%s\",status=\"%d\"} %d\n", escapeLabel(k.route), k.status, m.requests[k])
	}
	b.WriteString("# HELP borgo_http_request_duration_seconds request duration by route pattern\n")
	b.WriteString("# TYPE borgo_http_request_duration_seconds histogram\n")
	for _, route := range m.order {
		s := m.durations[route]
		label := escapeLabel(route)
		for i, bound := range histogramBuckets {
			fmt.Fprintf(&b, "borgo_http_request_duration_seconds_bucket{route=\"%s\",le=\"%s\"} %d\n", label, strconv.FormatFloat(bound, 'f', -1, 64), s.buckets[i])
		}
		fmt.Fprintf(&b, "borgo_http_request_duration_seconds_bucket{route=\"%s\",le=\"+Inf\"} %d\n", label, s.count)
		fmt.Fprintf(&b, "borgo_http_request_duration_seconds_sum{route=\"%s\"} %s\n", label, strconv.FormatFloat(s.sum, 'f', -1, 64))
		fmt.Fprintf(&b, "borgo_http_request_duration_seconds_count{route=\"%s\"} %d\n", label, s.count)
	}
	b.WriteString("# HELP borgo_process_uptime_seconds seconds since the front server started\n")
	b.WriteString("# TYPE borgo_process_uptime_seconds gauge\n")
	fmt.Fprintf(&b, "borgo_process_uptime_seconds %s\n", strconv.FormatFloat(now.Sub(m.start).Seconds(), 'f', -1, 64))
	return b.String()
}

// routeLabel is what the front decided a request was, for the counters: an
// api pattern, a page pattern, or nothing - assets, the health and metrics
// endpoints stay out of the counters, as they did on the bun side
type routeLabel struct {
	pattern string
	// answered with a file of public/, whose name is no secret
	file bool
	// answered from redirects.ts: the to it was sent to, as the table writes it
	redirect string
	// what the request was, for the access log; empty is kindOther
	kind string
	// what a mirror did with it: hit, stale, miss, bypass, error; "" elsewhere
	mirror string
	// the site of sites.ts it was for, or the tenant's id: no app has both.
	// "" without one
	site string
	// a handler took the connection: hijack.go
	hijacked bool
	// site is a tenant's id
	ofTenant bool
}

type routeLabelKey struct{}

func labelOf(r *http.Request) *routeLabel {
	l, _ := r.Context().Value(routeLabelKey{}).(*routeLabel)
	return l
}

// markFile says the response was a file of public/
func markFile(r *http.Request) {
	if l := labelOf(r); l != nil {
		l.file = true
		l.kind = kindAsset
	}
}

// setKind records what the request was; the last one set is the one logged
func setKind(r *http.Request, kind string) {
	if l := labelOf(r); l != nil {
		l.kind = kind
	}
}

// setRouteLabel records the pattern the front matched; a request that
// matched nothing keeps an empty label and is not counted
func setRouteLabel(r *http.Request, pattern string) {
	if l := labelOf(r); l != nil {
		l.pattern = pattern
	}
}

// statusWriter learns the status a response went out with, committing on
// the first of WriteHeader, Write or Flush like the security wrapper
type statusWriter struct {
	http.ResponseWriter
	// in one word with the three flags: every request makes one of these
	status int32
	timed  bool
	// the connection was taken (hijack.go); hijacked when by a handler,
	// which is recorded as a 101
	taken, hijacked bool
	// what the body weighed, for the access log
	bytes int64
	// BORGO_SERVER_TIMING: written on the first final status, nil when off
	timing *requestTiming
	// whose the answer is, in an app with tenants
	tenant *tenant.T
}

func (s *statusWriter) commit(code int) {
	// not an interim answer, which the real one follows - 103 and then 200 -
	// but for 101, after which there is none
	if s.status == 0 && (code >= 200 || code == http.StatusSwitchingProtocols) {
		s.status = int32(code)
	}
	// on the headers the response goes out with: after every layer inside
	// has written its own, before the first byte. Not on an interim answer
	if !s.timed && code >= 200 {
		s.timed = true
		h := s.ResponseWriter.Header()
		// an answer a cache in front may store is replayed to every later
		// visitor: how long this one exchange took is not written on it, as
		// a mirror does not keep it. X-Request-Id stays - on every response
		// since 1.1, and what the access log is joined by: a cache that
		// stores the answer replays the id of the request that filled it
		if sharedCacheMayStore(h) {
			h.Del("Server-Timing")
		} else if s.timing != nil {
			h.Add("Server-Timing", s.timing.header(h))
		}
	}
}

// sharedCacheMayStore reads the Cache-Control an answer leaves with: public
// or s-maxage, and neither private nor no-store
func sharedCacheMayStore(h http.Header) bool {
	may := false
	for _, value := range h.Values("Cache-Control") {
		for _, part := range strings.Split(value, ",") {
			name, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(part)), "=")
			switch name {
			case "private", "no-store":
				return false
			case "public", "s-maxage":
				may = true
			}
		}
	}
	return may
}

func (s *statusWriter) WriteHeader(code int) {
	s.commit(code)
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusWriter) Write(b []byte) (int, error) {
	s.commit(http.StatusOK)
	n, err := s.ResponseWriter.Write(b)
	s.bytes += int64(n)
	return n, err
}

func (s *statusWriter) Flush() { s.FlushError() }

// FlushError is what http.ResponseController asks for: whether it went out
func (s *statusWriter) FlushError() error {
	if s.taken {
		return http.ErrHijacked
	}
	s.commit(http.StatusOK)
	return http.NewResponseController(s.ResponseWriter).Flush()
}

func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// observeRequests wraps the public handler: an id for the request, a label
// the front sets, a status the writer learns, a duration, and in dev the
// request line. With the access log on, a record when the request ends
//
// It is the outermost layer of the public port, so the collector of spilled
// upload files is its to hold as well (bind_multipart.go): the three values
// go into the context together and the request is copied once for them,
// where each used to copy it for itself - a copy of an http.Request is the
// larger part of what each cost.
func observeRequests(m *metrics, dev bool, watch observation, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		ctx, forms := collectForms(r.Context())
		defer forms.removeAll()
		label := &routeLabel{}
		ctx = context.WithValue(ctx, requestIDKey{}, nameRequest(w, r, watch.trusted))
		trace := startTrace(r, watch.trusted, traceSampler())
		var timing *requestTiming
		if watch.timing {
			timing = &requestTiming{started: started}
		}
		ctx = withTrace(ctx, trace, timing)
		r = withCountry(r.WithContext(context.WithValue(ctx, routeLabelKey{}, label)), watch.country)
		sw := &statusWriter{ResponseWriter: w, timing: timing}
		inFlight.Add(1)
		defer inFlight.Add(-1)
		// deferred: a response cut short - a client gone half way through one
		// the front was passing on - ends in a panic of http.ErrAbortHandler,
		// and is a request that was served all the same
		defer func() {
			finishRequest(m, dev, watch, r, sw, label, trace, started)
		}()
		next.ServeHTTP(sw, r)
	})
}

// finishRequest writes down a request that ended: the dev line, the counters,
// the access log and the span
func finishRequest(m *metrics, dev bool, watch observation, r *http.Request, sw *statusWriter, label *routeLabel, trace *traceContext, started time.Time) {
	status := int(sw.status)
	if status == 0 {
		// a handler that returned without writing: net/http sends 200
		status = http.StatusOK
	}
	label.hijacked = sw.hijacked
	elapsed := time.Since(started)
	if dev && !strings.HasPrefix(r.URL.Path, "/assets/") && r.URL.Path != "/favicon.ico" {
		log.Printf("%-4s %-24s %d %s", r.Method, r.URL.Path, status, elapsed.Round(100*time.Microsecond))
	}
	if m != nil && label.pattern != "" {
		m.observeProto(label.pattern, status, elapsed.Seconds(), protoLabel(r))
	}
	if watch.accessLog {
		accessRecord(r, label, watch.names, status, sw.bytes, elapsed, watch.country.enabled())
	}
	if trace.sampled && activeExporter() != nil {
		recordSpan(trace, serverSpan(r, trace, label.pattern, label.loggedKind(), loggedPath(r.URL.Path, label, watch.names), status, started, started.Add(elapsed), sw.Header().Get(cacheStateHeader)))
	}
}

// serverSpan is the span of a request this process answered: named by its
// route, never by its address, and with the path as the access log writes
// it - a token in an address is not for a collector either
func serverSpan(r *http.Request, t *traceContext, route, kind, path string, status int, start, end time.Time, cache string) spanRecord {
	// an api route's pattern names its method already
	name := r.Method
	if strings.Contains(route, " ") {
		name = route
	} else if route != "" {
		name += " " + route
	}
	attrs := []spanAttr{
		strAttr("http.request.method", r.Method),
		strAttr("url.path", path),
		intAttr("http.response.status_code", int64(status)),
		strAttr("borgo.kind", kind),
		strAttr("borgo.request_id", RequestID(r)),
	}
	if route != "" {
		attrs = append(attrs, strAttr("http.route", route))
	}
	if cache != "" {
		attrs = append(attrs, strAttr("borgo.cache", cache))
	}
	return spanRecord{trace: t.trace, span: t.span, parent: t.parent, name: name, kind: spanServer, start: start, end: end, attrs: attrs, failed: status >= 500}
}

// observation is what observeRequests is told besides the counters: whose
// X-Request-Id is believed, and whether each request is written down
type observation struct {
	trusted   []*net.IPNet
	accessLog bool
	// the routes the access log names a path by
	names *pathNames
	// how the visitor's country is decided; nil decides none
	country *countryConfig
	// BORGO_SERVER_TIMING, as serverTimingEnabled read it
	timing bool
}

// metricsHandler answers /metrics, out of the counters itself, to whoever
// mayReadMetrics lets read it; to anybody else there is no such page
func metricsHandler(m *metrics, trusted []*net.IPNet) http.Handler {
	return metricsHandlerLimited(m, trusted, newMetricsGuesses())
}

// metricsGuessesPerWindow is how many wrong tokens one address may send
// /metrics in a minute before it is no longer listened to. The comparison
// is constant-time; this is what makes guessing slow as well.
const metricsGuessesPerWindow = 10

func newMetricsGuesses() *attemptLimiter {
	return &attemptLimiter{most: metricsGuessesPerWindow, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
}

func metricsHandlerLimited(m *metrics, trusted []*net.IPNet, guesses *attemptLimiter) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// with a token: an address that sent wrong ones is refused for the
		// rest of its window, whatever it sends now. Counted by the address
		// the trusted proxies give, never one a client names for itself
		guarded := os.Getenv("BORGO_METRICS_TOKEN") != ""
		key := ""
		if guarded {
			key = clientKey(clientAddress(r, trusted))
			if wait := guesses.wait(key); wait > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
				http.Error(w, "too many wrong tokens from this address", http.StatusTooManyRequests)
				return
			}
		}
		if !mayReadMetrics(r, trusted) {
			// a token that is not the token is a guess; no token is a question
			if guarded && r.Header.Get("Authorization") != "" {
				guesses.failed(key)
			}
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		fmt.Fprint(w, m.render(time.Now()))
		fmt.Fprint(w, renderGauges())
		fmt.Fprint(w, renderPackageReady())
		if m.vitals != nil {
			fmt.Fprint(w, m.vitals.render())
		}
	})
}
