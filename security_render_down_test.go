package borgo

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// docs/design/security-tests.md, the limits: a render service that hangs
// left the container "unhealthy" for ever - Docker restarts what exits, not
// what is unhealthy. With BORGO_RENDER_DOWN_EXIT the front exits once the
// render service has not answered for that long, and the restart policy
// takes over.
func TestTheFrontLeavesWhenTheRenderServiceStaysDown(t *testing.T) {
	// a test before this one may have ended in a shutdown, and one that is
	// draining is not watched
	cleanReadiness(t)
	// on a clock of its own: what is measured is the length of two outages, and
	// a machine that stands still would make two short ones into a long one
	synctest.Test(t, func(t *testing.T) {
		var state atomic.Value
		state.Store("reachable")
		probe := func() string { return state.Load().(string) }
		exited := make(chan string, 1)
		stop := make(chan struct{})
		defer close(stop)
		go watchRenderDown(probe, 200*time.Millisecond, 10*time.Millisecond, stop, func(why string) { exited <- why })

		// reachable: nothing happens, however long
		select {
		case why := <-exited:
			t.Fatalf("left while the render service answered: %s", why)
		case <-time.After(400 * time.Millisecond):
		}
		// down for less than the time, then back: the clock starts again
		state.Store("down")
		time.Sleep(100 * time.Millisecond)
		state.Store("reachable")
		time.Sleep(60 * time.Millisecond)
		state.Store("down")
		time.Sleep(120 * time.Millisecond)
		select {
		case why := <-exited:
			t.Fatalf("left after two short outages that were not one long one: %s", why)
		default:
		}
		// down for the whole time: it leaves, once, and says why
		select {
		case why := <-exited:
			if !strings.Contains(why, "BORGO_RENDER_DOWN_EXIT") || !strings.Contains(why, "render service") {
				t.Errorf("the reason: %q", why)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("the render service stayed down and the front stayed")
		}
	})
}

// a render service that has not answered yet is starting, not hung: a first
// build may take minutes, and the clock runs from the first answer
func TestARenderServiceThatNeverAnsweredIsNotAnOutage(t *testing.T) {
	exited := make(chan string, 1)
	stop := make(chan struct{})
	go watchRenderDown(func() string { return "down" }, 50*time.Millisecond, 5*time.Millisecond, stop, func(why string) { exited <- why })
	select {
	case why := <-exited:
		t.Fatalf("left before the render service ever answered: %s", why)
	case <-time.After(300 * time.Millisecond):
	}
	close(stop)
}

func TestTheTimeARenderServiceMayStayDownIsTheOperatorsToSay(t *testing.T) {
	for value, want := range map[string]time.Duration{"": 0, "0": 0, "90s": 90 * time.Second, "5m": 5 * time.Minute} {
		t.Setenv("BORGO_RENDER_DOWN_EXIT", value)
		if got, err := envRenderDownExit(); err != nil || got != want {
			t.Errorf("BORGO_RENDER_DOWN_EXIT=%q: %s %v, want %s", value, got, err, want)
		}
	}
	for _, bad := range []string{"soon", "-5s", "3s"} {
		t.Setenv("BORGO_RENDER_DOWN_EXIT", bad)
		if _, err := envRenderDownExit(); err == nil || !strings.Contains(err.Error(), "BORGO_RENDER_DOWN_EXIT") {
			t.Errorf("BORGO_RENDER_DOWN_EXIT=%q booted: %v", bad, err)
		}
	}
	// unset: no front watches anything
	renderer := httptest.NewServer(http.NotFoundHandler())
	defer renderer.Close()
	if w := hostGet(t, newFrontHandler(http.NotFoundHandler(), frontOptions{}, newSecurityRenderer(t).url, testInternalKey, testRenderWait), "GET", "app.example", "/healthz"); w.Code == 0 {
		t.Error("unreachable")
	}
}
