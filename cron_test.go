package borgo

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
)

// what borgo.Cron registers is global, as routes are: each test takes its
// jobs out again
func cleanCrons(t *testing.T) {
	t.Helper()
	crons.mu.Lock()
	before := crons.jobs
	crons.mu.Unlock()
	t.Cleanup(func() {
		crons.mu.Lock()
		crons.jobs = before
		crons.serving = false
		crons.mu.Unlock()
	})
}

func TestCronRefusesAtRegistrationWhatWouldNeverRun(t *testing.T) {
	cleanCrons(t)
	run := func(context.Context) error { return nil }
	panics := func(what string, register func()) {
		t.Helper()
		defer func() {
			r := recover()
			if r == nil || !strings.HasPrefix(r.(string), "borgo.Cron: ") {
				t.Errorf("%s: %v", what, r)
			}
		}()
		register()
	}
	panics("a spec cron cannot read", func() { Cron("every day", "a", run) })
	panics("a name with a space", func() { Cron("@daily", "a b", run) })
	panics("no run", func() { Cron("@daily", "a", nil) })
	j := Cron("@daily", "report", run)
	if j.Name != "report" || j.Spec != "@daily" || j.Overlap != cron.Skip || j.Missed != cron.Forget {
		t.Errorf("%+v", j)
	}
	panics("a name twice", func() { Cron("@hourly", "report", run) })
}

func TestBorgoCronZeroRunsNoSchedule(t *testing.T) {
	cleanCrons(t)
	Cron("@every 1s", "never-here", func(context.Context) error { return nil })
	t.Setenv("BORGO_CRON", "0")
	if err := startCrons(); err != nil {
		t.Fatal(err)
	}
	servingEnded()
	if strings.Contains(renderGauges(), `name="never-here"`) {
		t.Error("BORGO_CRON=0 started the job")
	}
	t.Setenv("BORGO_CRON", "nope")
	if err := startCrons(); err == nil || !strings.Contains(err.Error(), "BORGO_CRON") {
		t.Errorf("%v", err)
	}
	servingEnded()
}

func TestServeContextRunsTheCronJobsAndStopsThem(t *testing.T) {
	cleanCrons(t)
	// ServeContext latches the route registry; the tests after this one
	// register checks of their own
	t.Cleanup(func() {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	ln.Close()
	t.Setenv("BORGO_HOST", "127.0.0.1")
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("API_PORT", port)
	t.Setenv("BORGO_SHUTDOWN_TIMEOUT", "2s")

	var runs atomic.Int32
	var stoppedWell atomic.Bool
	began := make(chan struct{}, 10)
	j := Cron("@every 1s", "tick-under-serve", func(ctx context.Context) error {
		runs.Add(1)
		began <- struct{}{}
		select {
		case <-ctx.Done():
		case <-time.After(300 * time.Millisecond):
			stoppedWell.Store(true)
		}
		return nil
	})
	j.Timeout = 5 * time.Second

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	select {
	case <-began:
	case <-time.After(10 * time.Second):
		t.Fatal("the job did not run under ServeContext")
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("a Cron registered while serving was taken")
			}
		}()
		Cron("@hourly", "too-late", func(context.Context) error { return nil })
	}()
	res, err := http.Get("http://127.0.0.1:" + port + "/healthz")
	if err == nil {
		res.Body.Close()
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("ServeContext did not return")
	}
	// the run going when the shutdown began was let finish, within the grace
	if !stoppedWell.Load() {
		t.Error("the run was cut instead of finishing within the grace")
	}
	after := runs.Load()
	time.Sleep(1500 * time.Millisecond)
	if runs.Load() != after {
		t.Error("a job ran after ServeContext returned")
	}
	out := renderGauges()
	if !strings.Contains(out, `borgo_cron_runs_total{name="tick-under-serve",result="ok"}`) {
		t.Errorf("/metrics does not name the job:\n%s", out)
	}
	// serving ended: a job may be registered again, for the next run
	Cron("@hourly", "after-serve", func(context.Context) error { return nil })
}
