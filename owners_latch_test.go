package borgo

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// The third review, T-6: the owners were judged in one hold of the lock and
// the registries latched in another, after the environment was parsed. A
// dependency's goroutine that registered between the two was accepted,
// mounted and never judged. The registries are now closed before they are
// judged: nothing lands after the check.
func TestNothingIsRegisteredBetweenTheCheckAndTheMount(t *testing.T) {
	freshOwners(t)
	cleanCrons(t)
	routesMu.Lock()
	was := served
	served = false
	routesMu.Unlock()
	const late = "GET /api/debug/landed-late"
	t.Cleanup(func() {
		routesMu.Lock()
		served, bootLatched = was, false
		delete(routes, late)
		routesMu.Unlock()
	})
	builtFrom(t, "", false)
	if err := latchedBootCheck(); err != nil {
		t.Fatalf("the check of a clean boot: %v", err)
	}
	// where newServer parses the environment: the registries are closed
	if msg := panicOf(func() { Handle(late, func(http.ResponseWriter, *http.Request) {}) }); !strings.Contains(msg, "after borgo.Serve") {
		t.Errorf("a route registered after the check: panic = %q, want the refusal of a registration after Serve", msg)
	}
	routesMu.Lock()
	_, landed := routes[late]
	delete(routes, late)
	routesMu.Unlock()
	if landed {
		t.Error("the route landed in the registry after the check, with nobody to judge it")
	}
	if msg := panicOf(func() { Cron("@hourly", "landed-late", func(context.Context) error { return nil }) }); !strings.Contains(msg, "after borgo.Serve") {
		t.Errorf("a scheduled job registered after the check: panic = %q", msg)
	}
	// and the run that mounts them knows the latch is its own to undo
	_, _, latched := mountRoutes()
	if !latched {
		t.Fatal("mountRoutes does not say the latch is this run's: a refused run would leave the registries closed")
	}
	undoRefusedRun(latched)
	releaseBootLatch()
	Cron("@hourly", "after-a-refused-run", func(context.Context) error { return nil })
	routesMu.Lock()
	open := !served
	routesMu.Unlock()
	if !open {
		t.Fatal("a refused run left the registries closed")
	}

	// a boot the check refuses leaves them open, for the corrected run
	registeredBy("example.com/dep", "route", late, func() { Handle(late, func(http.ResponseWriter, *http.Request) {}) })
	builtFrom(t, "example.com/shop", false)
	if err := latchedBootCheck(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") {
		t.Fatalf("err = %v, want the refusal of a dependency's route", err)
	}
	routesMu.Lock()
	open = !served
	routesMu.Unlock()
	if !open {
		t.Fatal("a refused check left the registries closed")
	}
}
