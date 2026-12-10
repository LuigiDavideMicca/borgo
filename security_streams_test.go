package borgo

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// docs/design/security-tests.md, the limits: BORGO_MAX_STREAMS and
// BORGO_MAX_SOCKETS count the process's connections, and one client could
// hold every one of them - three thousand event streams, on a live site.
// One address holds BORGO_MAX_CONNECTIONS_PER_CLIENT of the two together.
func TestOneClientHoldsOnlySoManyConnections(t *testing.T) {
	limit := newClientCap(3)
	from := func(remote, forwarded string) *http.Request {
		r := httptest.NewRequest("GET", "/api/events", nil)
		r.RemoteAddr = remote
		if forwarded != "" {
			r.Header.Set("X-Forwarded-For", forwarded)
		}
		return r
	}
	var held []func()
	for i := range 3 {
		release, ok := limit.take(from("203.0.113.7:4000", ""))
		if !ok {
			t.Fatalf("connection %d of 3 was refused", i+1)
		}
		held = append(held, release)
	}
	if _, ok := limit.take(from("203.0.113.7:5000", "")); ok {
		t.Error("a fourth connection of one address was taken")
	}
	// the address is the peer's: a name the client gives itself opens no new count
	if _, ok := limit.take(from("203.0.113.7:5001", "6.6.6.6")); ok {
		t.Error("a forged X-Forwarded-For was another client")
	}
	// another address is another client, and an IPv6 network of one subscriber is one
	if release, ok := limit.take(from("198.51.100.9:4000", "")); !ok {
		t.Error("another address was refused")
	} else {
		release()
	}
	var six []func()
	for i, remote := range []string{"[2001:db8:1:2::1]:1", "[2001:db8:1:2::2]:1", "[2001:db8:1:2:ffff::3]:1"} {
		release, ok := limit.take(from(remote, ""))
		if !ok {
			t.Fatalf("v6 connection %d was refused", i+1)
		}
		six = append(six, release)
	}
	if _, ok := limit.take(from("[2001:db8:1:2:aaaa::4]:1", "")); ok {
		t.Error("a fourth address of one /64 was another client")
	}
	if release, ok := limit.take(from("[2001:db8:1:3::1]:1", "")); !ok {
		t.Error("another /64 was refused")
	} else {
		release()
	}
	// a place given back is a place: once, however often it is given back
	held[0]()
	held[0]()
	if release, ok := limit.take(from("203.0.113.7:6000", "")); !ok {
		t.Error("a place given back was not there")
	} else {
		held[0] = release
	}
	if _, ok := limit.take(from("203.0.113.7:6001", "")); ok {
		t.Error("a place given back twice was two places")
	}
	for _, release := range append(held, six...) {
		release()
	}
	limit.mu.Lock()
	left := len(limit.held)
	limit.mu.Unlock()
	if left != 0 {
		t.Errorf("%d addresses still counted with nothing open: the count is memory a client can grow", left)
	}
	// no limit asked: nobody is counted
	off := newClientCap(0)
	for range 1000 {
		if _, ok := off.take(from("203.0.113.7:1", "")); !ok {
			t.Fatal("no limit, and a connection was refused")
		}
	}
	if len(off.held) != 0 {
		t.Error("no limit, and addresses were kept")
	}
}

// through borgo.SSE: the stream past the limit is told so, and a stream that
// ends gives its place back
func TestAnEventStreamPastTheClientsLimitIsRefused(t *testing.T) {
	before := clientConnections.max.Load()
	clientConnections.max.Store(2)
	t.Cleanup(func() { clientConnections.max.Store(before) })
	open := func() (*SSEStream, *httptest.ResponseRecorder, error) {
		r := httptest.NewRequest("GET", "/api/events", nil)
		r.RemoteAddr = "203.0.113.50:4000"
		w := httptest.NewRecorder()
		s, err := SSE(w, r)
		return s, w, err
	}
	a, _, err := open()
	if err != nil {
		t.Fatal(err)
	}
	b, _, err := open()
	if err != nil {
		t.Fatal(err)
	}
	_, w, err := open()
	if err != ErrTooManyStreams || w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Errorf("a third stream of one client: %v %d %q", err, w.Code, w.Header().Get("Retry-After"))
	}
	if strings.Contains(w.Body.String(), "203.0.113.50") {
		t.Errorf("the refusal names the address: %q", w.Body.String())
	}
	a.Close()
	c, _, err := open()
	if err != nil {
		t.Errorf("after one ended: %v", err)
	} else {
		c.Close()
	}
	b.Close()
}

func TestTheClientsLimitIsTheOperatorsToSay(t *testing.T) {
	for value, want := range map[string]int64{"": defaultMaxPerClient, "10": 10, "0": 0} {
		t.Setenv("BORGO_MAX_CONNECTIONS_PER_CLIENT", value)
		if got, err := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient); err != nil || got != want {
			t.Errorf("%q: %d %v", value, got, err)
		}
	}
	t.Setenv("BORGO_MAX_CONNECTIONS_PER_CLIENT", "many")
	if _, err := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient); err == nil {
		t.Error("a word was taken for a number")
	}
}
