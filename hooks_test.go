package borgo

import (
	"context"
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestAnIPv6AddressIsCountedByItsSlash64(t *testing.T) {
	for address, want := range map[string]string{
		"203.0.113.9":             "203.0.113.9",
		"::ffff:203.0.113.9":      "::ffff:203.0.113.9",
		"2001:db8:1:2:aaaa::1":    "2001:db8:1:2::/64",
		"2001:db8:1:2:ffff::beef": "2001:db8:1:2::/64",
		"2001:db8:1:3::1":         "2001:db8:1:3::/64",
		"not an address":          "not an address",
		"":                        "",
	} {
		if got := clientKey(address); got != want {
			t.Errorf("clientKey(%q) = %q, want %q", address, got, want)
		}
	}
}

func hit(h http.HandlerFunc, remote string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/contact", nil)
	r.RemoteAddr = remote
	w := httptest.NewRecorder()
	h(w, r)
	return w
}

// Limit: so many per key in a window, then 429 with the wait, then again
//
// On a clock that moves only when the test sleeps: on the machine's the window
// could end between the third request and the fourth
func TestLimitAnswers429PastTheCountAndLetsTheNextWindowIn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) { limitAnswers429(t) })
}

func limitAnswers429(t *testing.T) {
	served := 0
	h := Limit(3, 150*time.Millisecond, nil)(func(w http.ResponseWriter, r *http.Request) { served++ })
	for i := 0; i < 3; i++ {
		if w := hit(h, "203.0.113.9:1000"); w.Code != http.StatusOK {
			t.Fatalf("request %d of 3: %d", i+1, w.Code)
		}
	}
	w := hit(h, "203.0.113.9:2000")
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "1" || served != 3 {
		t.Fatalf("the fourth: %d, Retry-After %q, served %d", w.Code, w.Header().Get("Retry-After"), served)
	}
	// somebody else is not held for it, and two addresses of one /64 are one
	if hit(h, "198.51.100.7:1000").Code != http.StatusOK {
		t.Fatal("another address was limited by the first one's count")
	}
	six := Limit(1, time.Minute, nil)(func(w http.ResponseWriter, r *http.Request) {})
	if hit(six, "[2001:db8:1:2::1]:1000").Code != http.StatusOK || hit(six, "[2001:db8:1:2:ffff::9]:1000").Code != http.StatusTooManyRequests {
		t.Fatal("two addresses of one /64 are counted apart")
	}
	time.Sleep(170 * time.Millisecond)
	if hit(h, "203.0.113.9:1000").Code != http.StatusOK {
		t.Fatal("the next window did not let the address back in")
	}
	// and the new window is a window: it counts, and ends at its own limit
	hit(h, "203.0.113.9:1000")
	hit(h, "203.0.113.9:1000")
	if hit(h, "203.0.113.9:1000").Code != http.StatusTooManyRequests {
		t.Fatal("after the first window the address was never limited again")
	}

	// a key of the app's own, and "" for a request that is not counted
	byHeader := Limit(1, time.Minute, func(r *http.Request) string { return r.Header.Get("X-Tenant") })
	tenant := byHeader(func(w http.ResponseWriter, r *http.Request) {})
	ask := func(name string) int {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("X-Tenant", name)
		w := httptest.NewRecorder()
		tenant(w, r)
		return w.Code
	}
	if ask("a") != 200 || ask("a") != 429 || ask("b") != 200 || ask("") != 200 || ask("") != 200 {
		t.Fatal("a custom key: one each, and an empty key is never counted")
	}
	for name, bad := range map[string]func(){
		"no count":  func() { Limit(0, time.Minute, nil) },
		"no window": func() { Limit(1, 0, nil) },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: accepted", name)
				}
			}()
			bad()
		}()
	}
}

// a panic is logged and answered 500 as before; the hook is told as well,
// and a hook that panics is not a second panic
func TestOnPanicIsToldAndCannotBreakTheAnswer(t *testing.T) {
	openRegistries(t)
	t.Cleanup(func() { OnPanic(nil) })
	var got any
	var stack string
	var path string
	OnPanic(func(r *http.Request, v any, s []byte) { got, stack, path = v, string(s), r.URL.Path })
	h := Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { panic("nil map in billing") }))
	var w *httptest.ResponseRecorder
	captureLog(t, func() {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/invoices", nil))
	})
	if w.Code != http.StatusInternalServerError || got != "nil map in billing" || path != "/api/invoices" || !strings.Contains(stack, "hooks_test.go") {
		t.Fatalf("the hook was told %v at %q (stack names the handler: %v); answer %d", got, path, strings.Contains(stack, "hooks_test.go"), w.Code)
	}
	OnPanic(func(r *http.Request, v any, s []byte) { panic("the reporter is down") })
	out := captureLog(t, func() {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/invoices", nil))
	})
	if w.Code != http.StatusInternalServerError || !strings.Contains(out, "the OnPanic hook panicked") {
		t.Fatalf("a hook that panics: %d\n%s", w.Code, out)
	}
}

type door struct {
	Name string
	Hash string
}

func oldHash(password string, iterations int) string {
	salt := []byte("0123456789abcdef")
	key, _ := pbkdf2.Key(sha256.New, password, salt, iterations, 32)
	enc := base64.RawURLEncoding
	return fmt.Sprintf("pbkdf2$%d$%s$%s", iterations, enc.EncodeToString(salt), enc.EncodeToString(key))
}

func signIn(a *Auth[door], username, password string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(fmt.Sprintf(`{"username":%q,"password":%q}`, username, password)))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = "203.0.113.9:4000"
	w := httptest.NewRecorder()
	a.LoginHandler(w, r)
	return w
}

// what happened at the door is told to OnEvent, in order, and a hash made
// with fewer rounds is replaced at the one moment the password is known
func TestAuthTellsOfEverySignInAndRenewsAnOldHash(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	before := loginAttempts
	loginAttempts = &attemptLimiter{most: 2, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
	t.Cleanup(func() { loginAttempts = before })

	stored := map[string]string{"ada": oldHash("correct horse", 1000)}
	var events []string
	var rehashed []string
	a := &Auth[door]{
		Lookup: func(ctx context.Context, username string) (door, string, error) {
			hash, ok := stored[username]
			if !ok {
				return door{}, "", errors.New("nobody")
			}
			return door{Name: username}, hash, nil
		},
		Rehash: func(ctx context.Context, username, hash string) error {
			rehashed = append(rehashed, username)
			stored[username] = hash
			return nil
		},
		OnEvent: func(r *http.Request, e AuthEvent) {
			if e.Client != "203.0.113.9" || e.At.IsZero() {
				t.Errorf("an event without who or when: %+v", e)
			}
			events = append(events, string(e.Kind)+":"+e.Username)
		},
	}

	if w := signIn(a, "ada", "wrong"); w.Code != http.StatusUnauthorized {
		t.Fatalf("a wrong password: %d", w.Code)
	}
	if len(rehashed) != 0 {
		t.Fatal("a failed sign-in replaced a hash")
	}
	if w := signIn(a, "ada", "correct horse"); w.Code != http.StatusOK {
		t.Fatalf("the right password: %d %s", w.Code, w.Body.String())
	}
	if len(rehashed) != 1 || !strings.HasPrefix(stored["ada"], fmt.Sprintf("pbkdf2$%d$", pbkdf2Iterations)) {
		t.Fatalf("an old hash is replaced at sign-in: rehashed %v, stored %.24s", rehashed, stored["ada"])
	}
	if !DefaultHasher().Verify("correct horse", stored["ada"]) {
		t.Fatal("the new hash does not verify the password")
	}
	// current now: the next sign-in leaves it alone
	if w := signIn(a, "ada", "correct horse"); w.Code != http.StatusOK || len(rehashed) != 1 {
		t.Fatalf("a current hash was replaced again: %d, %v", w.Code, rehashed)
	}
	signIn(a, "nobody", "x")
	// two failures from this address: the next attempt is not listened to
	if w := signIn(a, "ada", "correct horse"); w.Code != http.StatusTooManyRequests {
		t.Fatalf("past the limit: %d", w.Code)
	}
	w := httptest.NewRecorder()
	out := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
	out.RemoteAddr = "203.0.113.9:4000"
	a.LogoutHandler(w, out)

	want := "login_failed:ada login:ada login:ada login_failed:nobody login_limited: logout:"
	if got := strings.Join(events, " "); got != want {
		t.Fatalf("events\n got %s\nwant %s", got, want)
	}

	// a hook that panics is logged and the sign-in is answered all the same
	loginAttempts = &attemptLimiter{most: 0}
	a.OnEvent = func(r *http.Request, e AuthEvent) { panic("audit store down") }
	var code int
	logged := captureLog(t, func() { code = signIn(a, "ada", "correct horse").Code })
	if code != http.StatusOK || !strings.Contains(logged, "Auth.OnEvent panicked") {
		t.Fatalf("a panicking hook: %d\n%s", code, logged)
	}
	// without Rehash an old hash keeps verifying and is left as it is
	stored["bob"] = oldHash("pw-bob-pw", 1000)
	a.OnEvent, a.Rehash = nil, nil
	if w := signIn(a, "bob", "pw-bob-pw"); w.Code != http.StatusOK || !strings.HasPrefix(stored["bob"], "pbkdf2$1000$") {
		t.Fatalf("without Rehash: %d, %.20s", w.Code, stored["bob"])
	}
}

func TestTheDefaultHasherKnowsAnOldHashFromACurrentOne(t *testing.T) {
	judge, ok := DefaultHasher().(Rehasher)
	if !ok {
		t.Fatal("the default hasher is not a Rehasher")
	}
	current, _ := DefaultHasher().Hash("pw")
	for hash, want := range map[string]bool{
		oldHash("pw", 1000): true,
		current:             false,
		"argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA": false,
		"": false,
	} {
		if got := judge.NeedsRehash(hash); got != want {
			t.Errorf("NeedsRehash(%.24q) = %v, want %v", hash, got, want)
		}
	}
}

// a session that lasts while it is used: written again once it is old enough
func TestRenewSessionWritesAgainOnlyWhenTheSessionIsOldEnough(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	cookie := setAndExtract(t, testSession{User: "luigi"}, time.Hour)
	ask := func(olderThan time.Duration, c *http.Cookie) (*httptest.ResponseRecorder, bool) {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		if c != nil {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		return w, RenewSession[testSession](w, r, olderThan, 8*time.Hour)
	}
	if w, renewed := ask(time.Hour, cookie); renewed || len(w.Result().Cookies()) != 0 {
		t.Fatal("a session issued a moment ago was written again")
	}
	w, renewed := ask(0, cookie)
	fresh := w.Result().Cookies()
	if !renewed || len(fresh) != 1 || fresh[0].MaxAge != int((8*time.Hour).Seconds()) {
		t.Fatalf("an old enough session is written again for the new lifetime: %v %v", renewed, fresh)
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.AddCookie(fresh[0])
	if s, ok := GetSession[testSession](r); !ok || s.User != "luigi" {
		t.Fatalf("the renewed session is the same person's: %+v %v", s, ok)
	}
	if _, renewed := ask(0, nil); renewed {
		t.Fatal("nobody was given a session")
	}
	forged := *cookie
	forged.Value = cookie.Value[:len(cookie.Value)-2] + "xx"
	if w, renewed := ask(0, &forged); renewed || len(w.Result().Cookies()) != 0 {
		t.Fatal("a cookie that does not verify was renewed")
	}
}

// one customer line is a whole /64: its addresses share the failures
func TestTheLoginLimitCountsAnIPv6LineAsOne(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	before := loginAttempts
	loginAttempts = &attemptLimiter{most: 2, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
	t.Cleanup(func() { loginAttempts = before })
	a := &Auth[door]{Lookup: func(ctx context.Context, username string) (door, string, error) {
		return door{}, "", errors.New("nobody")
	}}
	from := func(remote string) int {
		r := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(`{"username":"x","password":"y"}`))
		r.Header.Set("Content-Type", "application/json")
		r.RemoteAddr = remote
		w := httptest.NewRecorder()
		a.LoginHandler(w, r)
		return w.Code
	}
	if from("[2001:db8:7:7::1]:4000") != 401 || from("[2001:db8:7:7:abcd::2]:4000") != 401 {
		t.Fatal("the first two failures are failures")
	}
	if got := from("[2001:db8:7:7:ffff:ffff:ffff:3]:4000"); got != http.StatusTooManyRequests {
		t.Fatalf("a third address of the same /64 had failures of its own: %d", got)
	}
	if got := from("[2001:db8:7:8::1]:4000"); got != 401 {
		t.Fatalf("the next /64 was held for its neighbour: %d", got)
	}
}

// an identity WithSession gave one request - a token's - is never written
// into the cookie of the browser that sent it, whose own session it is not
func TestRenewSessionNeverWritesWhatWithSessionGave(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.AddCookie(setAndExtract(t, testSession{User: "ada"}, time.Hour))
	w := httptest.NewRecorder()
	if RenewSession[testSession](w, WithSession(r, testSession{User: "bot"}), 0, 8*time.Hour) {
		t.Error("renewed a session the request did not come with")
	}
	for _, c := range w.Result().Cookies() {
		next := httptest.NewRequest(http.MethodGet, "/", nil)
		next.AddCookie(c)
		s, _ := GetSession[testSession](next)
		t.Errorf("ada's browser was given a cookie of %q", s.User)
	}
	// the same browser without the token is renewed as ever
	if !RenewSession[testSession](httptest.NewRecorder(), r, 0, 8*time.Hour) {
		t.Error("the browser's own session was not renewed")
	}
}
