package borgo

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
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
			// HTTP/2 it carries other streams, and fail must not close it
			var conn net.Conn
			if r.ProtoMajor == 1 {
				conn, _ = r.Context().Value(publicConnKey{}).(net.Conn)
			}
			p := &progressWriter{ResponseWriter: w, rc: rc, timeout: srv.WriteTimeout, sendfile: sendfileUnderneath(r), conn: conn, closeEnds: !r.ProtoAtLeast(1, 1)}
			next.ServeHTTP(p, r)
			// what net/http still holds goes out here, where a failure can
			// still reset the connection (resetIfCut); not after a panic
			p.flushAtTheEnd()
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
	closeEnds       bool     // HTTP/1.0: with no length the body ends where the connection closes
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

func (p *progressWriter) WriteHeader(code int) {
	// a 1xx is not the response: the content type that decides is not set yet
	if code >= 200 {
		p.progress()
	}
	p.ResponseWriter.WriteHeader(code)
}

func (p *progressWriter) Write(b []byte) (int, error) {
	if p.failed != nil {
		return 0, p.failed
	}
	p.progress()
	// these bytes may wait in net/http's buffer and go out with the next
	// piece of a file: that piece has the whole timeout (hijack.go sendPiece)
	p.kernelPiece = false
	var n int
	err := p.resetIfCut(func() (err error) {
		n, err = p.ResponseWriter.Write(b)
		return err
	})
	if err != nil {
		p.fail(err)
	}
	return n, err
}

// resetIfCut runs one write of a body that ends where the connection closes
// - HTTP/1.0 with no length, on plain TCP - so that its failure closes the
// connection with a reset. net/http closes the connection itself, in order,
// inside the write that fails: what the client then reads is an end like any
// other, and half a body passes for a whole one. So the reset is asked for
// before the write and taken back after it, two socket options a write, for
// those responses alone.
func (p *progressWriter) resetIfCut(write func() error) error {
	tcp, ok := p.conn.(*net.TCPConn)
	if !ok || !p.closeEnds || p.length || p.stream || p.taken {
		return write()
	}
	tcp.SetLinger(0)
	err := write()
	if err == nil || notOfTheConnection(err) {
		tcp.SetLinger(-1)
	}
	return err
}

// notOfTheConnection reports an error a write returns for what the handler
// did - a body on a 304, more than the declared length - with the
// connection as sound as before
func notOfTheConnection(err error) bool {
	return errors.Is(err, http.ErrBodyNotAllowed) || errors.Is(err, http.ErrContentLength) || errors.Is(err, http.ErrHijacked) || errors.Is(err, http.ErrNotSupported)
}

func (p *progressWriter) flushAtTheEnd() {
	if _, tcp := p.conn.(*net.TCPConn); tcp && p.closeEnds && p.decided && !p.length && !p.stream && !p.taken && p.failed == nil {
		p.FlushError()
	}
}

// fail ends the response at its first write that failed. A file sent by the
// kernel leaves no error behind in net/http's buffers, and progress() armed
// a fresh deadline: a handler that did not look at the error sent its next
// bytes after a hole, and a response with no length then ended as if whole.
// So the failure is kept and every later write returns it; the deadline is
// left over, so that what net/http writes at the end - the last chunk -
// fails too; and a plain TCP connection is closed at once with a reset, the
// one signal a body that ends at the close can give.
func (p *progressWriter) fail(err error) {
	if p.failed != nil || err == nil || notOfTheConnection(err) {
		return
	}
	p.failed = err
	if p.taken {
		return
	}
	p.rc.SetWriteDeadline(time.Unix(1, 0))
	// plain HTTP/1 only: over TLS the connection kept is the TLS one, and
	// on HTTP/2 it carries other streams. Closed here and not left to
	// net/http, which may close its half first and wait: the client would
	// read a clean end in that wait
	if tcp, ok := p.conn.(*net.TCPConn); ok {
		tcp.SetLinger(0)
		tcp.Close()
	}
}

func (p *progressWriter) FlushError() error {
	if p.taken {
		return http.ErrHijacked
	}
	if p.failed != nil {
		return p.failed
	}
	p.progress()
	err := p.resetIfCut(http.NewResponseController(p.ResponseWriter).Flush)
	if err != nil {
		p.fail(err)
	}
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
