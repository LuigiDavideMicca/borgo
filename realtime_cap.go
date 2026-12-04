package borgo

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"sync/atomic"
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
