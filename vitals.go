package borgo

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Web Vitals from real visitors. With BORGO_VITALS on, the render service
// writes a small nonced script into every document that measures what the
// visitor's browser saw - LCP, INP, CLS, FCP, TTFB - and, once the page is
// hidden, posts it here, to POST /_vitals. The front files each report under
// the route pattern of the address it was measured on, never the address
// itself, and under mobile or desktop, and /metrics writes them out as
// Prometheus histograms whose buckets hold the thresholds web.dev rates a
// page by, so the share of good page views is one bucket over the count.
//
// Nothing personal is kept or written: no address of the visitor, no user
// agent, no cookie - the script sends none, and nothing here reads one. The
// client's address is read for one thing, the rate limit, and the book of it
// holds a keyed hash of the address under a key made at boot, for a minute.

const (
	vitalsPath = "/_vitals"
	vitalsEnv  = "BORGO_VITALS"
	// the share of page views that report, from 0 to 1
	vitalsSampleEnv = "BORGO_VITALS_SAMPLE"
	// a report is a path and five numbers: a few hundred bytes
	vitalsMaxBody = 1024
	// reports one client may send in a window: a page view sends one, so a
	// visitor reading thirty pages a minute is not refused, and a script
	// posting in a loop fills no histogram
	vitalsPerClient = 30
	vitalsWindow    = time.Minute
	// a path longer than this is no page's
	vitalsMaxPath = 2048
	// the most a time may be, in milliseconds: past it the number is junk -
	// a laptop asleep with the tab open - not a page that took an hour
	vitalsMaxMillis = 120_000
	// the most CLS may be: a page that shifts its whole height on every frame
	// for five seconds scores in the tens
	vitalsMaxCLS = 100
)

// vitalsEnabled reads BORGO_VITALS with the ParseBool grammar, and
// BORGO_VITALS_SAMPLE, which only means something with it on. The vitals are
// written on /metrics, so they need BORGO_METRICS: on without it would be a
// script in every page measuring for nobody.
func vitalsEnabled() (bool, error) {
	v := os.Getenv(vitalsEnv)
	if _, err := vitalsSample(); err != nil {
		return false, err
	}
	if v == "" {
		return false, nil
	}
	on, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf(`borgo: %s: invalid value %q (want "1"/"true" or "0"/"false"; unset means off)`, vitalsEnv, v)
	}
	if on {
		metrics, err := metricsEnabled()
		if err != nil {
			return false, err
		}
		if !metrics {
			return false, fmt.Errorf("borgo: %s=1 needs BORGO_METRICS=1: the vitals are written on /metrics, and with it off the script in every page would measure for nobody", vitalsEnv)
		}
	}
	return on, nil
}

// vitalsSample is BORGO_VITALS_SAMPLE: a number above 0 and at most 1, the
// share of page views whose browser measures and reports. Unset is 1. The
// render service reads the same variable and writes it into the script; it
// is read here only to refuse a value the script could not use.
func vitalsSample() (float64, error) {
	v := os.Getenv(vitalsSampleEnv)
	if v == "" {
		return 1, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(f) || f <= 0 || f > 1 {
		return 1, fmt.Errorf(`borgo: %s: invalid value %q (want a number above 0 and at most 1, the share of page views that report: 0.1 for one in ten; unset is 1)`, vitalsSampleEnv, v)
	}
	return f, nil
}

// one metric of a report: its name in the report, the histogram it goes to,
// how a reported number becomes the histogram's unit, and the bucket bounds.
// The bounds hold the two thresholds web.dev rates each metric by - good up
// to the first, poor past the second - so `le` at the first, over the count,
// is the share of good page views, exactly
type vitalMetric struct {
	field  string
	name   string
	help   string
	scale  float64
	limit  float64
	bounds []float64
}

var vitalMetrics = []vitalMetric{
	{"LCP", "borgo_web_vitals_lcp_seconds", "largest contentful paint of real page views, by route pattern and device: good up to 2.5s, poor past 4s", 1e-3, vitalsMaxMillis,
		[]float64{0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15}},
	{"INP", "borgo_web_vitals_inp_seconds", "interaction to next paint of real page views that had an interaction, by route pattern and device: good up to 0.2s, poor past 0.5s", 1e-3, vitalsMaxMillis,
		[]float64{0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1, 2, 5}},
	{"CLS", "borgo_web_vitals_cls", "cumulative layout shift of real page views, by route pattern and device: good up to 0.1, poor past 0.25", 1, vitalsMaxCLS,
		[]float64{0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.4, 0.6, 1}},
	{"FCP", "borgo_web_vitals_fcp_seconds", "first contentful paint of real page views, by route pattern and device: good up to 1.8s, poor past 3s", 1e-3, vitalsMaxMillis,
		[]float64{0.25, 0.5, 1, 1.5, 1.8, 2.5, 3, 4, 6, 10}},
	{"TTFB", "borgo_web_vitals_ttfb_seconds", "time to first byte of real page views, by route pattern and device: good up to 0.8s, poor past 1.8s", 1e-3, vitalsMaxMillis,
		[]float64{0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1.2, 1.8, 3, 5}},
}

// the reasons a report is refused, as the counter's label says them
var vitalsRefusals = []string{"method", "cross_site", "too_large", "rate_limited", "malformed"}

// the two devices a report is filed under: what the visitor's screen is,
// read by the script from the pointer, not from the user agent
var vitalsDevices = map[string]bool{"mobile": true, "desktop": true}

type vitalSeries struct {
	count   int64
	sum     float64
	buckets []int64
}

// vitalsBook is what the reports added up to: per metric, per route pattern
// and device, one histogram
type vitalsBook struct {
	mu sync.Mutex
	// metric index -> route + "\x00" + device -> series
	series []map[string]*vitalSeries
	// the route patterns in first-seen order, bounded like the request series
	routes   map[string]bool
	reports  atomic.Int64
	refusals map[string]*atomic.Int64
}

func newVitalsBook() *vitalsBook {
	b := &vitalsBook{routes: map[string]bool{}, refusals: map[string]*atomic.Int64{}}
	for range vitalMetrics {
		b.series = append(b.series, map[string]*vitalSeries{})
	}
	for _, reason := range vitalsRefusals {
		b.refusals[reason] = &atomic.Int64{}
	}
	return b
}

func (b *vitalsBook) refuse(reason string) {
	b.refusals[reason].Add(1)
}

// record files one report's metrics; route is already a pattern, site the
// id of sites.ts the report came in under, "" in an app without one
func (b *vitalsBook) record(route, site, device string, values map[int]float64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.routes[route] {
		if len(b.routes) >= maxMetricRoutes {
			route = "other"
		}
		b.routes[route] = true
	}
	key := route + "\x00" + site + "\x00" + device
	for i, v := range values {
		m := vitalMetrics[i]
		s := b.series[i][key]
		if s == nil {
			s = &vitalSeries{buckets: make([]int64, len(m.bounds))}
			b.series[i][key] = s
		}
		s.count++
		s.sum += v
		for j, bound := range m.bounds {
			if v <= bound {
				s.buckets[j]++
			}
		}
	}
	b.reports.Add(1)
}

// render is the vitals' part of /metrics: a histogram per metric, then the
// reports taken and refused. Every metric's HELP and TYPE are written even
// before a report arrives, so a dashboard reads zero rather than nothing
func (b *vitalsBook) render() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out strings.Builder
	for i, m := range vitalMetrics {
		fmt.Fprintf(&out, "# HELP %s %s\n# TYPE %s histogram\n", m.name, m.help, m.name)
		keys := make([]string, 0, len(b.series[i]))
		for k := range b.series[i] {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			s := b.series[i][k]
			parts := strings.SplitN(k, "\x00", 3)
			route, site, device := parts[0], parts[1], parts[2]
			labels := fmt.Sprintf(`route="%s",device="%s"`, escapeLabel(route), device)
			// a site label only where sites.ts names sites: an app without it
			// keeps the series it had, and the ids are the table's, so the
			// label is as bounded as the table
			if site != "" {
				labels = fmt.Sprintf(`route="%s",site="%s",device="%s"`, escapeLabel(route), escapeLabel(site), device)
			}
			for j, bound := range m.bounds {
				fmt.Fprintf(&out, "%s_bucket{%s,le=\"%s\"} %d\n", m.name, labels, strconv.FormatFloat(bound, 'f', -1, 64), s.buckets[j])
			}
			fmt.Fprintf(&out, "%s_bucket{%s,le=\"+Inf\"} %d\n", m.name, labels, s.count)
			fmt.Fprintf(&out, "%s_sum{%s} %s\n", m.name, labels, strconv.FormatFloat(s.sum, 'f', -1, 64))
			fmt.Fprintf(&out, "%s_count{%s} %d\n", m.name, labels, s.count)
		}
	}
	out.WriteString("# HELP borgo_web_vitals_reports_total reports of web vitals taken from visitors' browsers\n# TYPE borgo_web_vitals_reports_total counter\n")
	fmt.Fprintf(&out, "borgo_web_vitals_reports_total %d\n", b.reports.Load())
	out.WriteString("# HELP borgo_web_vitals_refused_total reports of web vitals refused, by reason\n# TYPE borgo_web_vitals_refused_total counter\n")
	for _, reason := range vitalsRefusals {
		fmt.Fprintf(&out, "borgo_web_vitals_refused_total{reason=\"%s\"} %d\n", reason, b.refusals[reason].Load())
	}
	return out.String()
}

// readVitalsReport decodes and checks one report. Every number is finite, at
// least 0 and at most its metric's limit, or the whole report is refused: a
// report with one impossible number is not a measurement of anything
func readVitalsReport(body []byte) (path, device string, values map[int]float64, err error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return "", "", nil, errors.New("not a JSON object")
	}
	if err := json.Unmarshal(raw["p"], &path); err != nil || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || len(path) > vitalsMaxPath {
		return "", "", nil, errors.New("p is not a path")
	}
	if strings.ContainsAny(path, "?#\x00") {
		return "", "", nil, errors.New("p carries more than a path")
	}
	if d, ok := raw["d"]; ok {
		if err := json.Unmarshal(d, &device); err != nil || !vitalsDevices[device] {
			return "", "", nil, errors.New("d is not mobile or desktop")
		}
	} else {
		device = "desktop"
	}
	values = map[int]float64{}
	for i, m := range vitalMetrics {
		given, ok := raw[m.field]
		if !ok || string(given) == "null" {
			continue
		}
		var v float64
		if err := json.Unmarshal(given, &v); err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > m.limit {
			return "", "", nil, fmt.Errorf("%s is not a measurement", m.field)
		}
		values[i] = v * m.scale
	}
	return path, device, values, nil
}

// vitalsHandler answers POST /_vitals. route names the path a report was
// measured at by the pattern of the page that answers it, "other" for an
// address no page does, and "" while the table of pages is not read: such a
// report is filed under "other" too rather than under the path itself.
// route names a report: the pattern of its path, and the site the request
// was decided to be for from its Host, as every request is (sites.go)
func vitalsHandler(book *vitalsBook, trusted []*net.IPNet, route func(r *http.Request, path string) (pattern, site string)) http.Handler {
	limit := newVitalsLimit(trusted)
	return vitalsHandlerLimited(book, limit, route)
}

// vitalsLimit is the rate limit of the reports: a count per client in a
// window, by a keyed hash of the client's address under a key made at boot
// and never written anywhere, so the book holds no address
type vitalsLimit struct {
	book    *attemptLimiter
	salt    []byte
	trusted []*net.IPNet
}

func newVitalsLimit(trusted []*net.IPNet) *vitalsLimit {
	salt := make([]byte, 32)
	if _, err := rand.Read(salt); err != nil {
		panic("borgo: no randomness for the vitals' rate limit: " + err.Error())
	}
	return &vitalsLimit{
		book:    &attemptLimiter{most: vitalsPerClient, per: vitalsWindow, now: time.Now, book: map[string]*attemptWindow{}},
		salt:    salt,
		trusted: trusted,
	}
}

// key is what a client is counted under: an IPv6 address by its /64, as
// borgo.Limit counts it, then hashed
func (l *vitalsLimit) key(r *http.Request) string {
	mac := hmac.New(sha256.New, l.salt)
	io.WriteString(mac, clientKey(clientAddress(r, l.trusted)))
	return hex.EncodeToString(mac.Sum(nil)[:16])
}

func vitalsHandlerLimited(book *vitalsBook, limit *vitalsLimit, route func(r *http.Request, path string) (pattern, site string)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			book.refuse("method")
			h.Set("Allow", http.MethodPost)
			http.Error(w, "post a report of web vitals here", http.StatusMethodNotAllowed)
			return
		}
		// a browser says where a request comes from: a page of another site
		// posting here is filling these histograms with its own numbers
		// one that says nothing of the kind names the page's origin on a
		// post, which is this request's own or the report is refused, as
		// /_theme and the csrf check read it
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" || site == "" && foreignOrigin(r) {
			book.refuse("cross_site")
			http.Error(w, "web vitals are reported by this site's own pages", http.StatusForbidden)
			return
		}
		if r.ContentLength > vitalsMaxBody {
			book.refuse("too_large")
			http.Error(w, "a report of web vitals is at most 1024 bytes", http.StatusRequestEntityTooLarge)
			return
		}
		if wait := limit.book.take(limit.key(r)); wait > 0 {
			book.refuse("rate_limited")
			h.Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
			http.Error(w, "too many reports, retry in a moment", http.StatusTooManyRequests)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, vitalsMaxBody+1))
		if err != nil {
			book.refuse("malformed")
			http.Error(w, "the report could not be read", http.StatusBadRequest)
			return
		}
		if len(body) > vitalsMaxBody {
			book.refuse("too_large")
			http.Error(w, "a report of web vitals is at most 1024 bytes", http.StatusRequestEntityTooLarge)
			return
		}
		at, device, values, err := readVitalsReport(body)
		if err != nil {
			book.refuse("malformed")
			http.Error(w, "the report is not one: "+err.Error(), http.StatusBadRequest)
			return
		}
		if len(values) > 0 {
			name, site := route(r, path.Clean(at))
			if name == "" {
				name = "other"
			}
			book.record(name, site, device, values)
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
