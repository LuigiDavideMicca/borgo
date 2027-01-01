package borgo

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

var (
	listThings  = NewAction("things.list")
	eraseThing  = NewActionOn("things.delete")
	undeclared  = NewAction("things.lst")
	permitUsers = map[string]bool{"ada": true}
)

type permitUser struct {
	User string `json:"user"`
}

// the decision is process state, as the session check is
func withPermission(t *testing.T, decide Permission, actions ...Action) {
	t.Helper()
	permissions.Store(nil)
	HandlePermissions(decide, actions...)
	t.Cleanup(func() { permissions.Store(nil) })
}

// ada may do everything; the resource "error" fails, "panic" panics
func thingsDecision(_ context.Context, who Subject, _ Action, resource string) (bool, error) {
	switch resource {
	case "error":
		return true, errors.New("the store is down")
	case "panic":
		panic("a decision nobody tested")
	}
	user, ok := SubjectAs[permitUser](who)
	return ok && permitUsers[user.User], nil
}

func permitLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var said bytes.Buffer
	was := log.Writer()
	log.SetOutput(&said)
	t.Cleanup(func() { log.SetOutput(was) })
	return &said
}

func as(user string) *http.Request {
	r := httptest.NewRequest("GET", "/", nil)
	if user == "" {
		return r
	}
	return WithSession(r, permitUser{user})
}

func TestWhatIsNotAYesIsANo(t *testing.T) {
	for _, c := range []struct {
		name     string
		user     string
		action   Action
		resource []string
		want     bool
		said     string
	}{
		{"allowed", "ada", listThings, nil, true, ""},
		{"allowed, on one thing", "ada", eraseThing, []string{"7"}, true, ""},
		{"denied", "bob", listThings, nil, false, ""},
		{"nobody", "", listThings, nil, false, ""},
		{"an error beside a true", "ada", eraseThing, []string{"error"}, false, "the store is down"},
		{"a panic", "ada", eraseThing, []string{"panic"}, false, "the decision panicked"},
		{"an action the app does not declare", "ada", undeclared, nil, false, "no such action"},
		{"the zero action", "ada", Action{}, nil, false, "no such action"},
		{"a name of the other kind", "ada", NewAction("things.delete"), nil, false, "no such action"},
		{"no resource", "ada", eraseThing, nil, false, "names none"},
		{"an empty resource", "ada", eraseThing, []string{""}, false, "names none"},
		{"a resource too many", "ada", eraseThing, []string{"7", "8"}, false, "more than one"},
		{"a resource on nothing", "ada", listThings, []string{"7"}, false, "nothing in particular"},
	} {
		t.Run(c.name, func(t *testing.T) {
			said := permitLog(t)
			withPermission(t, thingsDecision, listThings, eraseThing)
			if got := Can(as(c.user), c.action, c.resource...); got != c.want {
				t.Errorf("Can = %v, want %v", got, c.want)
			}
			if c.said == "" && said.Len() > 0 || !strings.Contains(said.String(), c.said) {
				t.Errorf("logged %q, want %q", said, c.said)
			}
		})
	}
	said := permitLog(t)
	if Can(as("ada"), listThings) || !strings.Contains(said.String(), "no decision is registered") {
		t.Errorf("with no decision registered: want a denial that says so, logged %q", said)
	}
}

func TestADecisionIsRegisteredOnceAndWhole(t *testing.T) {
	panics := func(name, want string, f func()) {
		t.Helper()
		defer func() {
			t.Helper()
			if p, _ := recover().(string); !strings.Contains(p, want) {
				t.Errorf("%s: panicked with %q, want %q", name, p, want)
			}
		}()
		f()
	}
	panics("no function", "nil function", func() { HandlePermissions(nil) })
	panics("two of a name", "two actions are named", func() { HandlePermissions(thingsDecision, listThings, NewActionOn("things.list")) })
	panics("a made-up action", "not made with", func() { HandlePermissions(thingsDecision, Action{}) })
	for _, name := range []string{"", "Tasks", "tasks.", ".list", "a b", "tasks..list", "tâches", strings.Repeat("a", 101)} {
		panics(name, "is not an action's name", func() { NewAction(name) })
	}
	panics("no wildcard", "name the wildcard", func() { Permit(eraseThing) })
	panics("a wildcard for nothing", "takes no wildcard", func() { Permit(listThings, "id") })
	panics("a made-up action in a guard", "not made with", func() { Permit(Action{}) })
	withPermission(t, thingsDecision, listThings)
	panics("a second one", "already registered", func() { HandlePermissions(thingsDecision, listThings) })
}

// the door of a route: 401, 403 and the handler, and nothing of an error
func TestPermitGuardsARoute(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings, eraseThing)
	ran := 0
	mux := http.NewServeMux()
	mux.HandleFunc("DELETE /api/things/{id}", Permit(eraseThing, "id")(func(w http.ResponseWriter, r *http.Request) {
		ran++
		// what a handler says to a cache is not its to say of an answer
		// somebody was let through to
		Cache(w, time.Hour)
		for _, name := range cacheWords {
			w.Header().Set(name, "max-age=600")
		}
		writeJSON(w, 200, map[string]string{"deleted": r.PathValue("id")})
	}))
	h := Middleware(mux)
	for _, c := range []struct {
		name, user, id string
		status, ran    int
		body           string
	}{
		{"allowed", "ada", "7", 200, 1, `{"deleted":"7"}`},
		{"denied", "bob", "7", 403, 0, `{"error":"forbidden"}`},
		{"nobody", "", "7", 401, 0, `{"error":"unauthenticated"}`},
		{"error", "ada", "error", 503, 0, `{"error":"unavailable"}`},
		{"error, for nobody", "", "error", 503, 0, `{"error":"unavailable"}`},
		{"panic", "ada", "panic", 503, 0, `{"error":"unavailable"}`},
	} {
		ran = 0
		r := httptest.NewRequest("DELETE", "/api/things/"+c.id, nil)
		if c.user != "" {
			r = WithSession(r, permitUser{c.user})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.status || ran != c.ran || strings.TrimSpace(w.Body.String()) != c.body {
			t.Errorf("%s: %d, handler ran %d times, %s", c.name, w.Code, ran, w.Body)
		}
		assertPrivate(t, c.name, w.Header())
	}
}

// what a cache in front of borgo reads and Cache-Control does not overrule
var cacheWords = []string{"CDN-Cache-Control", "Cloudflare-CDN-Cache-Control", "Vercel-CDN-Cache-Control", "Netlify-CDN-Cache-Control", "Akamai-Cache-Control",
	"Surrogate-Control", "Surrogate-Key", "Edge-Control", "Edge-Cache-Tag", "X-Accel-Expires", "Cache-Tag", "Cache-Tags", "X-Cache-Tags", "CDN-Tag", "xkey", "Expires"}

func assertPrivate(t *testing.T, name string, h http.Header) {
	t.Helper()
	if got := h.Values("Cache-Control"); len(got) != 1 || got[0] != "private, no-store" {
		t.Errorf("%s: Cache-Control %q", name, got)
	}
	for _, kept := range cacheWords {
		if len(h.Values(kept)) > 0 || h[kept] != nil {
			t.Errorf("%s: %s: %s left with a private answer", name, kept, h.Get(kept))
		}
	}
}

// only what asked is made private: an app with a decision still caches the rest
func TestAnAnswerThatDidNotAskKeepsItsHeaders(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	w := httptest.NewRecorder()
	Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		Cache(w, time.Minute)
		io.WriteString(w, "for everybody")
	})).ServeHTTP(w, as("ada"))
	if got := w.Header().Get("Cache-Control"); got != "public, max-age=60" {
		t.Errorf("Cache-Control %q", got)
	}
}

// --- caches ------------------------------------------------------------------------

func TestAPageThatAskedIsNoSharedCopy(t *testing.T) {
	h := http.Header{}
	h.Set(privateRenderHeader, "1")
	if reason := unstorable(200, h, "<html></html>"); !strings.Contains(reason, "permission") {
		t.Errorf("stored, or refused for another reason: %q", reason)
	}
}

func TestThePageOfARenderThatAskedLeavesPrivate(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Cache-Control", "public, s-maxage=600")
		for _, name := range cacheWords {
			w.Header().Set(name, "max-age=600")
		}
		if r.URL.Path == "/asked" {
			w.Header().Set(privateRenderHeader, "1")
		}
		io.WriteString(w, "<html></html>")
	}))
	defer renderer.Close()
	front := frontUnderTest(t, renderer, false)
	get := func(path string) http.Header {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w.Header()
	}
	assertPrivate(t, "a page that asked", get("/asked"))
	if got := get("/open").Get("Cache-Control"); got != "public, s-maxage=600" {
		t.Errorf("a page that did not ask: %q", got)
	}
}

// what api/middleware.go stages ahead of the page is part of the answer too
func TestWhatAMiddlewareStagedForACacheIsTakenBack(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	h := recoverMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("CDN-Cache-Control", "max-age=600")
		Cache(w, time.Hour)
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			Can(r, listThings)
			io.WriteString(w, "ada's")
		})).ServeHTTP(w, r)
	}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, as("ada"))
	assertPrivate(t, "middleware", w.Header())
}

// the mark is on a copy of the request, and the pattern the mux matched is
// written on that copy: the front counts and logs the route by it
func TestAnAppThatDecidesPermissionsIsStillCountedByRoute(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/things/{id}", func(http.ResponseWriter, *http.Request) {})
	r := httptest.NewRequest("GET", "/api/things/7", nil)
	recoverMiddleware(mux).ServeHTTP(httptest.NewRecorder(), r)
	if r.Pattern != "GET /api/things/{id}" {
		t.Errorf("pattern %q", r.Pattern)
	}
}
