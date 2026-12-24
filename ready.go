package borgo

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// /healthz says the process is alive, and says it with 200 whatever else is
// true: a monitor reads its body. A load balancer does not read bodies. It
// needs a status that means "send me requests" or "do not", and it needs it
// to turn before the process goes, not after.
//
// /readyz is that answer: 200 when the render service is reachable, every
// check the app registered passes, and the process is not on its way out;
// 503 otherwise. It names what failed and never why - the reason is in the
// log, and this answers anyone.

type readyCheck struct {
	name  string
	check func(ctx context.Context) error
}

var readiness struct {
	mu     sync.Mutex
	checks []readyCheck
	// what failed at the last look, so a failure is logged when it begins
	// and when it ends, not once per probe
	failing map[string]bool
}

// draining is set when the process has been told to stop: /readyz answers
// 503 from then on, while the listeners stay open for BORGO_SHUTDOWN_DELAY
var draining atomic.Bool

// how long one check may take before it counts as failed: a probe that
// waits on a database that is down must still answer the balancer in time
var readyCheckTimeout = 2 * time.Second

// Ready registers something this app cannot serve without: /readyz answers
// 503 for as long as check returns an error or takes more than two seconds.
// Called from init or main, before Serve.
//
//	borgo.Ready("database", func(ctx context.Context) error { return db.PingContext(ctx) })
//
// A check runs on every probe of /readyz, so it has to be cheap: a ping, not
// a query. What depends on something this instance can do without - a mail
// relay, a search index - is not a readiness check: failing it takes the
// instance out of rotation.
func Ready(name string, check func(ctx context.Context) error) {
	if name == "" || check == nil {
		panic("borgo.Ready: a check needs a name and a function")
	}
	readiness.mu.Lock()
	defer readiness.mu.Unlock()
	for _, c := range readiness.checks {
		if c.name == name {
			panic("borgo.Ready: " + name + " is registered twice")
		}
	}
	readiness.checks = append(readiness.checks, readyCheck{name, check})
}

// One run of a check at a time, shared by every probe that arrives while
// it runs. /readyz answers anybody, and a check that hangs past its context
// used to be started again by each probe: three hundred probes, three
// hundred goroutines waiting on the same dead database (found by the
// verifier of 1.1). Now it is one, and the probes wait on it together.
type readyFlight struct {
	done chan struct{}
	err  error
}

var readyFlights = struct {
	mu sync.Mutex
	in map[string]*readyFlight
}{in: map[string]*readyFlight{}}

func flyCheck(c readyCheck) *readyFlight {
	readyFlights.mu.Lock()
	defer readyFlights.mu.Unlock()
	if f := readyFlights.in[c.name]; f != nil {
		return f
	}
	f := &readyFlight{done: make(chan struct{})}
	readyFlights.in[c.name] = f
	// read here, by the probe that starts the run, and not by the run: it may
	// begin after the probe has gone
	timeout := readyCheckTimeout
	go func() {
		defer func() {
			if v := recover(); v != nil {
				log.Printf("borgo: readiness check %q panicked: %v", c.name, v)
				f.err = context.Canceled
			}
			readyFlights.mu.Lock()
			delete(readyFlights.in, c.name)
			readyFlights.mu.Unlock()
			close(f.done)
		}()
		// its own time, not a probe's: the probe that started it may leave
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		f.err = c.check(ctx)
	}()
	return f
}

// failedChecks runs every registered check side by side and names the ones
// that failed, sorted
func failedChecks(ctx context.Context) []string {
	readiness.mu.Lock()
	checks := append([]readyCheck(nil), readiness.checks...)
	readiness.mu.Unlock()
	if len(checks) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, readyCheckTimeout)
	defer cancel()
	errs := make([]error, len(checks))
	var wg sync.WaitGroup
	for i, c := range checks {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if v := recover(); v != nil {
					errs[i] = context.Canceled
					log.Printf("borgo: readiness check %q panicked: %v", c.name, v)
				}
			}()
			flight := flyCheck(c)
			select {
			case <-flight.done:
				errs[i] = flight.err
			case <-ctx.Done():
				// a check that ignores its context is not waited for
				errs[i] = ctx.Err()
			}
		}()
	}
	wg.Wait()

	var failed []string
	now := map[string]bool{}
	readiness.mu.Lock()
	for i, c := range checks {
		if errs[i] != nil {
			failed = append(failed, c.name)
			now[c.name] = true
			if !readiness.failing[c.name] {
				log.Printf("borgo: not ready: %s: %v", c.name, errs[i])
			}
		} else if readiness.failing[c.name] {
			log.Printf("borgo: ready again: %s", c.name)
		}
	}
	readiness.failing = now
	readiness.mu.Unlock()
	sort.Strings(failed)
	return failed
}

// readyz answers the balancer. render is nil for an api served alone, which
// has no render service to wait for.
func readyz(render func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status, code := "ready", http.StatusOK
		var failed []string
		switch {
		case draining.Load():
			status, code = "draining", http.StatusServiceUnavailable
		default:
			failed = failedChecks(r.Context())
			if render != nil && render() != "reachable" {
				failed = append(failed, "render")
			}
			// BORGO_TLS_EXPIRY_READY: a certificate nobody renewed takes the
			// instance out of rotation two weeks before browsers refuse it
			if t := liveTLS.Load(); t != nil && t.expiryReady && t.expiring() {
				failed = append(failed, "tls-certificate")
			}
			if len(failed) > 0 {
				status, code = "unready", http.StatusServiceUnavailable
			}
		}
		body := map[string]any{"status": status}
		if len(failed) > 0 {
			body["failed"] = failed
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(body)
	})
}

// drain is what a stop signal does before the listeners close: /readyz
// turns, and the process goes on serving for BORGO_SHUTDOWN_DELAY so the
// balancer has the time to notice and send its requests elsewhere. Cut
// short when stop closes - a listener that died is not waited for.
func drain(delay time.Duration, stop <-chan error) error {
	draining.Store(true)
	if delay <= 0 {
		return nil
	}
	log.Printf("borgo: draining for %s: /readyz answers 503, requests are still served", delay)
	select {
	case <-time.After(delay):
		return nil
	case err := <-stop:
		return err
	}
}
