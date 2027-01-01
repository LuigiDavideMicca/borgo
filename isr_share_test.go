package borgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The page cache's own renders go on when whoever asked has left: the copy is
// for the next visitor. One client that asked for many addresses and hung up at
// once held every place of the render service with them, for as long as the pages
// took, and everybody else's page was a 503.

// keptPages is a render service of kept pages: those under /slow wait to be let
// go, and every one of them can be told to fail
type keptPages struct {
	url     *url.URL
	mu      sync.Mutex
	release chan struct{}
	slow    atomic.Int32
	asked   atomic.Int32
}

func newKeptPages(t *testing.T) *keptPages {
	t.Helper()
	k := &keptPages{release: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/news", "seconds": 1}, {"pattern": "/slow/:id", "seconds": 60}}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if strings.HasPrefix(r.URL.Path, "/slow/") {
			k.slow.Add(1)
			defer k.slow.Add(-1)
			k.mu.Lock()
			held := k.release
			k.mu.Unlock()
			select {
			case <-held:
			case <-time.After(20 * time.Second):
			}
		} else if r.Header.Get(sharedRenderHeader) == "1" {
			k.asked.Add(1)
		}
		io.WriteString(w, "<html>"+r.URL.Path+"</html>")
	}))
	t.Cleanup(server.Close)
	k.url, _ = url.Parse(server.URL)
	return k
}

func (k *keptPages) letGo() {
	k.mu.Lock()
	defer k.mu.Unlock()
	close(k.release)
	k.release = make(chan struct{})
}

// until waits for what a test was led to expect
func until(t *testing.T, what string, is func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !is(); time.Sleep(2 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("never came to be: %s", what)
		}
	}
}

func askFrom(front http.Handler, ctx context.Context, client, target string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", target, nil).WithContext(ctx)
	r.Host = "app.example"
	r.RemoteAddr = client + ":4000"
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	return w
}

const (
	greedy = "192.0.2.1"
	other  = "192.0.2.2"
)

// leaves asks for n slow kept pages, each an address of its own, and hangs up
// on all once the render service has those that find a place
func leaves(t *testing.T, k *keptPages, front http.Handler, from, n, places int) {
	t.Helper()
	ctx, hangUp := context.WithCancel(context.Background())
	var asked sync.WaitGroup
	for id := range n {
		asked.Go(func() { askFrom(front, ctx, greedy, fmt.Sprintf("/slow/%d", from+id)) })
	}
	until(t, "the renders that find a place", func() bool { return int(k.slow.Load()) >= min(n, places) })
	time.Sleep(150 * time.Millisecond) // and the others, which wait
	hangUp()
	asked.Wait()
}

func TestAClientThatLeftManyKeptPagesHoldsItsShareOfTheRendersAndNoMore(t *testing.T) {
	k := newKeptPages(t)
	const places = 32
	share := int(inflightPerClient(places))
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: places, renderWait: 50 * time.Millisecond, isr: newIsr(nil, nil, func(string) {})}, k.url, testInternalKey, 30*time.Second)
	askFrom(front, context.Background(), other, "/news")
	leaves(t, k, front, 0, 3*places, share)
	until(t, "the renders of the client that left", func() bool { return int(k.slow.Load()) >= share })
	time.Sleep(100 * time.Millisecond)
	if n := int(k.slow.Load()); n != share {
		t.Errorf("one client that left holds %d renders of the %d there are, and its share is %d", n, places, share)
	}
	// another client, for a page nobody has a copy of
	if w := askFrom(front, context.Background(), other, "/plain"); w.Code != 200 {
		t.Errorf("another client's page: %d", w.Code)
	}
	// what it left is made for whoever comes next, and its places are free again
	k.letGo()
	until(t, "the end of the renders", func() bool { return k.slow.Load() == 0 })
	if w := askFrom(front, context.Background(), greedy, "/slow/x"); w.Code != 200 && w.Code != http.StatusServiceUnavailable {
		t.Errorf("the client itself, later: %d", w.Code)
	}
}

// The first of those who wait for a copy may be at its share: the copy is made
// in the share of another of them, and nobody is refused for the first one's
func TestACopyManyWaitForIsMadeInTheShareOfAnyOfThem(t *testing.T) {
	k := newKeptPages(t)
	const places = 32
	share := int(inflightPerClient(places))
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: places, renderWait: 50 * time.Millisecond, isr: pages}, k.url, testInternalKey, 30*time.Second)
	askFrom(front, context.Background(), other, "/news") // the routes
	leaves(t, k, front, 0, share, share)
	until(t, "the client at its share", func() bool { return int(k.slow.Load()) == share })
	setFrontIsr(pages)
	defer setFrontIsr(nil)
	if err := Revalidate("/news"); err != nil {
		t.Fatal(err)
	}

	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- askFrom(front, context.Background(), greedy, "/news") }()
	until(t, "the flight of the first", func() bool {
		pages.mu.Lock()
		defer pages.mu.Unlock()
		return len(pages.inflight) == share+1
	})
	before := k.asked.Load()
	began := time.Now()
	if w := askFrom(front, context.Background(), other, "/news"); w.Code != 200 || w.Header().Get(cacheStateHeader) != "miss" {
		t.Errorf("the second to ask: %d %q", w.Code, w.Header().Get(cacheStateHeader))
	}
	if took := time.Since(began); took >= shareWait {
		t.Errorf("the second to ask waited %s for a share it had", took)
	}
	if w := <-first; w.Code != 200 {
		t.Errorf("the first to ask: %d", w.Code)
	}
	if n := k.asked.Load() - before; n != 1 {
		t.Errorf("%d renders of the one page", n)
	}
	k.letGo()
}

// A copy that is stale serves while there is no place for the next one. That is
// no failure of the page: nothing is logged, nothing is remembered, and the
// next visit with a place makes it
func TestAStaleCopyServesWhileItsClientIsAtItsShare(t *testing.T) {
	k := newKeptPages(t)
	const places = 32
	share := int(inflightPerClient(places))
	var mu sync.Mutex
	var lines []string
	pages := newIsr(nil, nil, func(line string) { mu.Lock(); lines = append(lines, line); mu.Unlock() })
	var ahead atomic.Int64
	pages.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: places, renderWait: 50 * time.Millisecond, isr: pages}, k.url, testInternalKey, 30*time.Second)
	askFrom(front, context.Background(), greedy, "/news")
	leaves(t, k, front, 0, share, share)
	until(t, "the client at its share", func() bool { return int(k.slow.Load()) == share })
	made := k.asked.Load()
	ahead.Store(int64(5 * time.Second))
	idle := func() bool {
		pages.mu.Lock()
		defer pages.mu.Unlock()
		return len(pages.inflight) == share
	}
	for range 2 {
		if w := askFrom(front, context.Background(), greedy, "/news"); w.Code != 200 || w.Header().Get(cacheStateHeader) != "stale" {
			t.Fatalf("at its share: %d %q", w.Code, w.Header().Get(cacheStateHeader))
		}
		until(t, "the regeneration given up", idle)
	}
	if n := k.asked.Load(); n != made {
		t.Errorf("%d renders past the share", n-made)
	}
	mu.Lock()
	for _, line := range lines {
		if strings.Contains(line, "/news") {
			t.Errorf("said of the page: %s", line)
		}
	}
	mu.Unlock()
	pages.mu.Lock()
	if len(pages.refused) != 0 {
		t.Errorf("remembered against the page: %v", pages.refused)
	}
	pages.mu.Unlock()
	k.letGo()
	until(t, "a new copy", func() bool {
		return askFrom(front, context.Background(), greedy, "/news").Header().Get(cacheStateHeader) == "hit"
	})
}

// The render service counts by it what goes on when a visitor has left: it is
// the front's word, whatever the client sends under the name
func TestTheFrontSaysWhoseAPageRequestIs(t *testing.T) {
	var rendered http.Header
	renderer := fakeRenderer(t, &rendered)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{}, u, testInternalKey, testRenderWait)
	for from, want := range map[string]string{"192.0.2.7:9": "192.0.2.7", "[2001:db8:1:2:3::4]:9": ByClient(&http.Request{RemoteAddr: "[2001:db8:1:2:ffff::1]:80"})} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = from
		r.Header.Set(clientHeader, "somebody else")
		front.ServeHTTP(httptest.NewRecorder(), r)
		if got := rendered.Values(clientHeader); len(got) != 1 || got[0] != want {
			t.Errorf("of %s: %q, want %q", from, got, want)
		}
	}
	if anonymised(func() *http.Request {
		r := httptest.NewRequest("GET", "/", nil)
		dropStatedNames(r)
		return r
	}()).Header.Get(clientHeader) != "" {
		t.Error("a shared render says a client")
	}
}

// It counts by the number the front goes by, which an environment of its own may
// not tell it; and a visitor's word for it is not taken, nor one where there is none
func TestTheFrontSaysHowManyOfOneClientItHasInFlight(t *testing.T) {
	var rendered http.Header
	renderer := fakeRenderer(t, &rendered)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	before := processMaxRenders.Load()
	defer processMaxRenders.Store(before)
	for _, c := range []struct {
		renders int
		want    string
	}{{64, "24"}, {200, "58"}, {2, "1"}, {1, "1"}, {0, ""}} {
		setMaxRenders(c.renders)
		front := newFrontHandler(http.NotFoundHandler(), frontOptions{}, u, testInternalKey, testRenderWait)
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set(clientShareHeader, "9999")
		front.ServeHTTP(httptest.NewRecorder(), r)
		if got := strings.Join(rendered.Values(clientShareHeader), ","); got != c.want {
			t.Errorf("BORGO_MAX_RENDERS=%d: %q, want %q", c.renders, got, c.want)
		}
	}
}

// However low the limit is set, one client leaves a place to another; the render
// service counts by the same numbers (visits.test.ts)
func TestOneClientNeverHasEveryPlaceOfTheRenders(t *testing.T) {
	for places, want := range map[int64]int64{2: 1, 3: 2, 4: 3, 8: 7, 10: 9, 11: 10, 12: 11, 13: 12, 16: 12, 64: 24, 512: 136} {
		if got := placesPerClient(places); got != want {
			t.Errorf("of %d places one client has %d, want %d", places, got, want)
		}
	}
	for _, places := range []int{2, 8, 11} {
		hold := make(chan struct{})
		var running atomic.Int32
		renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/slow") {
				running.Add(1)
				<-hold
			}
			fmt.Fprint(w, "drawn")
		}))
		u, _ := url.Parse(renderer.URL)
		front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: places, renderWait: 50 * time.Millisecond}, u, testInternalKey, 10*time.Second)
		get := func(path, from string) int {
			r := httptest.NewRequest("GET", path, nil)
			r.RemoteAddr = from
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			return w.Code
		}
		var all sync.WaitGroup
		for range places * 2 {
			all.Go(func() { get("/slow", "192.0.2.1:1") })
		}
		for end := time.Now().Add(5 * time.Second); int(running.Load()) < places-1 && time.Now().Before(end); {
			time.Sleep(5 * time.Millisecond)
		}
		time.Sleep(20 * time.Millisecond)
		if got := int(running.Load()); got != places-1 {
			t.Errorf("of %d places one client holds %d", places, got)
		}
		if code := get("/other", "192.0.2.2:1"); code != 200 {
			t.Errorf("of %d places none was left to another client: %d", places, code)
		}
		close(hold)
		all.Wait()
		renderer.Close()
	}
}

// A copy nobody waits for, whose client is at its share, is given up; whoever
// asks for it from that moment has a render of their own to wait for, and is not
// told that somebody else had no room. The flight's goroutine takes the lock
// again only later, and until then it was still there to be joined
func TestAFlightThatGivesUpIsJoinedByNobody(t *testing.T) {
	i := newIsr(func(*http.Request) (int, http.Header, string, error) { return 200, nil, "", nil }, nil, func(string) {})
	i.share = newClientCap(1)
	release, _ := i.share.takeKey("192.0.2.1", 1)
	defer release()
	r := httptest.NewRequest("GET", "/news", nil)
	r.RemoteAddr = "192.0.2.1:9"
	flight := &flightMeta{done: make(chan struct{})}
	i.mu.Lock()
	i.inflight["/news"] = flight
	i.joined(flight, r)
	i.mu.Unlock()
	if _, _, _, err := i.renderFor("/news", flight, false, r); !errors.Is(err, errRendersBusy) {
		t.Fatalf("given up with %v", err)
	}
	// its goroutine has not come back to the lock yet
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.inflight["/news"] != nil {
		t.Error("the flight that gave up is there to be joined")
	}
	// one that somebody joined and that found room is still everybody's
	other := &flightMeta{done: make(chan struct{}), clients: map[string]bool{"192.0.2.1": true, "192.0.2.2": true}}
	i.inflight["/news"] = other
	i.mu.Unlock()
	_, _, _, err := i.renderFor("/news", other, false, r)
	i.mu.Lock()
	if err != nil || i.inflight["/news"] != other {
		t.Errorf("a flight with room: %v, still there: %v", err, i.inflight["/news"] == other)
	}
}
