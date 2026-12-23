package borgo

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// withHandshakeRate gives the test a rate of its own and puts the process's
// back after (TestMain turns it off for every other test)
func withHandshakeRate(t *testing.T, h *wsHandshakeRate) {
	t.Helper()
	prev := wsHandshakes
	wsHandshakes = h
	t.Cleanup(func() { wsHandshakes = prev })
}

func handshakeFrom(addr string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/ws?topics=a", nil)
	r.RemoteAddr = addr + ":40000"
	return r
}

// I7 of the attack round of 1.5.0: one account opened 28 handshakes a
// second, each a check of the app's per topic, and slowed every other user
// thirtyfold. A client address and a session each have so many a minute
func TestHandshakesAreCountedPerClientInAWindow(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	h := newWsHandshakeRate(5, 0, func() time.Time { return now })
	for i := range 5 {
		if wait := h.take(handshakeFrom("203.0.113.1")); wait != 0 {
			t.Fatalf("handshake %d waited %s", i+1, wait)
		}
	}
	wait := h.take(handshakeFrom("203.0.113.1"))
	if wait <= 0 || wait > wsHandshakeWindow {
		t.Fatalf("the sixth waited %s, want the rest of the window", wait)
	}
	// another address is not this one's count; an IPv6 /64 is one address
	if wait := h.take(handshakeFrom("203.0.113.2")); wait != 0 {
		t.Errorf("another client waited %s", wait)
	}
	for i := range 5 {
		h.take(handshakeFrom("[2001:db8::" + strconv.Itoa(i+1) + "]"))
	}
	if wait := h.take(handshakeFrom("[2001:db8::99]")); wait == 0 {
		t.Error("a /64 spread over many addresses was counted as many clients")
	}
	// a window later, the client opens again
	now = now.Add(wsHandshakeWindow)
	if wait := h.take(handshakeFrom("203.0.113.1")); wait != 0 {
		t.Errorf("a minute later it still waited %s", wait)
	}
	if got := h.refused.Load(); got != 2 {
		t.Errorf("refused = %d, want 2", got)
	}
}

func TestHandshakesAreCountedPerSession(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	h := newWsHandshakeRate(100, 3, func() time.Time { return now })
	signed := func(principal any) func(addr string) *http.Request {
		rec := httptest.NewRecorder()
		if err := SetSession(rec, principal, time.Hour); err != nil {
			t.Fatal(err)
		}
		cookies := rec.Result().Cookies()
		return func(addr string) *http.Request {
			r := handshakeFrom(addr)
			for _, c := range cookies {
				r.AddCookie(c)
			}
			return r
		}
	}
	alice := signed(map[string]string{"user": "alice"})
	bob := signed(map[string]string{"user": "bob"})
	// one session from many addresses is one count
	for i := range 3 {
		if wait := h.take(alice("198.51.100." + strconv.Itoa(i+1))); wait != 0 {
			t.Fatalf("handshake %d waited %s", i+1, wait)
		}
	}
	if wait := h.take(alice("198.51.100.9")); wait == 0 {
		t.Fatal("a fourth handshake of one session in a minute was let in")
	}
	// the refusal did not spend its address's allowance; another session is its own
	if wait := h.take(bob("198.51.100.9")); wait != 0 {
		t.Errorf("another session waited %s", wait)
	}
	// and so is another of the same person's - a second device, or a visitor
	// of an app whose session names nobody - with the same bytes in it, and
	// the token a middleware answered for is counted by who it is
	time.Sleep(2 * time.Millisecond)
	if wait := h.take(signed(map[string]string{"user": "alice"})("198.51.100.10")); wait != 0 {
		t.Errorf("a second session with the same principal waited %s", wait)
	}
	bot := func() time.Duration {
		return h.take(WithSession(alice("198.51.100.11"), map[string]string{"user": "bot"}))
	}
	for range 3 {
		if wait := bot(); wait != 0 {
			t.Errorf("a token's handshake was counted as the cookie's beside it: %s", wait)
		}
	}
	if bot() == 0 {
		t.Error("a token's handshakes are not counted")
	}
	// a request without a session is counted by its address alone
	for range 10 {
		if wait := h.take(handshakeFrom("198.51.100.20")); wait != 0 {
			t.Fatalf("a handshake without a session waited %s", wait)
		}
	}
}

func TestZeroTurnsAHandshakeCountOff(t *testing.T) {
	h := newWsHandshakeRate(0, 0, time.Now)
	for range 1000 {
		if wait := h.take(handshakeFrom("203.0.113.1")); wait != 0 {
			t.Fatalf("waited %s with both counts off", wait)
		}
	}
}

// through the relay: past the rate, 429 with Retry-After, before any topic
// is judged - CanSubscribe is not asked
func TestTheRelayAnswersAHandshakePastTheRate429(t *testing.T) {
	resetTopicChecks(t)
	asked := 0
	CanSubscribe(func(r *http.Request, topic string) bool { asked++; return true })
	withHandshakeRate(t, newWsHandshakeRate(2, 0, time.Now))
	relay := newWSRelay(wsRelayOptions{dev: true})
	srv := httptest.NewServer(relay)
	defer srv.Close()
	for i := range 2 {
		p := dialWSRaw(t, srv.URL, wsHandshakeOn("/ws?topics=a"))
		if p.res.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("handshake %d answered %d", i+1, p.res.StatusCode)
		}
	}
	before := asked
	p := dialWSRaw(t, srv.URL, wsHandshakeOn("/ws?topics=a"))
	if p.res.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("the third answered %d, want 429", p.res.StatusCode)
	}
	if ra, err := strconv.Atoi(p.res.Header.Get("Retry-After")); err != nil || ra < 1 || ra > 60 {
		t.Errorf("Retry-After %q", p.res.Header.Get("Retry-After"))
	}
	if asked != before {
		t.Errorf("CanSubscribe was asked %d more times for a refused handshake", asked-before)
	}
	if out := renderGauges(); !strings.Contains(out, "borgo_ws_handshake_refusals_total 1") {
		t.Errorf("/metrics does not count it")
	}
}

func TestTheHandshakeRateReadsItsEnvironment(t *testing.T) {
	t.Setenv("BORGO_WS_HANDSHAKES_PER_CLIENT", "")
	t.Setenv("BORGO_WS_HANDSHAKES_PER_SESSION", "")
	h := newWsHandshakeRateFromEnv()
	if h.client.most != 1200 || h.session.most != 120 {
		t.Errorf("defaults: %d, %d", h.client.most, h.session.most)
	}
	t.Setenv("BORGO_WS_HANDSHAKES_PER_CLIENT", "0")
	t.Setenv("BORGO_WS_HANDSHAKES_PER_SESSION", "5")
	if h := newWsHandshakeRateFromEnv(); h.client.most != 0 || h.session.most != 5 {
		t.Errorf("set: %d, %d", h.client.most, h.session.most)
	}
	for _, bad := range []string{"-1", "ten", "1.5"} {
		t.Setenv("BORGO_WS_HANDSHAKES_PER_CLIENT", bad)
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_WS_HANDSHAKES_PER_CLIENT") {
			t.Errorf("%q: %v", bad, err)
		}
	}
}

// F37 of piazza: 200 sockets an address was a site's number, and a chat
// behind an office's NAT is a socket a tab
func TestOneAddressHoldsAThousandConnectionsByDefault(t *testing.T) {
	t.Setenv("BORGO_MAX_CONNECTIONS_PER_CLIENT", "")
	if n, err := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient); err != nil || n != 1000 {
		t.Errorf("default %d, %v; want 1000", n, err)
	}
}
