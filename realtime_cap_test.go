package borgo

import (
	"bufio"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// the limit is process state: a test sets it to "what is held now, and n
// more", since other tests' recorders hold places no connection gives back
func withRoomFor(t *testing.T, c *connCap, n int64) (base int64) {
	t.Helper()
	prev := c.max.Load()
	// read once it has stopped moving: the sockets of the test before this
	// one give their places back a moment after that test returns, and a
	// base that counted them left room for one connection more than n - the
	// third socket was let in, once in a few dozen runs on a loaded machine
	base = c.held.Load()
	for still, deadline := 0, time.Now().Add(5*time.Second); still < 10 && time.Now().Before(deadline); {
		time.Sleep(20 * time.Millisecond)
		if now := c.held.Load(); now == base {
			still++
		} else {
			base, still = now, 0
		}
	}
	c.max.Store(base + n)
	t.Cleanup(func() { c.max.Store(prev) })
	return base
}

func heldIs(c *connCap, n int64) func() bool { return func() bool { return c.held.Load() == n } }

// at the limit a handshake is answered 503 before the app is asked anything,
// and a place comes back when its socket ends, however it ends
func TestTheRelayHoldsNoMoreSocketsThanItsLimit(t *testing.T) {
	resetTopicChecks(t)
	var asked atomic.Int32
	CanSubscribe(func(_ *http.Request, topic string) bool {
		asked.Add(1)
		return topic != "no"
	})
	_, base := startRelay(t, nil)
	room := withRoomFor(t, wsSockets, 2)

	a := joinRelay(t, base, "topics=a")
	b := joinRelay(t, base, "topics=a")
	b.awaitCount("a", 2, 2*time.Second)
	before := asked.Load()

	over := dialWSRaw(t, base, relayRequest("topics=a", "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
	if over.res.StatusCode != http.StatusServiceUnavailable || over.res.Header.Get("Retry-After") != "5" {
		t.Fatalf("the third socket: %d, Retry-After %q; want 503 and a wait", over.res.StatusCode, over.res.Header.Get("Retry-After"))
	}
	if asked.Load() != before {
		t.Fatalf("at the limit the app's check was still asked %d times", asked.Load()-before)
	}
	if got := wsSockets.held.Load(); got != room+2 {
		t.Fatalf("after a refusal %d places are held, want the two sockets'", got-room)
	}

	a.conn.Close()
	waitFor(t, heldIs(wsSockets, room+1), "the closed socket's place to come back")
	c := joinRelay(t, base, "topics=a")
	c.awaitCount("a", 2, 2*time.Second)

	// a socket the check refuses, and one sent back by a Disconnect, hold a
	// place only while they are being answered
	b.conn.Close()
	waitFor(t, heldIs(wsSockets, room+1), "the second socket's place to come back")
	for range 5 {
		refused := dialWSRaw(t, base, relayRequest("topics=no", "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
		if refused.res.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("a handshake with a place free: %d", refused.res.StatusCode)
		}
		refused.closed(wsCloseOriginRefused, "CanSubscribe", time.Second)
		// its place comes back a moment after its close is read, and there is
		// one: the next would be told 503
		waitFor(t, heldIs(wsSockets, room+1), "the refused socket's place to come back")
	}
	for range 3 {
		malformed := dialWSRaw(t, base, relayRequest("topics=", "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
		if malformed.res.StatusCode != http.StatusBadRequest {
			t.Fatalf("a handshake with no topics: %d", malformed.res.StatusCode)
		}
	}
	if got := wsSockets.held.Load(); got != room+1 {
		t.Fatalf("handshakes refused before the limit is asked hold %d places", got-room-1)
	}
	c.conn.Close()
	waitFor(t, heldIs(wsSockets, room), "every place to come back")
}

func TestTheRelayWithNoLimitTakesEverySocket(t *testing.T) {
	resetTopicChecks(t)
	_, base := startRelay(t, nil)
	prev := wsSockets.max.Load()
	wsSockets.max.Store(0)
	t.Cleanup(func() { wsSockets.max.Store(prev) })
	var peers []*wsPeer
	for range 12 {
		peers = append(peers, joinRelay(t, base, "topics=a"))
	}
	peers[11].awaitCount("a", 12, 2*time.Second)
}

func TestSSEHoldsNoMoreStreamsThanItsLimit(t *testing.T) {
	var refusals atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stream, err := SSE(w, r)
		if err != nil {
			if errors.Is(err, ErrTooManyStreams) {
				refusals.Add(1)
			}
			return
		}
		defer stream.Close()
		<-r.Context().Done()
	}))
	defer server.Close()
	room := withRoomFor(t, sseStreams, 1)

	open := func() (*http.Response, func()) {
		t.Helper()
		res, err := http.Get(server.URL)
		if err != nil {
			t.Fatal(err)
		}
		return res, func() { res.Body.Close() }
	}
	first, closeFirst := open()
	if first.StatusCode != http.StatusOK {
		t.Fatalf("the first stream: %d", first.StatusCode)
	}
	if line, _ := bufio.NewReader(first.Body).ReadString('\n'); !strings.HasPrefix(line, ":ok") {
		t.Fatalf("the first stream opened with %q", line)
	}
	second, closeSecond := open()
	defer closeSecond()
	if second.StatusCode != http.StatusServiceUnavailable || second.Header.Get("Retry-After") != "5" || refusals.Load() != 1 {
		t.Fatalf("the second stream: %d, Retry-After %q, %d refusals; want 503, a wait, and ErrTooManyStreams to the handler",
			second.StatusCode, second.Header.Get("Retry-After"), refusals.Load())
	}
	if got := sseStreams.held.Load(); got != room+1 {
		t.Fatalf("after a refusal %d places are held, want the one stream's", got-room)
	}
	closeFirst()
	waitFor(t, heldIs(sseStreams, room), "the closed stream's place to come back")
	third, closeThird := open()
	defer closeThird()
	if third.StatusCode != http.StatusOK {
		t.Fatalf("after the first ended: %d, want 200", third.StatusCode)
	}
}

// a stream closed twice, or closed and then ended by its client, gives its
// place back once
func TestAStreamGivesItsPlaceBackOnce(t *testing.T) {
	room := sseStreams.held.Load()
	w := httptest.NewRecorder()
	stream, err := SSE(w, httptest.NewRequest(http.MethodGet, "/events", nil))
	if err != nil {
		t.Fatal(err)
	}
	if got := sseStreams.held.Load(); got != room+1 {
		t.Fatalf("an open stream holds %d places", got-room)
	}
	stream.Close()
	stream.Close()
	stream.end()
	if got := sseStreams.held.Load(); got != room {
		t.Fatalf("after closing it three ways %d places are held, want none", got-room)
	}
}

func TestTheLimitsAreReadFromTheEnvironment(t *testing.T) {
	for _, name := range []string{"BORGO_MAX_SOCKETS", "BORGO_MAX_STREAMS"} {
		for _, tc := range []struct {
			value string
			want  int64
			bad   bool
		}{{"", 10_000, false}, {"0", 0, false}, {"250", 250, false}, {"-1", 10_000, true}, {"many", 10_000, true}, {"1e3", 10_000, true}, {" 5", 10_000, true}} {
			t.Setenv(name, tc.value)
			n, err := connCapFromEnv(name, 10_000)
			if n != tc.want || (err != nil) != tc.bad {
				t.Errorf("%s=%q: %d, %v; want %d, error %v", name, tc.value, n, err, tc.want, tc.bad)
			}
			if tc.bad {
				if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), name) {
					t.Errorf("%s=%q: CheckEnv said %v, want a refusal naming it", name, tc.value, err)
				}
			}
		}
		t.Setenv(name, "")
	}
}
