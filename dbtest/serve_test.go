package dbtest

import (
	"context"
	"net"
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// a queue started beside borgo.ServeContext is stopped by its shutdown: it
// goes on through BORGO_SHUTDOWN_DELAY, then what is running is given
// BORGO_SHUTDOWN_TIMEOUT, and what has not finished is given back before
// ServeContext returns
func TestBorgosShutdownStopsTheQueue(t *testing.T) {
	b := sqliteBackend
	if os.Getenv("DATABASE_URL") != "" {
		b = postgresBackend
	}
	db := withJobs(t, b)
	t.Setenv("BORGO_HOST", "127.0.0.1")
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("API_PORT", freePort(t))
	t.Setenv("BORGO_SHUTDOWN_DELAY", "400ms")
	t.Setenv("BORGO_SHUTDOWN_TIMEOUT", "1s")

	q := quick(db, b)
	var duringDelay atomic.Int32
	stuck := make(chan struct{}, 1)
	q.Register(jobs.Kind{Name: "quick", Run: func(context.Context, jobs.Job) error { duringDelay.Add(1); return nil }})
	q.Register(jobs.Kind{Name: "stuck", Attempts: 3, Run: func(ctx context.Context, _ jobs.Job) error {
		stuck <- struct{}{}
		<-ctx.Done()
		return ctx.Err()
	}})
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- borgo.ServeContext(ctx) }()
	waitUp(t)
	q.Enqueue(context.Background(), db, "stuck", "held", "")
	<-stuck

	cancel()
	// draining: the queue still runs what is enqueued
	q.Enqueue(context.Background(), db, "quick", "in-the-delay", "")
	eventually(t, "a job enqueued during the delay runs", func() bool { return duringDelay.Load() == 1 })

	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("ServeContext did not return")
	}
	if r := read(t, b, db, "stuck", "held"); r.state != "ready" || r.attempts != 0 {
		t.Fatalf("ServeContext returned with the stuck job %+v", r)
	}
	// stopped: nothing more is claimed
	q.Enqueue(context.Background(), db, "quick", "after", "")
	time.Sleep(200 * time.Millisecond)
	if r := read(t, b, db, "quick", "after"); r.state != "ready" {
		t.Fatalf("a stopped queue ran %+v", r)
	}
}

func freePort(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	return port
}

func waitUp(t *testing.T) {
	t.Helper()
	port := os.Getenv("API_PORT")
	eventually(t, "the api answers", func() bool {
		res, err := http.Get("http://127.0.0.1:" + port + "/healthz")
		if err != nil {
			return false
		}
		res.Body.Close()
		return true
	})
}
