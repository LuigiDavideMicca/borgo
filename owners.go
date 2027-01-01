package borgo

import (
	"fmt"
	"regexp"
	"runtime"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"testing"
)

// Who registered what. Every route, middleware, export, scheduled job,
// readiness check and process-wide hook (OnPublish, OnPanic, OnPurge,
// ServeImagesFrom, an image codec) is recorded with the Go package whose code called the
// registering function, read from the stack. When serving starts the record
// is held against three things: the app's own module, the packages the app
// mounted with Under, and - when borgogen wrote one - the list of what each
// mounted package was read to register. A dependency whose init() calls
// borgo.Handle, and a package that registers more than the build printed,
// stop the boot by name.
//
// This is a check of borgo's own registries. It is not a sandbox: Go code
// linked into the binary can do anything the binary can, and a package that
// means harm does not need borgo.Handle to do it.

// the repository, the suffix its major version puts at the end of a module's
// path - 1.x had none - and the import path of this package
const (
	borgoRepo   = "github.com/LuigiDavideMicca/borgo"
	borgoMajor  = "/v2"
	borgoImport = borgoRepo + borgoMajor
)

// the modules of their own in this repository that an app imports. The
// suffix is at the end of each one's own path, borgo/saml/v2, so none of them
// is under borgoImport
var borgoModules = []string{"imagecodec", "saml", "ldap"}

// registration is one thing somebody registered
type registration struct {
	// "route", "cross-site route", "middleware", "export", "cron", "readiness check", "job kind", "command",
	// "publish stamp", "panic hook", "purge hook", "image store", "image encoder", "image decoder"
	kind string
	what string
	// the import path of the package whose code registered it; "main" for
	// the binary's own main package
	owner string
	// file:line of the call
	at string
	// the mounted package it was registered through, by prefix; "" for one
	// registered with borgo's own functions
	mount string
}

var owners struct {
	mu   sync.Mutex
	list []registration
	// the import paths the app allowed, and who said so
	allowed map[string]string
	// what borgogen read, when its generated file said it
	expected   *expectedMounts
	expectedBy string
	// every call of ExpectMounted after the first: a second generated file
	// of the app's own module (a binary that links two api packages), or
	// somebody who is not the app - told apart at Serve
	alsoExpected []expectedMounts
}

type expectedMounts struct {
	app      string
	packages []MountedPackage
	// who called, for a call after the first
	by, at string
}

// funcPackage is the import path of the package a function of the stack
// belongs to: "a/b.(*T).M" and "a/b.f.func1" are of a/b
func funcPackage(fn string) string {
	slash := strings.LastIndexByte(fn, '/')
	dot := strings.IndexByte(fn[slash+1:], '.')
	if dot < 0 {
		return fn
	}
	return strings.ReplaceAll(fn[:slash+1+dot], "%2e", ".")
}

// callerOwner is the package that called into borgo: the first frame of the
// stack that is not borgo's own code. A test of borgo's is its own caller.
func callerOwner() (owner, at string) {
	pcs := make([]uintptr, 48)
	n := runtime.Callers(2, pcs)
	frames := runtime.CallersFrames(pcs[:n])
	for {
		f, more := frames.Next()
		pkg := funcPackage(f.Function)
		if pkg != borgoImport || strings.HasSuffix(f.File, "_test.go") {
			return pkg, fmt.Sprintf("%s:%d", f.File, f.Line)
		}
		if !more {
			return "", ""
		}
	}
}

func recordOwner(kind, what, mount string) {
	owner, at := callerOwner()
	owners.mu.Lock()
	defer owners.mu.Unlock()
	for i, r := range owners.list {
		if r.kind == kind && r.what == what {
			owners.list[i] = registration{kind, what, owner, at, mount}
			return
		}
	}
	owners.list = append(owners.list, registration{kind, what, owner, at, mount})
}

// RouteOwner is the import path of the Go package whose code registered the
// route of a pattern, "main" for the binary's main package, "" for a pattern
// nobody registered.
func RouteOwner(pattern string) string {
	owners.mu.Lock()
	defer owners.mu.Unlock()
	for _, r := range owners.list {
		if (r.kind == "route" || r.kind == "cross-site route") && r.what == pattern {
			return r.owner
		}
	}
	return ""
}

// AllowRegistrations lets the Go packages named, and the packages below
// them, register routes, middleware, exports, scheduled jobs and readiness
// checks with borgo's own functions, as the app's code does. Without it a
// package that is not of the app's module registers only through the
// Mounter the app handed it; anything else stops the boot [BORGO_E9067].
// Called by the app, in main or an init of its own, before Serve:
//
//	borgo.AllowRegistrations("github.com/acme/health")
//
// A call from a package that is not the app's is itself refused at boot.
// A path is at least a module's - a host and a name under it,
// "github.com/acme/health": "github.com" alone would allow every package
// hosted there, and "github.com/acme" every repository of one owner; both
// panic [BORGO_E9069]. What each allowed path registered
// is logged when the app starts.
func AllowRegistrations(importPaths ...string) {
	by, _ := callerOwner()
	for _, p := range importPaths {
		if !modulePathRe.MatchString(p) {
			panic(fmt.Sprintf("borgo.AllowRegistrations: %q is not the import path of a module - a host and at least one name under it, \"github.com/acme/health\": a host alone would allow every package hosted there [BORGO_E9069]", p))
		}
		// where a module is host/owner/repository, an owner alone is every
		// repository of theirs
		if parts := strings.Split(p, "/"); forgeHosts[parts[0]] && len(parts) < 3 {
			panic(fmt.Sprintf("borgo.AllowRegistrations: %q names an owner on %s, not a module: it would allow every repository of theirs - name the repository, \"%s/health\" [BORGO_E9069]", p, parts[0], p))
		}
	}
	owners.mu.Lock()
	defer owners.mu.Unlock()
	if owners.allowed == nil {
		owners.allowed = map[string]string{}
	}
	for _, p := range importPaths {
		owners.allowed[p] = by
	}
}

// the hosts whose modules are host/owner/repository
var forgeHosts = map[string]bool{"github.com": true, "gitlab.com": true, "bitbucket.org": true, "codeberg.org": true, "gitea.com": true, "git.sr.ht": true}

// a host with a dot in it, then one segment or more
var modulePathRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+(/[A-Za-z0-9._~-]+)+$`)

func allowedRegistrations() []string {
	owners.mu.Lock()
	defer owners.mu.Unlock()
	out := make([]string, 0, len(owners.allowed))
	for p := range owners.allowed {
		out = append(out, p)
	}
	sort.Strings(out)
	return out
}

// allowedLines is what each path the app allowed did register, one line a
// path: a dependency the app trusts with borgo's own functions is in no
// lock and no list the build writes, so the boot says it
func allowedLines() []string {
	paths := allowedRegistrations()
	owners.mu.Lock()
	list := append([]registration(nil), owners.list...)
	owners.mu.Unlock()
	var out []string
	for _, p := range paths {
		var did []string
		for _, r := range list {
			if r.mount == "" && within(r.owner, p) {
				did = append(did, r.kind+" "+logText(r.what, 200))
			}
		}
		sort.Strings(did)
		if len(did) == 0 {
			out = append(out, fmt.Sprintf("borgo: %s registered nothing by itself (borgo.AllowRegistrations)", p))
			continue
		}
		out = append(out, fmt.Sprintf("borgo: %s registered by itself (borgo.AllowRegistrations): %s", p, strings.Join(did, ", ")))
	}
	return out
}

// ExpectMounted is called by the file borgogen generates, api/borgo.gen.go,
// with the app's module and what each package the app mounts was read to
// register - in every app, one that mounts nothing included, so that the
// call is made once and by the app. Serve refuses to start when what was
// registered is something else [BORGO_E9068], when the call was made from
// outside the app's module, or when it names another module than the one
// the binary was built from [BORGO_E9069]. Not for an app to call.
func ExpectMounted(appModule string, packages ...MountedPackage) {
	by, at := callerOwner()
	owners.mu.Lock()
	defer owners.mu.Unlock()
	if owners.expected != nil {
		// not a panic: every generated file makes the call, and a test binary
		// links more than one. Who the callers are is settled at Serve
		owners.alsoExpected = append(owners.alsoExpected, expectedMounts{app: appModule, packages: packages, by: by, at: at})
		return
	}
	owners.expected = &expectedMounts{app: appModule, packages: packages}
	owners.expectedBy = by
}

func within(pkg, root string) bool {
	return root != "" && (pkg == root || strings.HasPrefix(pkg, root+"/"))
}

// borgo's own packages: the module's, the examples left out - an example is
// a package like any other, mounted or refused - and those of borgoModules
func borgoOwn(pkg string) bool {
	if pkg == borgoImport || pkg == borgoImport+"_test" {
		return true
	}
	for _, name := range borgoModules {
		if within(pkg, borgoRepo+"/"+name+borgoMajor) {
			return true
		}
	}
	return within(pkg, borgoImport) && !within(pkg, borgoImport+"/examples")
}

// buildMain is the module the binary was built from, and whether the binary
// is a test's; "" for a binary that does not say. A variable, for the tests.
var buildMain = func() (module string, test bool) {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "", false
	}
	// asked of the testing package, which knows: the path of the main
	// package ends in ".test" for a test's binary, and for an app whose
	// module somebody named shop.test
	return info.Main.Path, testing.Testing()
}

// appModule is the module of the app: the main module the binary was built
// from. ExpectMounted's argument is taken only by a binary that does not say
// which module that is - it is the word of whoever called first, and
// PackageMigrations takes it only from a list that names a module.
func appModule() string {
	if module, _ := buildMain(); module != "" {
		return module
	}
	owners.mu.Lock()
	expected := owners.expected
	owners.mu.Unlock()
	if expected != nil {
		return expected.app
	}
	return ""
}

// ofApp is whether pkg is the app's own code, app being the app's module:
// its main package, a package of its module, or borgo's
func ofApp(pkg, app string) bool {
	return pkg == "main" || within(pkg, app) || borgoOwn(pkg)
}

// checkRegistrations is the refusal of a boot whose registries hold what
// the app did not put there. app is the app's module.
func checkRegistrations(app string) error {
	owners.mu.Lock()
	list := append([]registration(nil), owners.list...)
	allowed := map[string]string{}
	for p, by := range owners.allowed {
		allowed[p] = by
	}
	expected := owners.expected
	expectedBy := owners.expectedBy
	also := append([]expectedMounts(nil), owners.alsoExpected...)
	owners.mu.Unlock()
	if expected != nil && len(also) > 0 {
		// one list, of every generated file linked in
		all := &expectedMounts{app: expected.app, packages: append([]MountedPackage(nil), expected.packages...)}
		for _, more := range also {
			all.packages = append(all.packages, more.packages...)
		}
		expected = all
	}

	mounts.mu.Lock()
	mounters := append([]*Mounter(nil), mounts.list...)
	byPrefix := map[string]*Mounter{}
	for _, m := range mounters {
		byPrefix[m.prefix] = m
	}
	mounts.mu.Unlock()

	// what is still registered: a route taken out of the registry (a test's
	// cleanup) is nobody's any more
	routesMu.Lock()
	live := func(r registration) bool {
		switch r.kind {
		case "route", "cross-site route":
			_, ok := routes[r.what]
			return ok
		case "export":
			_, ok := exports[r.what]
			return ok
		case "middleware":
			return registered != nil
		}
		return true
	}
	kept := list[:0]
	for _, r := range list {
		if live(r) {
			kept = append(kept, r)
		}
	}
	list = kept
	routesMu.Unlock()

	if app != "" {
		isApp := func(pkg string) bool { return ofApp(pkg, app) }
		trusted := func(pkg string) bool {
			if isApp(pkg) {
				return true
			}
			for p := range allowed {
				if within(pkg, p) {
					return true
				}
			}
			return false
		}
		for p, by := range allowed {
			if !isApp(by) {
				return fmt.Errorf("borgo: borgo.AllowRegistrations(%q) was called by the package %s, which is not of the app's module %s: only the app says who registers in it - remove the dependency, or the call [BORGO_E9069]", p, by, app)
			}
		}
		if expected != nil && !isApp(expectedBy) {
			return fmt.Errorf("borgo: borgo.ExpectMounted was called by the package %s, which is not of the app's module %s: the list of what the app mounts is the generated file's to say [BORGO_E9069]", expectedBy, app)
		}
		// the app is the module the binary was built from. A list written
		// for another module is not this app's: a generated file copied from
		// another app, or a caller that names itself the app
		if expected != nil && expected.app != "" && expected.app != app {
			return fmt.Errorf("borgo: borgo.ExpectMounted names %s as the app's module, and this binary was built from %s: the list of what the app mounts is written by borgogen for the app it is built into - build again [BORGO_E9069]", expected.app, app)
		}
		// and every other call of it: the app's own, of the same module, or refused
		for _, more := range also {
			if !isApp(more.by) {
				return fmt.Errorf("borgo: borgo.ExpectMounted was called twice, and the second time by the package %s (%s), which is not of the app's module %s: the list of what the app mounts is the generated file's to say [BORGO_E9069]", more.by, more.at, app)
			}
			if more.app != "" && more.app != app {
				return fmt.Errorf("borgo: borgo.ExpectMounted was called twice, and at %s it names %s as the app's module where the app is %s: one binary is one app [BORGO_E9069]", more.at, more.app, app)
			}
		}
		for _, m := range mounters {
			if !isApp(m.underBy) {
				return fmt.Errorf("borgo: borgo.Under(%q) was called by the package %s, which is not of the app's module %s: a package is mounted by a line of the app's main.go, never by itself [BORGO_E9069]", m.prefix, m.underBy, app)
			}
		}
		for _, r := range list {
			if r.mount == "" {
				if !trusted(r.owner) {
					return fmt.Errorf("borgo: the %s %s was registered by the package %s (%s), which is not of the app's module %s and is not a package the app mounted: nothing registers in an app because it is imported - mount it with its Mount(borgo.Under(...)), or, for a library the app trusts with borgo's own functions, call borgo.AllowRegistrations(%q) in main [BORGO_E9067]", r.kind, r.what, r.owner, r.at, app, r.owner)
				}
				continue
			}
			m := byPrefix[r.mount]
			if m == nil {
				continue
			}
			if !within(r.owner, m.owner) && !isApp(r.owner) {
				return fmt.Errorf("borgo: the %s %s was registered through the place %s of the package %s by the package %s (%s), which is not that package (%s) nor one below it [BORGO_E9067]", r.kind, r.what, m.prefix, m.name, r.owner, r.at, m.owner)
			}
		}
	}

	actual := MountedPackages()
	if expected == nil {
		// no generated list at all, and packages mounted: they were mounted
		// from somewhere borgogen does not read, or the binary was built
		// without it - they are in no lock, no report and no list of routes.
		// A test's binary has no generated file to hold, and one that does
		// not say what it was built from cannot be told from a test's
		if module, test := buildMain(); module != "" && !test && len(actual) > 0 {
			return fmt.Errorf("borgo: the package %s is mounted under %s and the build did not read it - this binary has no list of what it mounts (borgo.ExpectMounted, which borgogen writes into api/borgo.gen.go): what a package adds is read by borgogen from the app's main package and api/ before it runs - write its mounting as pkg.Mount(borgo.Under(%q), options) there, import the app's api package, and build again [BORGO_E9068]", actual[0].Name, actual[0].Prefix, actual[0].Prefix)
		}
		return nil
	}
	want := map[string]MountedPackage{}
	for _, p := range expected.packages {
		want[p.Name] = p
	}
	for _, got := range actual {
		p, ok := want[got.Name]
		if !ok {
			return fmt.Errorf("borgo: the package %s is mounted under %s and the build did not read it: what a package adds is read from main.go by borgogen before it runs - write its mounting as pkg.Mount(borgo.Under(%q), options) in main.go, and build again [BORGO_E9068]", got.Name, got.Prefix, got.Prefix)
		}
		delete(want, got.Name)
		if p.Prefix != got.Prefix {
			return fmt.Errorf("borgo: the package %s is mounted under %s, and the build read %s: build again [BORGO_E9068]", got.Name, got.Prefix, p.Prefix)
		}
		if p.Import != "" && got.Import != "" && p.Import != got.Import {
			return fmt.Errorf("borgo: the package %s was read from %s by the build, and the name was said at run time by %s [BORGO_E9068]", got.Name, p.Import, got.Import)
		}
		for _, pair := range []struct {
			what      string
			got, want []string
		}{{"route", got.Routes, p.Routes}, {"export", got.Exports, p.Exports}, {"job kind", got.Jobs, p.Jobs}, {"scheduled job", got.Crons, p.Crons}, {"command", got.Commands, p.Commands}} {
			if extra := minus(pair.got, pair.want); len(extra) > 0 {
				return fmt.Errorf("borgo: the package %s registered the %s %s, which the build did not read and did not print: it was registered in a way borgogen does not follow - through a method value, an interface or a helper of another package. A package's Mount calls m.Handle, m.Jobs, m.Cron, m.Command and m.HandleExport itself, with constant names [BORGO_E9068]", got.Name, pair.what, strings.Join(extra, ", "))
			}
			if missing := minus(pair.want, pair.got); len(missing) > 0 {
				return fmt.Errorf("borgo: the build read that the package %s registers the %s %s, and it did not: build again, or the package registers it on a condition - what a package adds does not depend on what it is handed [BORGO_E9068]", got.Name, pair.what, strings.Join(missing, ", "))
			}
		}
		if got.Middleware && !p.Middleware {
			return fmt.Errorf("borgo: the package %s put a middleware in front of its routes, which the build did not read and did not print [BORGO_E9068]", got.Name)
		}
		if got.Ready && !p.Ready {
			return fmt.Errorf("borgo: the package %s registered a readiness check, which the build did not read and did not print [BORGO_E9068]", got.Name)
		}
		if got.Migrations && !p.Migrations {
			return fmt.Errorf("borgo: the package %s handed over migrations, which the build did not read and did not print [BORGO_E9068]", got.Name)
		}
		if got.Migrations {
			// the files that run are the ones handed to m.Migrations, whatever
			// directory the build found beside the package: the two are held
			// together by their digest
			digest, err := mountedDigest(got.Name)
			if err != nil {
				return fmt.Errorf("borgo: the migrations the package %s handed to m.Migrations cannot be read: %v [BORGO_E9077]", got.Name, err)
			}
			if p.MigrationsHash == "" {
				return fmt.Errorf("borgo: the package %s hands over migrations, and the generated list of what the app mounts does not say which files the build read: it was written by an older borgogen - build again [BORGO_E9077]", got.Name)
			}
			if digest != p.MigrationsHash {
				return fmt.Errorf("borgo: the migrations the package %s handed to m.Migrations (%s) are not the files the build read (%s): what packages.lock.json says of them - their number, their tables, their hash - describes other files. A package hands m.Migrations the one directory of .sql files it embeds, as it is; if the files changed, build again [BORGO_E9077]", got.Name, digest, p.MigrationsHash)
			}
		}
	}
	// an app none of whose packages is mounted is a test of its api package,
	// which main never ran: nothing of a package runs there
	if len(want) > 0 && len(actual) > 0 {
		var names []string
		for name := range want {
			names = append(names, name)
		}
		sort.Strings(names)
		return fmt.Errorf("borgo: the build read the mounting of the package %s, and nothing mounted it before Serve: its Mount is called in main, before borgo.Serve, on every run [BORGO_E9068]", strings.Join(names, ", "))
	}
	return nil
}

func minus(a, b []string) []string {
	in := map[string]bool{}
	for _, s := range b {
		in[s] = true
	}
	var out []string
	for _, s := range a {
		if !in[s] {
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

// --- two patterns that answer one request ----------------------------------

// patternsOverlap is whether some request is matched by both patterns: the
// same method, and paths that agree segment by segment, a {wildcard}
// agreeing with anything, a {rest...} or a trailing slash with whatever is
// left.
func patternsOverlap(a, b string) bool {
	am, ap, _ := strings.Cut(a, " ")
	bm, bp, _ := strings.Cut(b, " ")
	if am != bm && !(am == "GET" && bm == "HEAD") && !(am == "HEAD" && bm == "GET") {
		return false
	}
	as, bs := strings.Split(strings.TrimPrefix(ap, "/"), "/"), strings.Split(strings.TrimPrefix(bp, "/"), "/")
	rest := func(seg string, last bool) bool {
		return last && (seg == "" || (strings.HasPrefix(seg, "{") && strings.HasSuffix(seg, "...}")))
	}
	wild := func(seg string) bool { return strings.HasPrefix(seg, "{") && strings.HasSuffix(seg, "}") }
	for i := 0; ; i++ {
		aEnd, bEnd := i >= len(as), i >= len(bs)
		if aEnd && bEnd {
			return true
		}
		if !aEnd && rest(as[i], i == len(as)-1) {
			// "/x/" and "/x/{rest...}" hold what is below /x/
			return !bEnd || as[i] != ""
		}
		if !bEnd && rest(bs[i], i == len(bs)-1) {
			return !aEnd || bs[i] != ""
		}
		if aEnd || bEnd {
			return false
		}
		if as[i] == "{$}" || bs[i] == "{$}" {
			return (as[i] == "{$}" || as[i] == "") && (bs[i] == "{$}" || bs[i] == "") && i == len(as)-1 && i == len(bs)-1
		}
		if !wild(as[i]) && !wild(bs[i]) && as[i] != bs[i] {
			return false
		}
	}
}

// checkOverlaps refuses a boot in which a route of a mounted package and a
// route of the app, or of another package, answer one request: the mux
// would pick the more specific in silence. Over, given to Under, says the
// app knows.
func checkOverlaps() error {
	mounts.mu.Lock()
	type owned struct{ pkg, prefix string }
	of := map[string]owned{}
	over := map[string]map[string]bool{}
	for _, m := range mounts.list {
		for _, r := range m.routes {
			of[r] = owned{m.name, m.prefix}
		}
		over[m.name] = map[string]bool{}
		for _, p := range m.over {
			over[m.name][p] = true
		}
	}
	mounts.mu.Unlock()
	if len(of) == 0 {
		return nil
	}
	routesMu.Lock()
	all := make([]string, 0, len(routes))
	for p := range routes {
		all = append(all, p)
	}
	routesMu.Unlock()
	sort.Strings(all)
	for _, p := range all {
		mine, mounted := of[p]
		if !mounted {
			continue
		}
		for _, q := range all {
			if q == p {
				continue
			}
			other, otherMounted := of[q]
			if otherMounted && (other.pkg == mine.pkg || q < p) {
				continue
			}
			if !patternsOverlap(p, q) || over[mine.pkg][q] || (otherMounted && over[other.pkg][p]) {
				continue
			}
			whose := "the app's route " + q
			if otherMounted {
				whose = "the route " + q + " of the package " + other.pkg
			}
			return fmt.Errorf("borgo: the route %s of the package %s and %s answer the same requests, and the more specific of the two would win without a word: move the package to another prefix, or change the other route - or, if the app means it, say so where the package is mounted: borgo.Under(%q, borgo.Over(%q)) [BORGO_E9070]", p, mine.pkg, whose, mine.prefix, q)
		}
	}
	return nil
}

// latchedBootCheck is checkPackagesAtBoot on registries that are closed
// first. The check once ran with them open, and they were latched only when
// the mux was built, after the environment had been parsed: a registration
// that landed between the two - a dependency's goroutine watching for
// newServer on the stack - was accepted, mounted and never judged. Closed
// before they are judged, nothing lands after: a registration is either in
// what the check reads or a panic. A check that refuses opens them again,
// for the corrected run; so does releaseBootLatch for a run that stops
// before it mounts, and mountRoutes takes the latch over as its own.
func latchedBootCheck() error {
	routesMu.Lock()
	if !served {
		served, bootLatched = true, true
	}
	routesMu.Unlock()
	// the scheduled jobs have a latch of their own, which a run sets when it
	// starts them: closed here too
	crons.mu.Lock()
	if !crons.serving {
		crons.serving, crons.byBoot = true, true
	}
	crons.mu.Unlock()
	err := checkPackagesAtBoot()
	if err != nil {
		releaseBootLatch()
	}
	return err
}

// releaseBootLatch opens the registries a boot's check closed, unless a run
// has mounted them since
func releaseBootLatch() {
	routesMu.Lock()
	if bootLatched {
		served, bootLatched = false, false
	}
	routesMu.Unlock()
	crons.mu.Lock()
	if crons.byBoot {
		crons.serving, crons.byBoot = false, false
	}
	crons.mu.Unlock()
}

// anotherBorgo is whether a module's path is borgo's at another major: 1.x's,
// which ends in none, or that of a major after this one
func anotherBorgo(module string) bool {
	if module == borgoImport {
		return false
	}
	major, ok := strings.CutPrefix(module, borgoRepo+"/v")
	return module == borgoRepo || ok && major != "" && strings.Trim(major, "0123456789") == ""
}

// buildDeps is the modules the binary was built with. A variable, for the tests.
var buildDeps = func() []*debug.Module {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return nil
	}
	return info.Deps
}

// refuseAnotherBorgo: two majors of a module are two modules to Go, which
// links both without a word. Each has registries of its own, and only this
// one's are served: what a package made for the other registers - routes,
// jobs, a migration - is nowhere, and nothing else would say so
func refuseAnotherBorgo() error {
	for _, dep := range buildDeps() {
		if anotherBorgo(dep.Path) {
			return fmt.Errorf("borgo: this binary holds two borgos, %s %s beside %s: a package of the app is made for the other one, and nothing it registers there is served - its routes, its jobs, its migrations. Install a version of it made for this borgo, or remove it; `go mod why -m %s` names it, and `borgo upgrade --write` moves the app's own files [BORGO_E1007]", dep.Path, dep.Version, borgoImport, dep.Path)
		}
	}
	return nil
}

// checkPackagesAtBoot is every refusal of a boot that is about packages
func checkPackagesAtBoot() error {
	if err := refuseAnotherBorgo(); err != nil {
		return err
	}
	if err := checkRegistrations(appModule()); err != nil {
		return err
	}
	return checkOverlaps()
}
