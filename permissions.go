package borgo

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"runtime/debug"
	"strings"
	"sync/atomic"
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

// Subject is who asks: the session of the request, or nobody.
type Subject struct {
	data json.RawMessage
	ok   bool
}

// SignedIn is whether there is a session.
func (s Subject) SignedIn() bool { return s.ok }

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
type Permission func(ctx context.Context, who Subject, action Action, resource string) (bool, error)

type permissionTable struct {
	decide  Permission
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

var (
	errNoDecision    = errors.New("no decision is registered: write a function with //borgo:permit in api/ and run borgogen")
	errUnknownAction = errors.New("the app declares no such action")
	errNoResource    = errors.New("the action is on one thing, and the question names none")
	errResource      = errors.New("the action is on nothing in particular, and the question names a resource")
)

// ask is the one place a decision is made. An error comes with a false,
// always: what could not be decided is denied.
func (t *permissionTable) ask(ctx context.Context, who Subject, action Action, resource string) (allowed bool, err error) {
	if t == nil {
		return false, errNoDecision
	}
	if !t.actions[action] {
		return false, errUnknownAction
	}
	if action.on && resource == "" {
		return false, errNoResource
	}
	if !action.on && resource != "" {
		return false, errResource
	}
	defer func() {
		if p := recover(); p != nil {
			allowed, err = false, fmt.Errorf("the decision panicked: %v\n%s", p, debug.Stack())
		}
	}()
	allowed, err = t.decide(ctx, who, action, resource)
	if err != nil {
		return false, err
	}
	return allowed, nil
}

func noteDenied(action, resource string, err error) {
	about := ""
	if resource != "" {
		about = " on " + logText(resource, 100)
	}
	log.Printf("borgo: permission %s%s was denied, not decided: %v", logText(action, 100), about, err)
}

func subjectOf(r *http.Request) Subject {
	data, ok := sessionData(r)
	return Subject{data: data, ok: ok}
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
// action the app does not declare, a resource missing or in excess. Those
// are logged. An answer that asked is private to its visitor: under Serve
// it leaves with Cache-Control: private, no-store, whatever the handler said.
func Can(r *http.Request, action Action, resource ...string) bool {
	allowed, err := Decide(r, action, resource...)
	if err != nil {
		about, _ := oneResource(resource)
		noteDenied(action.name, about, err)
	}
	return allowed
}

// Decide is Can with the reason a question could not be decided: the answer
// is false whenever err is not nil. For a caller that has something to do
// about the error; Can logs it.
func Decide(r *http.Request, action Action, resource ...string) (bool, error) {
	markAsked(r.Context())
	about, err := oneResource(resource)
	if err != nil {
		return false, err
	}
	return permissions.Load().ask(r.Context(), subjectOf(r), action, about)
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

type permissionAskedKey struct{}

// watchPermissions gives a request the mark markAsked sets, and nothing in an
// app that registered no decision. One mark for the whole request: a chain
// inside another's - the api's inside the app's middleware - shares it, since
// what the outer one staged is judged when the outer one commits.
func watchPermissions(r *http.Request) (*http.Request, *atomic.Bool) {
	if permissions.Load() == nil {
		return r, nil
	}
	if asked, _ := r.Context().Value(permissionAskedKey{}).(*atomic.Bool); asked != nil {
		return r, asked
	}
	asked := new(atomic.Bool)
	return r.WithContext(context.WithValue(r.Context(), permissionAskedKey{}, asked)), asked
}

func markAsked(ctx context.Context) {
	if asked, _ := ctx.Value(permissionAskedKey{}).(*atomic.Bool); asked != nil {
		asked.Store(true)
	}
}

// keepPrivate takes out of a response everything that says a cache may keep
// it. A CDN reads a header of its own ahead of Cache-Control
// (CDN-Cache-Control, Cloudflare-CDN-Cache-Control, Surrogate-Control), so
// those go by what their name says, not by a list of vendors.
func keepPrivate(h http.Header) {
	for name := range h {
		lower := strings.ToLower(name)
		switch {
		case strings.HasSuffix(lower, "cache-control"), lower == "expires", lower == "surrogate-control",
			lower == strings.ToLower(surrogateKeyHeader), lower == strings.ToLower(cacheTagHeader), lower == strings.ToLower(cdnTagHeader):
			delete(h, name)
		}
	}
	h.Set("Cache-Control", "private, no-store")
}

// --- the render service's question -------------------------------------------------

const (
	permitPath = "/__borgo/permit"
	// the render service saying that a page asked for a permission: the page
	// cache refuses the copy, and the header goes no further than the front
	privateRenderHeader = "X-Borgo-Private"
	maxPermitBody       = 64 << 10
)

type permitQuestion struct {
	Action   string `json:"action"`
	Resource string `json:"resource"`
	// the Cookie header the page's request came with, when an api call has
	// written the session cookie since: the request's own Cookie is then the
	// newer one
	Before *string `json:"before"`
}

type permitAnswer struct {
	Allowed bool `json:"allowed"`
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
		if r.URL.Path != permitPath {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "a permission is asked with POST"})
			return
		}
		var q permitQuestion
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPermitBody)).Decode(&q); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the question is not json"})
			return
		}
		who := renderSubject(r, q.Before)
		// a name nobody declared is the zero Action, which ask refuses
		allowed, err := table.ask(r.Context(), who, table.byName[q.Action], q.Resource)
		if err != nil {
			noteDenied(q.Action, q.Resource, err)
		}
		writeJSON(w, http.StatusOK, permitAnswer{Allowed: allowed, Session: who.ok})
	})
}

// renderSubject is who a render asks for: the session this process stated on
// the page's request (sessionHeader) and the render service hands back. Not
// the cookie: api/middleware.go may have made the request somebody else's
// with WithSession, and the cookie would undo it.
//
// before is set when an api call of the same request wrote the session
// cookie: a sign-in, a sign-out. The statement is then out of date, and the
// cookie is read again - unless the statement was never the cookie's.
func renderSubject(r *http.Request, before *string) Subject {
	stated := Subject{}
	if raw := r.Header.Get(sessionHeader); raw != "" {
		if data, err := base64.RawURLEncoding.DecodeString(raw); err == nil && json.Valid(data) {
			stated = Subject{data: data, ok: true}
		}
	}
	if before == nil {
		return stated
	}
	was := cookieSubject(r, *before)
	if was.ok != stated.ok || string(was.data) != string(stated.data) {
		return stated
	}
	return cookieSubject(r, r.Header.Get("Cookie"))
}

// cookieSubject reads the session a Cookie header holds, and asks CheckSession
func cookieSubject(r *http.Request, cookie string) Subject {
	as := r.Clone(r.Context())
	as.Header.Del("Cookie")
	if cookie != "" {
		as.Header.Set("Cookie", cookie)
	}
	if check := sessionCheck.Load(); check != nil {
		data, ok := checkedSession(as, *check)
		return Subject{data: data, ok: ok}
	}
	envelope, ok := verifiedEnvelope(as)
	if !ok {
		return Subject{}
	}
	return Subject{data: envelope.Data, ok: true}
}
