package borgo

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func signInFrom(a *Auth[testUser], password, addr string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(`{"username":"luigi","password":"`+password+`"}`))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = addr
	w := httptest.NewRecorder()
	a.LoginHandler(w, r)
	return w
}

// two instances, two Auths, one store: an address meets the limit once
// between them, and a right password is given back, as in the process's book
func TestTheSignInLimitIsSharedThroughAStore(t *testing.T) {
	withLoginAttempts(t, 3)
	store := NewMemoryLimitStore()
	one, _ := testAuth(t)
	two, _ := testAuth(t)
	one.LimitStore, two.LimitStore = store, store
	var limited int
	for _, a := range []*Auth[testUser]{one, two} {
		a.OnEvent = func(r *http.Request, e AuthEvent) {
			if e.Kind == AuthLoginLimited {
				limited++
			}
		}
	}
	if w := signInFrom(one, "hunter22", "198.51.100.4:1"); w.Code != http.StatusOK {
		t.Fatalf("a right password: %d", w.Code)
	}
	for i, a := range []*Auth[testUser]{one, two, one} {
		if w := signInFrom(a, "wrong", "198.51.100.4:1"); w.Code != http.StatusUnauthorized {
			t.Fatalf("failure %d: %d", i, w.Code)
		}
	}
	w := signInFrom(two, "hunter22", "198.51.100.4:1")
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" || limited != 1 {
		t.Fatalf("the fourth, on the other instance: %d, limited %d", w.Code, limited)
	}
	// the process's own book was not used
	if wait := loginAttempts.wait(ByClient(httptest.NewRequest("GET", "/", nil))); wait > 0 {
		t.Error("the process's book counted a sign-in a store was given")
	}
	// another address has its own count
	if w := signInFrom(two, "hunter22", "198.51.100.5:1"); w.Code != http.StatusOK {
		t.Fatalf("another address: %d", w.Code)
	}
}

type failingStore struct{}

func (failingStore) Take(context.Context, string, int, time.Duration) (time.Duration, error) {
	return 0, errors.New("database down")
}

func TestASignInStoreThatFailsRefusesWith503(t *testing.T) {
	withLoginAttempts(t, 3)
	a, _ := testAuth(t)
	a.LimitStore = failingStore{}
	w := signInFrom(a, "hunter22", "198.51.100.4:1")
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "1" || strings.Contains(w.Body.String(), "database") {
		t.Fatalf("%d %q %s", w.Code, w.Header().Get("Retry-After"), w.Body)
	}
	if strings.Contains(w.Header().Get("Set-Cookie"), "borgo_session") {
		t.Error("a sign-in the store could not count set a session")
	}
}

// BORGO_LOGIN_ATTEMPTS=0 turns the limit off whatever the store
func TestNoSignInLimitAsksNoStore(t *testing.T) {
	withLoginAttempts(t, 0)
	a, _ := testAuth(t)
	a.LimitStore = failingStore{}
	if w := signInFrom(a, "hunter22", "198.51.100.4:1"); w.Code != http.StatusOK {
		t.Fatalf("%d", w.Code)
	}
}
