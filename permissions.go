package borgo

import (
	"bytes"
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

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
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
	// the tenant's id, in an app with //borgo:tenant
	tenant string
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

// Tenant is the ID of the tenant the request is for, as borgo.TenantOf has it:
// decided by the front from the Host, the same at every door. "" in an app
// without //borgo:tenant. Its configuration is in the decision's context
// (TenantConfig, TenantSecrets).
func (s Subject) Tenant() string { return s.tenant }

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

// ErrUndecided is what Decide's error is when nobody said no: the decision
// failed, panicked or took too long, or who asks could not be found out in
// time. Asked again, the same question may be answered, so it is a 503 and no
// refusal: Permit answers one, and so do requires and denied in a page.
//
//	may, err := borgo.Decide(r, EditProject, id)
//	if errors.Is(err, borgo.ErrUndecided) {
//		w.Header().Set("Retry-After", "1")
//		borgo.Error(w, http.StatusServiceUnavailable, "unavailable")
//		return
//	}
//
// Any other error of Decide's is a no that stays one: an action the app does
// not declare, a resource missing, more decisions than a request may ask for,
// cookies that leave it open who asks.
var ErrUndecided = errors.New("the permission was not decided")

type undecidedError struct{ error }

func (e undecidedError) Unwrap() error        { return e.error }
func (e undecidedError) Is(target error) bool { return target == ErrUndecided }

func undecided(err error) error {
	if err == nil || errors.Is(err, ErrUndecided) {
		return err
	}
	return undecidedError{err}
}

// asked is what one question came to: an answer for each resource, and who it
// was about. An error comes with every answer false.
type askedAbout struct {
	allowed []bool
	who     Subject
	// what single resources were denied for, undecided, when the others were
	// answered
	failed error
	// the places whose false is no answer: ErrUndecided
	open []int
}

// ask is the one place a decision is made. What could not be decided is
// denied: whatever comes with an error is false. who is resolved inside the
// deadline, since a session that changed is asked of the app's middleware.
func (t *permissionTable) ask(ctx context.Context, m *permissionMark, who func(context.Context) (Subject, error), action Action, resources []string) askedAbout {
	no := askedAbout{allowed: make([]bool, len(resources))}
	refuse := func(err error) askedAbout {
		no.failed = err
		if errors.Is(err, ErrUndecided) {
			for i := range resources {
				no.open = append(no.open, i)
			}
		}
		return no
	}
	// before anything that can fail: an answer is private for having asked,
	// whatever it was told
	var limits permissionLimit
	if t != nil {
		limits = readPermissionEnv()
	}
	limit := limits.max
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
	within, done, err := m.begin(ctx, limits)
	if err != nil {
		return refuse(err)
	}
	defer done()
	if len(resources) > 1 {
		found, err := within.run(func(ctx context.Context) (askedAbout, error) {
			subject, err := who(ctx)
			return askedAbout{who: subject}, err
		})
		if err != nil {
			return refuse(err)
		}
		if t.each == nil {
			return t.askOneByOne(within, m, found.who, action, resources, false)
		}
		said, err := t.askTogether(within, m, found.who, action, resources)
		if err == nil {
			return said
		}
		if errors.Is(err, errVisitorLeft) {
			return refuse(err)
		}
		// one id may be what it failed on, and the others are not to pay for it
		noteQuestion(m, action.name, resources, "failed as a list, and each is asked alone", err)
		return t.askOneByOne(within, m, found.who, action, resources, true)
	}
	said, err := within.run(func(ctx context.Context) (askedAbout, error) {
		subject, err := who(ctx)
		out := askedAbout{allowed: make([]bool, len(resources)), who: subject}
		if err != nil {
			return out, err
		}
		release, err := m.decisionSlot(ctx)
		if err != nil {
			return out, err
		}
		defer release()
		if out.allowed[0], err = t.one(ctx, subject, action, resources[0]); err != nil {
			return out, err
		}
		if t.each != nil && action.on && permissionDev() {
			t.compareForms(ctx, subject, action, resources, out.allowed)
		}
		return out, nil
	})
	if err != nil {
		no.who = said.who
		return refuse(err)
	}
	return said
}

// askTogether is a list asked of the function under //borgo:permit-each
func (t *permissionTable) askTogether(within decisionTime, m *permissionMark, who Subject, action Action, resources []string) (askedAbout, error) {
	return within.run(func(ctx context.Context) (askedAbout, error) {
		release, err := m.decisionSlot(ctx)
		if err != nil {
			return askedAbout{}, err
		}
		defer release()
		allowed, err := t.many(ctx, who, action, resources)
		if err != nil {
			return askedAbout{}, err
		}
		out := askedAbout{allowed: append([]bool(nil), allowed...), who: who}
		if permissionDev() {
			t.compareForms(ctx, who, action, resources, out.allowed)
		}
		return out, nil
	})
}

// askOneByOne is a list asked of the function about one: a few at once, each
// with a deadline of its own, so one that hangs says nothing about the
// others. again is after the list form has failed: when the first ones asked
// alone all fail as well, what they need is down, and the rest is not asked.
func (t *permissionTable) askOneByOne(within decisionTime, m *permissionMark, who Subject, action Action, resources []string, again bool) askedAbout {
	out := askedAbout{who: who, allowed: make([]bool, len(resources))}
	failed := make([]error, len(resources))
	var all sync.WaitGroup
	var next, wrong, right atomic.Int64
	for range min(len(resources), decisionsAtOnce) {
		all.Go(func() {
			for i := int(next.Add(1)) - 1; i < len(resources); i = int(next.Add(1)) - 1 {
				if again && right.Load() == 0 && wrong.Load() >= decisionsAtOnce {
					failed[i] = errAllFail
					continue
				}
				said, err := within.run(func(ctx context.Context) (askedAbout, error) {
					release, err := m.decisionSlot(ctx)
					if err != nil {
						return askedAbout{}, err
					}
					defer release()
					allowed, err := t.one(ctx, who, action, resources[i])
					return askedAbout{allowed: []bool{allowed}}, err
				})
				if err != nil {
					failed[i] = err
					wrong.Add(1)
					continue
				}
				right.Add(1)
				out.allowed[i] = said.allowed[0]
			}
		})
	}
	all.Wait()
	for i, err := range failed {
		if err == nil {
			continue
		}
		if out.failed == nil {
			out.failed = err
		}
		if errors.Is(err, ErrUndecided) {
			out.open = append(out.open, i)
		}
	}
	return out
}

var errAllFail = undecided(errors.New("every decision asked before it failed"))

// many is the app's function for a list, whose panic decides none of it
func (t *permissionTable) many(ctx context.Context, who Subject, action Action, resources []string) (allowed []bool, err error) {
	defer func() {
		if p := recover(); p != nil {
			allowed, err = nil, decisionPanicked(p)
		}
	}()
	allowed, err = t.each(ctx, who, action, append([]string(nil), resources...))
	if err == nil && len(allowed) != len(resources) {
		err = fmt.Errorf("the decision answered %d of %d resources", len(allowed), len(resources))
	}
	return allowed, undecided(err)
}

// compareForms is borgo dev's alone: an app that wrote //borgo:permit-each has
// written its rules twice, and which of the two is asked depends on how many
// things a question is about. A few are asked of both.
func (t *permissionTable) compareForms(ctx context.Context, who Subject, action Action, resources []string, answered []bool) {
	resources = resources[:min(len(resources), 5)]
	differ := func(i int, one, each string) {
		key := "forms of " + action.name
		if _, said := hiddenValues.LoadOrStore(key, true); !said {
			log.Printf("borgo: permission %s on %s: the function under //borgo:permit says %s and the one under //borgo:permit-each says %s, for the same visitor. A question about one thing is asked of the first and a list of the second: they have to agree", action.name, strconv.Quote(logText(resources[i], 100)), one, each)
		}
	}
	word := func(allowed bool, err error) string {
		if err != nil {
			return "neither (" + logText(err.Error(), 200) + ")"
		}
		return map[bool]string{true: "yes", false: "no"}[allowed]
	}
	defer func() { recover() }()
	if len(answered) == 1 {
		allowed, err := t.many(ctx, who, action, resources)
		if err != nil || allowed[0] != answered[0] {
			differ(0, word(answered[0], nil), word(err == nil && allowed[0], err))
		}
		return
	}
	for i, resource := range resources {
		if allowed, err := t.one(ctx, who, action, resource); err != nil || allowed != answered[i] {
			differ(i, word(allowed, err), word(answered[i], nil))
			return
		}
	}
}

// one is the app's function, whose panic says nothing about this resource
func (t *permissionTable) one(ctx context.Context, who Subject, action Action, resource string) (allowed bool, err error) {
	defer func() {
		if p := recover(); p != nil {
			allowed, err = false, decisionPanicked(p)
		}
	}()
	allowed, err = t.decide(ctx, who, action, resource)
	return allowed && err == nil, undecided(err)
}

func decisionPanicked(p any) error {
	log.Printf("borgo: the permission decision panicked: %s\n%s", logText(fmt.Sprint(p), 300), debug.Stack())
	return undecided(fmt.Errorf("the decision panicked: %v", p))
}

// decisionTime is what one question may take: its own limit, and what is left
// of the request's
type decisionTime struct {
	// the visitor's, who may leave
	visitor context.Context
	limits  permissionLimit
	// when the whole request has asked for long enough; zero for a stream
	until time.Time
	route string
}

// run runs f with a context that ends with the visitor and after the
// deadline, and does not wait longer for one that does not listen to it.
func (d decisionTime) run(f func(context.Context) (askedAbout, error)) (askedAbout, error) {
	var ctx context.Context = &decisionContext{d.visitor, d.route}
	over := undecided(fmt.Errorf("no decision within %s (%s)", d.limits.each, permissionTimeoutEnv))
	var until time.Time
	if d.limits.each > 0 {
		until = time.Now().Add(d.limits.each)
	}
	if !d.until.IsZero() && (until.IsZero() || d.until.Before(until)) {
		until, over = d.until, errBudget(d.limits.whole)
	}
	if !until.IsZero() {
		var stop context.CancelFunc
		ctx, stop = context.WithDeadline(ctx, until)
		defer stop()
	}
	type outcome struct {
		said askedAbout
		err  error
	}
	done := make(chan outcome, 1)
	go func() {
		out := outcome{err: undecided(errors.New("the decision ended its goroutine"))}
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
		// one that heard its context end says so in its own words
		if out.err != nil && ctx.Err() != nil {
			if d.visitor.Err() != nil {
				out.err = errVisitorLeft
			} else {
				out.err = fmt.Errorf("%w: %w", over, out.err)
			}
		}
		return out.said, out.err
	case <-ctx.Done():
		if d.visitor.Err() != nil {
			return askedAbout{}, errVisitorLeft
		}
		return askedAbout{}, over
	}
}

func errBudget(whole time.Duration) error {
	return undecided(fmt.Errorf("the decisions of this request have taken %s together (%s): ask about a list with CanEach or canEach, and see what makes a decision slow", whole, permissionBudgetEnv))
}

const (
	permissionTimeoutEnv     = "BORGO_PERMISSION_TIMEOUT"
	permissionBudgetEnv      = "BORGO_PERMISSION_BUDGET"
	permissionMaxEnv         = "BORGO_PERMISSION_MAX"
	defaultPermissionTimeout = 5 * time.Second
	// what the decisions of one request may take together
	defaultPermissionBudget = 10 * time.Second
	// decisions in one request, a page's and its api calls' together
	defaultPermissionMax = 1000
	// how many decisions of one request are being taken at a time
	decisionsAtOnce = 16
)

type permissionLimit struct {
	each, whole time.Duration
	max         int
}

var (
	errVisitorLeft = undecided(errors.New("the visitor left before the decision"))
	errLeftPublic  = errors.New("the answer had already left with headers that let a cache keep it for everybody: ask before the first byte is written, or say Cache-Control: private")
)

// permissionEnv is read at boot, where a value that is none is refused
func permissionEnv() (permissionLimit, error) {
	limits := permissionLimit{max: defaultPermissionMax}
	var err, budget error
	limits.each, err = envDuration(permissionTimeoutEnv, defaultPermissionTimeout)
	limits.whole, budget = envDuration(permissionBudgetEnv, defaultPermissionBudget)
	if err = errors.Join(err, budget); err != nil {
		return limits, err
	}
	if v := os.Getenv(permissionMaxEnv); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || strings.Trim(v, "0123456789") != "" {
			return limits, fmt.Errorf("borgo: %s: invalid value %q (want how many decisions one request may ask for; 0 is no ceiling, unset is %d)", permissionMaxEnv, v, defaultPermissionMax)
		}
		limits.max = n
	}
	return limits, nil
}

var readPermissionEnv = sync.OnceValue(func() permissionLimit {
	limits, _ := permissionEnv()
	return limits
})

// decisionContext is the request's, without its values: only its end and its
// deadline, and borgo's own trace.
type decisionContext struct {
	parent context.Context
	route  string
}

func (c *decisionContext) Deadline() (time.Time, bool) { return c.parent.Deadline() }
func (c *decisionContext) Done() <-chan struct{}       { return c.parent.Done() }
func (c *decisionContext) Err() error                  { return c.parent.Err() }

func (c *decisionContext) Value(key any) any {
	// and the tenant, which the front decided and no middleware can have
	// put there
	if _, trace := key.(traceKey); trace || tenant.Key(key) {
		return c.parent.Value(key)
	}
	// package context asks for its own, by the address of an int. The rest is
	// said in production too: a decision that refuses by a value it is not
	// given lets everybody in, and answers no question differently for it
	if _, own := key.(*int); !own && c.parent.Value(key) != nil {
		kind := fmt.Sprintf("%T", key)
		if _, said := hiddenValues.Load(kind + c.route); !said && hiddenCount.Load() < 1000 {
			if _, said := hiddenValues.LoadOrStore(kind+c.route, true); !said {
				hiddenCount.Add(1)
				at := ""
				if c.route != "" {
					at = " (" + logText(c.route, logPathMax) + ")"
				}
				log.Printf("borgo: the permission decision read the value of %s from its context, which the request has and a decision is not given%s: it would be there at some doors and not at others, and a rule that refuses by it refuses nobody. Put it in the session, or load it in the decision", logText(kind, 100), at)
			}
		}
	}
	return nil
}

var (
	// what was said once: a kind of value on a route, and no more than 1000
	hiddenValues  sync.Map
	hiddenCount   atomic.Int64
	permissionDev = sync.OnceValue(func() bool { dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); return dev })
)

// noteDenied logs a denial that was no decision. What the app and the client
// wrote is quoted: neither writes a line of its own.
func noteDenied(m *permissionMark, action string, resources []string, err error) {
	// nobody is there to be told no
	if !errors.Is(err, errVisitorLeft) {
		noteQuestion(m, action, resources, "was denied, not decided", err)
	}
}

func noteQuestion(m *permissionMark, action string, resources []string, what string, err error) {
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
	log.Printf("borgo: permission %s%s%s %s: %s", logText(action, 100), about, where, what, logText(err.Error(), 500))
}

func subjectOf(r *http.Request) Subject {
	data, ok := sessionData(r)
	who := Subject{data: data, ok: ok, site: Site(r), host: siteHost(r)}
	if t := tenant.From(r.Context()); t != nil {
		who.tenant = t.ID
	}
	return who
}

// siteHost is Subject.Host: a name of the site's own table, or its origin's
func siteHost(r *http.Request) string {
	id, t := Site(r), sitesFor(r)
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
// no-store, whatever the handler said. A handler that has to tell a store that
// is down from a refusal asks with Decide. Ask before writing: once an answer has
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
// about the error; Can logs it. ErrUndecided tells a question to ask again
// from a no.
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
// one question to the function under //borgo:permit-each, or a few at a time
// to the one under //borgo:permit - which is asked as well when the other
// fails, so that one id it cannot decide is a no about that id alone.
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
	notePermission(r.Context(), action.name, resources)
	if m := markOf(r.Context()); m != nil && r.Pattern != "" {
		m.mu.Lock()
		m.route = r.Pattern
		m.mu.Unlock()
	}
	return permissions.Load().ask(r.Context(), markOf(r.Context()), func(context.Context) (Subject, error) { return subjectOf(r), nil }, action, resources)
}

// Permit guards a route with an action: 401 without a session and 403 with
// one that may not, as JSON, and the handler never runs. When it could not be
// decided, 503 with Retry-After, which says nothing more: the reason is in the
// log. For an action on one thing it takes the name of the pattern's wildcard that holds the id.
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
			allowed, err := Decide(r, action, resource...)
			if err != nil {
				noteDenied(markOf(r.Context()), action.name, resource, err)
			} else if allowed {
				next(w, r)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			if errors.Is(err, ErrUndecided) {
				w.Header().Set("Retry-After", "1")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable"})
				return
			}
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
	// the pattern of the route that asks
	route string
	// how long decisions have been taken for, and since when some are now
	spent time.Duration
	busy  int
	since time.Time
	slots chan struct{}
}

// root is the mark that counts: the page's, for what is part of one
func (m *permissionMark) root() *permissionMark {
	for m != nil && m.page != nil {
		m = m.page.mark
	}
	return m
}

// begin is the start of a question: what time it has. Questions asked at once
// spend the request's time once.
func (m *permissionMark) begin(ctx context.Context, limits permissionLimit) (decisionTime, func(), error) {
	d := decisionTime{visitor: ctx, limits: limits, route: m.routeOf(ctx)}
	m = m.root()
	if m == nil {
		return d, func() {}, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	spent := m.spent
	if m.busy > 0 {
		spent += now.Sub(m.since)
	}
	// a stream asks for as long as it is open
	if limits.whole > 0 && !m.open {
		if spent >= limits.whole {
			return d, nil, errBudget(limits.whole)
		}
		d.until = now.Add(limits.whole - spent)
	}
	if m.busy++; m.busy == 1 {
		m.since = now
	}
	return d, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.busy--; m.busy == 0 {
			m.spent += time.Since(m.since)
		}
	}, nil
}

// decisionSlot waits until this request has fewer than decisionsAtOnce
// decisions being taken. One that outlived its deadline still holds its own.
func (m *permissionMark) decisionSlot(ctx context.Context) (func(), error) {
	if m = m.root(); m == nil {
		return func() {}, nil
	}
	m.mu.Lock()
	if m.slots == nil {
		m.slots = make(chan struct{}, decisionsAtOnce)
	}
	slots := m.slots
	m.mu.Unlock()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// routeOf is the pattern of the route that asks, "" where none is known
func (m *permissionMark) routeOf(ctx context.Context) string {
	if m != nil {
		m.mu.Lock()
		route := m.route
		m.mu.Unlock()
		if route != "" {
			return route
		}
	}
	if l, _ := ctx.Value(routeLabelKey{}).(*routeLabel); l != nil {
		return l.pattern
	}
	return ""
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

// exportAnswers is whether this is the api of a borgo export, whose only
// clients are the loaders of the pages it writes: they have no internal
// listener to call, and are told which answer asked all the same
var exportAnswers atomic.Bool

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
		if m.internal || exportAnswers.Load() {
			h.Set(privateRenderHeader, "1")
		}
	}
	m.left = letsCachesKeep(r.Method, h)
	if isEventStream(h.Get("Content-Type")) {
		m.open = true
	}
}

// opened is the connection taken over, which is refused once an answer has left
func (m *permissionMark) opened() {
	if m != nil {
		m.mu.Lock()
		m.open = true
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
	// an event stream has no end to be kept at, unless it says for how long
	if isEventStream(h.Get("Content-Type")) {
		for _, directive := range splitDirectives(said) {
			name, value, _ := strings.Cut(strings.TrimSpace(directive), "=")
			switch strings.TrimSpace(name) {
			case "public", "s-maxage":
				return true
			case "max-age":
				if strings.Trim(value, " \"0") != "" {
					return true
				}
			}
		}
		expires := h.Get("Expires")
		return expires != "" && expires != "0" && expires != "-1"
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
	// the request of a route of TypeScript (openRoute), and no page's: its
	// questions are borgo.Can(current, ...), about whoever current says
	route bool
	// as it came in, before the app's middleware
	fresh *http.Request
	// as the middleware handed it on
	current *http.Request
	// the app's middleware in front of captureSubject; covers says whether it
	// stands in front of this page
	replay http.Handler
	covers bool

	// the api calls of the page that may change who asks, counted as they come
	// in, and how many are not done: until they are, nothing is remembered
	calls, flying atomic.Int64
	// strayCalls as the page opened
	strays int64

	mu sync.Mutex
	// who asks since each change, once asked
	since map[pageMoment]*subjectReplay
}

// pageMoment is how much has been sent so far that may have changed who asks
type pageMoment struct {
	// as the render service counts: what it sent, what has answered, and the
	// cookies it was given
	changes int
	// as this side does. An api call that names no page - the app's own fetch -
	// may be any page's
	calls, strays int64
}

// calls to the internal listener that may change something and name no page
var strayCalls, straysFlying atomic.Int64

// called counts one call of a page's, or of nobody's, that is no GET
func (p *pageRequest) called() (done func()) {
	calls, flying := &strayCalls, &straysFlying
	if p != nil {
		calls, flying = &p.calls, &p.flying
	}
	flying.Add(1)
	calls.Add(1)
	return func() { flying.Add(-1) }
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
	page.current, page.strays = r, strayCalls.Load()
	var b [16]byte
	rand.Read(b[:])
	name := hex.EncodeToString(b[:])
	openPages.Store(name, page)
	return r.WithContext(context.WithValue(r.Context(), openPageKey{}, name)), func() { openPages.Delete(name) }
}

// openRoute names the request of a route of TypeScript for as long as its
// handler runs, for the can it is handed: "" in an app without a decision.
// The name is made here for a request that is past everything in front of the
// route, and goes to the render service alone; a question about it comes back
// through the internal listener, behind the boot key.
func openRoute(r *http.Request) (string, func()) {
	if permissions.Load() == nil {
		return "", func() {}
	}
	name := mintNonce()
	openPages.Store(name, &pageRequest{mark: markOf(r.Context()), current: r, route: true})
	return name, func() { openPages.Delete(name) }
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

// IsReplay is whether r is no visitor's request but borgo asking the app's
// middleware who a page is about now. After an api call that may have changed
// it, api/middleware.go runs again on the page's request, with the cookies as
// they are now and no body; nothing it answers is sent. A middleware that
// does something besides deciding who asks - it rotates a token, counts,
// writes an audit line - skips that for a replay:
//
//	if !borgo.IsReplay(r) {
//		audit(r)
//	}
//
// No client can make a request that is one. Limit and LimitWith count none.
func IsReplay(r *http.Request) bool {
	out, _ := r.Context().Value(capturedSubjectKey{}).(*subjectReplay)
	return out != nil
}

func safeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

// as many jars as are asked about one by one
const maxJars = 8

// subject is who the page is asked about. While nothing was sent that may
// have changed it, whoever the request is. After that - an api call that is
// no GET, or one that wrote a cookie - whoever this request would be if it
// were made again with the cookies as they are now: read by the app's own
// middleware and CheckSession, never here and never from before. The
// middleware runs again for that, once for each change; while a call is still
// being answered, for each question.
//
// jars is what the browser would send now. Where only the browser knows -
// a cookie written over one it sent, whose path and domain nobody told us -
// it is every answer there is, and unless all of them are the same person
// nobody is asked about. nil is the cookies the request came with.
func (p *pageRequest) subject(ctx context.Context, changes int, moving bool, jars []string) (Subject, error) {
	if p.route {
		return subjectOf(p.current), nil
	}
	at := pageMoment{changes, p.calls.Load(), strayCalls.Load() - p.strays}
	if at == (pageMoment{}) && (safeMethod(p.fresh.Method) || p.covers) {
		return subjectOf(p.current), nil
	}
	if jars != nil && (len(jars) == 0 || len(jars) > maxJars) {
		return Subject{}, errTooManyJars
	}
	resolve := func(out *subjectReplay) {
		if jars == nil {
			out.who, out.err = p.whoWith(ctx, nil)
			return
		}
		for i := range jars {
			who, err := p.whoWith(ctx, &jars[i])
			if err == nil && i > 0 && !out.who.same(who) {
				err = errWhichCookie
			}
			if err != nil {
				out.who, out.err = Subject{}, err
				return
			}
			out.who, out.err = who, nil
		}
	}
	// nothing of the app's runs, or what may change it is still running: as
	// fresh as the question
	if !p.covers || moving || p.flying.Load() > 0 || straysFlying.Load() > 0 {
		var out subjectReplay
		resolve(&out)
		return out.who, out.err
	}
	p.mu.Lock()
	out := p.since[at]
	if out == nil {
		if p.since == nil {
			p.since = map[pageMoment]*subjectReplay{}
		}
		out = &subjectReplay{err: errReplayCut}
		p.since[at] = out
	}
	p.mu.Unlock()
	out.once.Do(func() { resolve(out) })
	return out.who, out.err
}

var (
	// what is left of a replay that panicked, ran out of time or met a store
	// that is down: who asks was not found out, and nobody said no
	errReplayCut   = undecided(errors.New("the session may have changed, and api/middleware.go could not say who asks now: it failed, panicked or took too long"))
	errNobodyLetIn = errors.New("the session may have changed, and api/middleware.go did not let the page's request through again: nobody is asked about")
	errWhichCookie = errors.New("a cookie was written under a name the browser had sent one of, and only the browser knows whether it is the same cookie: who asks depends on it. Name it with the prefix __Host-, or keep who is signed in with borgo.SetSession")
	errTooManyJars = errors.New("so many cookies were written under names the browser had sent that nobody can tell what it holds now: answer this request, and ask in the next")
)

func (s Subject) same(as Subject) bool {
	return s.ok == as.ok && s.site == as.site && s.host == as.host && bytes.Equal(s.data, as.data)
}

// whoWith is who the page's request is, made again with these cookies
func (p *pageRequest) whoWith(ctx context.Context, cookies *string) (Subject, error) {
	out := &subjectReplay{err: errNobodyLetIn}
	next := p.replay
	if !p.covers {
		next = captureSubject
	}
	w := &unheardWriter{h: http.Header{}}
	next.ServeHTTP(w, p.again(ctx, cookies, out))
	// nobody let in is a no when the middleware meant it. One whose time was
	// over, or that answered that it is broken, did not say - and neither did a
	// CheckSession that was cut short and took the visitor for nobody
	if ctx.Err() != nil || (out.err != nil && w.status >= 500) {
		return Subject{}, errReplayCut
	}
	return out.who, out.err
}

// again is the page's request made again: its method and its headers, so a
// middleware that goes by them says what it said, and no body, which has been
// read
func (p *pageRequest) again(ctx context.Context, cookies *string, out *subjectReplay) *http.Request {
	values := context.WithValue(p.fresh.Context(), capturedSubjectKey{}, out)
	// a request of its own: what it answers is not the page's answer
	values = context.WithValue(values, permissionMarkKey{}, &permissionMark{internal: true, page: p})
	// the answer CheckSession gave this request is about before the change
	values = context.WithValue(values, sessionOnceKey{}, &sessionOnce{})
	r := p.fresh.Clone(&endsWith{values, ctx})
	r.Body, r.ContentLength, r.TransferEncoding = http.NoBody, 0, nil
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

type unheardWriter struct {
	h      http.Header
	status int
}

func (w *unheardWriter) Header() http.Header         { return w.h }
func (w *unheardWriter) Write(p []byte) (int, error) { return len(p), nil }
func (w *unheardWriter) Flush()                      {}
func (w *unheardWriter) WriteHeader(status int) {
	if w.status == 0 && status >= 200 {
		w.status = status
	}
}

// --- the render service's question -------------------------------------------------

const (
	permitPath = "/__borgo/permit"
	// an answer that asked for a permission, said between the two processes:
	// the page cache refuses the copy, borgo export the page, and the header
	// goes no further than the front
	privateRenderHeader = "X-Borgo-Private"
	maxPermitBody       = 1 << 20
)

var errPageEnded = errors.New("the request it was asked in has ended, or never came through the front: ask while the page is rendered, not from work that outlives it")

type permitQuestion struct {
	Action    string   `json:"action"`
	Resources []string `json:"resources"`
}

// permitQuestions is what was asked in one turn of the render service
type permitQuestions struct {
	Questions []permitQuestion `json:"questions"`
	// how much the page has sent and heard so far that may change who asks
	Changes int `json:"changes"`
	// something of that is still on its way
	Moving bool `json:"moving"`
	// the Cookie header the browser would send now, or each one it may be;
	// absent when no api call wrote a cookie
	Cookies []string `json:"cookies"`
}

type permitAnswer struct {
	Allowed []bool `json:"allowed"`
	// the places of Allowed that are a no for want of an answer
	Undecided []int `json:"undecided,omitempty"`
	// borgo dev alone: why nothing was decided, for the overlay
	Why string `json:"why,omitempty"`
}

type permitAnswers struct {
	Answers []permitAnswer `json:"answers"`
	// whether anybody is signed in: a denial is a 401 or a 403
	Session bool `json:"session"`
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
			// an export is counted by the render service, which knows the page
			if !safeMethod(r.Method) && !strings.HasPrefix(r.URL.Path, exportPrefix) {
				defer page.called()()
			}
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
		var q permitQuestions
		err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPermitBody)).Decode(&q)
		about := len(q.Questions) > 0
		for _, one := range q.Questions {
			about = about && len(one.Resources) > 0
		}
		if err != nil || !about {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the question is not json, or is about nothing"})
			return
		}
		writeJSON(w, http.StatusOK, table.answer(page, q))
	})
}

// answer is every question of one turn, about one person: who asks is found
// once for all of them
func (t *permissionTable) answer(page *pageRequest, q permitQuestions) permitAnswers {
	out := permitAnswers{Answers: make([]permitAnswer, len(q.Questions))}
	said := make([]askedAbout, len(q.Questions))
	var mark *permissionMark
	if page != nil {
		mark = page.mark
	}
	var once sync.Once
	var subject Subject
	var unknown error
	who := func(ctx context.Context) (Subject, error) {
		once.Do(func() {
			unknown = errReplayCut
			subject, unknown = page.subject(ctx, q.Changes, q.Moving, q.Cookies)
		})
		return subject, unknown
	}
	var all sync.WaitGroup
	for i, one := range q.Questions {
		if page == nil {
			said[i] = askedAbout{allowed: make([]bool, len(one.Resources)), failed: errPageEnded}
			continue
		}
		if page.route {
			// a fill's call says what its route asked, as it does of a Go handler
			notePermission(page.current.Context(), one.Action, one.Resources)
		}
		all.Go(func() {
			// a name nobody declared is the zero Action, which ask refuses.
			// The page's own context: it ends when its visitor leaves
			said[i] = t.ask(page.current.Context(), mark, who, t.byName[one.Action], one.Resources)
		})
	}
	all.Wait()
	failing := false
	for i, one := range q.Questions {
		failing = failing || said[i].failed != nil
		out.Answers[i].Allowed, out.Answers[i].Undecided = said[i].allowed, said[i].open
		out.Session = out.Session || said[i].who.ok
		// about no action, the render service only learns whether anybody is
		// signed in: it has said itself what was wrong
		if failed := said[i].failed; failed != nil && one.Action != "" {
			noteDenied(mark, one.Action, one.Resources, failed)
			if permissionDev() && !errors.Is(failed, errVisitorLeft) {
				out.Answers[i].Why = failed.Error()
			}
		}
	}
	// refused before it was known who asks: 401 or 403 by the request
	if failing && page != nil && !out.Session && q.Changes == 0 {
		out.Session = subjectOf(page.current).ok
	}
	return out
}
