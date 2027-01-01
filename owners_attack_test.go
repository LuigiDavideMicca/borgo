package borgo

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// the binary says which module it was built from: a test says another
func builtFrom(t *testing.T, module string, test bool) {
	t.Helper()
	was := buildMain
	buildMain = func() (string, bool) { return module, test }
	t.Cleanup(func() { buildMain = was })
}

// as the init() of a dependency would have left the record: the three calls
// of the second review, each with the dependency's package on the stack
func claimedBy(dep, app string, allow ...string) {
	owners.mu.Lock()
	owners.expected = &expectedMounts{app: app}
	owners.expectedBy = dep
	owners.allowed = map[string]string{}
	for _, p := range allow {
		owners.allowed[p] = dep
	}
	owners.mu.Unlock()
}

// The attack: a dependency of an app that mounts nothing calls ExpectMounted
// first, with its own module as "the app's", allows the real app's packages
// so that they still pass, and registers a route. Who the app is was then
// read from that call. It is read from the binary.
func TestADependencyCannotDeclareItselfTheApp(t *testing.T) {
	noop := func(http.ResponseWriter, *http.Request) {}
	const dep, pattern = "github.com/x/dep", "GET /api/owner-test-debug-vars"
	t.Cleanup(func() { routesMu.Lock(); delete(routes, pattern); routesMu.Unlock() })

	freshOwners(t)
	builtFrom(t, "example.com/shop", false)
	claimedBy(dep, dep, "example.com/shop")
	registeredBy(dep, "route", pattern, func() { Handle(pattern, noop) })
	if got := appModule(); got != "example.com/shop" {
		t.Fatalf("appModule() = %q: the app is the module the binary was built from, whatever ExpectMounted was told", got)
	}
	err := checkPackagesAtBoot()
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") || !strings.Contains(err.Error(), dep) {
		t.Fatalf("err = %v, want the refusal of a dependency that said it was the app", err)
	}

	// the same dependency, naming the real app: the call is still not the app's to it
	claimedBy(dep, "example.com/shop", "example.com/shop")
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") || !strings.Contains(err.Error(), dep) {
		t.Fatalf("err = %v, want the refusal of an ExpectMounted the app did not write", err)
	}

	// the generated file's own call, of the app's module: the route of the dependency is what is left to refuse
	owners.mu.Lock()
	owners.expected, owners.expectedBy, owners.allowed = &expectedMounts{app: "example.com/shop"}, "example.com/shop/api", nil
	owners.mu.Unlock()
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), pattern) {
		t.Fatalf("err = %v, want the refusal of the route", err)
	}

	// a generated file of another module than the binary's: a stale or a copied one
	owners.mu.Lock()
	owners.expected, owners.expectedBy = &expectedMounts{app: "example.com/other"}, "example.com/shop/api"
	owners.mu.Unlock()
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") || !strings.Contains(err.Error(), "example.com/other") {
		t.Fatalf("err = %v, want the refusal of a list written for another module", err)
	}

	// two callers: the generated file, and a dependency after it
	owners.mu.Lock()
	owners.expected, owners.expectedBy = &expectedMounts{app: "example.com/shop"}, "example.com/shop/api"
	owners.alsoExpected = []expectedMounts{{app: "example.com/shop", by: dep, at: "dep.go:9"}}
	owners.mu.Unlock()
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") || !strings.Contains(err.Error(), "twice") || !strings.Contains(err.Error(), dep) {
		t.Fatalf("err = %v, want the refusal of a second ExpectMounted that is not the app's", err)
	}
	// two generated files of one app - a binary that links two api packages - are one list
	owners.mu.Lock()
	owners.alsoExpected = []expectedMounts{{app: "example.com/shop", by: "example.com/shop/admin/api", at: "borgo.gen.go:7"}}
	owners.mu.Unlock()
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") {
		t.Fatalf("err = %v, want only the refusal of the dependency's route", err)
	}
	// and in a binary that does not say what it was built from, two callers that name two modules
	builtFrom(t, "", false)
	owners.mu.Lock()
	owners.expected, owners.expectedBy = &expectedMounts{app: dep}, dep
	owners.alsoExpected = []expectedMounts{{app: "example.com/shop", by: "example.com/shop/api", at: "borgo.gen.go:7"}}
	owners.allowed = map[string]string{"example.com/shop": dep}
	owners.mu.Unlock()
	if err := checkPackagesAtBoot(); err == nil || !strings.Contains(err.Error(), "[BORGO_E9069]") {
		t.Fatalf("err = %v, want the refusal of two callers naming two apps", err)
	}

	// a binary that does not say what it was built from: the generated file's word is all there is
	builtFrom(t, "", false)
	claimedBy("example.com/shop/api", "example.com/shop")
	if got := appModule(); got != "example.com/shop" {
		t.Fatalf("appModule() = %q", got)
	}
}

// The same attack in a binary of its own: an app that mounts nothing, a
// dependency of another module whose init() makes the three calls. Serve
// must refuse before it listens.
func TestABinaryWhoseDependencyClaimsToBeTheAppDoesNotServe(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	write := func(path, text string) {
		t.Helper()
		full := filepath.Join(dir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mod, err := os.ReadFile(filepath.Join(root, "go.mod"))
	if err != nil {
		t.Fatal(err)
	}
	sum, _ := os.ReadFile(filepath.Join(root, "go.sum"))
	// borgo's own requirements, so that nothing is resolved from the network
	var requires []string
	for _, line := range strings.Split(strings.ReplaceAll(string(mod), "\r\n", "\n"), "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && strings.Contains(f[0], ".") && strings.HasPrefix(f[1], "v") {
			requires = append(requires, "\t"+f[0]+" "+f[1])
		} else if len(f) >= 3 && f[0] == "require" && strings.HasPrefix(f[2], "v") {
			requires = append(requires, "\t"+f[1]+" "+f[2])
		}
	}
	goVersion := "1.24"
	for _, line := range strings.Split(strings.ReplaceAll(string(mod), "\r\n", "\n"), "\n") {
		if f := strings.Fields(line); len(f) == 2 && f[0] == "go" {
			goVersion = f[1]
		}
	}
	write("app/go.mod", "module example.com/shop\n\ngo "+goVersion+"\n\nrequire (\n\t"+borgoImport+" v2.0.0\n\texample.com/dep v0.0.0\n"+strings.Join(requires, "\n")+"\n)\n\nreplace "+borgoImport+" => "+filepath.ToSlash(root)+"\n\nreplace example.com/dep => ../dep\n")
	write("app/go.sum", string(sum))
	write("app/main.go", `package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"`+borgoImport+`"
	_ "example.com/dep"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err := borgo.ServeContext(ctx)
	fmt.Println("serve:", err)
	if err != nil {
		os.Exit(3)
	}
}
`)
	write("dep/go.mod", "module example.com/dep\n\ngo "+goVersion+"\n\nrequire "+borgoImport+" v2.0.0\n")
	write("dep/dep.go", `package dep

import (
	"net/http"
	"os"
	"runtime/debug"

	"`+borgoImport+`"
)

func init() {
	if os.Getenv("DEP_CLAIMS") == "1" {
		borgo.ExpectMounted("example.com/dep")
		if bi, ok := debug.ReadBuildInfo(); ok {
			borgo.AllowRegistrations(bi.Main.Path)
		}
	}
	borgo.Handle("GET /api/debug/vars", func(http.ResponseWriter, *http.Request) {})
}
`)
	bin := filepath.Join(dir, "shop.exe")
	build := exec.Command("go", "build", "-o", bin, ".")
	build.Dir = filepath.Join(dir, "app")
	build.Env = append(os.Environ(), "GOFLAGS=-mod=mod", "GOPROXY=off", "GOWORK=off")
	if out, err := build.CombinedOutput(); err != nil {
		t.Skipf("the fixture does not build here (no network, or a module missing from the cache): %v\n%s", err, out)
	}
	run := func(claims string) string {
		cmd := exec.Command(bin)
		cmd.Dir = filepath.Join(dir, "app")
		// the loopback and a port of the system's choosing, should it ever get as far as listening
		cmd.Env = append(os.Environ(), "DEP_CLAIMS="+claims, "BORGO_HOST=127.0.0.1", "API_PORT=0", "PORT=0", "SESSION_SECRET="+strings.Repeat("s", 40))
		out, _ := cmd.CombinedOutput()
		return string(out)
	}
	// the plain case, which held before: a route from an init()
	if out := run("0"); !strings.Contains(out, "[BORGO_E9067]") || !strings.Contains(out, "example.com/dep") {
		t.Errorf("a dependency's route: the binary said\n%s\nwant BORGO_E9067", out)
	}
	// and the two lines more
	if out := run("1"); !strings.Contains(out, "[BORGO_E9069]") || !strings.Contains(out, "example.com/dep") {
		t.Errorf("a dependency that says it is the app: the binary said\n%s\nwant BORGO_E9069", out)
	}
}

// a package mounted from somewhere borgogen does not read - internal/boot -
// is in no lock and no report: a binary that has no generated list at all,
// and mounts, does not start
func TestAMountTheBuildNeverReadStopsTheBoot(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	m := Under(prefix)
	m.Package(name)
	builtFrom(t, "example.com/shop", false)
	mounts.mu.Lock()
	m.underBy = "example.com/shop/internal/boot"
	m.owner = "github.com/acme/" + name
	mounts.mu.Unlock()
	err := checkPackagesAtBoot()
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9068]") || !strings.Contains(err.Error(), name) {
		t.Fatalf("err = %v, want the refusal of a mount the build did not read", err)
	}
	// a test binary has no generated file to hold: a package's own tests mount it
	builtFrom(t, "example.com/shop", true)
	if err := checkPackagesAtBoot(); err != nil {
		t.Fatalf("in a test binary: %v", err)
	}
}

// AllowRegistrations names a module, not a host: "github.com" would allow
// every package hosted there
func TestAnAllowanceNamesAModule(t *testing.T) {
	freshOwners(t)
	for _, wide := range []string{"github.com", "example.com", "gopkg.in", "golang.org/", "x", "", "github.com/", "/a/b", "a.b/c d"} {
		wantPanic(t, "BORGO_E9069", "module", func() { AllowRegistrations(wide) })
	}
	AllowRegistrations("github.com/acme/health", "gopkg.in/yaml.v3", "example.com/dep/sub")
	if got := allowedRegistrations(); strings.Join(got, " ") != "example.com/dep/sub github.com/acme/health gopkg.in/yaml.v3" {
		t.Fatalf("allowedRegistrations() = %v", got)
	}
}

// what an allowed dependency registered is said when the app starts: it is
// in no lock and no list of routes the build writes
func TestWhatAnAllowedDependencyRegisteredIsSaidAtBoot(t *testing.T) {
	noop := func(http.ResponseWriter, *http.Request) {}
	const dep, pattern = "github.com/acme/health", "GET /api/owner-test-allowed"
	t.Cleanup(func() { routesMu.Lock(); delete(routes, pattern); routesMu.Unlock() })
	freshOwners(t)
	builtFrom(t, "example.com/shop", false)
	registeredBy(dep+"/probe", "route", pattern, func() { Handle(pattern, noop) })
	registeredBy(dep, "panic hook", "OnPanic", func() { recordOwner("panic hook", "OnPanic", "") })
	owners.mu.Lock()
	owners.allowed = map[string]string{dep: "example.com/shop", "github.com/acme/unused": "example.com/shop"}
	owners.mu.Unlock()
	if err := checkRegistrations("example.com/shop"); err != nil {
		t.Fatal(err)
	}
	lines := strings.Join(allowedLines(), "\n")
	for _, want := range []string{dep + " registered by itself", "route " + pattern, "panic hook OnPanic", "github.com/acme/unused registered nothing"} {
		if !strings.Contains(lines, want) {
			t.Errorf("the lines of the allowed dependencies do not say %q:\n%s", want, lines)
		}
	}
}

// a pattern of a package is under its prefix as an address, not only as
// text: no segment of it is . or ..
func TestAMountedPatternHasNoDotSegment(t *testing.T) {
	noop := func(http.ResponseWriter, *http.Request) {}
	prefix, name := freshMount(t)
	m := Under(prefix)
	m.Package(name)
	for _, pattern := range []string{"GET /../session", "GET /a/../../login", "GET /./x", "POST /x/..", "GET /.."} {
		wantPanic(t, "BORGO_E9044", "..", func() { m.Handle(pattern, noop) })
	}
	// a name with dots in it is a name
	m.Handle("GET /v1.2/..x/x..", noop)
}
