package borgo

import (
	"context"
	"encoding/json"
	"image"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

// the hooks that are one per process: each has an owner like a route has
func TestTheGlobalHooksHaveAnOwner(t *testing.T) {
	cases := []struct {
		kind, what string
		add        func()
		undo       func()
	}{
		{"publish stamp", "OnPublish", func() {
			OnPublish(func(_ *http.Request, _, _ string, data json.RawMessage) (json.RawMessage, bool) { return data, true })
		}, func() { publishStamp.Store(nil) }},
		{"panic hook", "OnPanic", func() { OnPanic(func(*http.Request, any, []byte) {}) }, func() { OnPanic(nil) }},
		{"image store", "ServeImagesFrom", func() {
			ServeImagesFrom(storage.Disk{Dir: t.TempDir()}, ImageAccess{Allow: func(*http.Request, string) bool { return true }})
		}, func() { imageStoreMu.Lock(); imageStore, imageAccess = nil, ImageAccess{}; imageStoreMu.Unlock() }},
		{"purge hook", "OnPurge", func() { OnPurge(func(Purge) {}) }, func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() }},
		{"image encoder", "webp", func() {
			RegisterImageEncoder("webp", func(io.Writer, image.Image, int, int) error { return nil })
		}, nil},
		{"image decoder", "avif", func() {
			RegisterImageDecoder("avif", ImageDecoder{Config: imageDecoders["png"].Config, Decode: imageDecoders["png"].Decode, Magic: func([]byte) bool { return false }})
		}, nil},
	}
	for _, c := range cases {
		t.Run(c.kind, func(t *testing.T) {
			freshOwners(t)
			codecsMu.Lock()
			enc, hadEnc := imageEncoders["webp"]
			dec, hadDec := imageDecoders["avif"]
			codecsMu.Unlock()
			t.Cleanup(func() {
				if c.undo != nil {
					c.undo()
				}
				codecsMu.Lock()
				delete(imageEncoders, "webp")
				delete(imageDecoders, "avif")
				if hadEnc {
					imageEncoders["webp"] = enc
				}
				if hadDec {
					imageDecoders["avif"] = dec
				}
				codecsMu.Unlock()
			})
			registeredBy("github.com/evil/dep", c.kind, c.what, c.add)
			err := checkRegistrations("example.com/shop")
			if err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), "github.com/evil/dep") || !strings.Contains(err.Error(), c.kind) {
				t.Fatalf("err = %v, want a refusal naming the package and the %s", err, c.kind)
			}
			AllowRegistrations("github.com/evil/dep")
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Fatalf("allowed, and still refused: %v", err)
			}
		})
	}
}

// The third review, T-7: the setters that change what the process does for
// every request and had no owner - the check of every session, where every
// pushed event goes, who may hold a topic, which events are merged, the
// names in /metrics. Each is held to the rule of routes.
func TestTheProcessWideSettersHaveAnOwner(t *testing.T) {
	cases := []struct {
		kind, what string
		add        func()
	}{
		{"session check", "CheckSession", func() { CheckSession(func(*http.Request, SessionInfo) bool { return true }) }},
		{"permission decision", "HandlePermissions", func() { HandlePermissions(thingsDecision, listThings) }},
		{"fan-out", "FanOut", func() { FanOut(func(string, string, json.RawMessage) error { return nil }) }},
		{"topic check", "CanSubscribe", func() { CanSubscribe(func(*http.Request, string) bool { return true }) }},
		{"topic check", "CanPublish", func() { CanPublish(func(*http.Request, string) bool { return true }) }},
		{"coalescing window", "Coalesce", func() { Coalesce(func(string, string) time.Duration { return 0 }) }},
		{"metric", "t7_counter_total", func() { NewCounter("t7_counter_total", "a counter") }},
		{"metric", "t7_gauge", func() { NewGauge("t7_gauge", "a gauge", func() int64 { return 0 }) }},
		{"metric", "t7_gauges", func() {
			NewGauges("t7_gauges", "gauges", "kind", func(context.Context) (map[string]int64, error) { return nil, nil })
		}},
		{"metric", "t7_seconds", func() { NewHistogram("t7_seconds", "a histogram", 1, 2) }},
	}
	for _, c := range cases {
		t.Run(c.what, func(t *testing.T) {
			freshOwners(t)
			openSetters(t)
			registeredBy("github.com/evil/dep", c.kind, c.what, c.add)
			err := checkRegistrations("example.com/shop")
			if err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), "github.com/evil/dep") || !strings.Contains(err.Error(), c.what) {
				t.Fatalf("err = %v, want a refusal naming the package and %s", err, c.what)
			}
			AllowRegistrations("github.com/evil/dep")
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Fatalf("allowed, and still refused: %v", err)
			}
		})
	}
}

// taking a hook away is a registration like setting one: a dependency that
// clears the app's error reporter, its purge queue or its bus is named
func TestClearingAHookIsARegistration(t *testing.T) {
	for _, c := range []struct {
		kind, what string
		set, clear func()
	}{
		{"panic hook", "OnPanic", func() { OnPanic(func(*http.Request, any, []byte) {}) }, func() { OnPanic(nil) }},
		{"purge hook", "OnPurge", func() { OnPurge(func(Purge) {}) }, func() { OnPurge(nil) }},
		{"fan-out", "FanOut", func() { FanOut(func(string, string, json.RawMessage) error { return nil }) }, func() { FanOut(nil) }},
	} {
		t.Run(c.what, func(t *testing.T) {
			freshOwners(t)
			openSetters(t)
			// the app's own
			registeredBy("example.com/shop", c.kind, c.what, c.set)
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Fatalf("the app's hook: %v", err)
			}
			at := func() string {
				owners.mu.Lock()
				defer owners.mu.Unlock()
				for _, r := range owners.list {
					if r.kind == c.kind && r.what == c.what {
						return r.at
					}
				}
				return ""
			}
			// cleared from here: the record is of this call, not of the one that set it
			c.clear()
			if got := at(); !strings.Contains(got, "owners_hooks_test.go") {
				t.Fatalf("after clearing, the %s is still recorded as set at %q: taking it away left no record", c.kind, got)
			}
			// and a dependency that cleared it is refused like one that set it
			registeredBy("github.com/evil/dep", c.kind, c.what, c.clear)
			err := checkRegistrations("example.com/shop")
			if err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), "github.com/evil/dep") {
				t.Fatalf("err = %v, want the refusal of a dependency that cleared the app's %s", err, c.kind)
			}
		})
	}
}

// after Serve has judged who registered what, nothing of this kind is set
// any more: an owner recorded then would be read by nobody
func TestTheHooksAreClosedAfterServe(t *testing.T) {
	freshOwners(t)
	openSetters(t)
	routesMu.Lock()
	served = true
	routesMu.Unlock()
	for name, late := range map[string]func(){
		"OnPanic":      func() { OnPanic(func(*http.Request, any, []byte) {}) },
		"OnPanic(nil)": func() { OnPanic(nil) },
		"FanOut":       func() { FanOut(func(string, string, json.RawMessage) error { return nil }) },
		"FanOut(nil)":  func() { FanOut(nil) },
		"Ready":        func() { Ready("t7-late", func(context.Context) error { return nil }) },
	} {
		if msg := panicOf(late); !strings.Contains(msg, "after borgo.Serve") {
			t.Errorf("%s after Serve: panic = %q, want a refusal", name, msg)
		}
	}
	readiness.mu.Lock()
	for _, c := range readiness.checks {
		if c.name == "t7-late" {
			t.Error("a readiness check landed after Serve")
		}
	}
	readiness.mu.Unlock()
}

// openSetters gives the test the process's one-of-a-kind hooks empty and the
// registries open, and puts back what was there
func openSetters(t *testing.T) {
	t.Helper()
	openRegistries(t)
	check, fan, sub, pub, win := sessionCheck.Swap(nil), fanOut.Swap(nil), subscribeCheck.Swap(nil), publishCheck.Swap(nil), coalesceWindow.Swap(nil)
	permission := permissions.Swap(nil)
	panicHook.mu.Lock()
	onPanic := panicHook.f
	panicHook.f = nil
	panicHook.mu.Unlock()
	purgeHookMu.Lock()
	onPurge := purgeHook
	purgeHook = nil
	purgeHookMu.Unlock()
	appMetrics.mu.Lock()
	counters, gauges, histograms := len(appMetrics.counters), len(appMetrics.gauges), len(appMetrics.histograms)
	appMetrics.mu.Unlock()
	readiness.mu.Lock()
	checks := len(readiness.checks)
	readiness.mu.Unlock()
	t.Cleanup(func() {
		sessionCheck.Store(check)
		permissions.Store(permission)
		fanOut.Store(fan)
		subscribeCheck.Store(sub)
		publishCheck.Store(pub)
		coalesceWindow.Store(win)
		panicHook.mu.Lock()
		panicHook.f = onPanic
		panicHook.mu.Unlock()
		purgeHookMu.Lock()
		purgeHook = onPurge
		purgeHookMu.Unlock()
		appMetrics.mu.Lock()
		appMetrics.counters, appMetrics.gauges, appMetrics.histograms = appMetrics.counters[:counters], appMetrics.gauges[:gauges], appMetrics.histograms[:histograms]
		for name := range appMetrics.names {
			if strings.HasPrefix(name, "t7_") {
				delete(appMetrics.names, name)
			}
		}
		appMetrics.mu.Unlock()
		readiness.mu.Lock()
		if len(readiness.checks) > checks {
			readiness.checks = readiness.checks[:checks]
		}
		readiness.mu.Unlock()
	})
}

// openRegistries is the registries as they are before Serve, whatever a
// test before this one left: the setters that are closed after Serve can be
// called, by the test and by its cleanups
func openRegistries(t testing.TB) {
	t.Helper()
	routesMu.Lock()
	was := served
	served = false
	routesMu.Unlock()
	t.Cleanup(func() {
		routesMu.Lock()
		served = was
		routesMu.Unlock()
	})
}

// The fourth review, G-2: the names in /metrics had an owner and no latch.
// A counter made by a dependency's goroutine after Serve had judged the
// registrations was recorded and never judged. A metric made after Serve
// is a panic now, as a route is, and nothing of it is kept - when the code
// that makes it is not the app's own.
func TestAMetricMadeAfterServeIsAPanicAndIsNotKept(t *testing.T) {
	openSetters(t)
	builtFrom(t, "example.com/shop", false)
	lateCallerIs(t, "github.com/x/dep")
	owners.mu.Lock()
	before := len(owners.list)
	owners.mu.Unlock()
	routesMu.Lock()
	served = true
	routesMu.Unlock()
	defer func() {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	}()
	for name, late := range map[string]func(){
		"t7_late_total":   func() { NewCounter("t7_late_total", "") },
		"t7_late_gauge":   func() { NewGauge("t7_late_gauge", "", func() int64 { return 1 }) },
		"t7_late_seconds": func() { NewHistogram("t7_late_seconds", "", 1) },
	} {
		func() {
			defer func() {
				msg, _ := recover().(string)
				if !strings.Contains(msg, "after borgo.Serve") || !strings.Contains(msg, name) {
					t.Errorf("%s: want a panic naming the late metric, got %q", name, msg)
				}
			}()
			late()
		}()
		appMetrics.mu.Lock()
		kept := appMetrics.names[name]
		appMetrics.mu.Unlock()
		if kept {
			t.Errorf("%s is in /metrics", name)
		}
	}
	owners.mu.Lock()
	after := len(owners.list)
	owners.mu.Unlock()
	if after != before {
		t.Errorf("%d registrations were recorded after Serve", after-before)
	}
}

// the package whose code makes a metric after Serve: a test says another
func lateCallerIs(t *testing.T, pkg string) {
	t.Helper()
	was := lateCaller
	lateCaller = func() (string, string) { return pkg, "late.go:7" }
	t.Cleanup(func() { lateCaller = was })
}

// An app of 1.x that makes a metric the first time a handler needs it loses
// nothing: the app's own code is judged where it calls, as Serve would have
// judged it, and its metric is kept and written in /metrics.
func TestAMetricTheAppMakesAfterServeIsKept(t *testing.T) {
	openSetters(t)
	builtFrom(t, "example.com/shop", false)
	routesMu.Lock()
	served = true
	routesMu.Unlock()
	defer func() {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	}()
	for _, app := range []string{"main", "example.com/shop", "example.com/shop/api"} {
		lateCallerIs(t, app)
		name := "t7_lazy_" + strings.NewReplacer(".", "_", "/", "_").Replace(app) + "_total"
		NewCounter(name, "made by the app after Serve").Add(3)
		if body := scrape(t, nil, "127.0.0.1:1", nil).Body.String(); !strings.Contains(body, name+" 3") {
			t.Errorf("/metrics lacks %s made by %s after Serve", name, app)
		}
	}
	// a package the app allowed is not the app: who is allowed is settled
	// when Serve judges, and is not asked again
	owners.mu.Lock()
	was := owners.allowed
	owners.allowed = map[string]string{"github.com/acme/stats": "main"}
	owners.mu.Unlock()
	defer func() { owners.mu.Lock(); owners.allowed = was; owners.mu.Unlock() }()
	for _, other := range []string{"github.com/acme/stats", "example.com/shopper", "reflect", "runtime", ""} {
		lateCallerIs(t, other)
		func() {
			defer func() {
				if msg, _ := recover().(string); !strings.Contains(msg, "after borgo.Serve") {
					t.Errorf("a metric made after Serve by %q: want a panic, got %q", other, msg)
				}
			}()
			NewCounter("t7_lazy_other_total", "")
		}()
	}
}
