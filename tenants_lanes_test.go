package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A name moves from a to b while a request for it, decided as a's, is on its
// way. a still has its kept page, for its other name, and that request is
// answered with it: a cdn told to keep it would have a's page under b's name.
func TestACdnIsNotToldToKeepAPageDecidedBeforeAForgetTenant(t *testing.T) {
	s := withShops(t)
	dropTenants()
	var hold atomic.Pointer[chan struct{}]
	answered := make(chan struct{}, 1)
	HandleTenants(func(ctx context.Context, host string) (shop, error) {
		said, err := s.ask(ctx, host)
		if wait := hold.Load(); wait != nil {
			answered <- struct{}{}
			<-*wait
		}
		return said, err
	})
	pages := newIsr(nil, nil, func(string) {})
	prev := localIsr()
	setFrontIsr(pages)
	t.Cleanup(func() { setFrontIsr(prev) })
	front, _ := tenantFront(t, frontOptions{isr: pages, cdn: true, ownCSP: true})
	hostGet(t, front, "GET", "www.a.example", "/news") // the route table
	hostGet(t, front, "GET", "www.a.example", "/news")
	if said := hostGet(t, front, "GET", "www.a.example", "/news").Header(); !strings.Contains(said.Get("Cache-Control"), "s-maxage") || said.Get(cacheStateHeader) != "hit" {
		t.Fatalf("a's page is not one a cdn keeps, and nothing would be proved: %v", said)
	}
	wait := make(chan struct{})
	hold.Store(&wait)
	got := make(chan *httptest.ResponseRecorder, 1)
	go func() { got <- hostGet(t, front, "GET", "a.example", "/news") }()
	<-answered
	hold.Store(nil)
	s.set("a.example", "b")
	if err := ForgetTenant("a.example"); err != nil {
		t.Fatal(err)
	}
	close(wait)
	w := <-got
	if !strings.Contains(w.Body.String(), "id=a ") || w.Header().Get(cacheStateHeader) != "hit" {
		t.Fatalf("the request was to be answered with a's kept page: %v %q", w.Header(), w.Body)
	}
	if said := w.Header().Get("Cache-Control"); strings.Contains(said, "s-maxage") || strings.Contains(said, "public") {
		t.Errorf("a cdn may keep a's page under a name that is b's: %q", said)
	}
}

func resolveWithin(t *testing.T, host, client string, wait time.Duration) error {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), wait)
	defer stop()
	_, err := tenants.Load().resolve(ctx, host, client)
	return err
}

// Every place for names never seen is taken, and a tenant that was served a
// moment ago is asked about again at once.
func TestANameThatHadATenantDoesNotWaitWithTheNewOnes(t *testing.T) {
	withShops(t)
	if err := resolveWithin(t, "a.example", "one", 5*time.Second); err != nil {
		t.Fatal(err)
	}
	l := &tenants.Load().lanes
	for range tenantLooksAtOnce {
		if !l.fresh.take(time.Second) {
			t.Fatal("no place")
		}
	}
	ForgetTenant("a")
	if err := resolveWithin(t, "a.example", "one", 2*time.Second); err != nil {
		t.Errorf("a name that had a tenant: %v", err)
	}
	if err := resolveWithin(t, "b.example", "one", 200*time.Millisecond); err == nil {
		t.Error("the lane for new names was not full: nothing was proved")
	}
}

// The pages' slow lane is full of a flood, and the proxy that asks for a
// certificate, itself past its budget, has a slow lane of its own.
func TestAFloodOfPagesDoesNotHoldTheProxysQuestion(t *testing.T) {
	s := withShops(t)
	s.set("new.example", "new")
	key := strings.Repeat("k", 32)
	t.Setenv(tenantAskKeyEnv, key)
	l := &tenants.Load().lanes
	for range tenantMissesPerPeer {
		l.misses.failed(tenantAskClient)
		l.misses.failed("flood")
	}
	for range tenantLooksSlow {
		if !l.slow.take(time.Second) {
			t.Fatal("no place")
		}
	}
	ctx, stop := context.WithTimeout(t.Context(), 2*time.Second)
	defer stop()
	r := httptest.NewRequestWithContext(ctx, "GET", tenantAskPath+"?key="+key+"&domain=new.example", nil)
	r.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	serveTenantAsk(w, r, trustAll)
	if w.Code != http.StatusOK {
		t.Errorf("a new customer's certificate during a flood: %d", w.Code)
	}
	if err := resolveWithin(t, "b.example", "flood", 200*time.Millisecond); err == nil {
		t.Error("the pages' slow lane was not full: nothing was proved")
	}
}

// A flood asks for a customer's new name first. The question is in the
// flood's slow lane, and may be pushed out of it; a visitor from another
// address does not wait there with it.
func TestAVisitorDoesNotWaitInTheLaneOfAFlood(t *testing.T) {
	s := withShops(t)
	s.set("new.example", "new")
	s.set("later.example", "later")
	look := tenants.Load()
	l := &look.lanes
	spend := func() {
		for range tenantMissesPerPeer {
			l.misses.failed("flood")
		}
	}
	waits := func(lane *tenantLane, n int) {
		eventually(t, func() bool { lane.mu.Lock(); defer lane.mu.Unlock(); return len(lane.waiting) == n })
	}
	ask := func(host, client string) chan error {
		out := make(chan error, 1)
		go func() { out <- resolveWithin(t, host, client, 5*time.Second) }()
		return out
	}
	answered := func(what string, out chan error) {
		t.Helper()
		select {
		case err := <-out:
			if err != nil {
				t.Errorf("%s: %v", what, err)
			}
		case <-time.After(2 * time.Second):
			t.Errorf("%s: still waiting", what)
		}
	}
	for range tenantLooksSlow {
		if !l.slow.take(time.Second) {
			t.Fatal("no place")
		}
	}
	// the flood is within its budget when it asks for this one, and is not
	// when its turn comes: the visitor has joined by then
	for range tenantLooksAtOnce {
		if !l.fresh.take(time.Second) {
			t.Fatal("no place")
		}
	}
	first := ask("later.example", "flood")
	waits(l.fresh, 1)
	joined := ask("later.example", "one")
	time.Sleep(50 * time.Millisecond)
	spend()
	for range tenantLooksAtOnce {
		l.fresh.give()
	}
	answered("a visitor who joined before the flood was slow", joined)

	flood := ask("new.example", "flood")
	waits(l.slow, 2)
	calls := s.calls.Load()
	var all []chan error
	for range 20 {
		all = append(all, ask("new.example", "one"))
	}
	for _, out := range all {
		answered("a visitor who asks for what the flood asked for", out)
	}
	if n := s.calls.Load() - calls; n != 1 {
		t.Errorf("the app was asked %d times for 20 visitors, want once", n)
	}
	select {
	case err := <-flood:
		t.Errorf("the flood was answered out of its lane: %v", err)
	default:
	}
	// its turn comes, and it is answered as well
	for range tenantLooksSlow {
		l.slow.give()
	}
	answered("the flood, in its turn", flood)
	answered("the flood's first, in its turn", first)
}
