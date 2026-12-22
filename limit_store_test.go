package borgo

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// a store of the test's own: what it was asked, and what it answers
type recordingStore struct {
	mu   sync.Mutex
	keys []string
	err  error
	wait time.Duration
}

func (s *recordingStore) Take(_ context.Context, key string, most int, per time.Duration) (time.Duration, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keys = append(s.keys, key)
	return s.wait, s.err
}

func TestLimitWithAStoreCountsUnderTheLimitsName(t *testing.T) {
	store := &recordingStore{}
	served := 0
	h := LimitWith(LimitOptions{Most: 2, Per: time.Minute, Store: store, Name: "contact"})(func(w http.ResponseWriter, r *http.Request) { served++ })
	req := httptest.NewRequest("POST", "/api/contact", nil)
	req.RemoteAddr = "203.0.113.9:4000"
	h(httptest.NewRecorder(), req)
	if served != 1 || len(store.keys) != 1 || store.keys[0] != "contact:203.0.113.9" {
		t.Fatalf("served %d, keys %v", served, store.keys)
	}
	store.wait = 1500 * time.Millisecond
	rec := httptest.NewRecorder()
	h(rec, req)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") != "2" || served != 1 {
		t.Fatalf("a wait the store asked for: %d, Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
}

// a store that fails refuses: neither everybody let in nor the server down
func TestAStoreThatFailsRefusesWith503(t *testing.T) {
	store := &recordingStore{err: errors.New("connection refused")}
	served := false
	h := LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "login"})(func(w http.ResponseWriter, r *http.Request) { served = true })
	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest("POST", "/api/login", nil))
	if served || rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != "1" {
		t.Fatalf("served %v, %d %q", served, rec.Code, rec.Header().Get("Retry-After"))
	}
	if strings.Contains(rec.Body.String(), "connection refused") {
		t.Error("the store's error reached the client")
	}
}

func TestLimitWithRefusesWhatCannotBeALimit(t *testing.T) {
	for name, f := range map[string]func(){
		"no count":         func() { LimitWith(LimitOptions{Per: time.Minute}) },
		"no window":        func() { LimitWith(LimitOptions{Most: 1}) },
		"a store, no name": func() { LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: NewMemoryLimitStore()}) },
		"a name with a :":  func() { LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: NewMemoryLimitStore(), Name: "a:b"}) },
		"a name too long": func() {
			LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: NewMemoryLimitStore(), Name: strings.Repeat("a", 65)})
		},
		"a name with space": func() { LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: NewMemoryLimitStore(), Name: "a b"}) },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: did not panic", name)
				}
			}()
			f()
		}()
	}
}

// two limits on one store are two counts; one limit on two routes is one
func TestOneMemoryStoreKeepsLimitsApartByName(t *testing.T) {
	store := NewMemoryLimitStore()
	ok := func(w http.ResponseWriter, r *http.Request) {}
	a := LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "a"})(ok)
	b := LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "b"})(ok)
	aAgain := LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "a"})(ok)
	status := func(h http.HandlerFunc) int {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest("GET", "/", nil))
		return rec.Code
	}
	if status(a) != 200 || status(b) != 200 {
		t.Fatal("a first request was refused")
	}
	if status(aAgain) != http.StatusTooManyRequests {
		t.Error("the same name on another route did not share the count, as instances sharing a store must")
	}
}

func TestMemoryStoreWindowEnds(t *testing.T) {
	store := NewMemoryLimitStore()
	now := time.Unix(1_000_000, 0)
	store.now = func() time.Time { return now }
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		if wait, _ := store.Take(ctx, "k", 3, time.Second); wait != 0 {
			t.Fatalf("take %d waited %s", i, wait)
		}
	}
	if wait, _ := store.Take(ctx, "k", 3, time.Second); wait != time.Second {
		t.Fatalf("the fourth waited %s", wait)
	}
	now = now.Add(time.Second)
	if wait, _ := store.Take(ctx, "k", 3, time.Second); wait != 0 {
		t.Fatalf("a new window waited %s", wait)
	}
	if _, err := store.Take(ctx, "k", 0, time.Second); err == nil {
		t.Error("a count of zero was taken")
	}
}

// Limit is LimitWith on a store of its own, as before: each call its own book
func TestLimitIsStillABookPerCall(t *testing.T) {
	ok := func(w http.ResponseWriter, r *http.Request) {}
	one, two := Limit(1, time.Minute, nil)(ok), Limit(1, time.Minute, nil)(ok)
	for _, h := range []http.HandlerFunc{one, two} {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest("GET", "/", nil))
		if rec.Code != 200 {
			t.Fatal("two calls to Limit shared a count")
		}
	}
}

// forgetfulStore is a LimitStore whose Forgive honours its context, as a
// database's does
type forgetfulStore struct {
	*MemoryLimitStore
	hang     bool
	deadline bool
	forgiven int
}

func (s *forgetfulStore) Forgive(ctx context.Context, key string) error {
	_, s.deadline = ctx.Deadline()
	if s.hang && s.deadline {
		<-ctx.Done()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.forgiven++
	return s.MemoryLimitStore.Forgive(ctx, key)
}

// a browser that submits twice aborts the first request: the password was
// right, and its count is given back although nobody waits for the answer
func TestASignInWhoseClientLeftIsStillForgiven(t *testing.T) {
	store := &forgetfulStore{MemoryLimitStore: NewMemoryLimitStore()}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	forgiveSignIn(httptest.NewRequest("POST", "/login", nil).WithContext(ctx), store, "192.0.2.1")
	if store.forgiven != 1 {
		t.Error("the count of a right password was kept because the client had left")
	}
	if !store.deadline {
		t.Error("Forgive has no deadline: a store that does not answer holds the sign-in for good")
	}
}
