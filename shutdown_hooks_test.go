package borgo

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/stopping"
)

// what a jobs.Queue is to borgo's shutdown: stopped after the drain, with the
// requests, under their grace, and before ServeContext returns. Both shapes
// of a run: an api alone, and the front of a render service
func TestShutdownStopsWhatWasAddedUnderTheGrace(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "<html></html>")
	}))
	defer renderer.Close()
	for _, front := range []bool{false, true} {
		name := "api alone"
		if front {
			name = "front"
		}
		t.Run(name, func(t *testing.T) {
			restoreRegistry(t)
			t.Setenv("API_PORT", freePort(t))
			t.Setenv("PORT", freePort(t))
			t.Setenv("BORGO_SHUTDOWN_DELAY", "300ms")
			t.Setenv("BORGO_SHUTDOWN_TIMEOUT", "2s")
			t.Setenv("BORGO_RENDER_URL", "")
			if front {
				t.Setenv("BORGO_RENDER_URL", renderer.URL)
				t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
			}

			var cancelledAt time.Time
			type stop struct {
				at       time.Time
				deadline time.Time
				hasOne   bool
			}
			stopped := make(chan stop, 2)
			finished := make(chan time.Time, 1)
			remove := stopping.Add(func(ctx context.Context) {
				deadline, ok := ctx.Deadline()
				stopped <- stop{time.Now(), deadline, ok}
				time.Sleep(200 * time.Millisecond)
				finished <- time.Now()
			})
			defer remove()

			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan error, 1)
			go func() { done <- ServeContext(ctx) }()
			waitHealthy(t)
			cancelledAt = time.Now()
			cancel()

			var s stop
			select {
			case s = <-stopped:
			case err := <-done:
				t.Fatalf("ServeContext returned %v without stopping what was added", err)
			case <-time.After(10 * time.Second):
				t.Fatal("what was added was never stopped")
			}
			if waited := s.at.Sub(cancelledAt); waited < 300*time.Millisecond {
				t.Errorf("stopped %v after the signal, inside BORGO_SHUTDOWN_DELAY", waited)
			}
			if !s.hasOne {
				t.Fatal("stopped with no deadline under BORGO_SHUTDOWN_TIMEOUT=2s")
			}
			if left := s.deadline.Sub(s.at); left < 1500*time.Millisecond || left > 2*time.Second {
				t.Errorf("stopped with %v left, want the grace of 2s", left)
			}
			var returned time.Time
			select {
			case err := <-done:
				returned = time.Now()
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(10 * time.Second):
				t.Fatal("ServeContext never returned")
			}
			select {
			case at := <-finished:
				if returned.Before(at) {
					t.Error("ServeContext returned before what was added had stopped")
				}
			default:
				t.Error("ServeContext returned before what was added had stopped")
			}
			if len(stopped) != 0 {
				t.Error("stopped twice")
			}
		})
	}
}

// with BORGO_SHUTDOWN_TIMEOUT=0 a request is waited for however long it
// takes, and so is what was added: no deadline
func TestAShutdownWithNoGraceGivesNoDeadline(t *testing.T) {
	restoreRegistry(t)
	t.Setenv("API_PORT", freePort(t))
	t.Setenv("BORGO_SHUTDOWN_TIMEOUT", "0")
	t.Setenv("BORGO_RENDER_URL", "")
	got := make(chan bool, 1)
	defer stopping.Add(func(ctx context.Context) {
		_, ok := ctx.Deadline()
		got <- ok
	})()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	waitHealthy(t)
	cancel()
	select {
	case hasDeadline := <-got:
		if hasDeadline {
			t.Error("a grace of 0 gave a deadline")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("never stopped")
	}
	<-done
}

func waitHealthy(t *testing.T) {
	t.Helper()
	port := os.Getenv("PORT")
	if os.Getenv("BORGO_RENDER_URL") == "" {
		port = os.Getenv("API_PORT")
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		res, err := http.Get("http://127.0.0.1:" + port + "/healthz")
		if err == nil {
			res.Body.Close()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("never came up on %s: %v", port, err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
