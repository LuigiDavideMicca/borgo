package borgo

import (
	"bytes"
	"context"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

// an open stream, its request under a server and a cancellable context, as
// net/http hands one to a handler; the cancel is the client leaving
func openWatchedStream(t testing.TB, srv *http.Server) (*SSEStream, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.WithValue(context.Background(), http.ServerContextKey, srv))
	r := httptest.NewRequest("GET", "/api/events", nil).WithContext(ctx)
	stream, err := SSE(httptest.NewRecorder(), r)
	if err != nil {
		t.Fatal(err)
	}
	return stream, cancel
}

// An open stream used to hold a goroutine of its own beside the handler's,
// parked on the request, the shutdown latch and the stream's end: 8 KiB of
// stack per stream on Windows, 2 on Linux, for a select. The request's
// context and the latch now call the stream's end themselves, and the
// three ways a stream ends still end it, each once, with its place given
// back.
func TestAnOpenStreamHoldsNoGoroutineOfItsOwn(t *testing.T) {
	srv := &http.Server{}
	defer armStreamShutdown(srv)()
	room := withRoomFor(t, sseStreams, 300)

	baseline := streamGoroutineBaseline(t)
	var streams []*SSEStream
	var cancels []context.CancelFunc
	for i := 0; i < 300; i++ {
		s, cancel := openWatchedStream(t, srv)
		streams, cancels = append(streams, s), append(cancels, cancel)
	}
	if n := runtime.NumGoroutine(); n > baseline+goroutineTolerance {
		t.Fatalf("300 open streams hold %d goroutines beyond the handlers'", n-baseline)
	}

	// the client leaving ends its stream
	cancels[0]()
	waitFor(t, func() bool { return isClosed(streams[0].Done()) }, "the stream whose client left to end")
	// Close ends its stream, and the others stay open
	streams[1].Close()
	if !isClosed(streams[1].Done()) || isClosed(streams[2].Done()) {
		t.Fatal("Close ended the wrong streams")
	}
	// a shutdown ends the rest
	l, _ := streamLatches.Load(srv)
	l.(*streamLatch).trip()
	for i, s := range streams {
		if !isClosed(s.Done()) {
			t.Fatalf("stream %d outlived the shutdown", i)
		}
	}
	for _, cancel := range cancels {
		cancel()
	}
	waitFor(t, heldIs(sseStreams, room), "every stream's place to come back")
}

// a stream that ended from the handler's side leaves nothing registered on
// the server's latch: a server that never stops would otherwise keep every
// stream it ever served
func TestAnEndedStreamLeavesNothingOnTheLatch(t *testing.T) {
	srv := &http.Server{}
	defer armStreamShutdown(srv)()
	for i := 0; i < 50; i++ {
		s, cancel := openWatchedStream(t, srv)
		if i%2 == 0 {
			s.Close()
		} else {
			cancel()
			waitFor(t, func() bool { return isClosed(s.Done()) }, "the stream to end")
		}
		cancel()
	}
	l, _ := streamLatches.Load(srv)
	// a stream says it is over before it takes its name off
	waitFor(t, func() bool { return l.(*streamLatch).waiting() == 0 }, "the ended streams to leave the latch")
}

// a request whose context is already over opens a stream that is already
// ended, as the watcher's first select used to make it
func TestAStreamOpenedOnAGoneClientIsOver(t *testing.T) {
	srv := &http.Server{}
	defer armStreamShutdown(srv)()
	ctx, cancel := context.WithCancel(context.WithValue(context.Background(), http.ServerContextKey, srv))
	cancel()
	stream, err := SSE(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil).WithContext(ctx))
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return isClosed(stream.Done()) }, "the stream of a gone client to end")
}

// what an open stream costs the process while it waits: goroutines and
// stack per stream, reported as metrics, opening and closing a thousand
func BenchmarkSSEOpenStreams(b *testing.B) {
	srv := &http.Server{}
	defer armStreamShutdown(srv)()
	const open = 1000
	var goroutines, stack float64
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		runtime.GC()
		var before runtime.MemStats
		runtime.ReadMemStats(&before)
		g0 := runtime.NumGoroutine()
		streams := make([]*SSEStream, 0, open)
		cancels := make([]context.CancelFunc, 0, open)
		for j := 0; j < open; j++ {
			s, cancel := openWatchedStream(b, srv)
			streams, cancels = append(streams, s), append(cancels, cancel)
		}
		// give a watcher the chance to have started and parked
		time.Sleep(time.Millisecond)
		var after runtime.MemStats
		runtime.ReadMemStats(&after)
		goroutines += float64(runtime.NumGoroutine()-g0) / open
		stack += float64(int64(after.StackInuse)-int64(before.StackInuse)) / open
		for j := range streams {
			streams[j].Close()
			cancels[j]()
		}
	}
	b.ReportMetric(goroutines/float64(b.N), "goroutines/stream")
	b.ReportMetric(stack/float64(b.N), "stackB/stream")
}

// A writer that cannot take a deadline - a middleware's wrapper without
// Unwrap - left every frame unbounded without a word. It is said once per
// process, and the stream still works.
func TestAStreamWhoseWritesTakeNoDeadlineSaysSoOnce(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	streamDeadlineNoted.Store(false)
	t.Cleanup(func() { streamDeadlineNoted.Store(false) })

	srv := &http.Server{}
	defer armStreamShutdown(srv)()
	// a recorder has no connection under it: SetWriteDeadline is refused
	for i := 0; i < 2; i++ {
		stream, cancel := openWatchedStream(t, srv)
		for j := 0; j < 3; j++ {
			if err := stream.Send("tick", j); err != nil {
				t.Fatal(err)
			}
		}
		stream.Close()
		cancel()
	}
	if n := strings.Count(logged.String(), "cannot be given a deadline"); n != 1 {
		t.Fatalf("said %d times: %q", n, logged.String())
	}
}

// a handler that asks for the signal after the shutdown rang it - a websocket
// whose 101 went out as the server began to stop - was given one of its own,
// which nothing would ever ring: its client was never told to go elsewhere
func TestTheShutdownSignalIsStillRungForWhoAsksLate(t *testing.T) {
	for name, stop := range map[string]func(srv *http.Server, disarm func()){
		"after Shutdown":      func(srv *http.Server, _ func()) { srv.Shutdown(context.Background()) },
		"after the run ended": func(_ *http.Server, disarm func()) { disarm() },
	} {
		t.Run(name, func(t *testing.T) {
			srv := &http.Server{}
			disarm := armStreamShutdown(srv)
			r := httptest.NewRequest("GET", "/ws", nil)
			r = r.WithContext(context.WithValue(r.Context(), http.ServerContextKey, srv))
			early := shutdownSignal(r)
			stop(srv, disarm)
			// net/http runs its hooks on goroutines of their own
			waitFor(t, func() bool { return isClosed(early) }, "the signal to ring")
			// what the hook did after ringing it is over too
			time.Sleep(20 * time.Millisecond)
			if !isClosed(shutdownSignal(r)) {
				t.Fatal("a signal asked for after the shutdown is one that never rings")
			}
		})
	}
}
