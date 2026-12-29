package borgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// Packages: Go modules that add to an app. Provisional in 2.0: the names
// below may change in a minor, with a migration note, until they are marked
// stable.
//
// A package exports one function, Mount, and the app's main calls it before
// Serve, with the prefix it gives the package:
//
//	analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db})
//
// Nothing is mounted by importing a package: there is no init() that
// registers, and nothing is loaded at run time. Everything a package adds is
// under names it owns - routes under its prefix, exports, job kinds and
// scheduled jobs under <name>., tables under <name>_, commands under
// `borgo <name>` - and none of it stands in front of a route of the app's.
//
// The package's Mount says its name first:
//
//	//borgo:package analytics
//	func Mount(m *borgo.Mounter, o Options) {
//		m.Package("analytics")
//		m.Handle("POST /collect", collect)
//	}

// Mounter is what a package registers through: the place the app gave it.
type Mounter struct {
	prefix string
	// guarded by mounts.mu
	name       string
	routes     []string
	exports    []string
	jobs       []string
	crons      []string
	commands   map[string]PackageCommandFunc
	middleware []func(http.Handler) http.Handler
	migrations fs.FS
	ready      bool
	// the Go package whose code called Under, and the one that said the
	// name: its import path, as the stack had it
	underBy string
	owner   string
	// the patterns of others the app said this package's routes may share
	// requests with, and whether its readiness check only reports
	over          []string
	readyAdvisory bool
}

// MountOption is something the app says of a package where it mounts it,
// after the prefix: borgo.Under("/api/x", borgo.ReadyAdvisory()).
type MountOption func(*Mounter)

// Over says the app knows that a route of this package and the route of
// another pattern - the app's own, or another package's - answer some of
// the same requests, and takes what the mux does with the two: the more
// specific pattern wins. Without it such a pair stops the boot
// [BORGO_E9070]. The patterns are the other routes', as they were
// registered: "GET /api/{section}/stats".
func Over(patterns ...string) MountOption {
	return func(m *Mounter) { m.over = append(m.over, patterns...) }
}

// ReadyAdvisory makes the package's readiness check one that reports and
// does not decide: while it fails /readyz names the package under
// "advisory", the log and the metric say so, and the answer stays 200 - a
// package cannot take the app out of rotation.
func ReadyAdvisory() MountOption {
	return func(m *Mounter) { m.readyAdvisory = true }
}

// PackageCommandFunc is a command of a package: `borgo <package> <command>`
// runs it in the app's own binary. What it returns is the exit code.
type PackageCommandFunc func(ctx context.Context, args []string, out io.Writer) int

// MountedPackage is what one package added, as its Mount registered it.
type MountedPackage struct {
	Name   string
	Prefix string
	// the import path of the Go package that said the name
	Import string
	// the full patterns: "POST /api/analytics/collect"
	Routes []string
	// "<name>.<Export>", "<name>.<kind>", "<name>.<job>"
	Exports []string
	Jobs    []string
	Crons   []string
	// as written after `borgo <name>`
	Commands   []string
	Middleware bool
	Migrations bool
	Ready      bool
	// migrate.Digest of the files the build read as the package's
	// migrations: written by borgogen, and held at Serve to the digest of
	// the fs.FS the package handed to m.Migrations
	MigrationsHash string
}

var mounts struct {
	mu   sync.Mutex
	list []*Mounter
	// the package of a mounted route, by full pattern: read by register,
	// which holds routesMu, to name the owner of a pattern taken twice - a
	// lock of its own, taken under no other
	ownerMu sync.Mutex
	owner   map[string]string
}

var (
	mountPrefixRe = regexp.MustCompile(`^/api(/[A-Za-z0-9][A-Za-z0-9._~-]*)+$`)
	packageNameRe = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	packageWordRe = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	// plain segments, {wildcards} and {$}: a package's pattern is written
	// into generated files and onto terminals
	mountPatternRe = regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/|(?:/(?:[A-Za-z0-9._~-]+|\{[A-Za-z_][A-Za-z0-9_]*(?:\.\.\.)?\}|\{\$\}))+/?)$`)
)

// Under is the place an app gives a package: a path under /api, which is
// what the front hands to Go. The package's routes are that path and what is
// below it, and nothing else.
//
// It panics on a prefix that is not a plain path under /api - no trailing
// slash, no {wildcard} - and on one that is, holds or is inside the prefix of
// another package: two packages never answer for one address.
func Under(prefix string, options ...MountOption) *Mounter {
	if !mountPrefixRe.MatchString(prefix) || strings.Contains(prefix, "/../") || strings.HasSuffix(prefix, "/..") {
		panic(fmt.Sprintf(`borgo.Under: %q is not a place for a package: write a plain path under /api with no trailing slash and no {wildcard}, borgo.Under("/api/analytics") [BORGO_E9040]`, prefix))
	}
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	refuseLate("borgo.Under(" + prefix + ")")
	for _, other := range mounts.list {
		if other.prefix == prefix || strings.HasPrefix(prefix, other.prefix+"/") || strings.HasPrefix(other.prefix, prefix+"/") {
			panic(fmt.Sprintf("borgo.Under: %s is, holds or is inside %s, the prefix of %s: give each package a prefix of its own [BORGO_E9041]", prefix, other.prefix, other.said()))
		}
	}
	m := &Mounter{prefix: prefix}
	m.underBy, _ = callerOwner()
	for _, option := range options {
		if option != nil {
			option(m)
		}
	}
	mounts.list = append(mounts.list, m)
	return m
}

// refuseLate panics once Serve has latched the registry
func refuseLate(what string) {
	routesMu.Lock()
	late := served
	routesMu.Unlock()
	if late {
		panic(what + ": called after borgo.Serve: what a package adds is mounted when serving starts - call its Mount in main, before Serve [BORGO_E9045]")
	}
}

func (m *Mounter) said() string {
	if m.name == "" {
		return "a package that has not said its name"
	}
	return "the package " + m.name
}

// Package says whose this place is: the package's name, lower case letters,
// digits and -, the same its packages.ts record carries. Called once, first,
// by the package's Mount. It returns m.
func (m *Mounter) Package(name string) *Mounter {
	if !packageNameRe.MatchString(name) {
		panic(fmt.Sprintf("borgo.Mounter.Package: %q is not the name of a package: lower case letters, digits and -, a letter first [BORGO_E9042]", name))
	}
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	refuseLate("borgo.Mounter.Package(" + name + ")")
	if m.name != "" {
		panic(fmt.Sprintf("borgo.Mounter.Package: the place %s is already the package %s's: a Mount names its package once [BORGO_E9042]", m.prefix, m.name))
	}
	if why := migrate.ReservedName(name); why != "" {
		panic(fmt.Sprintf("borgo.Mounter.Package: %q cannot be the name of a package: %s [BORGO_E9071]", name, why))
	}
	for _, other := range mounts.list {
		if other.name == name {
			panic(fmt.Sprintf("borgo.Mounter.Package: the package %s is mounted twice, under %s and under %s: its tables, jobs and commands have one owner - call its Mount once [BORGO_E9043]", name, other.prefix, m.prefix))
		}
		if a, b := migrate.TablePrefix(name), migrate.TablePrefix(other.name); other.name != "" && (strings.HasPrefix(a, b) || strings.HasPrefix(b, a)) {
			panic(fmt.Sprintf("borgo.Mounter.Package: the tables of the package %s begin with %s and those of the package %s with %s: one could write the other's - one of the two takes another name [BORGO_E9072]", name, a, other.name, b))
		}
	}
	m.name = name
	m.owner, _ = callerOwner()
	return m
}

// named is the package's name, for a method that needs it, and the refusal
// of a call that comes after Serve. The caller holds mounts.mu, and keeps it
// until what the method adds is written: the boot closes the registries and
// then reads, under mounts.mu, what every package added, so a call is either
// in what it reads or a panic here. Asked in one hold and written in another,
// a call could pass just before the latch and write just after the reading -
// a command, a route in no list the boot compared with the build's. Every
// other lock a method needs is taken under this one, never the other way
func (m *Mounter) named(method string) string {
	if m.name == "" {
		panic(fmt.Sprintf(`borgo.Mounter.%s: the package under %s has not said its name: call m.Package("name") first in its Mount [BORGO_E9042]`, method, m.prefix))
	}
	refuseLate("borgo.Mounter." + method + " of the package " + m.name)
	return m.name
}

// word refuses a name a package gives one of its own things
func (m *Mounter) word(method, what, pkg, name string) {
	if !packageWordRe.MatchString(name) {
		panic(fmt.Sprintf("borgo.Mounter.%s: %q is not a name for %s of the package %s: lower case letters, digits and -, a letter first - the package's name is put before it [BORGO_E9046]", method, name, what, pkg))
	}
}

// Handle registers a handler under the package's prefix: the pattern is
// borgo.Handle's with a path that starts at the prefix, so "POST /collect"
// under /api/analytics answers POST /api/analytics/collect, and "GET /" the
// prefix itself. A pattern the app or another package already has panics, as
// it does between two routes of the app.
func (m *Mounter) Handle(pattern string, h http.HandlerFunc) {
	_, file, line, _ := runtime.Caller(1)
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	name := m.named("Handle")
	match := mountPatternRe.FindStringSubmatch(pattern)
	if match == nil {
		panic(fmt.Sprintf(`borgo.Mounter.Handle: the pattern of the package %s must be "METHOD /path", the path starting at its prefix: "GET /" or "POST /collect"; got %q [BORGO_E9044]`, name, pattern))
	}
	// under the prefix as an address, not only as text: "/../session" would
	// be written into the lists as a route of the package's and name another's
	for _, segment := range strings.Split(match[2], "/") {
		if segment == "." || segment == ".." {
			panic(fmt.Sprintf("borgo.Mounter.Handle: the pattern %q of the package %s has the segment %q: a package's routes are below its prefix, and no segment of one is . or .. [BORGO_E9044]", pattern, name, segment))
		}
	}
	if h == nil {
		panic(fmt.Sprintf("borgo.Mounter.Handle: nil handler for %q of the package %s [BORGO_E9044]", pattern, name))
	}
	full := match[1] + " " + m.prefix
	if match[2] != "/" {
		full += match[2]
	}
	// the middleware around the route is put on at its first request: by
	// then the registry is latched, and a Middleware called after this
	// Handle is in front of it like one called before
	var once sync.Once
	var wrapped http.Handler = h
	register("borgo.Mounter.Handle (package "+name+")", full, func(w http.ResponseWriter, r *http.Request) {
		once.Do(func() { wrapped = m.around(h) })
		wrapped.ServeHTTP(w, r)
	}, false, file, line, m.prefix)
	m.routes = append(m.routes, full)
	mounts.ownerMu.Lock()
	if mounts.owner == nil {
		mounts.owner = map[string]string{}
	}
	mounts.owner[full] = name
	mounts.ownerMu.Unlock()
}

// around is h inside the package's middleware, the first registered outermost
func (m *Mounter) around(h http.Handler) http.Handler {
	mounts.mu.Lock()
	list := append([]func(http.Handler) http.Handler(nil), m.middleware...)
	mounts.mu.Unlock()
	for i := len(list) - 1; i >= 0; i-- {
		h = list[i](h)
	}
	return h
}

// routeOwner is " (a route of the package x)" for a pattern a package
// mounted, for the refusal of a pattern registered twice
func routeOwner(pattern string) string {
	mounts.ownerMu.Lock()
	defer mounts.ownerMu.Unlock()
	if name, ok := mounts.owner[pattern]; ok {
		return " - the package " + name + " mounted it first"
	}
	return ""
}

// Middleware puts mw in front of the routes of this package, and of nothing
// else: not a route of the app, not another package's. It runs inside the
// app's own middleware, which still sees every request first and decides.
// The first registered is the outermost.
func (m *Mounter) Middleware(mw func(http.Handler) http.Handler) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	name := m.named("Middleware")
	if mw == nil {
		panic("borgo.Mounter.Middleware: nil middleware of the package " + name + " [BORGO_E9046]")
	}
	m.middleware = append(m.middleware, mw)
	n := len(m.middleware)
	recordOwner("middleware of a package", fmt.Sprintf("%s #%d", name, n), m.prefix)
}

// HandleExport registers a Go function the package's own pages call, under
// <package>.<name>: the adapter borgogen generates for the package. An
// export of the app has no dot in its name, so a package never takes one's
// place. Like every export it answers the render service only.
func (m *Mounter) HandleExport(name string, h ExportHandler) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	pkg := m.named("HandleExport")
	if !exportNameRe.MatchString(name) {
		panic(fmt.Sprintf("borgo.Mounter.HandleExport: %q is not the name of an exported Go function (package %s) [BORGO_E9046]", name, pkg))
	}
	if h == nil {
		panic("borgo.Mounter.HandleExport: nil handler for " + name + " of the package " + pkg + " [BORGO_E9046]")
	}
	full := pkg + "." + name
	routesMu.Lock()
	if served {
		routesMu.Unlock()
		panic("borgo.Mounter.HandleExport: " + full + " registered after borgo.Serve: what a package adds is mounted when serving starts - call its Mount in main, before Serve [BORGO_E9045]")
	}
	if _, dup := exports[full]; dup {
		routesMu.Unlock()
		panic("borgo.Mounter.HandleExport: " + full + " registered twice [BORGO_E9046]")
	}
	exports[full] = h
	// with the export, in one hold: see register
	recordOwner("export", full, m.prefix)
	routesMu.Unlock()
	m.exports = append(m.exports, full)
}

// Migrations hands over the package's migrations, the .sql files at the root
// of fsys. They run when the app's migrator is given them -
//
//	migrations.Sources = borgo.PackageMigrations()
//
// - recorded under the package's name, and may touch only tables and indexes
// named <name>_.
func (m *Mounter) Migrations(fsys fs.FS) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	name := m.named("Migrations")
	if fsys == nil {
		panic("borgo.Mounter.Migrations: nil fs.FS of the package " + name + " [BORGO_E9046]")
	}
	if m.migrations != nil {
		panic("borgo.Mounter.Migrations: the package " + name + " handed its migrations over twice [BORGO_E9046]")
	}
	m.migrations = fsys
}

// Kind is the name a job kind of this package is registered under, and
// enqueued by: m.Kind("rollup") is "analytics.rollup".
func (m *Mounter) Kind(kind string) string {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	if m.name == "" {
		panic(fmt.Sprintf(`borgo.Mounter.Kind: the package under %s has not said its name: call m.Package("name") first in its Mount [BORGO_E9042]`, m.prefix))
	}
	return m.name + "." + kind
}

// Jobs registers the package's kinds on the queue the app gave it, each
// under <package>.<Name>: a kind named "rollup" is enqueued as m.Kind("rollup").
func (m *Mounter) Jobs(q *jobs.Queue, kinds ...jobs.Kind) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	name := m.named("Jobs")
	if q == nil {
		panic("borgo.Mounter.Jobs: the package " + name + " was given no queue: pass the app's *jobs.Queue in its options [BORGO_E9046]")
	}
	for _, k := range kinds {
		m.word("Jobs", "a job kind", name, k.Name)
	}
	for _, k := range kinds {
		k.Name = name + "." + k.Name
		q.Register(k)
		m.jobs = append(m.jobs, k.Name)
		recordOwner("job kind", k.Name, m.prefix)
	}
}

// Cron is borgo.Cron for a package: the job is named <package>.<name>.
func (m *Mounter) Cron(spec, name string, run func(ctx context.Context) error) *cron.Job {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	pkg := m.named("Cron")
	m.word("Cron", "a scheduled job", pkg, name)
	job := Cron(spec, pkg+"."+name, run)
	m.crons = append(m.crons, pkg+"."+name)
	recordOwner("scheduled job", pkg+"."+name, m.prefix)
	return job
}

// Command registers a command of the package: `borgo <package> <name>` runs
// it in the app's binary, through PackageCommand.
func (m *Mounter) Command(name string, run PackageCommandFunc) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	pkg := m.named("Command")
	m.word("Command", "a command", pkg, name)
	if run == nil {
		panic("borgo.Mounter.Command: nil function for " + name + " of the package " + pkg + " [BORGO_E9046]")
	}
	if _, dup := m.commands[name]; dup {
		panic("borgo.Mounter.Command: the command " + name + " of the package " + pkg + " is registered twice [BORGO_E9046]")
	}
	if m.commands == nil {
		m.commands = map[string]PackageCommandFunc{}
	}
	m.commands[name] = run
	recordOwner("command", pkg+" "+name, m.prefix)
}

// Ready is borgo.Ready for a package, under the package's name: /readyz
// answers 503 while check fails, and says it is the package's - in its
// answer, under "packages", in the log and in borgo_package_ready of
// /metrics. An app that will not be taken out of rotation by a package
// mounts it with ReadyAdvisory. One per package.
func (m *Mounter) Ready(check func(ctx context.Context) error) {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	name := m.named("Ready")
	if check == nil {
		panic("borgo.Mounter.Ready: nil check of the package " + name + " [BORGO_E9046]")
	}
	if m.ready {
		panic("borgo.Mounter.Ready: the package " + name + " has a readiness check already: one per package [BORGO_E9046]")
	}
	addReady(readyCheck{name: name, check: check, pkg: true, advisory: m.readyAdvisory, mount: m.prefix})
	m.ready = true
}

// mountedDigest is migrate.Digest of the files the package name handed to
// its Mounter
func mountedDigest(name string) (string, error) {
	mounts.mu.Lock()
	var fsys fs.FS
	for _, m := range mounts.list {
		if m.name == name {
			fsys = m.migrations
		}
	}
	mounts.mu.Unlock()
	if fsys == nil {
		return "", errors.New("none were handed over")
	}
	return migrate.Digest(fsys)
}

// MountedPackages is every package the app mounted and what each added, in
// the order of their names.
func MountedPackages() []MountedPackage {
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	var out []MountedPackage
	for _, m := range mounts.list {
		if m.name == "" {
			continue
		}
		p := MountedPackage{
			Name: m.name, Prefix: m.prefix, Import: m.owner,
			Routes:     append([]string(nil), m.routes...),
			Exports:    append([]string(nil), m.exports...),
			Jobs:       append([]string(nil), m.jobs...),
			Crons:      append([]string(nil), m.crons...),
			Middleware: len(m.middleware) > 0, Migrations: m.migrations != nil, Ready: m.ready,
		}
		for name := range m.commands {
			p.Commands = append(p.Commands, name)
		}
		sort.Strings(p.Routes)
		sort.Strings(p.Exports)
		sort.Strings(p.Commands)
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// PackageMigrations is the migrations the mounted packages handed over, for
// the app's migrator, in the order of the packages' names:
//
//	migrations := migrate.New(db, files, migrate.Postgres)
//	migrations.Sources = borgo.PackageMigrations()
//
// Called after the packages' Mounts. Nothing runs them but the app.
//
// Each source carries the digest of the files the build read as that
// package's migrations (MountedPackage.MigrationsHash, from the generated
// list of what the app mounts), and the migrator refuses, before anything
// runs, files that are not those [BORGO_E9077]: an app migrates before it
// serves, and `migrate up` never serves, so the comparison Serve makes comes
// after the fact or not at all. With a generated list that does not name
// the package, or names it with no digest, nothing of the package runs. A
// binary with no generated list - a test's - is not held.
//
// The list is the app's to write, and who wrote it is asked here as it is at
// Serve, for the same reason: this is as far as `migrate up` gets. One call
// of ExpectMounted from outside the app's module - a package vouching for
// files of its own - or for another module than the binary's, and no
// package's migrations run [BORGO_E9077]. In a binary that carries no build
// information the module is the lists' own word, and one list that names
// none stops them the same way.
func PackageMigrations() []migrate.Source {
	app := appModule()
	built, test := buildMain()
	owners.mu.Lock()
	listed := owners.expected != nil
	read := map[string]string{}
	stranger := ""
	if listed {
		lists := append([]expectedMounts{{app: owners.expected.app, packages: owners.expected.packages, by: owners.expectedBy}}, owners.alsoExpected...)
		for _, list := range lists {
			// a binary that does not say which module it was built from - one
			// built outside module mode - has only the lists' word for who
			// the app is, and a list that names no module is nobody's: a
			// package's init runs before the app's generated one. Closed,
			// then; what borgogen writes names the module in every app, and
			// a test's binary is not held
			if built == "" && !test && list.app == "" && stranger == "" {
				stranger = "none: this binary does not say which module it was built from, and borgo.ExpectMounted was called by " + list.by + " with no module named - nobody's word says which files the build read, and no package's migrations run: build the app with go build in its module, after borgo build has written api/borgo.gen.go"
			}
			if app != "" && stranger == "" {
				switch {
				case !ofApp(list.by, app):
					stranger = "none: borgo.ExpectMounted was called by the package " + list.by + ", which is not of the app's module " + app + " - the list of what the app mounts, and of the migrations the build read, is the generated file's to say, and no package's migrations run while somebody else says it"
				case list.app != "" && list.app != app:
					stranger = "none: borgo.ExpectMounted names " + list.app + " as the app's module, and this binary was built from " + app + " - build again"
				}
			}
			for _, p := range list.packages {
				if read[p.Name] == "" {
					read[p.Name] = p.MigrationsHash
				}
			}
		}
	}
	owners.mu.Unlock()
	mounts.mu.Lock()
	defer mounts.mu.Unlock()
	var out []migrate.Source
	for _, m := range mounts.list {
		if m.name != "" && m.migrations != nil {
			s := migrate.Source{Name: m.name, FS: m.migrations}
			if listed {
				// no digest of any files is this text: files the build did
				// not read are refused, whatever they are
				if s.Digest = read[m.name]; s.Digest == "" {
					s.Digest = "none: the generated list of what the app mounts names no migrations of this package - build again"
				}
				if stranger != "" {
					s.Digest = stranger
				}
			}
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// PackageCommand runs a command of a mounted package when args ask for one:
// `package <name> <command> [arguments]`, which is what `borgo <name>
// <command>` starts the app's binary with. ran is false for any other args,
// and the app goes on to serve. Called from main after the packages' Mounts:
//
//	if code, ran := borgo.PackageCommand(ctx, os.Args[1:], os.Stdout); ran {
//		os.Exit(code)
//	}
//
// A package or a command nobody registered is answered 2, with the ones
// there are.
func PackageCommand(ctx context.Context, args []string, out io.Writer) (code int, ran bool) {
	if len(args) == 0 || args[0] != "package" {
		return 0, false
	}
	mounts.mu.Lock()
	known := map[string]map[string]PackageCommandFunc{}
	var lines []string
	for _, m := range mounts.list {
		if m.name == "" {
			continue
		}
		known[m.name] = m.commands
		for name := range m.commands {
			lines = append(lines, "  "+m.name+" "+name)
		}
	}
	mounts.mu.Unlock()
	sort.Strings(lines)
	list := func() {
		if len(lines) == 0 {
			fmt.Fprintln(out, "no package of this app has a command in Go")
			return
		}
		fmt.Fprintln(out, "the commands the packages of this app have in Go:")
		for _, l := range lines {
			fmt.Fprintln(out, l)
		}
	}
	if len(args) < 3 {
		fmt.Fprintln(out, "usage: package <name> <command> [arguments]")
		list()
		return 2, true
	}
	commands, mounted := known[args[1]]
	if !mounted {
		fmt.Fprintf(out, "no package named %s is mounted in this app's main.go [BORGO_E9047]\n", args[1])
		list()
		return 2, true
	}
	run, ok := commands[args[2]]
	if !ok {
		fmt.Fprintf(out, "the package %s has no command named %s [BORGO_E9047]\n", args[1], args[2])
		list()
		return 2, true
	}
	return run(ctx, args[3:], out), true
}

// Export0 to Export3 make the adapter HandleExport takes out of a function
// of the package, with no generated code in the package: the arguments are
// decoded into the function's own parameter types, in their order.
//
//	m.HandleExport("Total", borgo.Export1(s.total)) // func(ctx, since string) (int64, error)
//
// The app's borgogen reads the function's signature through the call and
// types `go.<package>.<name>` for the package's pages; a handler written any
// other way is mounted and stays untyped.
func Export0[R any](fn func(ctx context.Context) (R, error)) ExportHandler {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		if err := exportArgs(args); err != nil {
			return nil, err
		}
		return fn(ctx)
	}
}

// Export1 is Export0 for a function of one argument.
func Export1[A, R any](fn func(ctx context.Context, a A) (R, error)) ExportHandler {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		var a A
		if err := exportArgs(args, &a); err != nil {
			return nil, err
		}
		return fn(ctx, a)
	}
}

// Export2 is Export0 for a function of two arguments.
func Export2[A, B, R any](fn func(ctx context.Context, a A, b B) (R, error)) ExportHandler {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		var a A
		var b B
		if err := exportArgs(args, &a, &b); err != nil {
			return nil, err
		}
		return fn(ctx, a, b)
	}
}

// Export3 is Export0 for a function of three arguments.
func Export3[A, B, C, R any](fn func(ctx context.Context, a A, b B, c C) (R, error)) ExportHandler {
	return func(ctx context.Context, args []json.RawMessage) (any, error) {
		var a A
		var b B
		var c C
		if err := exportArgs(args, &a, &b, &c); err != nil {
			return nil, err
		}
		return fn(ctx, a, b, c)
	}
}

// exportArgs decodes the positional arguments of a call into into, refusing
// a call of another arity as a generated adapter does
func exportArgs(args []json.RawMessage, into ...any) error {
	if len(args) != len(into) {
		return ExportArity("the export", len(into), len(args))
	}
	for i, target := range into {
		if err := json.Unmarshal(args[i], target); err != nil {
			return ExportArgument("the export", i, err)
		}
	}
	return nil
}
