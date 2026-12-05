package borgo

import (
	"net/http"
	"sync"
	"testing"
	"time"
)

// A stream that opens in the very moment the server stops. The watch on the
// shutdown latch is armed before the first byte goes out, because that byte
// is what tells the other side the stream exists: armed after it, a stop
// that fell between the two found nothing to end, and the stream held its
// connection for the whole grace period. Each round stops the server at
// the instant its client has seen the first byte, many streams at once.
func TestStreamsOpenedAsTheServerStopsAllEnd(t *testing.T) {
	const rounds, streams = 25, 8
	for round := 0; round < rounds; round++ {
		var returned sync.WaitGroup
		returned.Add(streams)
		srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer returned.Done()
			pingStream(w, r)
		})}
		armStreamShutdown(srv)
		address := serveOn(t, srv)

		var first sync.WaitGroup
		first.Add(streams)
		bodies := make(chan *http.Response, streams)
		for i := 0; i < streams; i++ {
			go func() {
				res, err := http.Get(address)
				if err != nil {
					first.Done()
					returned.Done()
					return
				}
				// the first byte: the stream exists, as far as its client knows
				one := make([]byte, 1)
				res.Body.Read(one)
				bodies <- res
				first.Done()
			}()
		}
		first.Wait()
		start := time.Now()
		shutdown(srv, 10*time.Second)
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Fatalf("round %d: shutdown waited %v on streams that had just opened", round, elapsed)
		}
		done := make(chan struct{})
		go func() { returned.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatalf("round %d: a stream opened as the server stopped never ended", round)
		}
		close(bodies)
		for res := range bodies {
			res.Body.Close()
		}
	}
}
