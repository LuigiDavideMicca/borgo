package borgo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// One permission check for every door. The app writes one function that
// decides - who, an action, and what it is done to - and a route, a page's
// guard, a loader, a form action and a server component all ask that
// function. It is handed no request, so its answer cannot depend on which of
// them asked. The design is docs/design/permissions.md, the guide
// docs/permissions.md.

// Action is something the app decides about: "tasks.delete". It is made once,
// as a package-level variable of api/, with NewAction or NewActionOn, and
// named by that variable: a misspelt one does not compile. Two are equal when
// they are the same action, so a decision switches on it.
type Action struct {
	name string
	// asked about one thing, whose id comes with the question
	on bool
}

// Name is the action's name, as it was declared.
func (a Action) Name() string { return a.name }

func (a Action) String() string { return a.name }

// NewAction declares an action that is about nothing in particular: listing,
// creating, opening the admin pages.
//
//	var ListTasks = borgo.NewAction("tasks.list")
//
// The name is lower case letters, digits, "-" and "_", in parts joined by
// ".". It is what TypeScript calls the action.
func NewAction(name string) Action { return newAction("NewAction", name, false) }

// NewActionOn declares an action done to one thing, whose id every question
// about it must bring: a question without one is denied.
//
//	var DeleteTask = borgo.NewActionOn("tasks.delete")
func NewActionOn(name string) Action { return newAction("NewActionOn", name, true) }

func newAction(by, name string, on bool) Action {
	if !actionName(name) {
		panic(fmt.Sprintf("borgo.%s: %q is not an action's name: lower case letters, digits, - and _, in parts joined by a dot, as in tasks.delete", by, name))
	}
	return Action{name: name, on: on}
}

func actionName(name string) bool {
	if name == "" || len(name) > 100 {
		return false
	}
	for _, part := range strings.Split(name, ".") {
		if part == "" || strings.Trim(part, "abcdefghijklmnopqrstuvwxyz0123456789-_") != "" {
			return false
		}
	}
	return true
}

// Subject is who asks: the session of the request, or nobody - and which of
// the app's sites they ask on.
type Subject struct {
	data json.RawMessage
	ok   bool
	site string
	host string
}

// SignedIn is whether there is a session.
func (s Subject) SignedIn() bool { return s.ok }

// Site is the id of the site of sites.ts the request is for, as borgo.Site
// has it: decided by the front, the same at every door. "" in an app without
// sites.ts.
func (s Subject) Site() string { return s.site }

// Host is the name of that site the request came in under, one of the hosts
// sites.ts lists - its origin's for a loopback name and under BORGO_SITE.
// Never a name only the client wrote: "" in an app without sites.ts, where
// nothing says which names are the app's.
func (s Subject) Host() string { return s.host }

// SubjectAs is the session as the type the app stores, as GetSession reads
// it. False when nobody is signed in, and when the session is not a T.
func SubjectAs[T any](who Subject) (T, bool) {
	var v T
	if !who.ok || json.Unmarshal(who.data, &v) != nil {
		var none T
		return none, false
	}
	return v, true
}

// Permission is the app's decision: whether who may do action, to resource
// when the action is on one ("" otherwise). An error is a denial, logged.
//
// ctx ends when the visitor leaves, and after BORGO_PERMISSION_TIMEOUT. It
// holds none of the values the app's middleware put on the request: a page's
// question has been through other code than an api route's, and a decision
// that read one would answer the two differently. What it needs is in the
// session, or it loads it.
type Permission func(ctx context.Context, who Subject, action Action, resource string) (bool, error)

// PermissionEach is the same decision for many resources at once: an answer
// for each, in their order. An app writes one when a list is worth one query.
type PermissionEach func(ctx context.Context, who Subject, action Action, resources []string) ([]bool, error)

type permissionTable struct {
	decide Permission
	// nil in an app that decides one at a time
	each    PermissionEach
	actions map[Action]bool
	// by the name TypeScript uses
	byName map[string]Action
}

// permissions is read at every question, so it is lock-free; it is written
// only under routesMu, before Serve latches the registry
var permissions atomic.Pointer[permissionTable]

// HandlePermissions registers the app's decision and the actions it decides
// about. borgogen calls it in the generated mounting, for the function that
// carries //borgo:permit and the actions the api package declares: an app
// writes the directive, not this call.
func HandlePermissions(decide Permission, actions ...Action) {
	if decide == nil {
		panic("borgo.HandlePermissions: nil function")
	}
	table := &permissionTable{decide: decide, actions: map[Action]bool{}, byName: map[string]Action{}}
	for _, a := range actions {
		if a.name == "" {
			panic("borgo.HandlePermissions: an action that was not made with borgo.NewAction or borgo.NewActionOn")
		}
		if _, twice := table.byName[a.name]; twice {
			panic(fmt.Sprintf("borgo.HandlePermissions: two actions are named %q", a.name))
		}
		table.actions[a], table.byName[a.name] = true, a
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.HandlePermissions: registered after borgo.Serve: the server is already mounted; register it in init() or before calling Serve")
	}
	if !permissions.CompareAndSwap(nil, table) {
		panic("borgo.HandlePermissions: a decision is already registered: an app has one")
	}
	// whoever registers it decides for the whole app: held to the rule of
	// routes at Serve (owners.go)
	recordOwner("permission decision", "HandlePermissions", "")
}

// HandlePermissionsEach registers the form of the decision that takes many
// resources, beside HandlePermissions. borgogen calls it for the function that
// carries //borgo:permit-each.
func HandlePermissionsEach(decide PermissionEach) {
	if decide == nil {
		panic("borgo.HandlePermissionsEach: nil function")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.HandlePermissionsEach: registered after borgo.Serve: the server is already mounted; register it in init() or before calling Serve")
	}
	table := permissions.Load()
	if table == nil {
		panic("borgo.HandlePermissionsEach: there is no decision it is a form of: call HandlePermissions first")
	}
	if table.each != nil {
		panic("borgo.HandlePermissionsEach: one is already registered: an app has one")
	}
	with := *table
	with.each = decide
	permissions.Store(&with)
	recordOwner("permission decision for many", "HandlePermissionsEach", "")
}

var (
	errNoDecision    = errors.New("no decision is registered: write a function with //borgo:permit in api/ and run borgogen")
	errUnknownAction = errors.New("the app declares no such action")
	errNoResource    = errors.New("the action is on one thing, and the question names none")
	errResource      = errors.New("the action is on nothing in particular, and the question names a resource")
)

// asked is what one question came to: an answer for each resource, and who it
// was about. An error comes with every answer false.
type askedAbout struct {
	allowed []bool
	who     Subject
	// what single resources were denied for, undecided, when the others were
	// answered
	failed error
}

// ask is the one place a decision is made. What could not be decided is
// denied: whatever comes with an error is false. who is resolved inside the
// deadline, since a session that changed is asked of the app's middleware.
func (t *permissionTable) ask(ctx context.Context, m *permissionMark, who func(context.Context) (Subject, error), action Action, resources []string) askedAbout {
	no := askedAbout{allowed: make([]bool, len(resources))}
	refuse := func(err error) askedAbout {
		no.failed = err
		return no
	}
	// before anything that can fail: an answer is private for having asked,
	// whatever it was told
	limit := 0
	if t != nil {
		limit = permissionMax()
	}
	questions := len(resources)
	if t != nil && t.each != nil && questions > 1 {
		questions = 1
	}
	marked := m.ask(questions, limit)
	if t == nil {
		return refuse(errNoDecision)
	}
	if marked != nil {
		return refuse(marked)
	}
	if !t.actions[action] {
		return refuse(errUnknownAction)
	}
	if limit > 0 && len(resources) > limit {
		return refuse(fmt.Errorf("%d resources in one question, over the %d of %s", len(resources), limit, permissionMaxEnv))
	}
	for _, resource := range resources {
		if action.on && resource == "" {
			return refuse(errNoResource)
		}
		if !action.on && resource != "" {
			return refuse(errResource)
		}
	}
	said, err := withinDeadline(ctx, permissionTimeout(), func(ctx context.Context) (askedAbout, error) {
		subject, err := who(ctx)
		if err != nil {
			return askedAbout{who: subject}, err
		}
		out := askedAbout{allowed: make([]bool, len(resources)), who: subject}
		if t.each != nil && len(resources) > 1 {
			allowed, err := t.each(ctx, subject, action, append([]string(nil), resources...))
			if err != nil {
				return askedAbout{who: subject}, err
			}
			if len(allowed) != len(resources) {
				return askedAbout{who: subject}, fmt.Errorf("the decision answered %d of %d resources", len(allowed), len(resources))
			}
			copy(out.allowed, allowed)
			return out, nil
		}
		for i, resource := range resources {
			if ctx.Err() != nil {
				return askedAbout{who: subject}, ctx.Err()
			}
			allowed, err := t.one(ctx, subject, action, resource)
			if err != nil {
				out.failed = err
				continue
			}
			out.allowed[i] = allowed
		}
		return out, nil
	})
	if err != nil {
		no.who = said.who
		return refuse(err)
	}
	return said
}

// one is the app's function, whose panic is a no about this resource
func (t *permissionTable) one(ctx context.Context, who Subject, action Action, resource string) (allowed bool, err error) {
	defer func() {
		if p := recover(); p != nil {
			allowed, err = false, decisionPanicked(p)
		}
	}()
	allowed, err = t.decide(ctx, who, action, resource)
	return allowed && err == nil, err
}

func decisionPanicked(p any) error {
	log.Printf("borgo: the permission decision panicked: %s\n%s", logText(fmt.Sprint(p), 300), debug.Stack())
	return fmt.Errorf("the decision panicked: %v", p)
}

// withinDeadline runs f with a context that ends with the visitor and after
// the deadline, and does not wait longer for one that does not listen to it.
func withinDeadline(parent context.Context, limit time.Duration, f func(context.Context) (askedAbout, error)) (askedAbout, error) {
	var ctx context.Context = &decisionContext{parent}
	stop := context.CancelFunc(func() {})
	if limit > 0 {
		ctx, stop = context.WithTimeout(ctx, limit)
	}
	defer stop()
	type outcome struct {
		said askedAbout
		err  error
	}
	done := make(chan outcome, 1)
	go func() {
		out := outcome{err: errors.New("the decision ended its goroutine")}
		defer func() {
			if p := recover(); p != nil {
				out = outcome{err: decisionPanicked(p)}
			}
			done <- out
		}()
		out.said, out.err = f(ctx)
	}()
	select {
	case out := <-done:
		return out.said, out.err
	case <-ctx.Done():
		if err := parent.Err(); err != nil {
			return askedAbout{}, errVisitorLeft
		}
		return askedAbout{}, fmt.Errorf("no decision within %s (%s)", limit, permissionTimeoutEnv)
	}
}

const (
	permissionTimeoutEnv     = "BORGO_PERMISSION_TIMEOUT"
	permissionMaxEnv         = "BORGO_PERMISSION_MAX"
	defaultPermissionTimeout = 5 * time.Second
	// decisions in one request, a page's and its api calls' together
	defaultPermissionMax = 1000
)

var (
	errVisitorLeft = errors.New("the visitor left before the decision")
	errLeftPublic  = errors.New("the answer had already left with headers that let a cache keep it for everybody: ask before the first byte is written, or say Cache-Control: private")
)

// permissionEnv is read at boot, where a value that is none is refused
func permissionEnv() (time.Duration, int, error) {
	limit, err := envDuration(permissionTimeoutEnv, defaultPermissionTimeout)
	if err != nil {
		return limit, defaultPermissionMax, err
	}
	max := defaultPermissionMax
	if v := os.Getenv(permissionMaxEnv); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || strings.Trim(v, "0123456789") != "" {
			return limit, max, fmt.Errorf("borgo: %s: invalid value %q (want how many decisions one request may ask for; 0 is no ceiling, unset is %d)", permissionMaxEnv, v, defaultPermissionMax)
		}
		max = n
	}
	return limit, max, nil
}

var readPermissionEnv = sync.OnceValues(func() (time.Duration, int) {
	limit, max, _ := permissionEnv()
	return limit, max
})

func permissionTimeout() time.Duration { limit, _ := readPermissionEnv(); return limit }
func permissionMax() int               { _, max := readPermissionEnv(); return max }

// decisionContext is the request's, without its values: only its end and its
// deadline, and borgo's own trace.
type decisionContext struct{ parent context.Context }

func (c *decisionContext) Deadline() (time.Time, bool) { return c.parent.Deadline() }
func (c *decisionContext) Done() <-chan struct{}       { return c.parent.Done() }
func (c *decisionContext) Err() error                  { return c.parent.Err() }

func (c *decisionContext) Value(key any) any {
	if _, trace := key.(traceKey); trace {
		return c.parent.Value(key)
	}
	// package context asks for its own, by the address of an int
	if _, own := key.(*int); !own && permissionDev() && c.parent.Value(key) != nil {
		kind := fmt.Sprintf("%T", key)
		if _, said := hiddenValues.LoadOrStore(kind, true); !said {
			log.Printf("borgo: the permission decision read the value of %s from its context, which the request has and a decision is not given: it would be there at some doors and not at others. Put it in the session, or load it in the decision", logText(kind, 100))
		}
	}
	return nil
}

var (
	hiddenValues  sync.Map
	permissionDev = sync.OnceValue(func() bool { dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); return dev })
)

// noteDenied logs a denial that was no decision. What the app and the client
// wrote is quoted: neither writes a line of its own.
func noteDenied(m *permissionMark, action string, resources []string, err error) {
	// nobody is there to be told no
	if errors.Is(err, errVisitorLeft) {
		return
	}
	about := ""
	switch {
	case len(resources) == 1 && resources[0] != "":
		about = " on " + strconv.Quote(logText(resources[0], 100))
	case len(resources) > 1:
		about = fmt.Sprintf(" on %d things", len(resources))
	}
	where := ""
	if at := m.where(); at != "" {
		where = " (" + at + ")"
	}
	log.Printf("borgo: permission %s%s%s was denied, not decided: %s", logText(action, 100), about, where, logText(err.Error(), 500))
}

func subjectOf(r *http.Request) Subject {
	data, ok := sessionData(r)
	return Subject{data: data, ok: ok, site: Site(r), host: siteHost(r)}
}

// siteHost is Subject.Host: a name of the site's own table, or its origin's
func siteHost(r *http.Request) string {
	id, t := Site(r), processSites.Load()
	if id == "" || t == nil {
		return ""
	}
	// an api call of a page: the host is the page's, the call's is loopback
	if m := markOf(r.Context()); m != nil && m.page != nil {
		r = m.page.current
	}
	if host := requestHost(r.Host); t.byHost[host] == id {
		return host
	}
	if u, err := url.Parse(t.origins[id]); err == nil {
		return u.Hostname()
	}
	return ""
}

func oneResource(resource []string) (string, error) {
	switch len(resource) {
	case 0:
		return "", nil
	case 1:
		return resource[0], nil
	}
	return "", errors.New("more than one resource was named")
}

// Can asks the app's decision whether whoever made this request may do
// action - to the resource of that id, for an action made with NewActionOn.
//
//	if !borgo.Can(r, EditProject, task.ProjectID) {
//		borgo.Error(w, http.StatusForbidden, "forbidden")
//		return
//	}
//
// It is false whenever the decision was not a yes: an error, a panic, an
// action the app does not declare, a resource missing or in excess, a
// decision that took too long. Those are logged. An answer that asked is
// private to its visitor: under Serve it leaves with Cache-Control: private,
// no-store, whatever the handler said. Ask before writing: once an answer has
// left with headers that let a cache keep it, every question is a no.
func Can(r *http.Request, action Action, resource ...string) bool {
	allowed, err := Decide(r, action, resource...)
	if err != nil {
		noteDenied(markOf(r.Context()), action.name, resource, err)
	}
	return allowed
}

// Decide is Can with the reason a question could not be decided: the answer
// is false whenever err is not nil. For a caller that has something to do
// about the error; Can logs it.
func Decide(r *http.Request, action Action, resource ...string) (bool, error) {
	about, err := oneResource(resource)
	if err != nil {
		markAsked(r.Context())
		return false, err
	}
	said := askOf(r, action, []string{about})
	return said.allowed[0], said.failed
}

// CanEach is Can for a list: an answer for each resource, in their order, for
// one question to the function under //borgo:permit-each, or one after the
// other to the one under //borgo:permit.
//
//	may := borgo.CanEach(r, DeleteTask, ids)
func CanEach(r *http.Request, action Action, resources []string) []bool {
	if !action.on {
		markAsked(r.Context())
		noteDenied(markOf(r.Context()), action.name, resources, errResource)
		return make([]bool, len(resources))
	}
	if len(resources) == 0 {
		markAsked(r.Context())
		return nil
	}
	said := askOf(r, action, resources)
	if said.failed != nil {
		noteDenied(markOf(r.Context()), action.name, resources, said.failed)
	}
	return said.allowed
}

func askOf(r *http.Request, action Action, resources []string) askedAbout {
	return permissions.Load().ask(r.Context(), markOf(r.Context()), func(context.Context) (Subject, error) { return subjectOf(r), nil }, action, resources)
}

// Permit guards a route with an action: 401 without a session and 403 with
// one that may not, as JSON, and the handler never runs. For an action on
// one thing it takes the name of the pattern's wildcard that holds the id.
//
//	borgo.Handle("GET /api/tasks", borgo.Permit(ListTasks)(listTasks))
//	borgo.Handle("DELETE /api/tasks/{id}", borgo.Permit(DeleteTask, "id")(deleteTask))
//
// A route written with a directive says the same there, and keeps its types:
//
//	//borgo:route DELETE /api/tasks/{id} permit=DeleteTask on=id
func Permit(action Action, wildcard ...string) func(http.HandlerFunc) http.HandlerFunc {
	switch {
	case action.name == "":
		panic("borgo.Permit: an action that was not made with borgo.NewAction or borgo.NewActionOn")
	case action.on && (len(wildcard) != 1 || wildcard[0] == ""):
		panic(fmt.Sprintf("borgo.Permit: %s is on one thing: name the wildcard of the route's pattern that holds its id", action.name))
	case !action.on && len(wildcard) != 0:
		panic(fmt.Sprintf("borgo.Permit: %s is on nothing in particular, and takes no wildcard; declare it with borgo.NewActionOn", action.name))
	}
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var resource []string
			if action.on {
				resource = []string{r.PathValue(wildcard[0])}
			}
			if Can(r, action, resource...) {
				next(w, r)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			if !hasValidSession(r) {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
				return
			}
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		}
	}
}

// --- what asked is nobody else's ---------------------------------------------------

type permissionMarkKey struct{}

// permissionMark is what one request has to do with permissions: whether it
// asked, how often, and whether its answer has left with headers that let a
// cache keep it.
type permissionMark struct {
	mu    sync.Mutex
	asked bool
	left  bool
	count int
	// a stream or a socket: it may ask for as long as it is open
	open bool
	// an api call the render service makes: its answer goes to the page, which
	// is the one that has to be private
	internal bool
	page     *pageRequest
	label    string
}

// ask marks the answer as one that asked: private from here on. The error is
// the reason nothing may be answered any more.
func (m *permissionMark) ask(questions, limit int) error {
	if m == nil {
		return nil
	}
	if m.page != nil {
		m.mu.Lock()
		m.asked = true
		m.mu.Unlock()
		return m.page.mark.ask(questions, limit)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.left && !m.internal {
		return errLeftPublic
	}
	m.asked = true
	if m.count += questions; limit > 0 && m.count > limit && !m.open {
		return fmt.Errorf("over the %d decisions one request may ask for (%s): ask about a list with CanEach or canEach", limit, permissionMaxEnv)
	}
	return nil
}

// settle is asked as the headers leave: private when the request asked, and
// otherwise whether a later question comes too late
func (m *permissionMark) settle(r *http.Request, h http.Header) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.asked {
		keepPrivate(h)
		if m.internal {
			h.Set(privateRenderHeader, "1")
		}
	}
	m.left = letsCachesKeep(r.Method, h)
	if isEventStream(h.Get("Content-Type")) {
		m.open = true
	}
}

// opened is the connection taken over: no answer of http's is left to keep
func (m *permissionMark) opened() {
	if m != nil {
		m.mu.Lock()
		m.open, m.left = true, false
		m.mu.Unlock()
	}
}

func (m *permissionMark) where() string {
	if m == nil {
		return ""
	}
	if m.page != nil {
		return m.page.mark.where()
	}
	return m.label
}

func markOf(ctx context.Context) *permissionMark {
	m, _ := ctx.Value(permissionMarkKey{}).(*permissionMark)
	return m
}

// watchPermissions gives a request its mark, and nothing in an app that
// registered no decision. One mark for the whole request: a chain inside
// another's - the api's inside the app's middleware - shares it, since what
// the outer one staged is judged when the outer one commits.
func watchPermissions(r *http.Request) (*http.Request, *permissionMark) {
	if permissions.Load() == nil {
		return r, nil
	}
	if m := markOf(r.Context()); m != nil {
		return r, m
	}
	return withMark(r, &permissionMark{label: markLabel(r)})
}

func withMark(r *http.Request, m *permissionMark) (*http.Request, *permissionMark) {
	return r.WithContext(context.WithValue(r.Context(), permissionMarkKey{}, m)), m
}

func markLabel(r *http.Request) string { return r.Method + " " + logText(r.URL.Path, logPathMax) }

func markAsked(ctx context.Context) { markOf(ctx).ask(0, 0) }

// forSharedCaches says whether a header is read by a cache between borgo and
// the visitor, and by nothing else. A CDN reads one of its own ahead of
// Cache-Control (CDN-Cache-Control, Cloudflare-CDN-Cache-Control), so those go
// by what their name says, not by a list of vendors; the others are named.
func forSharedCaches(name string) bool {
	switch lower := strings.ToLower(name); lower {
	case "cache-control":
		return false
	case "surrogate-control", "surrogate-key", "cache-tag", "cache-tags", "cdn-tag", "edge-control", "edge-cache-tag",
		"x-accel-expires", "x-cache-tags", "xkey", "x-litespeed-tag":
		return true
	default:
		return strings.HasSuffix(lower, "cache-control")
	}
}

// keepPrivate takes out of a response everything that says a cache may keep it
func keepPrivate(h http.Header) {
	for name := range h {
		if forSharedCaches(name) || strings.EqualFold(name, "Expires") || strings.EqualFold(name, "Cache-Control") {
			delete(h, name)
		}
	}
	h.Set("Cache-Control", "private, no-store")
}

// letsCachesKeep is whether an answer with these headers may be kept for
// somebody else: only private and no-store forbid it, and an answer to a GET
// that says nothing may be kept too.
func letsCachesKeep(method string, h http.Header) bool {
	said := ""
	for name, values := range h {
		if forSharedCaches(name) {
			return true
		}
		if strings.EqualFold(name, "Cache-Control") {
			said = strings.ToLower(strings.Join(values, ","))
		}
	}
	for _, directive := range splitDirectives(said) {
		if d := strings.TrimSpace(directive); d == "private" || d == "no-store" {
			return false
		}
	}
	// an event stream has no end to be kept at
	if isEventStream(h.Get("Content-Type")) {
		return strings.Contains(said, "public") || strings.Contains(said, "s-maxage")
	}
	return said != "" || method == http.MethodGet || method == http.MethodHead
}

// --- the page a question belongs to -------------------------------------------------

// pageRequest is a page's request while the render service answers it. The
// render service is told a name for it and nothing else: whose the request is
// stays on this side, so nothing has to be compared to know where a session
// came from.
type pageRequest struct {
	mark *permissionMark
	// as it came in, before the app's middleware
	fresh *http.Request
	// as the middleware handed it on
	current *http.Request
	// the app's middleware in front of captureSubject; covers says whether it
	// stands in front of this page
	replay http.Handler
	covers bool

	mu sync.Mutex
	// who asks after so many changes, once asked
	since map[int]*subjectReplay
}

type subjectReplay struct {
	once sync.Once
	who  Subject
	err  error
}

// pageHeader names the page's request to the render service, and back on its
// questions and its api calls
const pageHeader = "X-Borgo-Page"

// the pages being rendered now, by name. A question about one that has been
// answered is about nobody.
var openPages sync.Map

type freshPageKey struct{}

// withPermissionPage keeps what a page's question will be about: the request
// as it was before the app's middleware
func (f *front) withPermissionPage(r *http.Request, cleaned string) *http.Request {
	if permissions.Load() == nil {
		return r
	}
	r, m := watchPermissions(r)
	page := &pageRequest{mark: m, fresh: r.Clone(r.Context()), replay: f.whoIs, covers: f.app != nil && f.app.covers(cleaned)}
	return r.WithContext(context.WithValue(r.Context(), freshPageKey{}, page))
}

// openPage gives the page's request its name for as long as the render service
// has it; the function returned ends it
func openPage(r *http.Request) (*http.Request, func()) {
	page, _ := r.Context().Value(freshPageKey{}).(*pageRequest)
	if page == nil {
		return r, func() {}
	}
	page.current = r
	var b [16]byte
	rand.Read(b[:])
	name := hex.EncodeToString(b[:])
	openPages.Store(name, page)
	return r.WithContext(context.WithValue(r.Context(), openPageKey{}, name)), func() { openPages.Delete(name) }
}

type openPageKey struct{}

func openPageName(r *http.Request) string {
	name, _ := r.Context().Value(openPageKey{}).(string)
	return name
}

type capturedSubjectKey struct{}

// captureSubject is the end of a replay: whoever the request is, here
var captureSubject = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
	if out, _ := r.Context().Value(capturedSubjectKey{}).(*subjectReplay); out != nil {
		out.who, out.err = subjectOf(r), nil
	}
})

// subject is who the page is asked about. While nothing has changed, whoever
// the request is. After an api call that may have changed it - it wrote a
// cookie, or was no GET - whoever a new request for this address would be,
// with the cookies as they are now: read by the app's own middleware and
// CheckSession, never here and never from before. The middleware runs again
// for that, once for each change.
func (p *pageRequest) subject(ctx context.Context, changes int, cookies *string) (Subject, error) {
	safe := p.fresh.Method == http.MethodGet || p.fresh.Method == http.MethodHead
	if changes == 0 && (safe || p.covers) {
		return subjectOf(p.current), nil
	}
	if !p.covers {
		// nothing of the app's runs: as fresh as the question
		out := &subjectReplay{}
		captureSubject(unheardWriter{http.Header{}}, p.again(ctx, cookies, out))
		return out.who, out.err
	}
	p.mu.Lock()
	out := p.since[changes]
	if out == nil {
		if p.since == nil {
			p.since = map[int]*subjectReplay{}
		}
		out = &subjectReplay{err: errors.New("the session changed, and api/middleware.go did not let a new request for this page through: nobody is asked about")}
		p.since[changes] = out
	}
	p.mu.Unlock()
	out.once.Do(func() { p.replay.ServeHTTP(unheardWriter{http.Header{}}, p.again(ctx, cookies, out)) })
	return out.who, out.err
}

// again is the page's address asked for anew
func (p *pageRequest) again(ctx context.Context, cookies *string, out *subjectReplay) *http.Request {
	values := context.WithValue(p.fresh.Context(), capturedSubjectKey{}, out)
	// a request of its own: what it answers is not the page's answer
	values = context.WithValue(values, permissionMarkKey{}, &permissionMark{internal: true, page: p})
	// the answer CheckSession gave this request is about before the change
	values = context.WithValue(values, sessionOnceKey{}, &sessionOnce{})
	r := p.fresh.Clone(&endsWith{values, ctx})
	r.Method, r.Body, r.ContentLength, r.TransferEncoding = http.MethodGet, http.NoBody, 0, nil
	for _, name := range []string{"Content-Type", "Content-Length", "X-Borgo-Action"} {
		r.Header.Del(name)
	}
	if cookies != nil {
		r.Header.Del("Cookie")
		if *cookies != "" {
			r.Header.Set("Cookie", *cookies)
		}
	}
	return r
}

// endsWith has the values of one context and the end of another
type endsWith struct {
	context.Context
	end context.Context
}

func (c *endsWith) Deadline() (time.Time, bool) { return c.end.Deadline() }
func (c *endsWith) Done() <-chan struct{}       { return c.end.Done() }
func (c *endsWith) Err() error                  { return c.end.Err() }

type unheardWriter struct{ h http.Header }

func (w unheardWriter) Header() http.Header         { return w.h }
func (w unheardWriter) Write(p []byte) (int, error) { return len(p), nil }
func (w unheardWriter) WriteHeader(int)             {}
func (w unheardWriter) Flush()                      {}

// --- the render service's question -------------------------------------------------

const (
	permitPath = "/__borgo/permit"
	// an answer that asked for a permission, said between the two processes:
	// the page cache refuses the copy, borgo export the page, and the header
	// goes no further than the front
	privateRenderHeader = "X-Borgo-Private"
	maxPermitBody       = 1 << 20
)

type permitQuestion struct {
	Action    string   `json:"action"`
	Resources []string `json:"resources"`
	// how many of the page's api calls so far may have changed who asks
	Changes int `json:"changes"`
	// the Cookie header as those calls left it; absent when none wrote one
	Cookies *string `json:"cookies"`
}

type permitAnswer struct {
	Allowed []bool `json:"allowed"`
	// whether anybody is signed in: a denial is a 401 or a 403
	Session bool `json:"session"`
	// borgo dev alone: why nothing was decided, for the overlay
	Why string `json:"why,omitempty"`
}

// withPermissions answers the render service's questions on the internal
// listener, behind the boot key and ahead of the app's middleware, like the
// exports. Built after the registry latched.
func withPermissions(next http.Handler) http.Handler {
	table := permissions.Load()
	if table == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// an api call the page makes, or its question: part of the page
		var page *pageRequest
		if v, ok := openPages.Load(r.Header.Get(pageHeader)); ok {
			page = v.(*pageRequest)
		}
		r.Header.Del(pageHeader)
		if r.URL.Path != permitPath {
			r, _ = withMark(r, &permissionMark{internal: true, page: page, label: markLabel(r)})
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "a permission is asked with POST"})
			return
		}
		// a question that cannot be read was one
		if page != nil {
			page.mark.ask(0, 0)
		}
		var q permitQuestion
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPermitBody)).Decode(&q); err != nil || len(q.Resources) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the question is not json, or is about nothing"})
			return
		}
		var said askedAbout
		var mark *permissionMark
		if page == nil {
			said = askedAbout{allowed: make([]bool, len(q.Resources)), failed: errors.New("the request it was asked in has ended, or never came through the front: ask while the page is rendered, not from work that outlives it")}
		} else {
			mark = page.mark
			// a name nobody declared is the zero Action, which ask refuses.
			// The page's own context: it ends when its visitor leaves
			said = table.ask(page.current.Context(), mark, func(ctx context.Context) (Subject, error) {
				return page.subject(ctx, q.Changes, q.Cookies)
			}, table.byName[q.Action], q.Resources)
		}
		answer := permitAnswer{Allowed: said.allowed, Session: said.who.ok}
		// about no action, the render service only learns whether anybody is
		// signed in: it has said itself what was wrong
		if said.failed != nil && q.Action != "" {
			noteDenied(mark, q.Action, q.Resources, said.failed)
			if permissionDev() && !errors.Is(said.failed, errVisitorLeft) {
				answer.Why = said.failed.Error()
			}
		}
		if said.failed != nil {
			// refused before it was known who asks: 401 or 403 by the request
			if page != nil && !said.who.ok && q.Changes == 0 {
				answer.Session = subjectOf(page.current).ok
			}
		}
		writeJSON(w, http.StatusOK, answer)
	})
}
