package borgo

import (
	"context"
	"encoding/json"
	"fmt"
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
	// a mounted package's, registered through its Mounter
	pkg bool
	// reports and does not decide: the app mounted the package with ReadyAdvisory
	advisory bool
	// the prefix of the package's Mounter, "" for a check of the app's
	mount string
}

var readiness struct {
	mu     sync.Mutex
	checks []readyCheck
	// what failed at the last look, so a failure is logged when it begins
	// and when it ends, not once per probe
	failing map[string]bool
	// the packages' checks at the last look: true for one that passed
	packages map[string]bool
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
	addReady(readyCheck{name: name, check: check})
}

// addReady keeps the check and writes its owner, in the hold of the latch of
// the registries: a check added after Serve would take the instance out of
// rotation with nobody having judged whose it is
func addReady(check readyCheck) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.Ready: " + check.name + " registered after borgo.Serve: what the app cannot serve without is settled when serving starts; register it in init() or before calling Serve")
	}
	readiness.mu.Lock()
	defer readiness.mu.Unlock()
	for _, c := range readiness.checks {
		if c.name == check.name {
			panic("borgo.Ready: " + check.name + " is registered twice")
		}
	}
	readiness.checks = append(readiness.checks, check)
	recordOwner("readiness check", check.name, check.mount)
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

// readyChecks runs every registered check side by side and names the ones
// that failed, sorted, with whose each failure is: packages are the
// failed checks that are a mounted package's, advisory the packages' that
// failed and were mounted to report only - those are not among failed
func readyChecks(ctx context.Context) (failed, packages, advisory []string) {
	readiness.mu.Lock()
	checks := append([]readyCheck(nil), readiness.checks...)
	readiness.mu.Unlock()
	if len(checks) == 0 {
		return nil, nil, nil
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

	now := map[string]bool{}
	states := map[string]bool{}
	readiness.mu.Lock()
	for i, c := range checks {
		said := c.name
		if c.pkg {
			said = "the package " + c.name
			states[c.name] = errs[i] == nil
		}
		if errs[i] != nil {
			now[c.name] = true
			switch {
			case c.advisory:
				advisory = append(advisory, c.name)
				if !readiness.failing[c.name] {
					log.Printf("borgo: the readiness check of %s fails, and the app mounted it as advisory - still ready: %v", said, errs[i])
				}
			default:
				failed = append(failed, c.name)
				if c.pkg {
					packages = append(packages, c.name)
				}
				if !readiness.failing[c.name] {
					log.Printf("borgo: not ready: %s: %v", said, errs[i])
				}
			}
		} else if readiness.failing[c.name] {
			log.Printf("borgo: ready again: %s", said)
		}
	}
	readiness.failing = now
	readiness.packages = states
	readiness.mu.Unlock()
	sort.Strings(failed)
	sort.Strings(packages)
	sort.Strings(advisory)
	return failed, packages, advisory
}

// renderPackageReady is borgo_package_ready of /metrics: 1 or 0 for each
// mounted package with a readiness check, as the last probe found it
func renderPackageReady() string {
	readiness.mu.Lock()
	defer readiness.mu.Unlock()
	if len(readiness.packages) == 0 {
		return ""
	}
	advisory := map[string]bool{}
	for _, c := range readiness.checks {
		advisory[c.name] = c.advisory
	}
	names := make([]string, 0, len(readiness.packages))
	for name := range readiness.packages {
		names = append(names, name)
	}
	sort.Strings(names)
	out := "# HELP borgo_package_ready Whether the readiness check of a mounted package passed at the last probe of /readyz.\n# TYPE borgo_package_ready gauge\n"
	for _, name := range names {
		v := 0
		if readiness.packages[name] {
			v = 1
		}
		out += fmt.Sprintf("borgo_package_ready{package=%q,advisory=\"%t\"} %d\n", name, advisory[name], v)
	}
	return out
}

// readyz answers the balancer. render is nil for an api served alone, which
// has no render service to wait for.
func readyz(render func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status, code := "ready", http.StatusOK
		var failed, packages, advisory []string
		switch {
		case draining.Load():
			status, code = "draining", http.StatusServiceUnavailable
		default:
			failed, packages, advisory = readyChecks(r.Context())
			if render != nil && render() != "reachable" {
				failed = append(failed, "render")
			} else if b := frontBridge.Load(); render != nil && b != nil && !b.ready() {
				failed = append(failed, "bridge")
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
		// which of the failed are a mounted package's, and the packages whose
		// check fails without deciding
		if len(packages) > 0 {
			body["packages"] = packages
		}
		if len(advisory) > 0 {
			body["advisory"] = advisory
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
