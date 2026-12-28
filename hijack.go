package borgo

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
	"weak"
)

// A handler that takes the connection - a protocol of its own, a library's
// websocket - and a file that reaches the wire without being copied through
// this process, both through the writers borgo puts around a handler.
//
// Until 2.0 none of the writers had a Hijack, so `w.(http.Hijacker)` was
// false, while http.ResponseController walked their Unwrap to the connection
// and took it whatever the writers held: a status, a cookie and a body that
// were staged and not sent were dropped without a word. Each writer now has
// the method, so the assertion and the controller arrive at one guard: it
// refuses once anything is staged or written, counts what it hands out, and
// leaves every writer on the way inert.
//
// From Hijack on, the handler is a server: no deadline, no body cap, no
// security header, no CSRF rule and no place in BORGO_MAX_INFLIGHT follow the
// connection. What is left is the count, BORGO_MAX_HIJACKED, and the end of
// the server: its Shutdown closes what its handlers took.

// ErrCommitted is what Hijack answers once the response has begun: a status,
// a byte of body, a flush, or a Set-Cookie staged in the header. The response
// is untouched and completes as it would have.
var ErrCommitted = errors.New("borgo: the connection cannot be taken, the response has begun: a status, a body byte, a flush or a staged Set-Cookie came first. Call Hijack before anything is written, and delete a cookie that is not meant to be sent (w.Header().Del(\"Set-Cookie\")) [BORGO_E3101]")

// ErrBodyUnread is what Hijack answers for a request whose body was not read
// to its end: the bytes still on the connection would be the first the new
// protocol reads.
var ErrBodyUnread = errors.New("borgo: the connection cannot be taken, the request has a body that was not read to its end. Read r.Body until io.EOF before Hijack, or answer the request without taking it [BORGO_E3102]")

// ErrTooManyHijacked is what Hijack answers when the process already holds
// BORGO_MAX_HIJACKED taken connections.
var ErrTooManyHijacked = errors.New("borgo: the connection cannot be taken, BORGO_MAX_HIJACKED connections are held already. Close the ones that are done, or raise the limit (0 is no limit) [BORGO_E3103]")

// ErrTooManyFromClient is what Hijack answers when the client's address
// already holds its share: a tenth of BORGO_MAX_HIJACKED in connections
// handlers took, or BORGO_MAX_CONNECTIONS_PER_CLIENT with the relay's sockets
// and the event streams of the same address counted in.
var ErrTooManyFromClient = errors.New("borgo: the connection cannot be taken, this client's address holds its share already: a tenth of BORGO_MAX_HIJACKED in taken connections, or BORGO_MAX_CONNECTIONS_PER_CLIENT with its sockets and streams. Answer 429, the count is the client's own to lower [BORGO_E3105]")

// clientHijacked counts the connections handlers took, by client address.
// The process's limit alone was one address's to fill: a thousand silent
// connections from one machine, and every later Hijack refused. A tenth of
// it each is the share the relay's sockets have (realtime_cap.go).
var clientHijacked = newClientCap(0)

// the part of BORGO_MAX_HIJACKED one address may hold: one in this many
var hijackedClientShare int64 = 10

func hijackedPerClient() int64 {
	max := hijackedConns.max.Load()
	if max <= 0 {
		return 0
	}
	return (max + hijackedClientShare - 1) / hijackedClientShare
}

// errShuttingDown is what Hijack answers while the handler's server shuts
// down: an error that is http.ErrServerClosed. A connection taken then would
// be one nothing closes.
var errShuttingDown = fmt.Errorf("borgo: the connection cannot be taken, the server is shutting down: answer the request, or let it end [BORGO_E3104]: %w", http.ErrServerClosed)

// defaultMaxHijacked is BORGO_MAX_HIJACKED's default. A taken connection has
// left every deadline borgo owns, so their number is what bounds them.
const defaultMaxHijacked = 1000

var hijackedConns = newConnCap("BORGO_MAX_HIJACKED", defaultMaxHijacked)

// how each attempt ended, for borgo_hijacks_total
var hijacks struct {
	ok, committed, unsupported, capped, body, shutdown, client atomic.Int64
}

// taking is one attempt to take a connection, as it goes down through the
// writers: who asks, and what the writers that know the request learned
type taking struct {
	// borgo's own relay: counted against BORGO_MAX_SOCKETS by the relay,
	// closed at shutdown by the relay, and recorded as it was before the
	// guard existed. Otherwise a handler: counted against BORGO_MAX_HIJACKED
	// and recorded as taken
	relay bool
	// the request's body was not read to its end, by the writer nearest the
	// connection that watched one: a middleware above it may have read the
	// connection's body whole and handed on a copy
	unread bool
	// what the handlers of the server the request came to have taken
	server *serverTaken
	// the request, from the writer that knows it: whose client is counted
	req *http.Request
	// whoever asks writes the 101 with the Set-Cookie lines staged in the
	// header: the relay, and a proxy passing on an upgrade
	carriesCookies bool
}

// guardedWriter is one of borgo's writers: it refuses for what it holds,
// asks the writer under it, and goes inert when the connection is taken
type guardedWriter interface {
	take(t *taking) (net.Conn, *bufio.ReadWriter, error)
}

// Hijack takes the connection of a response nothing was written on, as
// w.(http.Hijacker).Hijack() does in a borgo handler: the same guard.
//
//	conn, rw, err := borgo.Hijack(w)
//
// ErrCommitted when the handler already wrote, set a status or staged a
// cookie; ErrBodyUnread when the request's body was not read; an error that
// is http.ErrNotSupported on an HTTP/2 stream, which has no connection to
// take; ErrTooManyHijacked past BORGO_MAX_HIJACKED; an error that is
// http.ErrServerClosed while the server shuts down. After any of them the
// response is as it was and can be answered.
//
// The connection returned is the handler's to close: its Close gives the
// place back, and the Shutdown of the server it came to closes it if the
// handler has not. An upgrade is a GET the CSRF rule does not cover, so a handler
// a browser can reach checks OriginRefusal first.
func Hijack(w http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error) {
	return takeBelow(w, &taking{})
}

// OriginRefusal is why a request's Origin is not this server, or "": the
// rule /ws admits a handshake by. A handler that upgrades a connection calls
// it first - browsers attach cookies to a websocket handshake from any page,
// and nothing else stands between another site and the socket.
//
//	if why := borgo.OriginRefusal(r); why != "" {
//		http.Error(w, why, http.StatusForbidden)
//		return
//	}
//
// The scheme a proxy states is believed from BORGO_TRUSTED_PROXIES alone, and
// a request with no Origin is refused unless BORGO_WS_ALLOW_NO_ORIGIN admits
// it, as on /ws. A setting that cannot be read refuses.
func OriginRefusal(r *http.Request) string {
	trusted, err := trustedProxies()
	if err != nil {
		return err.Error()
	}
	allowNoOrigin, err := wsAllowNoOriginFromEnv()
	if err != nil {
		return err.Error()
	}
	return wsOriginRefusal(r, trusted, allowNoOrigin)
}

// takeBelow takes the connection through whatever w is: one of borgo's
// writers, somebody's wrapper, or the connection's own writer.
func takeBelow(w http.ResponseWriter, t *taking) (net.Conn, *bufio.ReadWriter, error) {
	for {
		switch below := w.(type) {
		case guardedWriter:
			return below.take(t)
		case http.Hijacker:
			if next := guardedUnder(w); next != nil {
				// a wrapper with a Hijack of its own over one of borgo's
				// writers: its method reaches that writer's Hijack, which
				// goes on with this attempt - who asks, what was learned -
				// and not with a new one (pendingTakes)
				pendingTakes.Store(next, t)
				defer pendingTakes.Delete(next)
				return below.Hijack()
			}
			return takeConnection(below, t)
		case interface{ Unwrap() http.ResponseWriter }:
			w = below.Unwrap()
		default:
			hijacks.unsupported.Add(1)
			return nil, nil, fmt.Errorf("borgo: this response has no connection to take: %w", http.ErrNotSupported)
		}
	}
}

// guardedUnder is the first of borgo's writers under w, or nil
func guardedUnder(w http.ResponseWriter) guardedWriter {
	for {
		u, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			// a wrapper with no Unwrap hides what is under it: the attempt
			// begins again at whichever writer of borgo's its Hijack
			// reaches, as a handler's. Stated in the design note
			return nil
		}
		w = u.Unwrap()
		if g, ok := w.(guardedWriter); ok {
			return g
		}
	}
}

// pendingTakes is the attempt on its way through somebody else's Hijack to
// the writer of borgo's under it: by that writer, for the length of the call
var pendingTakes sync.Map // guardedWriter -> *taking

// takingFor is the attempt a writer's Hijack belongs to: the one that came
// down to the wrapper above it, or a new one, a handler's
func takingFor(w guardedWriter) *taking {
	if t, ok := pendingTakes.LoadAndDelete(w); ok {
		return t.(*taking)
	}
	return &taking{}
}

// takeConnection is the one place a connection leaves net/http: counted
// before it is asked for, so the limit is never passed by two at once
func takeConnection(h http.Hijacker, t *taking) (net.Conn, *bufio.ReadWriter, error) {
	if t.relay {
		return h.Hijack()
	}
	if t.unread {
		hijacks.body.Add(1)
		return nil, nil, ErrBodyUnread
	}
	if t.server != nil && t.server.isDown() {
		hijacks.shutdown.Add(1)
		return nil, nil, errShuttingDown
	}
	if !hijackedConns.take() {
		hijacks.capped.Add(1)
		return nil, nil, ErrTooManyHijacked
	}
	// one address may not hold them all: a share of the process's limit, and
	// counted with the relay's sockets and the event streams of the client
	leave := func() {}
	if t.req != nil {
		share, ok := clientHijacked.takeUpTo(t.req, hijackedPerClient())
		if !ok {
			hijackedConns.release()
			hijacks.client.Add(1)
			return nil, nil, ErrTooManyFromClient
		}
		all, ok := clientConnections.take(t.req)
		if !ok {
			share()
			hijackedConns.release()
			hijacks.client.Add(1)
			return nil, nil, ErrTooManyFromClient
		}
		leave = func() { share(); all() }
	}
	// given back however the call below ends without a connection: net/http
	// panics when it is asked after the handler returned
	taken := false
	defer func() {
		if !taken {
			hijackedConns.release()
			leave()
		}
	}()
	conn, rw, err := h.Hijack()
	if err != nil {
		if errors.Is(err, http.ErrNotSupported) {
			hijacks.unsupported.Add(1)
		} else {
			// net/http's own refusal: taken already
			hijacks.committed.Add(1)
		}
		return nil, nil, err
	}
	taken = true
	hijacks.ok.Add(1)
	held := &hijackedConn{Conn: conn, leave: leave}
	// a connection dropped without Close gives its place back when it is
	// collected: the descriptor has a finalizer of its own
	runtime.SetFinalizer(held, (*hijackedConn).release)
	if t.server != nil {
		// a shutdown that began since the question above closes it here, at
		// once: the handler holds a connection that is closed, as one whose
		// other side left
		t.server.hold(held)
	}
	return held, rw, nil
}

// refuseCommitted counts the refusal of a writer that holds something
func refuseCommitted() (net.Conn, *bufio.ReadWriter, error) {
	hijacks.committed.Add(1)
	return nil, nil, ErrCommitted
}

// stagedCookie reports a Set-Cookie waiting in the header, under any
// spelling of the key: a sign-in the handler staged and would lose
func stagedCookie(h http.Header) bool {
	if len(h["Set-Cookie"]) > 0 {
		return true
	}
	for k, v := range h {
		if len(v) > 0 && sameField(k, "Set-Cookie") {
			return true
		}
	}
	return false
}

// stagedCookies is every Set-Cookie line waiting in the header, under any
// spelling of the key, in the order of the map's canonical key first
func stagedCookies(h http.Header) []string {
	lines := append([]string(nil), h["Set-Cookie"]...)
	for k, v := range h {
		if k != "Set-Cookie" && sameField(k, "Set-Cookie") {
			lines = append(lines, v...)
		}
	}
	return lines
}

// hijackedConn is a connection a handler took: its Close gives the place
// under BORGO_MAX_HIJACKED back, once.
type hijackedConn struct {
	net.Conn
	once sync.Once
	// takes it off the shutdown of its server; nil without one
	forget func()
	// gives back the place of its client's address
	leave func()
}

func (c *hijackedConn) Close() error {
	c.release()
	return c.Conn.Close()
}

func (c *hijackedConn) release() {
	c.once.Do(func() {
		hijackedConns.release()
		if c.leave != nil {
			c.leave()
		}
		if c.forget != nil {
			c.forget()
		}
	})
}

// NetConn is the connection underneath, as tls.Conn names its own: for a
// handler that needs the *net.TCPConn. Close this one, not that, or the
// place is held until the connection is collected.
func (c *hijackedConn) NetConn() net.Conn { return c.Conn }

// ReadFrom keeps the kernel's copy for a tunnel: io.Copy(conn, upstream)
func (c *hijackedConn) ReadFrom(r io.Reader) (int64, error) {
	if rf, ok := c.Conn.(io.ReaderFrom); ok {
		return rf.ReadFrom(r)
	}
	return io.Copy(writerOnly{c.Conn}, r)
}

// CloseWrite half-closes a tunnel whose one side ended, where the
// connection can
func (c *hijackedConn) CloseWrite() error {
	if hc, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return hc.CloseWrite()
	}
	return fmt.Errorf("borgo: this connection cannot be half-closed: %w", http.ErrNotSupported)
}

// serverTaken is what the handlers of one server took and still hold.
// net/http's Shutdown neither waits for a taken connection nor closes it, so
// this does: the one thing a handler could otherwise keep past the end of
// its server.
type serverTaken struct {
	mu   sync.Mutex
	down bool
	// by weak pointers: this must not be what keeps alive a connection its
	// handler dropped, whose place comes back when it is collected
	conns map[weak.Pointer[hijackedConn]]struct{}
}

// one for each server, as the latches of sse.go and for their reasons: a weak
// key, since a server stopped with Close or dropped never runs the hook. An
// entry is not deleted when its server shuts down - a handler still running
// then must find it shut, not a new one - and goes when the server is
// collected.
var takenByServer sync.Map // weak.Pointer[http.Server] -> *serverTaken

func dropTaken(key weak.Pointer[http.Server]) { takenByServer.Delete(key) }

// takenOf arms the server's shutdown the first time it is asked. Serve and
// ServeContext ask as they start (armStreamShutdown). A server borgo did not
// start is armed by the first connection a handler takes on it, which leaves
// one case declared and not closed: that first one, taken while Shutdown is
// already running, is not closed by it - net/http has no way to ask whether a
// server is shutting down, and its hooks have run by then.
func takenOf(srv *http.Server) *serverTaken {
	key := weak.Make(srv)
	if st, ok := takenByServer.Load(key); ok {
		return st.(*serverTaken)
	}
	fresh := &serverTaken{}
	actual, loaded := takenByServer.LoadOrStore(key, fresh)
	if !loaded {
		// neither may capture srv: the hook lives inside the server, and the
		// cleanup must not reference what it waits on
		srv.RegisterOnShutdown(fresh.shut)
		runtime.AddCleanup(srv, dropTaken, key)
	}
	return actual.(*serverTaken)
}

func (st *serverTaken) isDown() bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.down
}

// hold keeps c to be closed when the server shuts down, or closes it now if
// it has
func (st *serverTaken) hold(c *hijackedConn) {
	key := weak.Make(c)
	st.mu.Lock()
	if st.down {
		st.mu.Unlock()
		c.Close()
		return
	}
	if st.conns == nil {
		st.conns = map[weak.Pointer[hijackedConn]]struct{}{}
	}
	st.conns[key] = struct{}{}
	// written under the lock that whoever closes c from here must take first
	c.forget = func() {
		st.mu.Lock()
		delete(st.conns, key)
		st.mu.Unlock()
	}
	st.mu.Unlock()
}

// shut closes every connection the server's handlers still hold, and has
// every later one closed as it is taken
func (st *serverTaken) shut() {
	st.mu.Lock()
	st.down = true
	conns := st.conns
	st.conns = nil
	st.mu.Unlock()
	// all at once: one Close may wait - a tls.Conn writes its alert, for up
	// to five seconds, to a peer that stopped reading - and one after another
	// the last was closed long after the server said it had stopped
	var closing sync.WaitGroup
	var slow []*hijackedConn
	var mu sync.Mutex
	for key := range conns {
		c := key.Value()
		if c == nil {
			continue
		}
		closing.Go(func() {
			done := make(chan struct{})
			go func() {
				c.Close()
				close(done)
			}()
			select {
			case <-done:
			case <-time.After(takenCloseBound):
				mu.Lock()
				slow = append(slow, c)
				mu.Unlock()
			}
		})
	}
	closing.Wait()
	// past the bound the connection underneath is closed without a word: a
	// Close still waiting on its peer ends there, and nothing outlives the
	// server for the sake of a goodbye
	for _, c := range slow {
		if under, ok := c.Conn.(interface{ NetConn() net.Conn }); ok {
			under.NetConn().Close()
		}
	}
}

// takenCloseBound is how long the shutdown waits for the Close of a taken
// connection before it closes the connection underneath
var takenCloseBound = 2 * time.Second

// the request's body as the recovery writer watches it: the same allocation
// as the writer, so a request with a body costs no more than one without
type watchedBody recoverWriter

func (b *watchedBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	if err == io.EOF {
		b.bodyEnded = true
	}
	return n, err
}

func (b *watchedBody) Close() error { return b.body.Close() }

// Hijack takes the connection, by the guard of hijack.go.
func (w *recoverWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return w.take(takingFor(w))
}

func (w *recoverWriter) take(t *taking) (net.Conn, *bufio.ReadWriter, error) {
	// a staged cookie refuses a handler, whose 101 is its own and would lose
	// it. The relay and a proxied upgrade write the staged cookies into the
	// 101 themselves (stagedCookies), so for them it is not a loss
	if w.wrote || (!t.carriesCookies && stagedCookie(w.Header())) {
		return refuseCommitted()
	}
	if w.body != nil {
		// over what a writer above this one said: this one is nearer the
		// connection, and the body it watched is nearer the connection's
		t.unread = !w.bodyEnded
	}
	if w.req != nil {
		// the writer nearest the connection says whose request it is
		t.req = w.req
	}
	if t.server == nil && w.req != nil {
		if srv, _ := w.req.Context().Value(http.ServerContextKey).(*http.Server); srv != nil {
			t.server = takenOf(srv)
		}
	}
	conn, rw, err := takeBelow(w.ResponseWriter, t)
	if err != nil {
		return nil, nil, err
	}
	// nothing is left to commit, and a panic has no response to answer on
	w.wrote = true
	w.taken = conn
	w.asked.opened()
	if !t.relay && w.req != nil {
		// a handler that serves the connection before it returns - a
		// library's websocket, a tunnel - is not a request in flight for the
		// life of the socket: its place among BORGO_MAX_INFLIGHT is given
		// back and its BORGO_HANDLER_TIMEOUT stopped, as borgo.SSE does for
		// a stream. The hold is in the context of the request this writer
		// was made for, which is the one the guard handed down
		longLived(w.req)
	}
	return conn, rw, nil
}

// ReadFrom is what io.Copy and http.ServeContent find: the bytes go on as
// the writer underneath takes them, the kernel's copy where it has one.
func (w *recoverWriter) ReadFrom(src io.Reader) (int64, error) {
	below, ok := kernelPath(w.ResponseWriter, src)
	if !ok {
		return copyThrough(w, src)
	}
	w.commit()
	n, err := below.ReadFrom(src)
	// only what reached the writer underneath began the response: an empty
	// file puts nothing there, and a panic after it is still answered 500
	if n > 0 {
		w.wrote = true
	}
	return n, err
}

// Hijack takes the connection, by the guard of hijack.go.
func (g *gzipResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return g.take(takingFor(g))
}

func (g *gzipResponseWriter) take(t *taking) (net.Conn, *bufio.ReadWriter, error) {
	if g.status != 0 || len(g.buf) > 0 || g.passthrough || g.gz != nil {
		return refuseCommitted()
	}
	conn, rw, err := takeBelow(g.rw, t)
	if err != nil {
		return nil, nil, err
	}
	// pinned to passthrough with a status held: a late Write goes to the
	// writer underneath, which refuses it, and nothing is buffered again
	g.taken = true
	g.passthrough = true
	g.status = http.StatusSwitchingProtocols
	return conn, rw, nil
}

// ReadFrom hands a file to the writer underneath only where this one has
// already stepped aside: a response in passthrough with its length declared.
// Anything else is copied through Write, which is where the decision to
// compress is made, with a pooled buffer.
func (g *gzipResponseWriter) ReadFrom(src io.Reader) (int64, error) {
	file, limit := sourceFile(src)
	below, direct := g.rw.(io.ReaderFrom)
	if file != nil && direct && g.status == 0 {
		// the implicit 200 of a first write, which is where passthrough is
		// decided from the headers the handler set
		g.WriteHeader(http.StatusOK)
	}
	if file == nil || !direct || !g.passthrough || g.taken || g.bodyless || g.declared < 0 {
		return copyThrough(g, src)
	}
	// never past the length the response declared: the kernel's copy does
	// not count against it as Write does, and bytes past it would be read
	// by the client as the start of the next response
	want := g.declared - g.written
	if limit != nil {
		want = min(want, limit.N)
	}
	var sent int64
	if want > 0 {
		n, err := below.ReadFrom(&io.LimitedReader{R: file, N: want})
		// counted as send counts a Write
		g.written += n
		sent = n
		if limit != nil {
			limit.N -= n
		}
		if err != nil {
			g.writeFailed = true
			return sent, err
		}
		if n < want {
			// the file ended first: reportLengthMismatch says so
			return sent, nil
		}
	}
	if limit != nil && limit.N <= 0 {
		return sent, nil
	}
	// whatever the source still holds is past the declared length: through
	// Write, where net/http refuses it as it always did
	n, err := copyThrough(g, src)
	return sent + n, err
}

// Hijack takes the connection, by the guard of hijack.go.
func (s *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return s.take(takingFor(s))
}

func (s *statusWriter) take(t *taking) (net.Conn, *bufio.ReadWriter, error) {
	if s.status != 0 || s.timed {
		return refuseCommitted()
	}
	conn, rw, err := takeBelow(s.ResponseWriter, t)
	if err != nil {
		return nil, nil, err
	}
	s.taken = true
	if !t.relay {
		// recorded once, when the handler returns, as what it became: never
		// the status a writer was holding
		s.status = http.StatusSwitchingProtocols
		s.timed = true
		s.hijacked = true
	}
	return conn, rw, nil
}

// ReadFrom counts what the writer underneath took
func (s *statusWriter) ReadFrom(src io.Reader) (int64, error) {
	below, ok := kernelPath(s.ResponseWriter, src)
	if !ok {
		return copyThrough(s, src)
	}
	s.commit(http.StatusOK)
	n, err := below.ReadFrom(src)
	s.bytes += n
	return n, err
}

// Hijack takes the connection, by the guard of hijack.go.
func (s *securedWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return s.take(takingFor(s))
}

func (s *securedWriter) take(t *taking) (net.Conn, *bufio.ReadWriter, error) {
	if s.committed {
		return refuseCommitted()
	}
	conn, rw, err := takeBelow(s.ResponseWriter, t)
	if err != nil {
		return nil, nil, err
	}
	// the headers are the handler's to write now: nothing is applied late
	s.committed = true
	s.taken = true
	return conn, rw, nil
}

func (s *securedWriter) ReadFrom(src io.Reader) (int64, error) {
	below, ok := kernelPath(s.ResponseWriter, src)
	if !ok {
		return copyThrough(s, src)
	}
	s.commit()
	return below.ReadFrom(src)
}

// Hijack takes the connection, by the guard of hijack.go.
func (p *progressWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return p.take(takingFor(p))
}

func (p *progressWriter) take(t *taking) (net.Conn, *bufio.ReadWriter, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.decided {
		return refuseCommitted()
	}
	conn, rw, err := takeBelow(p.ResponseWriter, t)
	if err != nil {
		return nil, nil, err
	}
	// as an event stream: no deadline is armed on it again. net/http cleared
	// the ones it had armed as it handed the connection over
	p.decided, p.stream = true, true
	p.taken = true
	return conn, rw, nil
}

// progressPiece is how much of a file goes to the kernel between two moves
// of the write deadline: what one Write of a copied download carried. The
// reader that is cut is the one that leaves a piece waiting for a whole
// write timeout, and sendPiece is what makes that true on Linux
const progressPiece = proxyBufferSize

// progressTick is how often a piece that waits is offered to the kernel
// again: a sixteenth of the write timeout, between these two
const (
	progressTickMin = 10 * time.Millisecond
	progressTickMax = 250 * time.Millisecond
)

// said once: sendPiece, the offer that did not wait
var noSendfileOnce sync.Once

// where a piece that waits is offered again: sendPiece
var pieceIsOfferedAgain = runtime.GOOS == "linux"

// lengthDeclared reports a response net/http will not chunk: one length,
// a number, and no Transfer-Encoding beside it (net/http drops the length
// then, as it drops one it cannot read). Without it the response is chunked
// on HTTP/1.1 and a file is copied through net/http's buffers, which keep
// the first error they meet - http.ServeContent declares none when the
// handler set Content-Encoding. Read once, when the header is committed.
func lengthDeclared(h http.Header) bool {
	lengths := h.Values("Content-Length")
	if len(lengths) != 1 || len(h.Values("Transfer-Encoding")) != 0 {
		return false
	}
	_, err := strconv.ParseUint(lengths[0], 10, 63)
	return err == nil
}

// sendfileUnderneath reports a response net/http sends a file of with
// sendfile: HTTP/1.1, in clear text, on a TCP connection - the one case in
// which the connection it writes to is a *net.TCPConn. Everywhere else the
// file is copied through buffers that keep the first error they meet: a
// *tls.Conn whose write deadline ended sends nothing more, a stream of
// HTTP/2 whose deadline ended is reset, a unix socket has no sendfile in
// net. There a deadline of a tick would cut the reader that pauses for a
// tick, so sendPiece gives the piece the whole timeout, as before 2.0.
//
// The request does not say it all: a response with no declared length is
// copied too (lengthDeclared, asked when the header is committed), and
// bytes a handler wrote between two files go out with the next piece
// (progressWriter.Write puts that piece back on the whole timeout).
//
// Read from the request, because a handler cannot see the connection: the
// protocol and TLS say what sits between it and the socket, and the local
// address what kind of socket it is. borgo's listeners hand the connection
// on as accepted (inherit.go, link.go). An address nobody gave is "no".
func sendfileUnderneath(r *http.Request) bool {
	// a HEAD has no body: net/http copies the file to nowhere
	if r.ProtoMajor != 1 || r.TLS != nil || r.Method == http.MethodHead {
		return false
	}
	// the connection itself, where the server keeps it (keepPublicConn, on
	// every server borgo builds): one that is not a *net.TCPConn - wrapped
	// to count, or to read a PROXY header - has no sendfile in it, whatever
	// address it reports
	if conn := r.Context().Value(publicConnKey{}); conn != nil {
		_, tcp := conn.(*net.TCPConn)
		return tcp
	}
	_, tcp := r.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr)
	return tcp
}

func progressTick(timeout time.Duration) time.Duration {
	return min(max(timeout/16, progressTickMin), progressTickMax)
}

// sendPiece hands one piece to the kernel and gives it the write timeout to
// be taken whole, as progress() gives one Write. What differs is the wait:
// Linux wakes a writer that waits on a full send queue only when a third of
// the queue has gone (measured: at 66-70% of SO_SNDBUF, which was 2.6 MB on
// loopback), while it takes more bytes as soon as anything has. A reader
// that kept reading, slower than a third of the queue a timeout, had its
// piece wait for a wake that came too late and was cut as if it had
// stopped. So the piece is offered again every tick, on a deadline of a
// tick, until it is in or its timeout is over: no option is set on the
// socket, and the reader that takes less than a piece in a timeout is cut
// as before.
//
// Only once a whole piece of this response went down: until then the
// header may still be in net/http's buffer, and a deadline that ended
// there leaves that writer broken - nothing is sent after it.
//
// The file is put back to what really went before the piece is offered
// again, and before it is given up. A deadline already over when the piece
// is offered makes net's writer leave sendfile for a plain copy, which
// reads from the file what it then cannot write: the next offer started
// further on, and the download came out with bytes missing in the middle
// and short at the end (seen 1 time in 50 under load on Linux, 29,696
// bytes; and every time on Windows).
//
// The clock alone cuts nobody: an offer made when the window is already
// over - this process did not run for what was left of it - has a tick of
// its own, and is the last. So a piece is given up a tick after its
// timeout at the latest, and never without one offer the kernel could take.
//
// And no offer is made again after one that did not wait: a deadline
// error that comes back with nothing sent, in less than half the wait it
// was given, is not the kernel's - it is an error something underneath
// keeps (a buffer, a wrapper nobody thought of), and asking again would be
// a loop with no wait in it, a core for a whole write timeout. Whatever is
// underneath, the piece is given up there.
//
// Only where sendfile is underneath (sendfileUnderneath) for a response
// of a declared length (lengthDeclared), and on Linux alone, where the
// late wake was measured.
func (p *progressWriter) sendPiece(below io.ReaderFrom, file *os.File, piece int64) (int64, error) {
	if p.stream || !p.kernelPiece || !p.sendfile || !p.length || !pieceIsOfferedAgain {
		return below.ReadFrom(&io.LimitedReader{R: file, N: piece})
	}
	start, err := file.Seek(0, io.SeekCurrent)
	if err != nil {
		return below.ReadFrom(&io.LimitedReader{R: file, N: piece})
	}
	end := time.Now().Add(p.timeout)
	tick := progressTick(p.timeout)
	var sent int64
	for {
		now := time.Now()
		last := !now.Before(end)
		wait := tick
		if !last {
			wait = min(tick, end.Sub(now))
		}
		p.rc.SetWriteDeadline(now.Add(wait))
		// a limit of its own each time: the writer underneath recognises a
		// file, or one limit over a file, and nothing deeper
		n, err := below.ReadFrom(&io.LimitedReader{R: file, N: piece - sent})
		sent += n
		if err == nil || sent >= piece {
			return sent, err
		}
		if _, seekErr := file.Seek(start+sent, io.SeekStart); seekErr != nil || last || !errors.Is(err, os.ErrDeadlineExceeded) {
			return sent, err
		}
		if n == 0 && time.Since(now) < wait/2 {
			// "sendfile is underneath" was wrong for this connection
			p.sendfile = false
			noSendfileOnce.Do(func() {
				log.Printf("borgo: a piece of a file came back with a deadline error and no wait: no sendfile is underneath this connection, though it is plain HTTP/1.1 on a TCP address - a file there has the whole write timeout per piece")
			})
			return sent, err
		}
	}
}

// ReadFrom sends a file in pieces, moving the write deadline before each as
// Write does before every write. Anything that is not a file is copied
// through Write.
func (p *progressWriter) ReadFrom(src io.Reader) (int64, error) {
	file, limit := sourceFile(src)
	below, direct := p.ResponseWriter.(io.ReaderFrom)
	// a regular file alone: a pipe is an *os.File too - the output of a
	// command - and a piece of one may take its producer longer than the
	// deadline armed for it, where every Write moved the deadline in 1.x
	p.mu.Lock()
	ended := p.ended
	p.mu.Unlock()
	// after the handler's return too: through Write, which passes it on
	if file == nil || !direct || !regularFile(file) || ended {
		return copyThrough(p, src)
	}
	var sent int64
	for {
		n, done, err := p.onePiece(below, file, limit)
		sent += n
		if done || err != nil {
			return sent, err
		}
	}
}

// onePiece sends one piece of the file, alone on the writer as a Write is
func (p *progressWriter) onePiece(below io.ReaderFrom, file *os.File, limit *io.LimitedReader) (n int64, done bool, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	// as after a Write: on HTTP/2 the deadline armed for the piece does not
	// outlive it, or a handler silent after a file loses the end of it
	defer p.lull()
	if p.failed != nil {
		return 0, true, p.failed
	}
	piece := int64(progressPiece)
	if limit != nil {
		if limit.N <= 0 {
			return 0, true, nil
		}
		piece = min(piece, limit.N)
	}
	p.progress()
	// 512 bytes of a file and net/http sends the header: front_deadlines.go
	p.cutIsReset()
	n, err = p.sendPiece(below, file, piece)
	p.wrote(n, true)
	if limit != nil {
		limit.N -= n
	}
	if err != nil {
		// nothing follows a piece given up: front_deadlines.go fail
		p.fail(err)
		return n, true, err
	}
	if n < piece {
		// what follows the file - the end of the response - has a
		// whole timeout, not what was left of a tick
		p.progress()
		return n, true, nil
	}
	p.kernelPiece = true
	return n, false, nil
}

// fileSource reports a source the kernel can send: a file, or the limit
// over one that http.ServeContent passes
func fileSource(src io.Reader) bool {
	file, _ := sourceFile(src)
	return file != nil
}

func sourceFile(src io.Reader) (*os.File, *io.LimitedReader) {
	switch s := src.(type) {
	case *os.File:
		return s, nil
	case *io.LimitedReader:
		if f, ok := s.R.(*os.File); ok {
			return f, s
		}
	}
	return nil, nil
}

// regularFile reports a file the kernel sends at the speed of its reader: one
// on disk, not a pipe, a socket or a device
func regularFile(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode().IsRegular()
}

// kernelPath is the ReadFrom of the writer underneath, for a source the
// kernel can send. Without both - an HTTP/2 stream, somebody's wrapper, a
// reader that is not a file - the bytes are copied through Write, as before
// the writers had a ReadFrom.
func kernelPath(w http.ResponseWriter, src io.Reader) (io.ReaderFrom, bool) {
	if !fileSource(src) {
		return nil, false
	}
	rf, ok := w.(io.ReaderFrom)
	return rf, ok
}

// copyThrough copies through the writer's own Write with a pooled buffer:
// what io.Copy did with a buffer of its own for each call
func copyThrough(w io.Writer, src io.Reader) (int64, error) {
	buf := proxyCopyBuffers.Get()
	defer proxyCopyBuffers.Put(buf)
	// writerOnly: CopyBuffer would otherwise find the ReadFrom again
	return io.CopyBuffer(writerOnly{w}, src, buf)
}

// proxiedWriter is what a reverse proxy of borgo's writes to when the
// request asks for an upgrade: the render service's 101 through the front,
// the origin's through a mirror. httputil.ReverseProxy takes the connection
// through http.ResponseController, which would arrive at the guard as a
// handler's hijack: counted against BORGO_MAX_HIJACKED, refused for a cookie
// the app's middleware staged, recorded as taken. It is none of those - no
// handler of the app holds the connection, and the proxy copies the header,
// the staged cookies with it, into the 101 it writes - so it is taken as the
// relay's sockets are, and recorded as 1.x recorded it.
type proxiedWriter struct{ http.ResponseWriter }

func (p proxiedWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return takeBelow(p.ResponseWriter, &taking{relay: true, carriesCookies: true})
}

// everything else - Flush, the deadlines - reaches the writers underneath
func (p proxiedWriter) Unwrap() http.ResponseWriter { return p.ResponseWriter }

// proxied is w for a request that asks for no upgrade, which is nearly all
func proxied(w http.ResponseWriter, r *http.Request) http.ResponseWriter {
	if r.Header.Get("Upgrade") == "" {
		return w
	}
	return proxiedWriter{w}
}

// hijackResults is borgo_hijacks_total, one value a result
func hijackResults() [7]hijackResult {
	return [7]hijackResult{
		{"ok", hijacks.ok.Load()},
		{"committed", hijacks.committed.Load()},
		{"body", hijacks.body.Load()},
		{"unsupported", hijacks.unsupported.Load()},
		{"cap", hijacks.capped.Load()},
		{"client", hijacks.client.Load()},
		{"shutdown", hijacks.shutdown.Load()},
	}
}

type hijackResult struct {
	result string
	n      int64
}
