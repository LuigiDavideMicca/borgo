// Package pgtest runs package limitpg against a real Postgres. It is a
// module of its own so that the driver it needs is no requirement of
// borgo's.
//
//	DATABASE_URL=postgres://... go test ./...
//
// Without DATABASE_URL the tests are skipped, unless JOBS_REQUIRE_DATABASE is
// set, as it is in CI: there a skip would read as a pass.
package pgtest

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/LuigiDavideMicca/borgo"
	"github.com/LuigiDavideMicca/borgo/limitpg"
)

func database(t *testing.T) *sql.DB {
	t.Helper()
	raw := os.Getenv("DATABASE_URL")
	if raw == "" {
		if os.Getenv("JOBS_REQUIRE_DATABASE") != "" {
			t.Fatal("JOBS_REQUIRE_DATABASE is set and DATABASE_URL is not")
		}
		t.Skip("DATABASE_URL is not set: the store is not run")
	}
	admin, err := sql.Open("pgx", raw)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := fmt.Sprintf("limits_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(`create schema ` + schema); err != nil {
		t.Fatalf("no database to run the store on: %v", err)
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	query := u.Query()
	query.Set("search_path", schema)
	u.RawQuery = query.Encode()
	pool, err := sql.Open("pgx", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if again, err := sql.Open("pgx", raw); err == nil {
			again.Exec(`drop schema ` + schema + ` cascade`)
			again.Close()
		}
	})
	if _, err := pool.Exec(limitpg.Schema); err != nil {
		t.Fatal(err)
	}
	// twice: the schema is to be run with migrations that run again
	if _, err := pool.Exec(limitpg.Schema); err != nil {
		t.Fatal(err)
	}
	return pool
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
	for i := 0; i < 2; i++ {
		if wait, err := store.Take(ctx, "k", 2, 300*time.Millisecond); err != nil || wait != 0 {
			t.Fatalf("take %d: %s %v", i, wait, err)
		}
	}
	wait, err := store.Take(ctx, "k", 2, 300*time.Millisecond)
	if err != nil || wait <= 0 || wait > 300*time.Millisecond {
		t.Fatalf("the third: wait %s, %v", wait, err)
	}
	// knocking past the limit does not move the end of the window, nor grow
	// the count without bound
	for i := 0; i < 50; i++ {
		store.Take(ctx, "k", 2, 300*time.Millisecond)
	}
	var count int
	db.QueryRow(`select count from borgo_limits where key = 'k'`).Scan(&count)
	if count != 3 {
		t.Errorf("the count is %d past the limit, want most+1", count)
	}
	time.Sleep(350 * time.Millisecond)
	if wait, err := store.Take(ctx, "k", 2, 300*time.Millisecond); err != nil || wait != 0 {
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
