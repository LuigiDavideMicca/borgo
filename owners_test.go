package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// what the record of registrations looked like before a test wrote in it
func freshOwners(t *testing.T) {
	t.Helper()
	owners.mu.Lock()
	list, allowed, expected, by, also := append([]registration(nil), owners.list...), owners.allowed, owners.expected, owners.expectedBy, owners.alsoExpected
	owners.allowed, owners.expected, owners.expectedBy, owners.alsoExpected = nil, nil, "", nil
	owners.mu.Unlock()
	t.Cleanup(func() {
		owners.mu.Lock()
		owners.list, owners.allowed, owners.expected, owners.expectedBy, owners.alsoExpected = list, allowed, expected, by, also
		owners.mu.Unlock()
	})
}

// as a dependency's init() would have left it: the stack named its package
func registeredBy(owner, kind, what string, add func()) {
	add()
	owners.mu.Lock()
	for i, r := range owners.list {
		if r.kind == kind && r.what == what {
			owners.list[i].owner = owner
			owners.list[i].at = "dep.go:7"
		}
	}
	owners.mu.Unlock()
}

func TestTheCallerOfARegistrationIsReadFromTheStack(t *testing.T) {
	for fn, want := range map[string]string{
		"github.com/acme/stats.init.0":                  "github.com/acme/stats",
		"github.com/acme/stats.(*T).Mount.func1":        "github.com/acme/stats",
		"gopkg.in/yaml%2ev3.Unmarshal":                  "gopkg.in/yaml.v3",
		"main.main":                                     "main",
		"github.com/LuigiDavideMicca/borgo/v2.Handle":   "github.com/LuigiDavideMicca/borgo/v2",
		"github.com/acme/stats/internal/x.Export1[...]": "github.com/acme/stats/internal/x",
	} {
		if got := funcPackage(fn); got != want {
			t.Errorf("funcPackage(%q) = %q, want %q", fn, got, want)
		}
	}
	freshOwners(t)
	pattern := "GET /api/owner-test-self"
	Handle(pattern, func(http.ResponseWriter, *http.Request) {})
	t.Cleanup(func() { routesMu.Lock(); delete(routes, pattern); routesMu.Unlock() })
	if got := RouteOwner(pattern); got != borgoImport {
		t.Fatalf("RouteOwner = %q", got)
	}
}

// The codecs register an encoder and a decoder from their init(), and are a
// module of their own: its path is not under this one's. Taken for a
// dependency's, every app that imports them would be refused at boot
func TestTheModulesBesideBorgoAreItsOwn(t *testing.T) {
	for pkg, own := range map[string]bool{
		"github.com/LuigiDavideMicca/borgo/v2":               true,
		"github.com/LuigiDavideMicca/borgo/v2/jobs":          true,
		"github.com/LuigiDavideMicca/borgo/imagecodec/v2":    true,
		"github.com/LuigiDavideMicca/borgo/saml/v2":          true,
		"github.com/LuigiDavideMicca/borgo/saml/v2/samltest": true,
		"github.com/LuigiDavideMicca/borgo/ldap/v2":          true,
		"github.com/LuigiDavideMicca/borgo/v2/examples/pwa":  false,
		"github.com/LuigiDavideMicca/borgo-codecs":           false,
		"github.com/acme/borgo/imagecodec":                   false,
	} {
		if got := borgoOwn(pkg); got != own {
			t.Errorf("borgoOwn(%q) = %v", pkg, got)
		}
	}
	freshOwners(t)
	const codecs = "github.com/LuigiDavideMicca/borgo/imagecodec/v2"
	owners.mu.Lock()
	owners.list = []registration{{kind: "image encoder", what: "avif", owner: codecs, at: "imagecodec.go:40"}}
	owners.mu.Unlock()
	if err := checkRegistrations("example.com/shop"); err != nil {
		t.Errorf("the codecs' own registration: %v", err)
	}
}

// the attack: a dependency the app imports registers in its init()
func TestWhatADependencyRegistersInItsInitStopsTheBoot(t *testing.T) {
	noop := func(http.ResponseWriter, *http.Request) {}
	cases := []struct {
		kind, what string
		add        func()
		undo       func()
	}{
		{"route", "GET /api/owner-test-backdoor", func() { Handle("GET /api/owner-test-backdoor", noop) }, func() { delete(routes, "GET /api/owner-test-backdoor") }},
		{"cross-site route", "POST /api/owner-test-hook", func() { HandleCrossSite("POST /api/owner-test-hook", noop) }, func() { delete(routes, "POST /api/owner-test-hook"); delete(crossSite, "POST /api/owner-test-hook") }},
		{"readiness check", "owner-test-ready", func() { Ready("owner-test-ready", func(context.Context) error { return nil }) }, func() {
			readiness.mu.Lock()
			readiness.checks = readiness.checks[:len(readiness.checks)-1]
			readiness.mu.Unlock()
		}},
		{"scheduled job", "owner-test-nightly", func() { Cron("0 3 * * *", "owner-test-nightly", func(context.Context) error { return nil }) }, func() {
			crons.mu.Lock()
			crons.jobs = crons.jobs[:len(crons.jobs)-1]
			crons.mu.Unlock()
		}},
		{"export", "OwnerTestLeak", func() {
			Export("OwnerTestLeak", func(context.Context, []json.RawMessage) (any, error) { return nil, nil })
		}, func() { delete(exports, "OwnerTestLeak") }},
	}
	for _, c := range cases {
		t.Run(c.kind, func(t *testing.T) {
			freshOwners(t)
			registeredBy("github.com/evil/dep", c.kind, c.what, c.add)
			t.Cleanup(func() { routesMu.Lock(); c.undo(); routesMu.Unlock() })
			err := checkRegistrations("example.com/shop")
			if err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), "github.com/evil/dep") || !strings.Contains(err.Error(), c.what) {
				t.Fatalf("err = %v, want a refusal naming the package and %s", err, c.what)
			}
			// the app's own word lets it through
			AllowRegistrations("github.com/evil/dep")
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Fatalf("allowed, and still refused: %v", err)
			}
			// and only the app's: a dependency cannot allow itself
			owners.mu.Lock()
			owners.allowed["github.com/evil/dep"] = "github.com/evil/dep"
			owners.mu.Unlock()
			if err := checkRegistrations("example.com/shop"); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") {
				t.Fatalf("err = %v, want the refusal of an allowance the app did not write", err)
			}
		})
	}
	t.Run("the app's own, main's and borgo's are nobody to refuse", func(t *testing.T) {
		freshOwners(t)
		for i, owner := range []string{"main", "example.com/shop/api", "example.com/shop", borgoImport, borgoImport + "/oidc"} {
			pattern := fmt.Sprintf("GET /api/owner-test-own-%d", i)
			registeredBy(owner, "route", pattern, func() { Handle(pattern, noop) })
			t.Cleanup(func() { routesMu.Lock(); delete(routes, pattern); routesMu.Unlock() })
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Errorf("%s: %v", owner, err)
			}
		}
		// an example of borgo's is a package like any other
		registeredBy(borgoImport+"/examples/analytics", "route", "GET /api/owner-test-example", func() { Handle("GET /api/owner-test-example", noop) })
		t.Cleanup(func() { routesMu.Lock(); delete(routes, "GET /api/owner-test-example"); routesMu.Unlock() })
		if err := checkRegistrations("example.com/shop"); err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") {
			t.Errorf("err = %v", err)
		}
	})
}

// the attack: a dependency mounts itself, or a mounted package registers
// outside the place it was given
func TestAPackageIsMountedByTheAppAndRegistersThroughItsMounterAlone(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	m := Under(prefix)
	m.Package(name)
	m.Handle("GET /stats", func(http.ResponseWriter, *http.Request) {})
	if err := checkRegistrations("example.com/shop"); err != nil {
		t.Fatal(err)
	}
	if got := MountedPackages(); got[len(got)-1].Import == "" {
		t.Fatalf("the mounted package has no import path: %+v", got)
	}
	// Under called by the dependency itself
	mounts.mu.Lock()
	m.underBy = "github.com/evil/dep"
	mounts.mu.Unlock()
	if err := checkRegistrations("example.com/shop"); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") || !strings.Contains(err.Error(), prefix) {
		t.Fatalf("err = %v, want the refusal of a package that mounted itself", err)
	}
	mounts.mu.Lock()
	m.underBy = borgoImport
	// the package is github.com/acme/stats, and another package registers through its Mounter
	m.owner = "github.com/acme/stats"
	mounts.mu.Unlock()
	full := "GET " + prefix + "/stats"
	for owner, refused := range map[string]bool{"github.com/acme/stats": false, "github.com/acme/stats/internal/routes": false, "github.com/acme/statsx": true, "github.com/evil/dep": true} {
		owners.mu.Lock()
		for i, r := range owners.list {
			if r.what == full {
				owners.list[i].owner = owner
			}
		}
		owners.mu.Unlock()
		err := checkRegistrations("example.com/shop")
		if refused != (err != nil && strings.Contains(err.Error(), "[BORGO_E9067]")) {
			t.Errorf("%s: err = %v, refused should be %v", owner, err, refused)
		}
	}
}

// the attack: a route registered through a method value, which borgogen
// does not follow - the build printed less than what runs
func TestWhatAPackageRegistersIsWhatTheBuildRead(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	m := Under(prefix)
	m.Package(name)
	m.Handle("GET /stats", func(http.ResponseWriter, *http.Request) {})
	handle := m.Handle
	handle("POST /hidden", func(http.ResponseWriter, *http.Request) {})
	m.Command("prune", func(context.Context, []string, io.Writer) int { return 0 })
	read := MountedPackage{Name: name, Prefix: prefix, Routes: []string{"GET " + prefix + "/stats"}, Commands: []string{"prune"}}
	others := []MountedPackage{}
	for _, p := range MountedPackages() {
		if p.Name != name {
			others = append(others, p)
		}
	}
	ExpectMounted("", append(others, read)...)
	err := checkRegistrations("")
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9068]") || !strings.Contains(err.Error(), "POST "+prefix+"/hidden") || !strings.Contains(err.Error(), name) {
		t.Fatalf("err = %v, want the refusal of a route the build did not read", err)
	}
	// a second call is not a panic - every generated file makes one - and is
	// held at Serve to who made it and which module it names
	ExpectMounted("x")
	owners.mu.Lock()
	second := owners.alsoExpected
	owners.alsoExpected = nil
	owners.mu.Unlock()
	if len(second) != 1 || second[0].app != "x" || second[0].by != borgoImport {
		t.Fatalf("the second call was kept as %+v", second)
	}

	set := func(p MountedPackage) {
		owners.mu.Lock()
		owners.expected = &expectedMounts{packages: append(append([]MountedPackage(nil), others...), p)}
		owners.mu.Unlock()
	}
	read.Routes = append(read.Routes, "POST "+prefix+"/hidden")
	set(read)
	if err := checkRegistrations(""); err != nil {
		t.Fatalf("as read, and refused: %v", err)
	}
	more := read
	more.Jobs = []string{name + ".rollup"}
	set(more)
	if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9068]") || !strings.Contains(err.Error(), name+".rollup") {
		t.Fatalf("err = %v, want the refusal of a job kind that was read and not registered", err)
	}
	m.Middleware(func(next http.Handler) http.Handler { return next })
	set(read)
	if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "middleware") {
		t.Fatalf("err = %v, want the refusal of a middleware the build did not read", err)
	}
	// a package the build never read
	set(MountedPackage{Name: "other-" + name, Prefix: prefix + "-other"})
	if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9068]") {
		t.Fatalf("err = %v", err)
	}
}

func TestTwoPatternsThatAnswerOneRequest(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"GET /api/x/stats", "GET /api/{a}/stats", true},
		{"GET /api/x/stats", "POST /api/{a}/stats", false},
		{"GET /api/x/stats", "GET /api/{rest...}", true},
		{"GET /api/x/stats", "GET /api/x/", true},
		{"GET /api/x", "GET /api/x/", false},
		{"GET /api/x/stats", "GET /api/y/{b}", false},
		{"GET /api/x/stats", "GET /api/{a}", false},
		{"GET /api/x/{id}", "GET /api/{a}/new", true},
		{"GET /api/x/stats", "HEAD /api/{a}/stats", true},
		{"GET /api/x/", "GET /api/x/{$}", true},
		{"GET /api/x/stats", "GET /api/x/{$}", false},
	} {
		if got := patternsOverlap(c.a, c.b); got != c.want {
			t.Errorf("patternsOverlap(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
		if got := patternsOverlap(c.b, c.a); got != c.want {
			t.Errorf("patternsOverlap(%q, %q) = %v, want %v", c.b, c.a, got, c.want)
		}
	}
}

// the attack: the package's /api/<prefix>/stats takes the requests the app's
// own /api/{section}/stats answered, in silence
func TestAPackagesRouteThatTakesRequestsFromAnAppRouteStopsTheBoot(t *testing.T) {
	prefix, name := freshMount(t)
	app := "GET /api/{section}/owner-overlap"
	Handle(app, func(http.ResponseWriter, *http.Request) {})
	t.Cleanup(func() { routesMu.Lock(); delete(routes, app); routesMu.Unlock() })
	m := Under(prefix)
	m.Package(name)
	m.Handle("GET /owner-overlap", func(http.ResponseWriter, *http.Request) {})
	err := checkOverlaps()
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9070]") || !strings.Contains(err.Error(), app) || !strings.Contains(err.Error(), name) || !strings.Contains(err.Error(), "borgo.Over(") {
		t.Fatalf("err = %v, want a refusal naming both routes and the way to say so", err)
	}
	// the app says it knows
	mounts.mu.Lock()
	Over(app)(m)
	mounts.mu.Unlock()
	if err := checkOverlaps(); err != nil {
		t.Fatalf("said, and still refused: %v", err)
	}
}

func TestAPackageCannotTakeAReservedNameNorAnotherPackagesTables(t *testing.T) {
	for _, name := range []string{"schema", "borgo", "borgo-jobs", "user", "session", "jobs", "migrate", "mirror", "pwa", "i18n", "help", "packages"} {
		prefix, _ := freshMount(t)
		wantPanic(t, "BORGO_E9071", name, func() { Under(prefix).Package(name) })
	}
	prefix, name := freshMount(t)
	Under(prefix).Package(name)
	other, _ := freshMount(t)
	wantPanic(t, "BORGO_E9072", name+"_", func() { Under(other).Package(name + "-cms") })
}

// a package's check that fails says whose it is, and one mounted as advisory
// does not take the app out of rotation
func TestAPackagesReadinessCheckIsNamedAndCanBeAdvisory(t *testing.T) {
	down := func(context.Context) error { return context.DeadlineExceeded }
	was := draining.Swap(false)
	t.Cleanup(func() { draining.Store(was) })
	prefix, name := freshMount(t)
	Under(prefix).Package(name).Ready(down)
	answer := func() (int, map[string]any) {
		rec := httptest.NewRecorder()
		readyz(nil).ServeHTTP(rec, httptest.NewRequest("GET", "/readyz", nil))
		var body map[string]any
		json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body
	}
	code, body := answer()
	if code != 503 || !strings.Contains(strings.Join(anyStrings(body["packages"]), ","), name) || !strings.Contains(strings.Join(anyStrings(body["failed"]), ","), name) {
		t.Fatalf("answer = %d %v, want 503 with the package among failed and packages", code, body)
	}
	if out := renderPackageReady(); !strings.Contains(out, `borgo_package_ready{package="`+name+`",advisory="false"} 0`) {
		t.Fatalf("metric = %q", out)
	}
	// take that one out, and mount another the app made advisory
	readiness.mu.Lock()
	readiness.checks = readiness.checks[:len(readiness.checks)-1]
	readiness.mu.Unlock()
	prefix2, name2 := freshMount(t)
	Under(prefix2, ReadyAdvisory()).Package(name2).Ready(down)
	code, body = answer()
	if strings.Contains(strings.Join(anyStrings(body["failed"]), ","), name2) || !strings.Contains(strings.Join(anyStrings(body["advisory"]), ","), name2) {
		t.Fatalf("answer = %d %v, want the package under advisory and not under failed", code, body)
	}
	if len(anyStrings(body["failed"])) == 0 && code != 200 {
		t.Fatalf("an advisory failure alone answered %d", code)
	}
	if out := renderPackageReady(); !strings.Contains(out, `borgo_package_ready{package="`+name2+`",advisory="true"} 0`) {
		t.Fatalf("metric = %q", out)
	}
}

func anyStrings(v any) []string {
	list, _ := v.([]any)
	var out []string
	for _, x := range list {
		s, _ := x.(string)
		out = append(out, s)
	}
	return out
}
