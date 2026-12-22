package borgo

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Gauges and histograms of the app's own, beside its counters
// (metrics_more.go) and written out with them.

// a label's name; two underscores at its start are Prometheus's own
var labelName = regexp.MustCompile(`^_?[a-z][a-z0-9_]*$`)

// maxGaugeValues is how many series one NewGauges writes, "other" included
const maxGaugeValues = 100

// gaugeWait is how long /metrics waits for the app's gauges, all of them
// together; a variable for the tests
var gaugeWait = 2 * time.Second

type appGauge struct {
	name, help, label string
	read              func(context.Context) (map[string]int64, error)

	mu     sync.Mutex
	going  *gaugeReading
	warned time.Time
}

// gaugeReading is one call of a gauge's function; values may be read once
// done is closed, and are nil when there is no number to write
type gaugeReading struct {
	done   chan struct{}
	values map[string]int64
}

// NewGauge has a number that goes up and down written out with borgo's on
// /metrics, read each time /metrics is: read is called by more than one
// goroutine, and answers from memory. One that asks a database is for
// NewGauges, whose function has a context and may fail.
//
//	borgo.NewGauge("imports_running", "imports going on in this process", running.Load)
//
// The name is as NewCounter takes it, and one made twice panics.
func NewGauge(name, help string, read func() int64) {
	if read == nil {
		panic("borgo.NewGauge: " + name + " has no function to read it")
	}
	newAppGauge("NewGauge", name, help, "", func(context.Context) (map[string]int64, error) {
		return map[string]int64{"": read()}, nil
	})
}

// NewGauges is NewGauge for a number there is one of per value of a label:
// the jobs waiting per kind, the sockets per room. read answers with the
// number of each value; an error leaves the gauge out of /metrics that time,
// and is logged. It is for a small set of values: past 100, the largest are
// named and the rest are summed under "other".
//
// All of the app's gauges have two seconds between them. One that takes
// longer has its context cancelled and is left out, and is not called again
// until it returns.
func NewGauges(name, help, label string, read func(ctx context.Context) (map[string]int64, error)) {
	if !labelName.MatchString(label) {
		panic("borgo.NewGauges: " + label + " is not a name for a label (lower case, digits and underscores)")
	}
	if read == nil {
		panic("borgo.NewGauges: " + name + " has no function to read it")
	}
	newAppGauge("NewGauges", name, help, label, read)
}

func newAppGauge(by, name, help, label string, read func(context.Context) (map[string]int64, error)) {
	registerMetric(by, "gauge", &appGauge{name: name, help: help, label: label, read: read}, name)
}

// start calls the function, unless a call of it is still going - another
// scrape's, or one that ran past its time: that one is waited for instead
func (g *appGauge) start(ctx context.Context) *gaugeReading {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.going != nil {
		return g.going
	}
	now := &gaugeReading{done: make(chan struct{})}
	g.going = now
	go func() {
		err := errors.New("its function did not return")
		var values map[string]int64
		defer func() {
			if p := recover(); p != nil {
				err = fmt.Errorf("its function panicked: %v", p)
			}
			if err == nil {
				now.values = boundValues(values)
			}
			g.mu.Lock()
			g.going = nil
			g.mu.Unlock()
			close(now.done)
			if err != nil {
				g.warn(err)
			}
		}()
		values, err = g.read(ctx)
	}()
	return now
}

// warn says once a minute why a gauge is not on the page
func (g *appGauge) warn(err error) {
	g.mu.Lock()
	quiet := time.Since(g.warned) < time.Minute
	if !quiet {
		g.warned = time.Now()
	}
	g.mu.Unlock()
	if !quiet {
		log.Printf("borgo: /metrics is written without %s: %v", g.name, err)
	}
}

// boundValues is values with what the page could not hold put right: two
// that would be written the same are one, and past maxGaugeValues the
// smallest are "other"
func boundValues(values map[string]int64) map[string]int64 {
	out := make(map[string]int64, len(values))
	for value, n := range values {
		out[strings.ToValidUTF8(value, "\uFFFD")] += n
	}
	if len(out) <= maxGaugeValues {
		return out
	}
	rest := out["other"]
	delete(out, "other")
	named := slices.SortedFunc(maps.Keys(out), func(a, b string) int {
		return cmp.Or(cmp.Compare(out[b], out[a]), cmp.Compare(a, b))
	})
	for _, value := range named[maxGaugeValues-1:] {
		rest += out[value]
		delete(out, value)
	}
	out["other"] = rest
	return out
}

// renderAppGauges reads every gauge at once and writes those that answered
func renderAppGauges(b *strings.Builder, gauges []*appGauge) {
	if len(gauges) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), gaugeWait)
	defer cancel()
	readings := make([]*gaugeReading, len(gauges))
	for i, g := range gauges {
		readings[i] = g.start(ctx)
	}
	for i, g := range gauges {
		select {
		case <-readings[i].done:
		case <-ctx.Done():
			// both may be so, and select takes either
			select {
			case <-readings[i].done:
			default:
				g.warn(fmt.Errorf("its function did not return in %s", gaugeWait))
				continue
			}
		}
		g.write(b, readings[i].values)
	}
}

func (g *appGauge) write(b *strings.Builder, values map[string]int64) {
	if len(values) == 0 {
		return
	}
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s gauge\n", g.name, escapeHelp(g.help), g.name)
	if g.label == "" {
		fmt.Fprintf(b, "%s %d\n", g.name, values[""])
		return
	}
	for _, value := range slices.Sorted(maps.Keys(values)) {
		fmt.Fprintf(b, "%s{%s=\"%s\"} %d\n", g.name, g.label, escapeLabel(value), values[value])
	}
}

// Histogram counts what it is given by size, so that Prometheus can say what
// most of it stays under: the p95 of a wait is
// histogram_quantile(0.95, rate(<name>_bucket[5m])).
type Histogram struct {
	name, help string
	bounds     []float64

	mu sync.Mutex
	// how many fell in each bucket and in none before it; the last is what
	// is past every bound
	counts []int64
	sum    float64
}

// the most buckets a histogram has: each is a series
const maxBuckets = 50

// NewHistogram makes a histogram of the app's own, written out with borgo's
// on /metrics. Called once per name, as NewCounter is:
//
//	var importTook = borgo.NewHistogram("import_duration_seconds", "how long an import took", 1, 5, 30, 120, 600)
//
// buckets are the upper bounds to count under, each larger than the one
// before, in the unit the name says; what is past the last is counted too. A
// name NewCounter would refuse, and bounds that are none, panic at start.
func NewHistogram(name, help string, buckets ...float64) *Histogram {
	if len(buckets) == 0 || len(buckets) > maxBuckets {
		panic(fmt.Sprintf("borgo.NewHistogram: %s has %d buckets (1 to %d)", name, len(buckets), maxBuckets))
	}
	for i, bound := range buckets {
		if math.IsNaN(bound) || math.IsInf(bound, 0) || (i > 0 && bound <= buckets[i-1]) {
			panic(fmt.Sprintf("borgo.NewHistogram: %s: the buckets are numbers, each larger than the one before, and %v is not", name, bound))
		}
	}
	h := &Histogram{name: name, help: help, bounds: slices.Clone(buckets), counts: make([]int64, len(buckets)+1)}
	registerMetric("NewHistogram", "histogram", h, name, name+"_bucket", name+"_sum", name+"_count")
	return h
}

// Observe counts one value: a time in seconds is time.Since(began).Seconds().
// One that is not a number, or is infinite, is ignored: the sum would never
// be a number again.
func (h *Histogram) Observe(v float64) {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return
	}
	i := 0
	for i < len(h.bounds) && v > h.bounds[i] {
		i++
	}
	h.mu.Lock()
	h.counts[i]++
	h.sum += v
	h.mu.Unlock()
}

func (h *Histogram) write(b *strings.Builder) {
	h.mu.Lock()
	counts, sum := slices.Clone(h.counts), h.sum
	h.mu.Unlock()
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s histogram\n", h.name, escapeHelp(h.help), h.name)
	var total int64
	for i, bound := range h.bounds {
		total += counts[i]
		fmt.Fprintf(b, "%s_bucket{le=\"%s\"} %d\n", h.name, strconv.FormatFloat(bound, 'f', -1, 64), total)
	}
	total += counts[len(h.bounds)]
	fmt.Fprintf(b, "%s_bucket{le=\"+Inf\"} %d\n%s_sum %s\n%s_count %d\n",
		h.name, total, h.name, strconv.FormatFloat(sum, 'f', -1, 64), h.name, total)
}
