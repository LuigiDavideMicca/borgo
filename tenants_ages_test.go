package borgo

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// A tab open since before a tenant was removed, or its domain moved, hears
// nothing more of it: the hub's stream and one the app writes itself.
func TestAStreamDoesNotOutliveItsTenant(t *testing.T) {
	hub := NewSSEHub()
	defer hub.Close()
	var wrote atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w, r, ok := serveTenant(w, r, trustAll)
		if !ok {
			return
		}
		if r.URL.Path == "/hub" {
			hub.ServeHTTP(w, r)
			return
		}
		// a handler that looks at no Done, as an app may write one
		stream, err := SSE(w, r)
		for err == nil && r.Context().Err() == nil {
			if err = stream.Send("tick", 1); err == nil {
				wrote.Add(1)
			}
			time.Sleep(2 * time.Millisecond)
		}
	}))
	defer srv.Close()
	bus := func(names ...string) func() error {
		message, _ := json.Marshal(tenantMessage{V: 1, Forget: names})
		return func() error { return DeliverTenants(message) }
	}
	for name, c := range map[string]struct {
		forget func() error
		// by which name each was opened, and whether it ends
		ends map[string]bool
	}{
		"the tenant":                     {func() error { return ForgetTenant("a") }, map[string]bool{"a.example": true, "www.a.example": true, "b.example": false}},
		"one of its names":               {func() error { return ForgetTenant("www.a.example") }, map[string]bool{"a.example": false, "www.a.example": true, "b.example": false}},
		"the tenant, on another process": {bus("a"), map[string]bool{"a.example": true, "www.a.example": true, "b.example": false}},
		"a name, on another process":     {bus("a.example"), map[string]bool{"a.example": true, "www.a.example": false, "b.example": false}},
	} {
		withShops(t)
		type open struct {
			host, path string
			over       chan struct{}
		}
		var all []open
		ctx, stop := context.WithCancel(context.Background())
		for host := range c.ends {
			for _, path := range []string{"/hub", "/own"} {
				r, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+path, nil)
				r.Host = host
				res, err := http.DefaultClient.Do(r)
				if err != nil {
					t.Fatal(err)
				}
				one := open{host, path, make(chan struct{})}
				bufio.NewReader(res.Body).ReadString('\n')
				go func() { io.Copy(io.Discard, res.Body); res.Body.Close(); close(one.over) }()
				all = append(all, one)
			}
		}
		if err := c.forget(); err != nil {
			t.Fatal(err)
		}
		for _, one := range all {
			want, wait := c.ends[one.host], 50*time.Millisecond
			if want {
				wait = 5 * time.Second
			}
			got := false
			select {
			case <-one.over:
				got = true
			case <-time.After(wait):
			}
			if got != want {
				t.Errorf("%s forgotten: the stream of %s%s ended %v, want %v", name, one.host, one.path, got, want)
			}
		}
		stop()
		for _, one := range all {
			<-one.over
		}
	}
	eventually(t, func() bool {
		tenantAges.mu.Lock()
		defer tenantAges.mu.Unlock()
		return len(tenantAges.streams) == 0
	})
}

// Decided before a ForgetTenant, and on its way when it was called: what is
// about to be kept for longer than the request is not.
func TestWhatWasDecidedBeforeATenantWasForgottenIsNotKept(t *testing.T) {
	t.Run("a page", func(t *testing.T) {
		s := withShops(t)
		s.origin["a"] = "https://old.example"
		pages := newIsr(nil, nil, func(string) {})
		prev := localIsr()
		setFrontIsr(pages)
		defer setFrontIsr(prev)
		front, _ := tenantFront(t, frontOptions{isr: pages})
		hostGet(t, front, "GET", "b.example", "/news") // the route table
		// rendered as the front would once it had decided
		inside := pages.render
		entered, hold := make(chan struct{}, 1), make(chan struct{})
		pages.render = func(anon *http.Request) (int, http.Header, string, error) {
			status, header, html, err := inside(anon)
			entered <- struct{}{}
			<-hold
			return status, header, html, err
		}
		done := make(chan struct{})
		go func() { hostGet(t, front, "GET", "a.example", "/news"); close(done) }()
		<-entered
		s.mu.Lock()
		s.origin["a"] = "https://new.example"
		s.mu.Unlock()
		// the name alone, which drops no copy by tag
		if err := ForgetTenant("a.example"); err != nil {
			t.Fatal(err)
		}
		close(hold)
		<-done
		pages.render = inside
		if body := hostGet(t, front, "GET", "a.example", "/news").Body.String(); !strings.Contains(body, "https://new.example") {
			t.Errorf("the page of before was kept: %q", body)
		}
	})
	t.Run("a socket and a stream", func(t *testing.T) {
		withShops(t)
		relay := newWSRelay(wsRelayOptions{dev: true})
		prev := processRelay.Swap(relay)
		defer processRelay.Store(prev)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w, r, ok := serveTenant(w, r, trustAll)
			if !ok {
				return
			}
			ForgetTenant("a")
			if r.URL.Path == "/ws" {
				relay.ServeHTTP(w, r)
				return
			}
			if stream, err := SSE(w, r); err == nil {
				<-stream.Done()
			}
		}))
		defer srv.Close()
		c := dialTenant(t, srv, "a.example", "orders")
		if got := readFrame(t, c); got != "" {
			t.Errorf("the socket was let in: %q", got)
		}
		a, _ := InTenant(context.Background(), "a")
		if n, _ := SubscriberCountIn(a, "orders"); n != 0 {
			t.Error("the socket of before is in the relay")
		}
		r, _ := http.NewRequest("GET", srv.URL+"/own", nil)
		r.Host = "a.example"
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		res, err := http.DefaultClient.Do(r.WithContext(ctx))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(io.Discard, res.Body); err != nil {
			t.Errorf("the stream stayed open: %v", err)
		}
	})
}

// The numbers are bounded: past the bound an answer of before is old, never new.
func TestForgottenTenantsAreABoundedList(t *testing.T) {
	withShops(t)
	old, err := tenants.Load().resolve(context.Background(), "a.example", "")
	if err != nil || staleTenant(old) {
		t.Fatal(err)
	}
	ageTenant("a")
	for i := range tenantNamesMost + 10 {
		ageTenant("z" + strings.Repeat("9", i%50) + string(rune('a'+i%26)) + "-" + time.Duration(i).String())
	}
	if n := len(tenantAges.last); n > tenantNamesMost {
		t.Errorf("%d names", n)
	}
	if !staleTenant(old) {
		t.Error("forgotten, and then taken for new")
	}
}

// A hub and a relay made for a tenant with nobody connected are let go of:
// what is kept grows with who is there, not with who was ever spoken to.
func TestATenantsHubAndRelayAreLetGoOf(t *testing.T) {
	withShops(t)
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	defer processRelay.Store(prev)
	many := func(from int, do func(ctx context.Context)) {
		for i := range 1000 {
			do(tenant.With(context.Background(), &tenant.T{ID: fmt.Sprintf("t%d", from+i)}))
		}
	}
	plain, kept := NewSSEHub(), NewSSEHub()
	defer plain.Close()
	defer kept.Close()
	kept.Keep(KeepOptions{Events: 8, For: time.Minute})
	many(0, func(ctx context.Context) {
		if err := errors.Join(plain.PublishIn(ctx, "x", 1), plain.ForgetIn(ctx), kept.ForgetIn(ctx), kept.PublishIn(ctx, "x", 1), ForgetIn(ctx, "orders")); err != nil {
			t.Fatal(err)
		}
		if n, _ := plain.SubscribersIn(ctx); n != 0 {
			t.Fatal(n)
		}
	})
	if n := len(plain.everyHub()); n != 0 {
		t.Errorf("%d hubs with nobody connected", n)
	}
	if err := plain.PublishIn(tenant.With(context.Background(), &tenant.T{ID: "a"}), "x\ny", 1); err == nil {
		t.Error("a wrong name of an event is not said, with nobody there")
	}
	// what has a history has it for as long as it says
	if n := len(kept.everyHub()); n != 1000 {
		t.Errorf("%d of 1000 histories", n)
	}
	kept.mu.Lock()
	for _, held := range kept.tenants.byID {
		held.at = held.at.Add(-3 * time.Minute)
	}
	kept.mu.Unlock()
	relay.tenants.mu.Lock()
	for _, held := range relay.tenants.byID {
		held.at = held.at.Add(-2 * resumeTokenLife)
		held.relay.keeper.floor = 0
		clear(held.relay.keeper.revoked)
	}
	relay.tenants.mu.Unlock()
	many(1000, func(ctx context.Context) {
		kept.PublishIn(ctx, "x", 1)
		ForgetIn(ctx, "orders")
	})
	if n := len(kept.everyHub()); n > 1100 {
		t.Errorf("%d histories, 1000 of them over", n)
	}
	if n := len(relay.everyRelay()) - 1; n > 1100 {
		t.Errorf("%d relays, 1000 of them idle", n)
	}
	// a stream holds its hub, and takes it along
	own, leave := plain.enterTenant("a")
	_, leave2 := plain.enterTenant("a")
	leave()
	if plain.tenantHub("a", true) != own {
		t.Error("let go of with a stream in it")
	}
	leave2()
	if n := len(plain.everyHub()); n != 0 {
		t.Errorf("%d hubs after the last stream", n)
	}
}

// A nightly job names every customer to ForgetTenant. What is kept of who was
// forgotten is bounded, and a name that no longer fits is not everybody: what
// is open for a tenant nobody named stays open, and a visitor of it is asked
// about once more at the most.
func TestTenThousandForgottenNamesCloseNobodyElses(t *testing.T) {
	s := withShops(t)
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	pages := newIsr(nil, nil, func(string) {})
	was := localIsr()
	setFrontIsr(pages)
	t.Cleanup(func() { setFrontIsr(was) })
	front, _ := tenantFront(t, frontOptions{isr: pages})
	hub := NewSSEHub()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if w, r, ok := serveTenant(w, r, trustAll); ok {
			if r.URL.Path == "/ws" {
				relay.ServeHTTP(w, r)
			} else {
				hub.ServeHTTP(w, r)
			}
		}
	}))
	t.Cleanup(srv.Close)
	open := func(host string) (over chan string) {
		over = make(chan string, 2)
		c := dialTenant(t, srv, host, "orders")
		c.SetDeadline(time.Time{})
		go func() { io.Copy(io.Discard, closeFrame{c}); over <- "the socket" }()
		r, _ := http.NewRequest("GET", srv.URL+"/hub", nil)
		r.Host = host
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		go func() { io.Copy(io.Discard, res.Body); over <- "the stream" }()
		return over
	}
	hostGet(t, front, "GET", "b.example", "/news")
	b := open("b.example")
	// an answer about a that somebody still holds
	heldA, err := tenants.Load().resolve(t.Context(), "a.example", "")
	if err != nil {
		t.Fatal(err)
	}
	calls := s.calls.Load()
	forgetTenantHere("a")
	for i := range tenantNamesMost + 5 {
		forgetTenantHere("n" + strconv.Itoa(i))
	}
	select {
	case what := <-b:
		t.Errorf("%s of b ended, and nobody forgot b", what)
	case <-time.After(200 * time.Millisecond):
	}
	if !staleTenant(heldA) {
		t.Error("a was forgotten, its name went to make room, and an answer of before is taken for new")
	}
	// who dials now is let in, and stays
	select {
	case what := <-open("b.example"):
		t.Errorf("%s of b was opened after, and ended", what)
	case <-time.After(200 * time.Millisecond):
	}
	var states []string
	for range 3 {
		states = append(states, hostGet(t, front, "GET", "b.example", "/news").Header().Get(cacheStateHeader))
	}
	if states[2] != "hit" {
		t.Errorf("b's page is kept no more: %v", states)
	}
	if n := s.calls.Load() - calls; n > 1 {
		t.Errorf("b was asked about %d times more", n)
	}
	// and a tenant that is named is still closed
	again := open("b.example")
	ForgetTenant("b")
	for range 2 {
		select {
		case <-again:
		case <-time.After(5 * time.Second):
			t.Fatal("b was forgotten, and something of it is open")
		}
	}
}

// A tenant named by its id is as old as the answer that found it: an
// operator's stream inside it, a job's, opens after a ForgetTenant as before
// one, and ends with the next.
func TestATenantFoundByItsIDIsNoOlderThanItsAnswer(t *testing.T) {
	withShops(t)
	ForgetTenant("a")
	ctx, err := InTenant(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	if staleTenant(tenant.From(ctx)) {
		t.Error("asked for after ForgetTenant, and older than it")
	}
	hub := NewSSEHub()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, err := InTenant(r.Context(), "a")
		if err != nil {
			t.Error(err)
			return
		}
		hub.ServeHTTP(w, r.WithContext(ctx))
	}))
	t.Cleanup(srv.Close)
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	over := make(chan struct{})
	go func() { io.Copy(io.Discard, res.Body); close(over) }()
	select {
	case <-over:
		t.Fatal("the stream ended as soon as it opened")
	case <-time.After(200 * time.Millisecond):
	}
	ForgetTenant("a")
	select {
	case <-over:
	case <-time.After(5 * time.Second):
		t.Error("the stream outlived its tenant")
	}
}
