package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// What waits for its client's share is served in the order it came: a request
// used to look again every 20 ms, one that arrived later took the place it was
// waiting for, and with 64 requests at once from one address - an office, a
// school, a proxy nobody named - some never found one and were answered 503.

func requestOf(ctx context.Context, addr string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx)
	r.RemoteAddr = addr
	return r
}

func TestAPlaceGoesToTheRequestThatWaitedForIt(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := newClientCap(1)
		r := requestOf(t.Context(), "203.0.113.7:1000")
		first, ok := c.take(r)
		if !ok {
			t.Fatal("the first place was refused")
		}
		got := make(chan func(), 1)
		go func() {
			release, _ := c.takeWithin(r, 5*time.Second)
			got <- release
		}()
		synctest.Wait() // it is in the queue
		first()
		if _, ok := c.take(r); ok {
			t.Fatal("a request that came later took the place another was waiting for")
		}
		release := <-got
		if release == nil {
			t.Fatal("the one that waited was refused")
		}
		release()
		if len(c.held) != 0 || len(c.queue) != 0 {
			t.Fatalf("kept after the last place went back: %v %v", c.held, c.queue)
		}
	})
}

func TestNobodyIsStarvedOfTheirClientsShare(t *testing.T) {
	const places, visitors = 24, 64
	c := newClientCap(places)
	var most, refused, inside atomic.Int64
	end := time.Now().Add(1500 * time.Millisecond)
	var all sync.WaitGroup
	for range visitors {
		all.Go(func() {
			r := requestOf(t.Context(), "203.0.113.7:1000")
			for time.Now().Before(end) {
				release, ok := c.takeWithin(r, time.Second)
				if !ok {
					refused.Add(1)
					continue
				}
				if n := inside.Add(1); n > most.Load() {
					most.Store(n)
				}
				time.Sleep(time.Millisecond)
				inside.Add(-1)
				release()
			}
		})
	}
	all.Wait()
	if refused.Load() != 0 {
		t.Fatalf("%d requests were refused with a share that turned over all the time", refused.Load())
	}
	if most.Load() > places {
		t.Fatalf("%d held at once, of %d", most.Load(), places)
	}
	if len(c.held) != 0 || len(c.queue) != 0 {
		t.Fatalf("kept after the last place went back: %v %v", c.held, c.queue)
	}
}

func TestOneThatStopsWaitingLosesNoPlace(t *testing.T) {
	c := newClientCap(1)
	r := requestOf(t.Context(), "203.0.113.7:1000")
	// given up over and over, just as the place comes free: whoever has it by
	// then gives it back or keeps it, and none is lost
	for range 300 {
		held, ok := c.take(r)
		if !ok {
			t.Fatal("a place was lost")
		}
		ctx, leave := context.WithCancel(t.Context())
		var both sync.WaitGroup
		both.Go(func() {
			if release, ok := c.takeWithin(requestOf(ctx, "203.0.113.7:1000"), time.Millisecond); ok {
				release()
			}
		})
		both.Go(leave)
		both.Go(held)
		both.Wait()
	}
	if len(c.held) != 0 || len(c.queue) != 0 {
		t.Fatalf("kept after the last place went back: %v %v", c.held, c.queue)
	}
}

func TestOneClientsQueueIsNotAnothers(t *testing.T) {
	c := newClientCap(1)
	if _, ok := c.take(requestOf(t.Context(), "203.0.113.7:1000")); !ok {
		t.Fatal("refused")
	}
	if _, ok := c.takeWithin(requestOf(t.Context(), "203.0.113.7:1001"), 30*time.Millisecond); ok {
		t.Fatal("a second place of one")
	}
	if _, ok := c.takeWithin(requestOf(t.Context(), "198.51.100.9:1000"), 0); !ok {
		t.Fatal("another client waited for this one's place")
	}
}

// The render of a shared copy waits in the same queue as the pages of its
// client: one that only looked in from time to time would never find a place
// that is handed from one waiting page to the next
func TestTheRenderOfACopyHasItsTurnAmongThePages(t *testing.T) {
	i := newIsr(nil, nil, func(string) {})
	i.share = newClientCap(2)
	i.render = func(*http.Request) (int, http.Header, string, error) { return 200, nil, "drawn", nil }
	ctx, stop := context.WithCancel(t.Context())
	var pages sync.WaitGroup
	for range 12 {
		pages.Go(func() {
			r := requestOf(ctx, "203.0.113.7:1000")
			for ctx.Err() == nil {
				if release, ok := i.share.takeWithin(r, time.Second); ok {
					time.Sleep(2 * time.Millisecond)
					release()
				}
			}
		})
	}
	time.Sleep(50 * time.Millisecond)
	for range 10 {
		meta := &flightMeta{waiting: 1, done: make(chan struct{}), clients: map[string]bool{ByClient(requestOf(ctx, "203.0.113.7:1000")): true}}
		began := time.Now()
		if _, _, body, err := i.renderFor("/", meta, false, nil); err != nil || body != "drawn" {
			t.Fatalf("the copy found no place in %s: %v", time.Since(began), err)
		}
		if took := time.Since(began); took >= shareWait {
			t.Errorf("the copy waited %s", took)
		}
	}
	stop()
	pages.Wait()
	if len(i.share.held) != 0 || len(i.share.queue) != 0 {
		t.Fatalf("kept after the last place went back: %v %v", i.share.held, i.share.queue)
	}
}

// a copy waits in the queues of several clients at once: the place it is given
// is taken from that moment, so it is told then, and not at its next look
func TestAPlaceGivenWakesWhoWaitsForSeveral(t *testing.T) {
	c := newClientCap(1)
	first := c.ask("office", nil)
	wake := make(chan struct{}, 1)
	second := c.ask("office", wake)
	select {
	case <-wake:
		t.Fatal("told before there was a place")
	default:
	}
	first.drop()
	select {
	case <-wake:
	default:
		t.Fatal("the place was given, and nobody was told")
	}
	if !second.has() {
		t.Fatal("told, and the place is not its own")
	}
	second.drop()
}

func TestATurnGivenUpTwiceGivesNothingBack(t *testing.T) {
	c := newClientCap(1)
	first := c.ask("office", nil)
	second := c.ask("office", nil)
	second.drop()
	second.drop()
	if third := c.ask("office", nil); third.has() {
		t.Fatal("two places where the share is one")
	} else {
		third.drop()
	}
	first.drop()
	first.drop()
	if len(c.held) != 0 || len(c.queue) != 0 {
		t.Fatalf("left behind: held %v, queue %d", c.held, len(c.queue))
	}
}
