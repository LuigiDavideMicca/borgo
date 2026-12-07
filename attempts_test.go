package borgo

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// the book of failed sign-ins is process state: a test gets one of its own,
// off unless it asks, and the process's comes back afterwards
func withLoginAttempts(t *testing.T, most int) (advance func(time.Duration)) {
	t.Helper()
	var offset atomic.Int64
	prev := loginAttempts
	loginAttempts = &attemptLimiter{
		most: most,
		per:  loginAttemptWindow,
		now:  func() time.Time { return time.Unix(1_800_000_000, 0).Add(time.Duration(offset.Load())) },
		book: map[string]*attemptWindow{},
	}
	t.Cleanup(func() { loginAttempts = prev })
	return func(d time.Duration) { offset.Add(int64(d)) }
}

func mustNets(t *testing.T, cidrs ...string) []*net.IPNet {
	t.Helper()
	var out []*net.IPNet
	for _, c := range cidrs {
		_, n, err := net.ParseCIDR(c)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, n)
	}
	return out
}

// the peer, unless the peer is ours: then the last address ours did not
// write. Never the first entry of the header, which is whatever a client typed
func TestClientAddressBelievesOnlyTheProxiesItTrusts(t *testing.T) {
	trusted := mustNets(t, "127.0.0.0/8", "10.0.0.0/8", "::1/128")
	for _, tc := range []struct {
		name, remote string
		forwarded    []string
		want         string
	}{
		{"a direct visitor", "203.0.113.7:4012", nil, "203.0.113.7"},
		{"a direct visitor claiming to be somebody", "203.0.113.7:4012", []string{"198.51.100.1"}, "203.0.113.7"},
		{"a direct visitor claiming to be a proxy of ours", "203.0.113.7:4012", []string{"10.0.0.5, 127.0.0.1"}, "203.0.113.7"},
		{"behind one proxy", "127.0.0.1:9000", []string{"203.0.113.7"}, "203.0.113.7"},
		{"behind one proxy, the client's own claim in front", "127.0.0.1:9000", []string{"198.51.100.1, 203.0.113.7"}, "203.0.113.7"},
		{"behind two of ours", "127.0.0.1:9000", []string{"198.51.100.1, 203.0.113.7, 10.0.0.5"}, "203.0.113.7"},
		{"a proxy that added a line of its own", "127.0.0.1:9000", []string{"198.51.100.1", "203.0.113.7"}, "203.0.113.7"},
		{"padded and with an empty hop", "127.0.0.1:9000", []string{" 203.0.113.7 ,  , 10.0.0.5 "}, "203.0.113.7"},
		{"behind a proxy that wrote nothing", "127.0.0.1:9000", nil, "127.0.0.1"},
		{"every hop is ours", "127.0.0.1:9000", []string{"10.0.0.9, 10.0.0.5"}, "127.0.0.1"},
		{"a hop that is not an address", "127.0.0.1:9000", []string{"203.0.113.7, unknown"}, "127.0.0.1"},
		{"a hop written with its port, as some gateways write it, is that address", "127.0.0.1:9000", []string{"203.0.113.7:55"}, "203.0.113.7"},
		{"and a v6 one in brackets", "127.0.0.1:9000", []string{"[2001:db8::7]:55"}, "2001:db8::7"},
		{"ipv6 on both sides", "[::1]:9000", []string{"2001:db8::7"}, "2001:db8::7"},
		{"a remote address with no port", "203.0.113.7", []string{"198.51.100.1"}, "203.0.113.7"},
	} {
		r := httptest.NewRequest(http.MethodPost, "/api/login", nil)
		r.RemoteAddr = tc.remote
		for _, line := range tc.forwarded {
			r.Header.Add("X-Forwarded-For", line)
		}
		if got := clientAddress(r, trusted); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
		peer, _, err := net.SplitHostPort(tc.remote)
		if err != nil {
			peer = tc.remote
		}
		if got := clientAddress(r, nil); got != peer {
			t.Errorf("%s: with nobody trusted the answer is the peer %q, got %q", tc.name, peer, got)
		}
	}
}

func loginFrom(auth *Auth[testUser], remote, forwarded, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = remote
	if forwarded != "" {
		r.Header.Set("X-Forwarded-For", forwarded)
	}
	w := httptest.NewRecorder()
	auth.LoginHandler(w, r)
	return w
}

const (
	wrongLogin = `{"username":"luigi","password":"nope"}`
	rightLogin = `{"username":"luigi","password":"hunter22"}`
)

// the failure direction is the account: an address that has failed its share
// is not listened to again until its minute is over, right password or not,
// and costs neither a lookup nor a hash meanwhile
func TestLoginStopsListeningToAnAddressThatKeepsFailing(t *testing.T) {
	auth, _ := testAuth(t)
	advance := withLoginAttempts(t, 3)
	var lookups atomic.Int32
	inner := auth.Lookup
	auth.Lookup = func(ctx context.Context, username string) (testUser, string, error) {
		lookups.Add(1)
		return inner(ctx, username)
	}
	const visitor = "203.0.113.7:4012"

	for i := 1; i <= 3; i++ {
		if w := loginFrom(auth, visitor, "", wrongLogin); w.Code != http.StatusUnauthorized {
			t.Fatalf("failure %d: %d, want 401", i, w.Code)
		}
	}
	before := lookups.Load()
	w := loginFrom(auth, visitor, "", wrongLogin)
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "61" {
		t.Fatalf("the fourth: %d with Retry-After %q, want 429 and the minute", w.Code, w.Header().Get("Retry-After"))
	}
	if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusTooManyRequests || len(w.Result().Cookies()) != 0 {
		t.Fatalf("the right password while limited: %d, %d cookies; want 429 and no session", w.Code, len(w.Result().Cookies()))
	}
	// a body that would be a 400 is not read either
	if w := loginFrom(auth, visitor, "", `not json`); w.Code != http.StatusTooManyRequests {
		t.Fatalf("a malformed body while limited: %d, want 429", w.Code)
	}
	if lookups.Load() != before {
		t.Fatalf("a limited address still cost %d lookups", lookups.Load()-before)
	}
	// a header the visitor writes changes nothing: nobody trusts this peer
	if w := loginFrom(auth, visitor, "198.51.100.1", rightLogin); w.Code != http.StatusTooManyRequests {
		t.Fatalf("with a forged X-Forwarded-For: %d, want 429 still", w.Code)
	}
	// somebody else is not the visitor
	if w := loginFrom(auth, "198.51.100.9:1", "", rightLogin); w.Code != http.StatusOK {
		t.Fatalf("another address: %d, want 200", w.Code)
	}

	advance(59 * time.Second)
	if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "2" {
		t.Fatalf("a second before the minute is over: %d, Retry-After %q", w.Code, w.Header().Get("Retry-After"))
	}
	advance(time.Second)
	if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusOK {
		t.Fatalf("when the minute is over: %d, want 200", w.Code)
	}
}

// what is counted is failures: signing in does not use the address up, and
// does not wipe what it failed either - or one account of the attacker's own
// would reset the count between guesses
func TestLoginCountsFailuresAndNothingElse(t *testing.T) {
	auth, _ := testAuth(t)
	withLoginAttempts(t, 3)
	const visitor = "203.0.113.7:4012"
	for i := 0; i < 8; i++ {
		if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusOK {
			t.Fatalf("sign-in %d: %d", i, w.Code)
		}
	}
	for name, body := range map[string]string{"empty fields": `{"username":"","password":""}`, "not json": `not json`} {
		for i := 0; i < 4; i++ {
			if w := loginFrom(auth, visitor, "", body); w.Code != http.StatusBadRequest {
				t.Fatalf("%s: %d, want 400 every time - a form that says nothing is not a guess", name, w.Code)
			}
		}
	}
	loginFrom(auth, visitor, "", wrongLogin)
	loginFrom(auth, visitor, "", wrongLogin)
	if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusOK {
		t.Fatalf("two failures in: %d, want 200", w.Code)
	}
	if w := loginFrom(auth, visitor, "", `{"username":"ghost","password":"x"}`); w.Code != http.StatusUnauthorized {
		t.Fatalf("an unknown user is a failure like a wrong password: %d", w.Code)
	}
	if w := loginFrom(auth, visitor, "", rightLogin); w.Code != http.StatusTooManyRequests {
		t.Fatalf("the sign-in in between did not wipe the count: %d, want 429", w.Code)
	}
}

// behind a proxy every visitor arrives from the proxy's address: counted by
// the peer, one person's failures would lock everybody out
func TestLoginBehindAProxyCountsTheVisitorNotTheProxy(t *testing.T) {
	auth, _ := testAuth(t)
	withLoginAttempts(t, 2)
	t.Setenv("BORGO_TRUSTED_PROXIES", "")
	clientTrustOnce = sync.Once{}
	t.Cleanup(func() { clientTrustOnce = sync.Once{} })
	const proxy = "127.0.0.1:9000"
	loginFrom(auth, proxy, "203.0.113.7", wrongLogin)
	loginFrom(auth, proxy, "203.0.113.7", wrongLogin)
	if w := loginFrom(auth, proxy, "203.0.113.7", rightLogin); w.Code != http.StatusTooManyRequests {
		t.Fatalf("the visitor who failed: %d, want 429", w.Code)
	}
	if w := loginFrom(auth, proxy, "198.51.100.9", rightLogin); w.Code != http.StatusOK {
		t.Fatalf("another visitor through the same proxy: %d, want 200", w.Code)
	}
	// the failed one cannot become another by prepending a claim
	if w := loginFrom(auth, proxy, "198.51.100.9, 203.0.113.7", rightLogin); w.Code != http.StatusTooManyRequests {
		t.Fatalf("with somebody else's address in front of its own: %d, want 429", w.Code)
	}
}

func TestLoginAttemptsIsReadFromTheEnvironmentAndCanBeOff(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  int
		bad   bool
	}{{"", 10, false}, {"0", 0, false}, {"25", 25, false}, {"-1", 10, true}, {"ten", 10, true}, {"1.5", 10, true}, {" 5", 10, true}} {
		t.Setenv("BORGO_LOGIN_ATTEMPTS", tc.value)
		n, err := loginAttemptCount()
		if n != tc.want || (err != nil) != tc.bad {
			t.Errorf("BORGO_LOGIN_ATTEMPTS=%q: %d, %v; want %d, error %v", tc.value, n, err, tc.want, tc.bad)
		}
		if tc.bad {
			if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_LOGIN_ATTEMPTS") {
				t.Errorf("BORGO_LOGIN_ATTEMPTS=%q: CheckEnv said %v, want a refusal naming it", tc.value, err)
			}
		}
	}
	auth, _ := testAuth(t)
	withLoginAttempts(t, 0)
	for i := 0; i < 30; i++ {
		if w := loginFrom(auth, "203.0.113.7:1", "", wrongLogin); w.Code != http.StatusUnauthorized {
			t.Fatalf("with the limit off, failure %d: %d", i, w.Code)
		}
	}
	if n := len(loginAttempts.book); n != 0 {
		t.Fatalf("with the limit off the book still wrote %d addresses down", n)
	}
}

// memory is bounded before the limit is exact: a flood of addresses does not
// grow the book without end, and addresses still inside their minute are the
// ones it keeps while there is room
func TestTheAttemptBookDoesNotGrowWithoutEnd(t *testing.T) {
	l := &attemptLimiter{most: 1, per: time.Minute, book: map[string]*attemptWindow{}}
	now := time.Unix(1_800_000_000, 0)
	l.now = func() time.Time { return now }
	for i := 0; i < attemptBookCap; i++ {
		l.failed("old-" + strconv.Itoa(i))
	}
	now = now.Add(2 * time.Minute)
	l.failed("fresh")
	if len(l.book) != 1 || l.wait("fresh") == 0 {
		t.Fatalf("after a sweep of what expired the book holds %d", len(l.book))
	}
	for i := 0; i < attemptBookCap+10; i++ {
		l.failed("live-" + strconv.Itoa(i))
	}
	if len(l.book) > attemptBookCap {
		t.Fatalf("the book grew to %d, over its cap of %d", len(l.book), attemptBookCap)
	}
}

// a window that is over is let go of by the requests that follow, not kept
// until the book is full or the process restarts
func TestAnAddressIsForgottenOnceItsWindowIsOver(t *testing.T) {
	for _, path := range []string{"take", "failed"} {
		t.Run(path, func(t *testing.T) {
			l := &attemptLimiter{most: 3, per: time.Minute, book: map[string]*attemptWindow{}}
			now := time.Unix(1_800_000_000, 0)
			l.now = func() time.Time { return now }
			count := l.failed
			if path == "take" {
				count = func(key string) { l.take(key) }
			}
			for i := 0; i < 1000; i++ {
				count("old-" + strconv.Itoa(i))
			}
			l.failed("held")
			l.failed("held")
			l.failed("held")
			now = now.Add(2 * time.Minute)
			for i := 0; i < 1000; i++ {
				count("new-" + strconv.Itoa(i))
			}
			if len(l.book) != 1000 {
				t.Fatalf("a minute after their windows were over the book still holds %d keys, want the 1000 new ones", len(l.book))
			}
			if l.wait("held") > 0 {
				t.Fatal("a key whose window is over is still being held")
			}
		})
	}
}

// a flood of addresses never seen twice costs what one window of them costs,
// however long it goes on
func TestAFloodOfAddressesStaysWithinOneWindow(t *testing.T) {
	l := &attemptLimiter{most: 1, per: time.Second, book: map[string]*attemptWindow{}}
	now := time.Unix(1_800_000_000, 0)
	l.now = func() time.Time { return now }
	most := 0
	for i := 0; i < 200_000; i++ {
		now = now.Add(time.Millisecond)
		if i%2 == 0 {
			l.take("flood-" + strconv.Itoa(i))
		} else {
			l.failed("flood-" + strconv.Itoa(i))
		}
		most = max(most, len(l.book))
	}
	if most > 1001 {
		t.Fatalf("a thousand addresses a second over one-second windows grew the book to %d", most)
	}
	if len(l.queue) > 2*most+1024 {
		t.Fatalf("the book holds %d but its order of expiry %d, %d of them let go of", len(l.book), len(l.queue), l.head)
	}
}

// letting go of an ended window must not let go of the one that replaced it
func TestAWindowThatEndedDoesNotTakeItsSuccessorWithIt(t *testing.T) {
	l := &attemptLimiter{most: 1, per: time.Minute, book: map[string]*attemptWindow{}}
	now := time.Unix(1_800_000_000, 0)
	l.now = func() time.Time { return now }
	l.take("a")
	now = now.Add(2 * time.Minute)
	if l.take("a") > 0 {
		t.Fatal("a key was refused in a new window")
	}
	if l.take("a") <= 0 {
		t.Fatal("a key past its limit in its new window was let through: the ended window took the new one with it")
	}
}

// keys evicted from a full book leave its queue too, rather than waiting
// there for a whole window
func TestEvictedKeysLeaveTheQueue(t *testing.T) {
	l := &attemptLimiter{most: 2, per: time.Hour, book: map[string]*attemptWindow{}}
	now := time.Unix(1_800_000_000, 0)
	l.now = func() time.Time { return now }
	for i := 0; i < attemptBookCap; i++ {
		l.take("first-" + strconv.Itoa(i))
	}
	now = now.Add(2 * time.Second)
	for i := 0; i < attemptBookCap; i++ {
		l.take("second-" + strconv.Itoa(i))
	}
	if queued := len(l.queue) - l.head; queued > len(l.book) {
		t.Fatalf("the book holds %d keys and its queue %d", len(l.book), queued)
	}
}
