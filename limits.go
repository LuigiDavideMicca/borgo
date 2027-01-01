package borgo

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// What a stranger can make the process write, hold and do, bounded: the
// length of an address, what a log line may carry of a request, how often a
// thing that every request can cause is said. Each bound here was found by
// asking the live 1.4 sites for what no page of theirs has.

// defaultMaxURL is the longest request target - the path and the query, as
// sent - the public port reads, in bytes: BORGO_MAX_URL's default. No page
// of an app has an address near it; the render service refuses a request
// whose whole head is over 16 KiB, so an address past half of that was never
// going to be rendered - only logged, keyed and carried across the hop first.
const defaultMaxURL = 8 << 10

// processMaxURL is BORGO_MAX_URL as Serve read it: 0 while unread (the
// default applies), negative for no limit.
var processMaxURL atomic.Int64

// envMaxURL reads BORGO_MAX_URL in bytes: 0 is no limit, a fraction or a
// sign is refused rather than floored.
func envMaxURL() (int, error) {
	v := os.Getenv("BORGO_MAX_URL")
	if v == "" {
		return defaultMaxURL, nil
	}
	bad := fmt.Errorf(`borgo: BORGO_MAX_URL: invalid value %q (want a whole number of bytes; 0 means no limit; unset uses %d)`, v, defaultMaxURL)
	if strings.Trim(v, "0123456789") != "" {
		return 0, bad
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, bad
	}
	return n, nil
}

// setMaxURL records what Serve read, for the doors that are not handed it
func setMaxURL(limit int) {
	if limit == 0 {
		limit = -1
	}
	processMaxURL.Store(int64(limit))
}

// maxURL is the limit a door applies: its own when it was given one, the
// process's, or the default. 0 for none.
func maxURL(own int) int {
	if own == 0 {
		own = int(processMaxURL.Load())
	}
	switch {
	case own < 0:
		return 0
	case own == 0:
		return defaultMaxURL
	}
	return own
}

// refuseLongURL answers 414 for a request target past the limit and says
// whether it did. Before anything keys, logs or forwards the request: the
// refusal repeats nothing of it.
func refuseLongURL(w http.ResponseWriter, r *http.Request, limit int) bool {
	if limit <= 0 {
		return false
	}
	target := r.RequestURI
	if target == "" {
		target = r.URL.RequestURI()
	}
	if len(target) <= limit {
		return false
	}
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusRequestURITooLong)
	fmt.Fprintf(w, "the address is longer than %d bytes\n", limit)
	return true
}

// logText is a piece of a request as a log line may carry it: no control
// character - a %0A in a path was a line of the log a client wrote - and no
// longer than a name is. What is cut is said, with an ellipsis.
func logText(s string, max int) string {
	cut := len(s) > max
	if cut {
		s = s[:max]
	}
	clean := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == 0x2028 || r == 0x2029 || r == 0xFFFD {
			return '?'
		}
		return r
	}, s)
	if cut {
		return clean + "..."
	}
	return clean
}

// the most of a path a line carries
const logPathMax = 160

// sparseLog says a thing that every request can cause at most once in a
// while: the first at once, then one line for the interval with how many it
// stood for. A render service that is down was a line per page request.
type sparseLog struct {
	mu       sync.Mutex
	every    time.Duration
	last     time.Time
	silenced int
}

// say calls write with the line, and with how many like it were not written
// since the last one, or does nothing when one was said a moment ago
func (s *sparseLog) say(line string, write func(string)) {
	s.mu.Lock()
	now := time.Now()
	if !s.last.IsZero() && now.Sub(s.last) < s.every {
		s.silenced++
		s.mu.Unlock()
		return
	}
	silenced := s.silenced
	s.last, s.silenced = now, 0
	s.mu.Unlock()
	if silenced > 0 {
		line += " (and " + strconv.Itoa(silenced) + " more like it since the last line)"
	}
	write(line)
}

// defaultMaxRenders is how many requests the render service is asked at
// once: BORGO_MAX_RENDERS's default. The render service is one event loop -
// past a few dozen pages in flight it renders no more pages a second, only
// each one later and all of them in memory at once: 400 addresses a second
// that no page answers took both processes of a live site to their memory
// limit, and the front was killed with every visitor of a cached page on it.
const defaultMaxRenders = 64

// how long a request waits for a place before it is told to come back
const renderQueueWait = time.Second

var processMaxRenders atomic.Int64

// rendersRefused counts the page requests turned away at the limit, for /metrics
var rendersRefused atomic.Int64

// envMaxRenders reads BORGO_MAX_RENDERS: 0 is no limit
func envMaxRenders() (int, error) {
	v := os.Getenv("BORGO_MAX_RENDERS")
	if v == "" {
		return defaultMaxRenders, nil
	}
	bad := fmt.Errorf(`borgo: BORGO_MAX_RENDERS: invalid value %q (want a whole number of renders in flight; 0 means no limit; unset uses %d)`, v, defaultMaxRenders)
	if strings.Trim(v, "0123456789") != "" {
		return 0, bad
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, bad
	}
	return n, nil
}

func setMaxRenders(limit int) {
	if limit == 0 {
		limit = -1
	}
	processMaxRenders.Store(int64(limit))
}

// maxRenders is the limit a front applies: its own, the process's, or the default; 0 for none
func maxRenders(own int) int {
	if own == 0 {
		own = int(processMaxRenders.Load())
	}
	switch {
	case own < 0:
		return 0
	case own == 0:
		return defaultMaxRenders
	}
	return own
}

// renderGate bounds what the render service is asked at once: max in flight,
// as many again waiting at most a moment for a place, and everybody past
// that told at once to come back. What needs no render - a cached copy, a
// file, the api, the monitors - never comes here, and is served while every
// place is taken. A nil gate bounds nothing.
type renderGate struct {
	slots   chan struct{}
	waiting atomic.Int64
	wait    time.Duration
	// how many were turned away, for the metrics
	refused atomic.Int64
}

func newRenderGate(max int, wait time.Duration) *renderGate {
	if max <= 0 {
		return nil
	}
	return &renderGate{slots: make(chan struct{}, max), wait: wait}
}

// enter takes a place, waiting for one at most the gate's moment; false when
// there is none, or the request ended first
func (g *renderGate) enter(done <-chan struct{}) bool {
	if g == nil {
		return true
	}
	select {
	case g.slots <- struct{}{}:
		return true
	default:
	}
	// a queue as long as the room: longer, and it is the memory the gate is there to keep
	if g.waiting.Add(1) > int64(cap(g.slots)) {
		g.waiting.Add(-1)
		g.refused.Add(1)
		rendersRefused.Add(1)
		return false
	}
	defer g.waiting.Add(-1)
	timer := time.NewTimer(g.wait)
	defer timer.Stop()
	select {
	case g.slots <- struct{}{}:
		return true
	case <-timer.C:
		g.refused.Add(1)
		rendersRefused.Add(1)
		return false
	case <-done:
		return false
	}
}

func (g *renderGate) leave() {
	if g != nil {
		<-g.slots
	}
}

// receivedBody is the largest body of a page's post the front receives whole
// before it asks for a render: a form, not an upload
const receivedBody = 64 << 10

// sendingCap is how many places of the gate one client may hold with bodies
// it has not finished sending: a quarter, and always one. Nil without a gate.
//
// The client is ByClient's, as every limit by client counts it. Behind a
// proxy that BORGO_TRUSTED_PROXIES does not name every visitor is the proxy's
// one address, and this quarter is shared by all their uploads: naming the
// proxy is what gives each visitor their own.
func sendingCap(gate *renderGate) *clientCap {
	if gate == nil {
		return nil
	}
	return newClientCap(int64(max(1, cap(gate.slots)/4)))
}

// placesPerClient is how many of the places among the renders one client may
// hold at once: a quarter and eight more, the rule of inflightPerClient - 24 of
// the default 64 - and one place at least is left to others wherever there are
// two. A small machine is where the limit is lowered, and there one client that
// asked for a few slow pages held every place there was. The render service
// counts by the same rule (shareOf, visits.ts).
func placesPerClient(places int64) int64 {
	return max(1, min(places-1, inflightPerClient(places)))
}

// renderShare is one client's share of the gate. A place is held until the
// answer is written, so a client that does not read holds it for the write
// timeout; over HTTP/2 one connection did that to every place there is. A
// browser asks for one page at a time and a few ahead of a click; an office
// behind one address that has more than its share in flight waits for one of
// its own, as it would for a place of the gate. Nil where there is one
// place, or no gate.
func renderShare(gate *renderGate) *clientCap {
	if gate == nil {
		return nil
	}
	places := int64(cap(gate.slots))
	if places < 2 {
		return nil
	}
	return newClientCap(placesPerClient(places))
}

// clientShare is renderShare's number as the render service is told it: the
// whole gate where that is one place, and nothing where there is none
func clientShare(gate *renderGate) string {
	if gate == nil {
		return ""
	}
	places := int64(cap(gate.slots))
	return strconv.FormatInt(placesPerClient(places), 10)
}

// receiveBody has a request's body in hand, or its client counted, before the
// request takes a place among the renders. A place used to be held while the
// body arrived, and the bodies one address may have in flight were as many
// as the places: 64 posts that never finished, from one client, and every
// page that needed a render answered 503.
//
// A body up to receivedBody is read whole, under the deadlines and the count
// every body is under (progressDeadlines). A larger one streams to the render
// service as it arrives, and holds one of its client's sendingCap until its
// last byte. False when the request has been answered; the function gives the
// client's place back, if the body's end has not.
func (f *front) receiveBody(w http.ResponseWriter, r *http.Request) (func(), bool) {
	if f.sending == nil || !hasBody(r) {
		return func() {}, true
	}
	body := struct {
		io.Reader
		io.Closer
	}{r.Body, r.Body}
	if r.ContentLength <= receivedBody { // -1, a length nobody stated, too
		got, err := io.ReadAll(io.LimitReader(r.Body, receivedBody+1))
		if err != nil {
			bodyNotReceived(w, r, err)
			return nil, false
		}
		if len(got) <= receivedBody {
			body.Reader = bytes.NewReader(got)
			r.Body = body
			return func() {}, true
		}
		body.Reader = io.MultiReader(bytes.NewReader(got), r.Body)
	}
	release, ok := f.sending.takeWithin(r, f.gate.wait)
	if !ok {
		if r.Context().Err() != nil {
			w.WriteHeader(statusClientClosed)
			return nil, false
		}
		w.Header().Set("Retry-After", "1")
		w.Header().Set("Connection", "close")
		http.Error(w, "too many uploads are in flight from this address, retry in a moment", http.StatusTooManyRequests)
		return nil, false
	}
	body.Reader = &endingReader{Reader: body.Reader, ended: release}
	r.Body = body
	return release, true
}

// endingReader says when its reader has no more to give
type endingReader struct {
	io.Reader
	ended func()
}

func (e *endingReader) Read(p []byte) (int, error) {
	n, err := e.Reader.Read(p)
	if err != nil {
		e.ended()
	}
	return n, err
}

// bodyNotReceived answers a body that did not arrive: its client left, or
// went silent past the read timeout, or sent something that is no body
func bodyNotReceived(w http.ResponseWriter, r *http.Request, err error) {
	var ne net.Error
	status := http.StatusBadRequest
	switch {
	case errors.As(err, &ne) && ne.Timeout():
		status = http.StatusRequestTimeout
	case r.Context().Err() != nil || errors.Is(err, io.ErrUnexpectedEOF):
		w.WriteHeader(statusClientClosed)
		return
	}
	w.Header().Set("Connection", "close")
	http.Error(w, "the body of the request did not arrive", status)
}

// rendersBusy answers a page request the render service has no place for:
// busy, not down, and worth asking again in a moment
func rendersBusy(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	h.Set("Retry-After", "1")
	w.WriteHeader(http.StatusServiceUnavailable)
	fmt.Fprint(w, "the server is rendering as many pages as it can; retry in a moment\n")
}

// envRenderDownExit reads BORGO_RENDER_DOWN_EXIT: how long the render
// service may go without answering the front's probe before the front
// exits, for a restart policy to start both again. Unset or 0: never, as
// before. Under ten seconds is refused: a render service busy for a moment
// is not one to restart.
func envRenderDownExit() (time.Duration, error) {
	d, err := envDuration("BORGO_RENDER_DOWN_EXIT", 0)
	if err != nil {
		return 0, err
	}
	if d != 0 && d < 10*time.Second {
		return 0, fmt.Errorf(`borgo: BORGO_RENDER_DOWN_EXIT: invalid value %q (want a duration of ten seconds or more, as "90s"; 0 or unset means the front never exits over it)`, os.Getenv("BORGO_RENDER_DOWN_EXIT"))
	}
	return d, nil
}

// watchRenderDown asks the probe every so often and calls leave, once, when
// the render service has been down for `after` without a break. The clock
// starts at the first answer it ever gave: a render service that is still
// building has not hung. A front that is draining is leaving already.
func watchRenderDown(probe func() string, after, every time.Duration, stop <-chan struct{}, leave func(why string)) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	answered := false
	var downSince time.Time
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
		if probe() == "reachable" {
			answered, downSince = true, time.Time{}
			continue
		}
		if !answered || draining.Load() {
			continue
		}
		if downSince.IsZero() {
			downSince = time.Now()
			continue
		}
		if down := time.Since(downSince); down >= after {
			leave(fmt.Sprintf("the render service has not answered for %s, past BORGO_RENDER_DOWN_EXIT (%s): exiting, for the restart policy to start both again", down.Round(time.Second), after))
			return
		}
	}
}

// forwardedWatch notices a proxy the app does not trust. A request that
// carries X-Forwarded-For or Forwarded from a peer that is neither in
// BORGO_TRUSTED_PROXIES nor on this machine is counted;
// a peer that forwards for several different clients is a proxy - a CDN's
// edge, a load balancer nobody named - and every visitor behind it is being
// counted as that one address: one login limit, one borgo.Limit, one
// BORGO_MAX_CONNECTIONS_PER_CLIENT between all of them. Said once for the
// process, in the log; the count is on /metrics. One client that writes the
// header itself names one address, or the same again, and says nothing.
type forwardedWatch struct {
	total atomic.Int64
	said  atomic.Bool
	// the private peer's line, said apart from the public one's
	privateSaid atomic.Bool
	say         func(string)
	mu          sync.Mutex
	// the first clients each untrusted peer forwarded for
	peers map[string]map[string]struct{}
}

const (
	// how many peers are remembered, and how many clients of one make it a proxy
	forwardedWatchPeers   = 64
	forwardedWatchClients = 5
)

func newForwardedWatch(say func(string)) *forwardedWatch {
	return &forwardedWatch{say: say, peers: map[string]map[string]struct{}{}}
}

var untrustedForwarded = newForwardedWatch(func(line string) { log.Print(line) })

func (f *forwardedWatch) see(r *http.Request, trusted []*net.IPNet) {
	forwarded := r.Header.Get("X-Forwarded-For")
	if forwarded == "" {
		forwarded = r.Header.Get("Forwarded")
		if forwarded == "" {
			return
		}
	}
	if peerTrusted(r.RemoteAddr, trusted) {
		return
	}
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = r.RemoteAddr
	}
	ip := net.ParseIP(peer)
	if ip != nil && ip.IsPrivate() && trustUnset() {
		// what every release before 1.5.0 believed unasked: a proxy in the
		// next container, or a port forwarder handing over every visitor
		// with the header they wrote themselves. Which one, only the
		// operator knows, and either way they should: said once
		f.total.Add(1)
		if f.privateSaid.CompareAndSwap(false, true) {
			f.say("borgo: requests from " + logText(peer, 64) + " carry X-Forwarded-For or Forwarded, and BORGO_TRUSTED_PROXIES is unset: since 1.5.0 a private address is not believed unasked. " +
				"If it is your reverse proxy, name it in BORGO_TRUSTED_PROXIES - its address, its network's cidr, or \"private\" for the rule of earlier releases - or every visitor is counted as the proxy, sign-in limit and BORGO_MAX_CONNECTIONS_PER_CLIENT included. " +
				"If it is a port forwarder - Docker Desktop, Podman, rootless Docker - leave it unset: the header is a visitor's own (said once; borgo_untrusted_forwarded_requests_total on /metrics counts them)")
		}
		return
	}
	// the list is the operator's and does not name this one: the proxy came
	// back on another network, as a container does. An empty list is "none",
	// which is an answer and not a mistake
	if ip != nil && ip.IsPrivate() && len(trusted) > 0 {
		f.total.Add(1)
		if f.privateSaid.CompareAndSwap(false, true) {
			f.say("borgo: requests from " + logText(peer, 64) + " carry X-Forwarded-For or Forwarded, and BORGO_TRUSTED_PROXIES does not name that address. " +
				"If it is your reverse proxy, its network has changed or was never listed: add it, or every visitor is counted as the proxy, sign-in limit and BORGO_MAX_CONNECTIONS_PER_CLIENT included. " +
				"If it is not, the header is the sender's own and is not believed (said once; borgo_untrusted_forwarded_requests_total on /metrics counts them)")
		}
		return
	}
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return
	}
	f.total.Add(1)
	if f.said.Load() {
		return
	}
	client, _, _ := strings.Cut(forwarded, ",")
	client = strings.TrimSpace(client)
	if len(client) > 64 {
		client = client[:64]
	}
	f.mu.Lock()
	clients := f.peers[peer]
	if clients == nil {
		if len(f.peers) >= forwardedWatchPeers {
			f.mu.Unlock()
			return
		}
		clients = map[string]struct{}{}
		f.peers[peer] = clients
	}
	clients[client] = struct{}{}
	proxy := len(clients) >= forwardedWatchClients
	f.mu.Unlock()
	if proxy && f.said.CompareAndSwap(false, true) {
		f.mu.Lock()
		f.peers = map[string]map[string]struct{}{}
		f.mu.Unlock()
		f.say("borgo: requests from " + logText(peer, 64) + " are forwarded for several clients, and that address is not in BORGO_TRUSTED_PROXIES: " +
			"a proxy in front of the app is being counted as one visitor, so every limit by client - sign-in attempts, borgo.Limit, " +
			"BORGO_MAX_CONNECTIONS_PER_CLIENT - is shared by everybody behind it, and ClientIP is the proxy's. " +
			"Name its addresses in BORGO_TRUSTED_PROXIES (said once; borgo_untrusted_forwarded_requests_total on /metrics counts them)")
	}
}
