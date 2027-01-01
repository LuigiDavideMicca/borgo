package borgo

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// BORGO_RENDER_PROCESSES: one render service is one event loop, so one core,
// however many the machine has. borgo start runs as many as it is asked for
// and names them all in BORGO_RENDER_URL. The pool sits under everything that
// talks to the render service - the proxy, the page cache, the policy table -
// which go on asking one address, the first, and none of them knows how many
// answer.
type renderPool struct {
	next http.RoundTripper
	// the host everybody asks
	name     string
	backends []*renderBackend
	turn     atomic.Uint64
	now      func() time.Time
}

type renderBackend struct {
	host   string
	active atomic.Int64
	// unix nanoseconds until which it is passed over: nothing accepted a
	// connection there a moment ago
	restUntil atomic.Int64
}

// how long a process that refused a connection is passed over. Short: at boot
// it is a process still loading its pages
const renderBackendRest = 250 * time.Millisecond

func newRenderPool(next http.RoundTripper, first *url.URL, others []*url.URL) http.RoundTripper {
	if len(others) == 0 {
		return next
	}
	p := &renderPool{next: next, name: first.Host, now: time.Now}
	for _, u := range append([]*url.URL{first}, others...) {
		p.backends = append(p.backends, &renderBackend{host: u.Host})
	}
	return p
}

// pick is the one with the fewest answers in flight, and among equals each in
// its turn; one that rests only when all of them do. Nil when every one is in
// tried.
func (p *renderPool) pick(tried map[*renderBackend]bool) *renderBackend {
	now := p.now().UnixNano()
	start := int(p.turn.Add(1) % uint64(len(p.backends)))
	var best, resting *renderBackend
	for n := range p.backends {
		b := p.backends[(start+n)%len(p.backends)]
		if tried[b] {
			continue
		}
		if b.restUntil.Load() > now {
			if resting == nil {
				resting = b
			}
			continue
		}
		if best == nil || b.active.Load() < best.active.Load() {
			best = b
		}
	}
	if best == nil {
		return resting
	}
	return best
}

func (p *renderPool) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Host != p.name {
		return p.next.RoundTrip(req)
	}
	tried := map[*renderBackend]bool{}
	for {
		b := p.pick(tried)
		tried[b] = true
		// a copy that shares the headers: only where it is sent changes, not
		// the name it is sent under
		out := req.WithContext(req.Context())
		u := *req.URL
		u.Host = b.host
		out.URL = &u
		if out.Host == "" {
			out.Host = p.name
		}
		if len(tried) > 1 && req.GetBody != nil {
			body, err := req.GetBody()
			if err != nil {
				return nil, err
			}
			out.Body = body
		}
		b.active.Add(1)
		res, err := p.next.RoundTrip(out)
		if err != nil {
			b.active.Add(-1)
			if !neverConnected(err) {
				return nil, err
			}
			b.restUntil.Store(p.now().Add(renderBackendRest).UnixNano())
			// nothing of the request was sent, but a transport closes the
			// body it could not send: only a request without one goes on, or one
			// that can be read again
			if len(tried) == len(p.backends) || hasBody(req) && req.GetBody == nil || req.Context().Err() != nil {
				return nil, err
			}
			continue
		}
		// what reads the answer reads the request it made
		res.Request = req
		if res.StatusCode == http.StatusSwitchingProtocols || res.Body == nil {
			b.active.Add(-1)
			return res, nil
		}
		res.Body = &pooledBody{ReadCloser: res.Body, done: sync.OnceFunc(func() { b.active.Add(-1) })}
		return res, nil
	}
}

// neverConnected: no connection was made, so no process saw the request
func neverConnected(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "dial"
}

// pooledBody counts an answer as in flight until its body ends or is closed:
// a page that streams keeps its process busy for as long as it does
type pooledBody struct {
	io.ReadCloser
	done func()
}

func (b *pooledBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil {
		b.done()
	}
	return n, err
}

func (b *pooledBody) Close() error {
	b.done()
	return b.ReadCloser.Close()
}

// renderURLs reads BORGO_RENDER_URL: the render service, or one address for
// each of its processes, separated by commas
func renderURLs(v string) ([]*url.URL, error) {
	var out []*url.URL
	seen := map[string]bool{}
	for _, part := range strings.Split(v, ",") {
		u, err := oneRenderURL(strings.TrimSpace(part))
		if err != nil {
			return nil, err
		}
		if seen[u.Host] {
			return nil, errors.New("borgo: BORGO_RENDER_URL names " + u.Host + " twice")
		}
		seen[u.Host] = true
		out = append(out, u)
	}
	return out, nil
}
