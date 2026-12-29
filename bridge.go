package borgo

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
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

// bridgeCheck is whether the front and the render service are of builds that
// can talk, by the last route table the render service gave
type bridgeCheck struct {
	own      string
	policies *policySource
	since    atomic.Int64 // when the two were first seen apart; 0 while they are not
	asked    atomic.Int64 // when the table was last read again for it
	log      sparseLog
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
			log.Printf("borgo: the render service is again from a build of this api's bridge (%s)", b.own)
		}
		return
	}
	b.since.CompareAndSwap(0, time.Now().UnixNano())
	b.log.say(fmt.Sprintf("borgo: the render service is from another build than this api (bridge %s here, %s there) [BORGO_E3126]: pages are answered 503 once that has lasted %s, until the two match; the api and files are served", b.own, said.Bridge, bridgeGrace), func(line string) { log.Print(line) })
}

// apart: whether pages must stop. The way back is seen from here: with no
// page asked of the render service, nothing else would read its table again
func (b *bridgeCheck) apart() bool {
	since := b.since.Load()
	if since == 0 || time.Since(time.Unix(0, since)) < bridgeGrace {
		return false
	}
	now := time.Now().UnixNano()
	if asked := b.asked.Load(); now-asked > int64(time.Second) && b.asked.CompareAndSwap(asked, now) {
		b.policies.forget()
		b.policies.routes()
	}
	return b.since.Load() != 0
}

// forget has the next reader ask the render service for the table again
func (p *policySource) forget() {
	p.mu.Lock()
	p.loaded = false
	p.current.Store(nil)
	p.mu.Unlock()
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
