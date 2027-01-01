package borgo

import (
	"container/list"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// How many connections that stay open the process will hold. A request is
// bounded by its timeouts; a websocket and an event stream are held for as
// long as the other side likes, each with goroutines and a send queue of its
// own, and nothing counted them: whoever could open sockets could open all
// of them.

const (
	defaultMaxSockets = 10_000
	defaultMaxStreams = 10_000
)

// ErrTooManyStreams is what SSE returns, having answered 503, when the
// process already holds BORGO_MAX_STREAMS event streams.
var ErrTooManyStreams = errors.New("borgo.SSE: too many event streams are open")

type connCap struct {
	name string
	max  atomic.Int64
	held atomic.Int64
}

var (
	wsSockets  = newConnCap("BORGO_MAX_SOCKETS", defaultMaxSockets)
	sseStreams = newConnCap("BORGO_MAX_STREAMS", defaultMaxStreams)
)

func newConnCap(name string, fallback int64) *connCap {
	c := &connCap{name: name}
	n, _ := connCapFromEnv(name, fallback)
	c.max.Store(n)
	return c
}

// connCapFromEnv reads one of the two limits: unset is the default, 0 is no
// limit, anything that is not a whole number is refused by CheckEnv.
func connCapFromEnv(name string, fallback int64) (int64, error) {
	v := os.Getenv(name)
	if v == "" {
		return fallback, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < 0 {
		return fallback, fmt.Errorf("borgo: %s: invalid value %q (want a whole number of connections; 0 means no limit, unset is %d)", name, v, fallback)
	}
	return n, nil
}

// defaultMaxPerClient is BORGO_MAX_CONNECTIONS_PER_CLIENT's default: how many
// event streams and websockets, together, one client address holds. The two
// limits above count the process; one client could take all of either - a
// live site had three thousand streams held from one address. 200 until
// 1.5.0, which was right for a site and wrong for a chat: every open tab is
// a socket, and a company reaches its server from one public address, so
// past two hundred tabs the next got a 429 and no messages (F37 of piazza).
// A thousand is a tenth of the process's sockets, so one address still
// cannot hold them all.
const defaultMaxPerClient = 1000

// clientCap counts the open connections of each client, by the address
// ClientIP gives - the peer's, or the one a trusted proxy names; never one a
// client names for itself - an IPv6 subscriber's /64 as one. An address with
// nothing open is not kept.
type clientCap struct {
	max  atomic.Int64
	mu   sync.Mutex
	held map[string]int64
	// the requests of a client that wait for a place of its own, in the order
	// they came (takeWithin); a client nobody waits for is not kept
	queue map[string]*list.List
}

// placeAsk is one request for a place of a client: given is closed, under the
// lock, when the place is its own
type placeAsk struct {
	c     *clientCap
	key   string
	given chan struct{}
	at    *list.Element // in the queue; nil once given
	wake  chan struct{} // told as well, for whoever waits in several queues; may be nil
	over  bool          // dropped
}

var clientConnections = func() *clientCap {
	n, _ := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient)
	return newClientCap(n)
}()

func newClientCap(max int64) *clientCap {
	c := &clientCap{held: map[string]int64{}, queue: map[string]*list.List{}}
	c.max.Store(max)
	return c
}

// take reserves a place for the request's client: the function gives it
// back, once however often it is called. False at the client's limit.
func (c *clientCap) take(r *http.Request) (func(), bool) {
	return c.takeUpTo(r, c.max.Load())
}

// takeUpTo is take against a limit the caller names; none at 0 or below
func (c *clientCap) takeUpTo(r *http.Request, max int64) (func(), bool) {
	if max <= 0 {
		return func() {}, true
	}
	// ByClient: the address ClientIP gives, an IPv6 /64 as one
	return c.takeKey(ByClient(r), max)
}

// takeKey is takeUpTo for a client whose request may be over: by its ByClient
func (c *clientCap) takeKey(key string, max int64) (func(), bool) {
	if max <= 0 {
		return func() {}, true
	}
	c.mu.Lock()
	if c.held[key] >= max {
		c.mu.Unlock()
		return nil, false
	}
	c.held[key]++
	c.mu.Unlock()
	return c.givesBack(key), true
}

// givesBack is what gives one place of a client back, once however often it is
// called: to the request of that client that has waited longest, and only with
// none waiting to whoever comes next.
func (c *clientCap) givesBack(key string) func() {
	return sync.OnceFunc(func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if waiting := c.queue[key]; waiting != nil && c.held[key] <= c.max.Load() {
			next := waiting.Front().Value.(*placeAsk)
			next.unqueue()
			close(next.given) // the place changes hands: held stays as it is
			select {
			case next.wake <- struct{}{}:
			default:
			}
			return
		}
		if c.held[key]--; c.held[key] <= 0 {
			delete(c.held, key)
		}
	})
}

// ask is take for whoever can wait: the place at once, or a turn in the
// client's queue. Whoever asks says in the end that it is done with it: with
// drop, or, once given, with what givesBack returns.
//
// In the order they came. A request that only looked again from time to time
// found its place taken by one that had just arrived, and with more of them at
// once than the share some never got one: one address with 64 pages in flight
// had a few in ten thousand answered 503, and others wait most of a second
// where the median was four milliseconds.
func (c *clientCap) ask(key string, wake chan struct{}) *placeAsk {
	a := &placeAsk{c: c, key: key, wake: wake, given: make(chan struct{})}
	c.mu.Lock()
	defer c.mu.Unlock()
	if max := c.max.Load(); max <= 0 || c.held[key] < max {
		c.held[key]++
		close(a.given)
		return a
	}
	if c.queue[key] == nil {
		c.queue[key] = list.New()
	}
	a.at = c.queue[key].PushBack(a)
	return a
}

// unqueue takes it out of the queue; the lock is held
func (a *placeAsk) unqueue() {
	waiting := a.c.queue[a.key]
	waiting.Remove(a.at)
	a.at = nil
	if waiting.Len() == 0 {
		delete(a.c.queue, a.key)
	}
}

// has says whether the place is its own by now
func (a *placeAsk) has() bool {
	select {
	case <-a.given:
		return true
	default:
		return false
	}
}

// drop gives up the turn, or gives back the place that came with it
func (a *placeAsk) drop() {
	a.c.mu.Lock()
	over, waiting := a.over, a.at != nil
	a.over = true
	if waiting {
		a.unqueue()
	}
	a.c.mu.Unlock()
	if !over && !waiting {
		a.c.givesBack(a.key)()
	}
}

// takeWithin is take for a client worth waiting for: another of its requests
// may end within the time given. False past it, or once the request ended.
func (c *clientCap) takeWithin(r *http.Request, wait time.Duration) (func(), bool) {
	if c.max.Load() <= 0 {
		return func() {}, true
	}
	a := c.ask(ByClient(r), nil)
	if a.has() {
		return c.givesBack(a.key), true
	}
	over := time.NewTimer(wait)
	defer over.Stop()
	select {
	case <-a.given:
		return c.givesBack(a.key), true
	case <-over.C:
	case <-r.Context().Done():
	}
	a.drop()
	return nil, false
}

// refuse answers 429: it is this client's own count, and its own to lower
func (c *clientCap) refuse(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "5")
	http.Error(w, "too many connections are open from this address, close one and retry", http.StatusTooManyRequests)
}

// take reserves one, or reports that the limit is reached.
func (c *connCap) take() bool {
	n := c.held.Add(1)
	if max := c.max.Load(); max > 0 && n > max {
		c.held.Add(-1)
		return false
	}
	return true
}

func (c *connCap) release() { c.held.Add(-1) }

// refuse answers 503: a browser redials a socket that never opened, and an
// EventSource reconnects by itself, both after the wait
func (c *connCap) refuse(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "5")
	http.Error(w, "too many connections are open, retry in a moment", http.StatusServiceUnavailable)
}
