package dbtest

import (
	"context"
	"database/sql"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/limitpg"
)

// limitpg is Postgres alone: an empty schema of its own, with the table
func database(t *testing.T) *sql.DB {
	t.Helper()
	db := postgresBackend.open(t)
	if _, err := db.Exec(limitpg.Schema); err != nil {
		t.Fatal(err)
	}
	// twice: the schema is to be run with migrations that run again
	if _, err := db.Exec(limitpg.Schema); err != nil {
		t.Fatal(err)
	}
	return db
}

// two instances, each with its own store on one database, answering one
// client between them: the limit is met once, not once per instance
func TestInstancesOnOneDatabaseShareTheCount(t *testing.T) {
	db := database(t)
	var served atomic.Int64
	instance := func() http.HandlerFunc {
		return borgo.LimitWith(borgo.LimitOptions{Most: 5, Per: time.Minute, Store: limitpg.New(db), Name: "contact"})(
			func(w http.ResponseWriter, r *http.Request) { served.Add(1) })
	}
	a, b := instance(), instance()
	var wg sync.WaitGroup
	var refused atomic.Int64
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(h http.HandlerFunc) {
			defer wg.Done()
			req := httptest.NewRequest("POST", "/api/contact", nil)
			req.RemoteAddr = "198.51.100.7:5000"
			rec := httptest.NewRecorder()
			h(rec, req)
			if rec.Code == http.StatusTooManyRequests {
				refused.Add(1)
				if rec.Header().Get("Retry-After") == "" {
					t.Error("a refusal without Retry-After")
				}
			}
		}([]http.HandlerFunc{a, b}[i%2])
	}
	wg.Wait()
	if served.Load() != 5 || refused.Load() != 35 {
		t.Fatalf("served %d, refused %d: want 5 and 35", served.Load(), refused.Load())
	}
	// another client has a count of its own
	req := httptest.NewRequest("POST", "/api/contact", nil)
	req.RemoteAddr = "198.51.100.8:5000"
	rec := httptest.NewRecorder()
	a(rec, req)
	if rec.Code != 200 {
		t.Fatalf("another client was refused: %d", rec.Code)
	}
}

func TestAWindowEndsAndIsSwept(t *testing.T) {
	db := database(t)
	store := limitpg.New(db)
	ctx := context.Background()
	// counted in a window that does not end meanwhile, however slow the disk
	for i := 0; i < 2; i++ {
		if wait, err := store.Take(ctx, "k", 2, 5*time.Minute); err != nil || wait != 0 {
			t.Fatalf("take %d: %s %v", i, wait, err)
		}
	}
	wait, err := store.Take(ctx, "k", 2, 5*time.Minute)
	if err != nil || wait <= 0 || wait > 5*time.Minute {
		t.Fatalf("the third: wait %s, %v", wait, err)
	}
	// knocking past the limit does not move the end of the window, nor grow
	// the count without bound
	ends := func() (at time.Time) {
		t.Helper()
		if err := db.QueryRow(`select until from borgo_limits where key = 'k'`).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	before := ends()
	for i := 0; i < 50; i++ {
		store.Take(ctx, "k", 2, 5*time.Minute)
	}
	var count int
	db.QueryRow(`select count from borgo_limits where key = 'k'`).Scan(&count)
	if count != 2 {
		t.Errorf("the count is %d past the limit, want most: a refusal is not counted", count)
	}
	if after := ends(); !after.Equal(before) {
		t.Errorf("knocking moved the end of the window from %s to %s", before, after)
	}
	// and one that is over lets the key in
	store.Take(ctx, "brief", 1, 300*time.Millisecond)
	time.Sleep(350 * time.Millisecond)
	if wait, err := store.Take(ctx, "brief", 1, 300*time.Millisecond); err != nil || wait != 0 {
		t.Fatalf("after the window: %s %v", wait, err)
	}
	store.Take(ctx, "gone", 1, time.Millisecond)
	time.Sleep(20 * time.Millisecond)
	n, err := store.Sweep(ctx)
	if err != nil || n < 1 {
		t.Fatalf("sweep: %d %v", n, err)
	}
	var left int
	db.QueryRow(`select count(*) from borgo_limits where key = 'gone'`).Scan(&left)
	if left != 0 {
		t.Error("a window that was over was not swept")
	}
}

func TestAKeyThatCannotBeOneIsAnError(t *testing.T) {
	db := database(t)
	store := limitpg.New(db)
	if _, err := store.Take(context.Background(), "", 1, time.Second); err == nil {
		t.Error("an empty key was taken")
	}
	long := make([]byte, 513)
	for i := range long {
		long[i] = 'a'
	}
	if _, err := store.Take(context.Background(), string(long), 1, time.Second); err == nil {
		t.Error("a key of 513 bytes was taken")
	}
	if _, err := store.Take(context.Background(), "k", 0, time.Second); err == nil {
		t.Error("a count of zero was taken")
	}
}

// a database that is gone is an error the limit answers 503 for
func TestAStoreOnAClosedDatabaseFails(t *testing.T) {
	db := database(t)
	store := limitpg.New(db)
	db.Close()
	h := borgo.LimitWith(borgo.LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "x"})(func(w http.ResponseWriter, r *http.Request) {})
	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest("GET", "/", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("%d", rec.Code)
	}
}

// the sign-in limit of borgo.Auth on the store: failures counted, a right
// password given back, an address met once between two instances
func TestTheSignInLimitOnPostgres(t *testing.T) {
	db := database(t)
	store := limitpg.New(db)
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if wait, _ := store.Take(ctx, "borgo.login:198.51.100.4", 2, time.Minute); wait != 0 {
			t.Fatalf("take %d waited", i)
		}
	}
	// a right password: one given back, and the next is let in
	if err := store.Forgive(ctx, "borgo.login:198.51.100.4"); err != nil {
		t.Fatal(err)
	}
	if wait, _ := store.Take(ctx, "borgo.login:198.51.100.4", 2, time.Minute); wait != 0 {
		t.Fatal("a count given back was not")
	}
	if wait, _ := store.Take(ctx, "borgo.login:198.51.100.4", 2, time.Minute); wait == 0 {
		t.Fatal("past the limit, let in")
	}
	// never below zero, and a key nobody counted is no error
	for i := 0; i < 5; i++ {
		store.Forgive(ctx, "borgo.login:nobody")
	}
	var _ borgo.LimitForgiver = store
}

// a refusal is not a count: a client that knocked once too often while its
// right password was being checked is given that count back like any other,
// as the process's own book does
func TestARefusalDoesNotKeepACountGivenBack(t *testing.T) {
	ctx := context.Background()
	for name, store := range map[string]interface {
		borgo.LimitStore
		borgo.LimitForgiver
	}{"memory": borgo.NewMemoryLimitStore(), "limitpg": limitpg.New(database(t))} {
		for i := range 2 {
			if wait, err := store.Take(ctx, "k", 2, time.Minute); wait != 0 || err != nil {
				t.Fatalf("%s: take %d: %s, %v", name, i, wait, err)
			}
		}
		for range 3 {
			if wait, err := store.Take(ctx, "k", 2, time.Minute); wait <= 0 || wait > time.Minute || err != nil {
				t.Fatalf("%s: past the limit: %s, %v", name, wait, err)
			}
		}
		if err := store.Forgive(ctx, "k"); err != nil {
			t.Fatal(err)
		}
		if wait, err := store.Take(ctx, "k", 2, time.Minute); wait != 0 || err != nil {
			t.Errorf("%s: the count given back did not let the next one in: %s, %v", name, wait, err)
		}
	}
}

// a limit as large as an int is a limit nobody meets, not an error that
// LimitWith answers 503 for
func TestALimitAsLargeAsAnInt(t *testing.T) {
	store := limitpg.New(database(t))
	for _, most := range []int{math.MaxInt32 - 1, math.MaxInt32, math.MaxInt} {
		for range 2 {
			if wait, err := store.Take(context.Background(), "k", most, time.Minute); wait != 0 || err != nil {
				t.Errorf("%d: %s, %v", most, wait, err)
			}
		}
	}
}
