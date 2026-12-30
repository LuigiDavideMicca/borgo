package borgo

import (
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
}

var clientConnections = func() *clientCap {
	n, _ := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient)
	return newClientCap(n)
}()

func newClientCap(max int64) *clientCap {
	c := &clientCap{held: map[string]int64{}}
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
	var once sync.Once
	return func() {
		once.Do(func() {
			c.mu.Lock()
			if c.held[key]--; c.held[key] <= 0 {
				delete(c.held, key)
			}
			c.mu.Unlock()
		})
	}, true
}

// takeWithin is take for a client worth waiting for: another of its requests
// may end within the time given. False past it, or once the request ended.
func (c *clientCap) takeWithin(r *http.Request, wait time.Duration) (func(), bool) {
	if release, ok := c.take(r); ok {
		return release, true
	}
	over := time.NewTimer(wait)
	defer over.Stop()
	again := time.NewTicker(20 * time.Millisecond)
	defer again.Stop()
	for {
		select {
		case <-again.C:
			if release, ok := c.take(r); ok {
				return release, true
			}
		case <-over.C:
			return nil, false
		case <-r.Context().Done():
			return nil, false
		}
	}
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
