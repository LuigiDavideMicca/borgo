package borgo

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"sync"
	"time"
)

// progressDeadlines turns the server's read and write deadlines from bounds on
// the whole exchange into bounds on progress.
//
// net/http arms ReadTimeout and WriteTimeout once, when the request starts,
// and they cut whatever is still happening when they pass. The public port
// sets both to a minute by default, so a render still streaming after a
// minute, an upload still arriving, a large file going to a slow link - all
// healthy - were cut mid-body, while the docs promised a streaming render was
// exempt (found reproducing it: 2 of 4 chunks, then EOF).
//
// Here the deadline moves forward by the server's own timeout before every
// read of the body and every write of the response. A peer that stops sending
// or stops reading is cut as before; one that is making progress never is.
// The values come from the server serving the request, so an operator's 0
// stays 0 and nothing is plumbed.
//
// An event stream owns its deadlines: its first write clears the one net/http
// armed and nothing here touches them again. borgo.SSE bounds each of its own
// writes at 10 seconds, which a wider deadline set from out here would undo; a
// stream the front carries from the render service has quiet stretches no
// write deadline should measure.
func progressDeadlines(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// a body holds the connection for as long as its sender likes: each
		// client address has BORGO_MAX_BODIES_PER_CLIENT of them at once,
		// with the timeouts or without. The next is refused before a byte of
		// it is read, and its connection closed rather than drained
		if hasBody(r) {
			release, ok := clientBodies.take(r)
			if !ok {
				w.Header().Set("Retry-After", "1")
				w.Header().Set("Connection", "close")
				http.Error(w, "too many requests with a body are in flight from this address, retry in a moment", http.StatusTooManyRequests)
				return
			}
			defer release()
		}
		srv, _ := r.Context().Value(http.ServerContextKey).(*http.Server)
		if srv == nil || (srv.ReadTimeout <= 0 && srv.WriteTimeout <= 0) {
			next.ServeHTTP(w, r)
			return
		}
		rc := http.NewResponseController(w)
		if srv.ReadTimeout > 0 && hasBody(r) {
			r.Body = &progressBody{ReadCloser: r.Body, rc: rc, timeout: srv.ReadTimeout}
		}
		if srv.WriteTimeout > 0 {
			// the connection is this response's alone on HTTP/1 only: on
			// HTTP/2 it carries other streams
			var conn net.Conn
			if r.ProtoMajor == 1 {
				conn, _ = r.Context().Value(publicConnKey{}).(net.Conn)
			}
			p := &progressWriter{ResponseWriter: w, rc: rc, timeout: srv.WriteTimeout, sendfile: sendfileUnderneath(r), conn: conn, closeEnds: !r.ProtoAtLeast(1, 1) && r.Method != http.MethodHead, timer: r.ProtoMajor == 2}
			// net/http armed WriteTimeout when the request arrived. On
			// HTTP/1 that is a deadline the next write meets, and every
			// write here moves it first. On HTTP/2 it is a timer that
			// resets the stream when it fires, written to or not: a handler
			// that thinks for longer than the timeout would lose its
			// response. So there the deadline stands only while a write is
			// under way (lull), and at the end (end)
			p.lull()
			// after a panic too: end is not reached then, and a goroutine
			// the handler left behind must still find the writer closed
			defer p.over()
			next.ServeHTTP(p, r)
			// reached when the handler returned, not when it panicked: a
			// panic leaves the response as it is, cut (end)
			p.end()
			return
		}
		next.ServeHTTP(w, r)
	})
}

type progressBody struct {
	io.ReadCloser
	rc      *http.ResponseController
	timeout time.Duration
	// waited is the time spent inside Read since the body last made
	// minBodyProgress of progress, got what arrived after it
	waited time.Duration
	got    int
	ended  bool
}

// a Read returns when bytes arrived or the deadline passed. The deadline is
// a timeout of waiting after the last KiB of progress, so it bounds the
// silence and the trickle, never the length: an upload that keeps arriving
// is never cut, and neither is one whose handler is slow between two reads -
// the client is not silent while nobody listens.
//
// Once the body ended nothing is armed: net/http watches the connection for a
// client that leaves from the last byte on, and a deadline set under that
// watch cancels the request when it passes, with its response still going.
// The transport does read once more past the end.
func (b *progressBody) Read(p []byte) (int, error) {
	if b.ended {
		return b.ReadCloser.Read(p)
	}
	began := time.Now()
	b.rc.SetReadDeadline(began.Add(b.timeout - b.waited))
	n, err := b.ReadCloser.Read(p)
	if b.got += n; b.got >= minBodyProgress {
		b.waited, b.got = 0, 0
	} else {
		b.waited += time.Since(began)
	}
	b.ended = err != nil
	return n, err
}

type progressWriter struct {
	http.ResponseWriter
	rc      *http.ResponseController
	timeout time.Duration
	// decided at the first commit: an event stream keeps its own deadlines
	decided, stream bool
	taken           bool     // the connection was taken: hijack.go
	kernelPiece     bool     // a whole piece of a file went to the kernel: hijack.go sendPiece
	sendfile        bool     // sendfile is underneath this response: hijack.go sendfileUnderneath
	length          bool     // a Content-Length is declared: hijack.go lengthDeclared
	failed          error    // the first write that failed: nothing is sent after it (fail)
	conn            net.Conn // the connection, where the server keeps it: keepPublicConn
	closeEnds       bool     // HTTP/1.0, not HEAD: with no length the body ends where the connection closes
	// what went to net/http, and whether it has sent the header: cutIsReset
	written   int64
	committed bool
	reset     bool // the connection closes with a reset until end takes it back
	timer     bool // HTTP/2: the write deadline is a timer on the stream, not a bound on a write
	ended     bool // the handler returned: nothing is armed and no socket option changes after it
	// a handler may flush from a ticker beside its writes: one at a time,
	// for these fields and for net/http's writer underneath
	mu sync.Mutex
}

// keepPublicConn is the ConnContext of borgo's servers: the connection a
// request came on, as net/http holds it, for the two things only it can
// say - whether sendfile is underneath (hijack.go sendfileUnderneath) and
// how to end a response that failed half way (fail)
type publicConnKey struct{}

func keepPublicConn(ctx context.Context, c net.Conn) context.Context {
	return context.WithValue(ctx, publicConnKey{}, c)
}

func (p *progressWriter) progress() {
	if !p.decided {
		p.decided = true
		p.stream = isEventStream(p.Header().Get("Content-Type"))
		p.length = lengthDeclared(p.Header())
		if p.stream {
			p.rc.SetWriteDeadline(time.Time{})
		}
	}
	if !p.stream {
		p.rc.SetWriteDeadline(time.Now().Add(p.timeout))
	}
}

// over closes the writer to whoever still holds it, whatever way the
// handler ended
func (p *progressWriter) over() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ended = true
}

// errEnded is what a write or a flush gets after the handler returned, from
// a goroutine it left behind. net/http says a ResponseWriter may not be used
// then, and means it: its Flush dereferences a buffer it has given back (a
// nil pointer panic that ends the process, seen in the test of this), its
// Write goes into a buffer another response may hold. So nothing is passed
// on, no deadline is armed and no socket option changes.
var errEnded = errors.New("borgo: the response was written to after its handler returned")

// lull is the time between two writes: on HTTP/2 no deadline stands in it.
// An event stream is left alone: the deadline on it is its own - borgo.SSE
// arms ten seconds around each of its writes and the flush after them - and
// clearing it here, after the write and before that flush, left a stream to
// a client that stopped reading with nothing to end it
func (p *progressWriter) lull() {
	if p.timer && !p.taken && p.failed == nil && !(p.decided && p.stream) {
		p.rc.SetWriteDeadline(time.Time{})
	}
}

func (p *progressWriter) WriteHeader(code int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ended {
		return
	}
	// a 1xx is not the response: the content type that decides is not set yet
	if code >= 200 {
		p.progress()
	}
	p.ResponseWriter.WriteHeader(code)
	p.lull()
}

func (p *progressWriter) Write(b []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.failed != nil {
		return 0, p.failed
	}
	if p.ended {
		return 0, errEnded
	}
	p.progress()
	// these bytes may wait in net/http's buffer and go out with the next
	// piece of a file: that piece has the whole timeout (hijack.go sendPiece)
	p.kernelPiece = false
	if p.committed || p.written+int64(len(b)) > headerBuffer {
		p.cutIsReset()
	}
	n, err := p.ResponseWriter.Write(b)
	p.wrote(int64(n), false)
	if err != nil {
		p.fail(err)
	}
	p.lull()
	return n, err
}

// headerBuffer is net/http's bufferBeforeChunkingSize: what a handler may
// write before net/http sends the header. A response that ends within it,
// unflushed, is given its Content-Length by net/http; one byte more, a
// flush, or 512 bytes of a file (http.response.ReadFrom, its sniff) and the
// header has gone without one. Read in net/http's server.go of Go 1.27, and
// held by TestTheDeadlineWriterChangesNoByteOfAResponseThatEndsWell: a
// different number in a later Go fails that test at 2048 and 2049 bytes.
const (
	headerBuffer = 2048
	sniffedFile  = 512
)

// wrote counts what net/http took, to know when it has sent the header
func (p *progressWriter) wrote(n int64, file bool) {
	p.written += n
	if p.written > headerBuffer || (file && n >= sniffedFile) {
		p.committed = true
	}
}

// cutIsReset is called before a write that sends, or may send, the header
// of an HTTP/1.0 response with no declared length on plain TCP: a body that
// ends where the connection closes. net/http closes the connection in
// order inside a write that fails, and after a panic: the client would read
// half a body as a whole one. So from the header on the connection closes
// with a reset (SO_LINGER 0), and end takes that back when the handler has
// returned and the last byte has been flushed. One socket option at each
// end of such a response, none for any other: a response net/http gives a
// length to, HTTP/1.1, a HEAD, TLS, HTTP/2 are not touched.
func (p *progressWriter) cutIsReset() {
	if p.reset || !p.closeEnds || p.length || p.stream || p.taken {
		return
	}
	if tcp, ok := p.conn.(*net.TCPConn); ok && tcp.SetLinger(0) == nil {
		p.reset = true
	}
}

// orderly takes the reset back: the connection closes in order again
func (p *progressWriter) orderly() {
	if tcp, ok := p.conn.(*net.TCPConn); ok && p.reset {
		// an error here is a connection already closed: nothing to take back
		tcp.SetLinger(-1)
		p.reset = false
	}
}

// end is the handler's return. What net/http still holds - the header of a
// response never flushed, the last bytes, the last chunk - goes out after
// it, and has a whole timeout from now: the deadline of the last write may
// be long past, and it bounds a client that does not read, never a handler
// that took its time. Where the reset is on, that flush is made here, while
// a failure still resets, and then the close is orderly again. After it the
// writer arms nothing and changes no socket option, whoever still writes.
// It is not reached after a panic.
func (p *progressWriter) end() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ended = true
	if p.failed != nil || p.taken {
		return
	}
	if !p.decided || !p.stream {
		p.rc.SetWriteDeadline(time.Now().Add(p.timeout))
	}
	if !p.reset {
		return
	}
	if !p.committed {
		// the write that might have sent the header did not: net/http
		// still gives this response its length
		p.orderly()
		return
	}
	if err := http.NewResponseController(p.ResponseWriter).Flush(); err == nil || notOfTheConnection(err) {
		p.orderly()
	}
}

// notOfTheConnection reports an error a write returns for what the handler
// did - a body on a 304, more than the declared length - with the
// connection as sound as before
func notOfTheConnection(err error) bool {
	return errors.Is(err, http.ErrBodyNotAllowed) || errors.Is(err, http.ErrContentLength) || errors.Is(err, http.ErrHijacked) || errors.Is(err, http.ErrNotSupported)
}

// fail ends the response at its first write that failed. A file sent by the
// kernel leaves no error behind in net/http's buffers, and progress() armed
// a fresh deadline: a handler that did not look at the error sent its next
// bytes after a hole. So the failure is kept and every later write returns
// it; and the deadline is left over, so that what net/http writes at the
// end - the last chunk - fails too and the connection is not used again.
// The connection is not closed here: net/http closes it, and the framing
// shows the cut - a body shorter than its length, no last chunk, or the
// reset of cutIsReset.
func (p *progressWriter) fail(err error) {
	if p.failed != nil || err == nil || notOfTheConnection(err) {
		return
	}
	p.failed = err
	if p.taken {
		return
	}
	p.rc.SetWriteDeadline(time.Unix(1, 0))
}

// cut marks the response failed from outside a write: the recovery of a
// panic that came after part of the body (borgo.go recoverMiddleware)
func (p *progressWriter) cut(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.fail(err)
}

func (p *progressWriter) FlushError() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.taken {
		return http.ErrHijacked
	}
	if p.failed != nil {
		return p.failed
	}
	if p.ended {
		return errEnded
	}
	p.progress()
	p.cutIsReset()
	err := http.NewResponseController(p.ResponseWriter).Flush()
	if err == nil {
		p.committed = true
	} else {
		p.fail(err)
	}
	p.lull()
	return err
}

func (p *progressWriter) Flush() { p.FlushError() }

// ResponseController reaches the connection through here: SetReadDeadline,
// EnableFullDuplex. Hijack has a method of its own: hijack.go
func (p *progressWriter) Unwrap() http.ResponseWriter { return p.ResponseWriter }

// defaultMaxBodiesPerClient is BORGO_MAX_BODIES_PER_CLIENT's default: how
// many requests with a body one client address has being read or handled at
// once. A form, an upload, an api call each take one for as long as they
// last; an office behind one address posts a few at a time. Before 1.4.2
// nothing counted them, and three thousand bodies trickled from one address
// held half a site's memory (found in the attack round).
const defaultMaxBodiesPerClient = 64

var clientBodies = func() *clientCap {
	n, _ := connCapFromEnv("BORGO_MAX_BODIES_PER_CLIENT", defaultMaxBodiesPerClient)
	return newClientCap(n)
}()

// minBodyProgress is the progress that moves a body's read deadline: a
// KiB. Any byte used to move it, so a body that trickled a byte every few
// seconds was never cut; now one that sends less than this in a read
// timeout is cut at it, as one that sends nothing is.
const minBodyProgress = 1024

// hasBody reports a request that has a body to send. Over HTTP/1.1 a request
// without one has http.NoBody; over HTTP/2 net/http hands every handler a
// body object, GET included, and what tells them apart is the length: 0 for
// a stream that ended with its headers, the declared length for one that
// declared it, -1 for one still open that declared none.
func hasBody(r *http.Request) bool {
	return r.Body != nil && r.Body != http.NoBody && r.ContentLength != 0
}
