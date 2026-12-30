package borgo

import (
	"encoding/json"
	"fmt"
	"log"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The bridge a build was made with: twelve hex digits over the routes, the
// shapes that cross them and their rules (cmd/borgogen/rules.go). Two builds
// with one bridge can talk whatever else changed between them, and two with
// different ones may not. The render service states its own, a browser sends
// the one its bundle was built with.

// bridge is this binary's, written by the linker for borgo build
// (packages/borgo/src/go-build.ts). Empty in a binary made any other way -
// borgo dev, a plain go build - and then nothing is compared
var bridge string

const bridgeHeader = "X-Borgo-Bridge"

// isBridge: what came from outside is a bridge or it is nothing
func isBridge(s string) bool {
	if len(s) != 12 {
		return false
	}
	for i := range len(s) {
		if c := s[i]; (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// how long the two halves may be of different builds before pages stop: a
// deploy replaces one after the other, and in between is not a fault
var bridgeGrace = time.Minute

// how often the table is read again while the two are apart
var bridgeEvery = time.Second

// bridgeCheck is whether the front and the render service are of builds that
// can talk, by the last route table the render service gave
type bridgeCheck struct {
	own          string
	policies     *policySource
	grace, every time.Duration
	// asks which boot of the render service answers (renderClient.look), and
	// how often: what a new one says of its pages is known here that late,
	// with no visitor to bring the word
	look      func()
	lookEvery time.Duration
	since        atomic.Int64 // when the two were first seen apart; 0 while they are not
	log, again   sparseLog
}

func newBridgeCheck(policies *policySource) *bridgeCheck {
	b := bridgeCheckOf(policies)
	b.start()
	return b
}

func bridgeCheckOf(policies *policySource) *bridgeCheck {
	return &bridgeCheck{own: bridge, policies: policies, grace: bridgeGrace, every: bridgeEvery, lookEvery: 2 * bridgeEvery, log: sparseLog{every: time.Minute}, again: sparseLog{every: time.Minute}}
}

// start makes it the front's
func (b *bridgeCheck) start() {
	frontBridge.Store(b)
	if b.own != "" {
		go b.watch()
	}
}

// watch reads the table again while the two are apart, so that they are found
// together again with no request waiting for it, and before the grace is over
// when a deploy took less. It ends with the front, or at the next one
//
// And while pages are kept, it looks for another boot, whose table may say
// that one of them has a guard: it is read then, and not at the next visit
func (b *bridgeCheck) watch() {
	looked := time.Now()
	for frontBridge.Load() == b {
		if b.since.Load() != 0 {
			b.policies.reread()
		} else if b.look != nil && time.Since(looked) >= b.lookEvery && b.policies.keepsPages() {
			b.look()
			b.policies.routes()
			looked = time.Now()
		}
		time.Sleep(b.every)
	}
}

var frontBridge atomic.Pointer[bridgeCheck]

// heard is told every route table. One that states no bridge is an older
// borgo's, or a build without an api: nothing to compare
func (b *bridgeCheck) heard(table []byte) {
	var said struct {
		Bridge string `json:"bridge"`
	}
	if json.Unmarshal(table, &said) != nil || b.own == "" {
		return
	}
	if !isBridge(said.Bridge) || said.Bridge == b.own {
		if b.since.Swap(0) != 0 {
			// a pool of two builds comes and goes with every other answer
			b.again.say(fmt.Sprintf("borgo: the render service is again from a build of this api's bridge (%s)", b.own), func(line string) { log.Print(line) })
		}
		return
	}
	b.since.CompareAndSwap(0, time.Now().UnixNano())
	b.log.say(fmt.Sprintf("borgo: the render service is from another build than this api (bridge %s here, %s there) [BORGO_E3126]: once that has lasted %s, and until the two match, pages are answered 503 and so is /readyz. This process goes on serving the api and files, but a balancer that follows /readyz sends it nothing at all", b.own, said.Bridge, b.grace), func(line string) { log.Print(line) })
}

// apart: whether pages must stop
func (b *bridgeCheck) apart() bool {
	since := b.since.Load()
	return since != 0 && time.Since(time.Unix(0, since)) >= b.grace
}

// reread asks the render service for the table again. The one that is known
// answers until another was read, and goes on answering when none could be
func (p *policySource) reread() {
	p.mu.Lock()
	if p.inflight != nil {
		p.mu.Unlock()
		return
	}
	done := make(chan struct{})
	p.inflight = done
	p.mu.Unlock()
	p.read(done)
}

// ready is /readyz's question, which may come before any page has: the table
// is read for it
func (b *bridgeCheck) ready() bool {
	if b.own != "" {
		b.policies.routes()
	}
	return !b.apart()
}

func bridgeApart(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	h.Set("Retry-After", "2")
	w.WriteHeader(http.StatusServiceUnavailable)
	fmt.Fprint(w, "the pages and the api are from two builds; the api is up - retry in a moment\n")
}

// routeCounter counts by the pattern a route is registered under, so what a
// visitor sends never makes a label. Past maxMetricRoutes the rest is "other"
type routeCounter struct {
	mu sync.Mutex
	n  map[string]int64
}

func (c *routeCounter) add(route string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, known := c.n[route]; route == "" || !known && len(c.n) >= maxMetricRoutes {
		route = "other"
	}
	if c.n == nil {
		c.n = map[string]int64{}
	}
	c.n[route]++
}

func (c *routeCounter) write(b *strings.Builder, name, help string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.n) == 0 {
		return
	}
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s counter\n", name, help, name)
	for _, route := range slices.Sorted(maps.Keys(c.n)) {
		fmt.Fprintf(b, "%s{route=\"%s\"} %d\n", name, escapeLabel(route), c.n[route])
	}
}

var bridgeSkew routeCounter

// countBridgeSkew counts the calls of a page, or a render, of another build,
// by the route they reached. They are answered like any other: a call that
// still fits keeps working, and the counter says when the last of them is gone
func countBridgeSkew(own string, mux http.Handler) http.Handler {
	if own == "" {
		return mux
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		said := r.Header.Get(bridgeHeader)
		mux.ServeHTTP(w, r)
		if said != own && isBridge(said) {
			bridgeSkew.add(r.Pattern)
		}
	})
}
