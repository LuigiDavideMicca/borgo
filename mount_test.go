package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

var mountSeq atomic.Int64

// a prefix and a package name no other test has, and the registries as they
// were once the test is over
func freshMount(t *testing.T) (prefix, name string) {
	t.Helper()
	n := mountSeq.Add(1)
	mounts.mu.Lock()
	before := len(mounts.list)
	mounts.mu.Unlock()
	t.Cleanup(func() {
		mounts.mu.Lock()
		gone := mounts.list[before:]
		mounts.list = mounts.list[:before]
		mounts.mu.Unlock()
		routesMu.Lock()
		for _, m := range gone {
			for _, r := range m.routes {
				delete(routes, r)
			}
			for _, e := range m.exports {
				delete(exports, e)
			}
		}
		routesMu.Unlock()
		readiness.mu.Lock()
		kept := readiness.checks[:0]
		for _, c := range readiness.checks {
			mine := false
			for _, m := range gone {
				mine = mine || c.name == m.name
			}
			if !mine {
				kept = append(kept, c)
			}
		}
		readiness.checks = kept
		readiness.mu.Unlock()
		crons.mu.Lock()
		keptJobs := crons.jobs[:0]
		for _, j := range crons.jobs {
			mine := false
			for _, m := range gone {
				mine = mine || strings.HasPrefix(j.Name, m.name+".")
			}
			if !mine {
				keptJobs = append(keptJobs, j)
			}
		}
		crons.jobs = keptJobs
		crons.mu.Unlock()
	})
	return fmt.Sprintf("/api/mount-test-%d", n), fmt.Sprintf("pkg%d", n)
}

func panicOf(f func()) (msg string) {
	defer func() {
		if r := recover(); r != nil {
			msg = fmt.Sprint(r)
		}
	}()
	f()
	return ""
}

func wantPanic(t *testing.T, code, word string, f func()) {
	t.Helper()
	msg := panicOf(f)
	if !strings.Contains(msg, "["+code+"]") || !strings.Contains(msg, word) {
		t.Errorf("panic = %q, want one with [%s] naming %q", msg, code, word)
	}
}

func TestUnderTakesAPlainPathUnderApi(t *testing.T) {
	freshMount(t)
	for _, prefix := range []string{"", "/", "/api", "/api/", "api/x", "/admin", "/apix/y", "/api/x/", "/api/{id}", "/api/x/*", "/api//x", "/api/x y", "/api/x/../y", "/api/.."} {
		wantPanic(t, "BORGO_E9040", "borgo.Under", func() { Under(prefix) })
	}
	mounts.mu.Lock()
	n := len(mounts.list)
	mounts.mu.Unlock()
	Under("/api/mount-plain.v1/deep")
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	if len(mounts.list) != n+1 {
		t.Fatal("a plain prefix was not taken")
	}
}

func TestTwoPackagesNeverShareAPrefix(t *testing.T) {
	prefix, name := freshMount(t)
	Under(prefix).Package(name)
	wantPanic(t, "BORGO_E9041", name, func() { Under(prefix) })
	wantPanic(t, "BORGO_E9041", name, func() { Under(prefix + "/inner") })
	outer, _ := freshMount(t)
	Under(outer + "/deep/er")
	wantPanic(t, "BORGO_E9041", "has not said its name", func() { Under(outer + "/deep") })
	// a sibling whose name only starts the same is no overlap
	Under(prefix + "-two")
}

func TestAPackageSaysItsNameOnceFirst(t *testing.T) {
	prefix, name := freshMount(t)
	m := Under(prefix)
	h := func(http.ResponseWriter, *http.Request) {}
	for method, call := range map[string]func(){
		"Handle": func() { m.Handle("GET /", h) },
		"HandleExport": func() {
			m.HandleExport("Total", func(context.Context, []json.RawMessage) (any, error) { return nil, nil })
		},
		"Middleware": func() { m.Middleware(func(n http.Handler) http.Handler { return n }) },
		"Migrations": func() { m.Migrations(fstest.MapFS{}) },
		"Jobs":       func() { m.Jobs(jobs.New(nil)) },
		"Cron":       func() { m.Cron("* * * * *", "x", func(context.Context) error { return nil }) },
		"Command":    func() { m.Command("x", func(context.Context, []string, io.Writer) int { return 0 }) },
		"Ready":      func() { m.Ready(func(context.Context) error { return nil }) },
		"Kind":       func() { m.Kind("x") },
	} {
		wantPanic(t, "BORGO_E9042", `m.Package("name") first`, call)
		if msg := panicOf(call); !strings.Contains(msg, "Mounter."+method) {
			t.Errorf("%s: %q does not name the method", method, msg)
		}
	}
	for _, bad := range []string{"", "Cms", "1cms", "c_ms", "c.ms", "cms/x", "cms "} {
		wantPanic(t, "BORGO_E9042", "not the name of a package", func() { m.Package(bad) })
	}
	if m.Package(name) != m {
		t.Fatal("Package does not return its Mounter")
	}
	wantPanic(t, "BORGO_E9042", "names its package once", func() { m.Package(name + "x") })
	other, _ := freshMount(t)
	wantPanic(t, "BORGO_E9043", "mounted twice", func() { Under(other).Package(name) })
}

func serveMounted(t *testing.T) http.Handler {
	t.Helper()
	mux, _, latched := mountRoutes()
	if latched {
		t.Cleanup(func() {
			routesMu.Lock()
			served = false
			routesMu.Unlock()
		})
	}
	return mux
}

func TestAPackagesRoutesAreUnderItsPrefix(t *testing.T) {
	prefix, name := freshMount(t)
	m := Under(prefix).Package(name)
	say := func(s string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, s+" "+r.PathValue("id")) }
	}
	m.Handle("GET /", say("root"))
	m.Handle("GET /items/{id}", say("item"))
	for _, bad := range []string{"GET", "/x", "GET x", "FETCH /x", "GET  /x", "GET " + prefix} {
		if bad == "GET "+prefix {
			continue
		}
		wantPanic(t, "BORGO_E9044", name, func() { m.Handle(bad, say("")) })
	}
	wantPanic(t, "BORGO_E9044", "nil handler", func() { m.Handle("GET /nil", nil) })
	// the same pattern twice, by the package and then by the app
	if msg := panicOf(func() { m.Handle("GET /", say("again")) }); !strings.Contains(msg, "registered twice") || !strings.Contains(msg, "package "+name) {
		t.Errorf("a package's own duplicate: %q", msg)
	}
	if msg := panicOf(func() { Handle("GET "+prefix+"/items/{id}", say("app")) }); !strings.Contains(msg, "registered twice") || !strings.Contains(msg, "the package "+name+" mounted it first") {
		t.Errorf("the app over a package's route: %q", msg)
	}
	// and a package over a route of the app's
	appPrefix, appName := freshMount(t)
	Handle("GET "+appPrefix+"/mine", say("app"))
	t.Cleanup(func() { routesMu.Lock(); delete(routes, "GET "+appPrefix+"/mine"); routesMu.Unlock() })
	if msg := panicOf(func() { Under(appPrefix).Package(appName).Handle("GET /mine", say("pkg")) }); !strings.Contains(msg, "registered twice") || !strings.Contains(msg, "package "+appName) {
		t.Errorf("a package over the app's route: %q", msg)
	}
	mux := serveMounted(t)
	for path, want := range map[string]string{prefix: "root ", prefix + "/items/7": "item 7"} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != 200 || rec.Body.String() != want {
			t.Errorf("GET %s = %d %q, want %q", path, rec.Code, rec.Body.String(), want)
		}
	}
	got := MountedPackages()
	var mine MountedPackage
	for _, p := range got {
		if p.Name == name {
			mine = p
		}
	}
	if want := []string{"GET " + prefix, "GET " + prefix + "/items/{id}"}; !reflect.DeepEqual(mine.Routes, want) || mine.Prefix != prefix {
		t.Errorf("MountedPackages = %+v", mine)
	}
}

func TestAPackagesMiddlewareStandsBeforeItsRoutesOnly(t *testing.T) {
	prefix, name := freshMount(t)
	otherPrefix, otherName := freshMount(t)
	appPattern := "GET " + prefix + "-app"
	ok := func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") }
	Handle(appPattern, ok)
	t.Cleanup(func() { routesMu.Lock(); delete(routes, appPattern); routesMu.Unlock() })
	mark := func(header, value string) func(http.Handler) http.Handler {
		return func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Add(header, value)
				next.ServeHTTP(w, r)
			})
		}
	}
	m := Under(prefix).Package(name)
	m.Middleware(mark("X-Mine", "first"))
	m.Handle("GET /a", ok)
	// after the Handle it stands in front of all the same
	m.Middleware(mark("X-Mine", "second"))
	built := 0
	m.Middleware(func(next http.Handler) http.Handler { built++; return next })
	other := Under(otherPrefix).Package(otherName)
	other.Handle("GET /b", ok)
	other.Middleware(mark("X-Other", "1"))
	wantPanic(t, "BORGO_E9046", "nil middleware", func() { m.Middleware(nil) })

	mux := serveMounted(t)
	get := func(path string) http.Header {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != 200 {
			t.Fatalf("GET %s = %d", path, rec.Code)
		}
		return rec.Header()
	}
	if h := get(prefix + "/a"); !reflect.DeepEqual(h.Values("X-Mine"), []string{"first", "second"}) || h.Get("X-Other") != "" {
		t.Errorf("the package's own route: %v", h)
	}
	get(prefix + "/a")
	if built != 1 {
		t.Errorf("the middleware was built %d times for one route, want once", built)
	}
	if h := get(otherPrefix + "/b"); h.Get("X-Mine") != "" || h.Get("X-Other") != "1" {
		t.Errorf("another package's route: %v", h)
	}
	if h := get(prefix + "-app"); h.Get("X-Mine") != "" || h.Get("X-Other") != "" {
		t.Errorf("a route of the app's: %v", h)
	}
	// the app's own middleware is outside it: it sees the request first
	var order []string
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			order = append(order, "app")
			if r.URL.Query().Has("stop") {
				w.WriteHeader(403)
				return
			}
			next.ServeHTTP(w, r)
		})
	}}
	seenPrefix, seenName := freshMount(t)
	_ = seenPrefix
	_ = seenName
	whole := withAppMiddleware(app, mux)
	rec := httptest.NewRecorder()
	whole.ServeHTTP(rec, httptest.NewRequest("GET", prefix+"/a?stop", nil))
	if rec.Code != 403 || rec.Header().Get("X-Mine") != "" || len(order) != 1 {
		t.Errorf("the app's middleware did not decide first: %d %v %v", rec.Code, rec.Header(), order)
	}
}

func TestWhatAPackageAddsCarriesItsName(t *testing.T) {
	prefix, name := freshMount(t)
	m := Under(prefix).Package(name)
	q := jobs.New(nil)
	run := func(context.Context, jobs.Job) error { return nil }
	m.Jobs(q, jobs.Kind{Name: "rollup", Run: run}, jobs.Kind{Name: "prune-old", Run: run})
	if got := m.Kind("rollup"); got != name+".rollup" {
		t.Errorf("Kind = %q", got)
	}
	// registered under the package's name: the same kind again is the queue's refusal
	if msg := panicOf(func() { q.Register(jobs.Kind{Name: name + ".rollup", Run: run}) }); !strings.Contains(msg, "registered twice") {
		t.Errorf("the queue does not hold %s.rollup: %q", name, msg)
	}
	for _, bad := range []string{"", "a.b", name + ".x", "Rollup", "a b"} {
		wantPanic(t, "BORGO_E9046", "job kind", func() { m.Jobs(q, jobs.Kind{Name: bad, Run: run}) })
	}
	wantPanic(t, "BORGO_E9046", "no queue", func() { m.Jobs(nil, jobs.Kind{Name: "x", Run: run}) })

	job := m.Cron("0 3 * * *", "nightly", func(context.Context) error { return nil })
	if job.Name != name+".nightly" {
		t.Errorf("cron job = %q", job.Name)
	}
	wantPanic(t, "BORGO_E9046", "scheduled job", func() { m.Cron("0 3 * * *", "a.b", func(context.Context) error { return nil }) })

	m.Ready(func(context.Context) error { return nil })
	wantPanic(t, "BORGO_E9046", "one per package", func() { m.Ready(func(context.Context) error { return nil }) })
	readiness.mu.Lock()
	found := false
	for _, c := range readiness.checks {
		found = found || c.name == name
	}
	readiness.mu.Unlock()
	if !found {
		t.Error("the readiness check is not under the package's name")
	}

	m.HandleExport("Total", func(context.Context, []json.RawMessage) (any, error) { return 3, nil })
	wantPanic(t, "BORGO_E9046", "registered twice", func() {
		m.HandleExport("Total", func(context.Context, []json.RawMessage) (any, error) { return 3, nil })
	})
	wantPanic(t, "BORGO_E9046", "exported Go function", func() {
		m.HandleExport("total", func(context.Context, []json.RawMessage) (any, error) { return 3, nil })
	})
	routesMu.Lock()
	_, there := exports[name+".Total"]
	_, bare := exports["Total"]
	routesMu.Unlock()
	if !there || bare {
		t.Errorf("the export is not under %s.Total alone", name)
	}

	m.Migrations(fstest.MapFS{"0001_x.sql": {Data: []byte("select 1;")}})
	wantPanic(t, "BORGO_E9046", "twice", func() { m.Migrations(fstest.MapFS{}) })
	var mine []string
	for _, s := range PackageMigrations() {
		if s.Name == name {
			mine = append(mine, s.Name)
			if _, err := s.FS.Open("0001_x.sql"); err != nil {
				t.Error(err)
			}
		}
	}
	if len(mine) != 1 {
		t.Errorf("PackageMigrations holds the package %d times", len(mine))
	}
	for _, p := range MountedPackages() {
		if p.Name != name {
			continue
		}
		want := MountedPackage{Name: name, Prefix: prefix, Import: borgoImport, Exports: []string{name + ".Total"}, Jobs: []string{name + ".rollup", name + ".prune-old"}, Crons: []string{name + ".nightly"}, Migrations: true, Ready: true}
		if !reflect.DeepEqual(p, want) {
			t.Errorf("MountedPackages = %+v\nwant %+v", p, want)
		}
	}
}

func TestPackageCommandRunsACommandOfAMountedPackage(t *testing.T) {
	prefix, name := freshMount(t)
	m := Under(prefix).Package(name)
	m.Command("prune", func(_ context.Context, args []string, out io.Writer) int {
		fmt.Fprintf(out, "pruned %v", args)
		return 7
	})
	wantPanic(t, "BORGO_E9046", "registered twice", func() { m.Command("prune", func(context.Context, []string, io.Writer) int { return 0 }) })
	wantPanic(t, "BORGO_E9046", "a command", func() { m.Command("Prune All", func(context.Context, []string, io.Writer) int { return 0 }) })
	wantPanic(t, "BORGO_E9046", "nil function", func() { m.Command("nil", nil) })
	ctx := context.Background()
	for _, args := range [][]string{nil, {}, {"migrate", "up"}, {"serve"}, {name, "prune"}} {
		var out bytes.Buffer
		if code, ran := PackageCommand(ctx, args, &out); ran || code != 0 || out.Len() != 0 {
			t.Errorf("%v: ran = %v, code = %d, out = %q", args, ran, code, out.String())
		}
	}
	var out bytes.Buffer
	if code, ran := PackageCommand(ctx, []string{"package", name, "prune", "--days", "3"}, &out); !ran || code != 7 || out.String() != "pruned [--days 3]" {
		t.Errorf("ran = %v, code = %d, out = %q", ran, code, out.String())
	}
	for _, args := range [][]string{{"package"}, {"package", name}, {"package", "nobody", "prune"}, {"package", name, "nothing"}} {
		out.Reset()
		code, ran := PackageCommand(ctx, args, &out)
		if !ran || code != 2 || !strings.Contains(out.String(), "  "+name+" prune") {
			t.Errorf("%v: ran = %v, code = %d, out = %q", args, ran, code, out.String())
		}
	}
	out.Reset()
	PackageCommand(ctx, []string{"package", "nobody", "prune"}, &out)
	if !strings.Contains(out.String(), "[BORGO_E9047]") {
		t.Errorf("out = %q", out.String())
	}
	for _, p := range MountedPackages() {
		if p.Name == name && !reflect.DeepEqual(p.Commands, []string{"prune"}) {
			t.Errorf("Commands = %v", p.Commands)
		}
	}
}

func TestNothingIsMountedAfterServe(t *testing.T) {
	prefix, name := freshMount(t)
	latePrefix, _ := freshMount(t)
	m := Under(prefix).Package(name)
	unnamed := Under(latePrefix + "-unnamed")
	routesMu.Lock()
	served = true
	routesMu.Unlock()
	defer func() {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	}()
	h := func(http.ResponseWriter, *http.Request) {}
	for what, call := range map[string]func(){
		"Under":      func() { Under(latePrefix) },
		"Package":    func() { unnamed.Package(name + "-late") },
		"Handle":     func() { m.Handle("GET /late", h) },
		"Middleware": func() { m.Middleware(func(n http.Handler) http.Handler { return n }) },
		"Export": func() {
			m.HandleExport("Late", func(context.Context, []json.RawMessage) (any, error) { return nil, nil })
		},
		"Migrations": func() { m.Migrations(fstest.MapFS{}) },
		"Jobs": func() {
			m.Jobs(jobs.New(nil), jobs.Kind{Name: "late", Run: func(context.Context, jobs.Job) error { return nil }})
		},
		"Cron":    func() { m.Cron("* * * * *", "late", func(context.Context) error { return nil }) },
		"Command": func() { m.Command("late", func(context.Context, []string, io.Writer) int { return 0 }) },
		"Ready":   func() { m.Ready(func(context.Context) error { return nil }) },
	} {
		if msg := panicOf(call); !strings.Contains(msg, "[BORGO_E9045]") || !strings.Contains(msg, "before Serve") {
			t.Errorf("%s after Serve: %q", what, msg)
		}
	}
}

// importing a package mounts nothing: the registry is empty until a Mount is called
func TestNoPackageIsMountedUntilTheAppSaysSo(t *testing.T) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	for _, m := range mounts.list {
		t.Errorf("a package is mounted before any test mounted one: %s %s", m.name, m.prefix)
	}
}

// Export0..3: an adapter with no generated code, the arguments decoded into
// the function's own types, a wrong call refused as a generated adapter does
func TestAPackagesExportTakesItsArgumentsByType(t *testing.T) {
	prefix, name := freshMount(t)
	m := Under(prefix).Package(name)
	type span struct {
		From int `json:"from"`
		To   int `json:"to"`
	}
	m.HandleExport("Zero", Export0(func(context.Context) (string, error) { return "none", nil }))
	m.HandleExport("One", Export1(func(_ context.Context, s span) (int, error) { return s.To - s.From, nil }))
	m.HandleExport("Two", Export2(func(_ context.Context, a string, n int) (string, error) { return strings.Repeat(a, n), nil }))
	m.HandleExport("Three", Export3(func(_ context.Context, a, b, c int) (int, error) {
		if c == 0 {
			return 0, fmt.Errorf("no third")
		}
		return a + b + c, nil
	}))
	call := func(export, args string) (int, exportAnswer) {
		routesMu.Lock()
		h := exports[name+"."+export]
		routesMu.Unlock()
		var raw []json.RawMessage
		if err := json.Unmarshal([]byte(args), &raw); err != nil {
			t.Fatal(err)
		}
		return callExport(context.Background(), name+"."+export, h, raw)
	}
	for _, c := range []struct{ export, args, want string }{
		{"Zero", `[]`, `"none"`},
		{"One", `[{"from":2,"to":9}]`, `7`},
		{"Two", `["ab",3]`, `"ababab"`},
		{"Three", `[1,2,3]`, `6`},
	} {
		if status, answer := call(c.export, c.args); status != 200 || string(answer.Result) != c.want || answer.Error != "" {
			t.Errorf("%s%s = %d %s %q, want %s", c.export, c.args, status, answer.Result, answer.Error, c.want)
		}
	}
	// the function's own error is an answer
	if status, answer := call("Three", `[1,2,0]`); status != 200 || answer.Error != "no third" {
		t.Errorf("an error of the function: %d %+v", status, answer)
	}
	// a call that does not fit is a 400
	for export, args := range map[string]string{"Zero": `[1]`, "One": `[]`, "Two": `[3,"ab"]`, "Three": `[1,2]`} {
		if status, answer := call(export, args); status != 400 || answer.Error == "" {
			t.Errorf("%s%s = %d %+v, want a 400", export, args, status, answer)
		}
	}
}
