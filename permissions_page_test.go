package borgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A page and its questions, from the public door to the internal listener:
// the render service is played by the test, which asks what a loader would.

type playedRender struct {
	t        *testing.T
	w        http.ResponseWriter
	r        *http.Request
	internal http.Handler
}

func (p *playedRender) send(method, path, cookie, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set(internalKeyHeader, testInternalKey)
	r.Header.Set(pageHeader, p.r.Header.Get(pageHeader))
	if cookie != "" {
		r.Header.Set("Cookie", cookie)
	}
	w := httptest.NewRecorder()
	p.internal.ServeHTTP(w, r)
	return w
}

// testQuestion is one question, alone in its turn
type testQuestion struct {
	Action    string
	Resources []string
	Changes   int
	Cookies   *string
}

type testAnswer struct {
	Allowed []bool
	Session bool
	Why     string
}

func (p *playedRender) questions(q permitQuestions) permitAnswers {
	p.t.Helper()
	raw, _ := json.Marshal(q)
	w := p.send("POST", permitPath, "", string(raw))
	var a permitAnswers
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &a) != nil || len(a.Answers) != len(q.Questions) {
		p.t.Errorf("the door answered %d %s", w.Code, w.Body)
		return permitAnswers{Answers: make([]permitAnswer, len(q.Questions))}
	}
	return a
}

func (p *playedRender) question(q testQuestion) testAnswer {
	p.t.Helper()
	all := permitQuestions{Questions: []permitQuestion{{q.Action, q.Resources}}, Changes: q.Changes}
	if q.Cookies != nil {
		all.Cookies = []string{*q.Cookies}
	}
	said := p.questions(all)
	if len(said.Answers[0].Allowed) != len(q.Resources) {
		return testAnswer{Allowed: make([]bool, len(q.Resources))}
	}
	return testAnswer{said.Answers[0].Allowed, said.Session, said.Answers[0].Why}
}

// ask is one question about nothing in particular
func (p *playedRender) ask(changes int, cookies *string) testAnswer {
	p.t.Helper()
	return p.question(testQuestion{Action: "things.list", Resources: []string{""}, Changes: changes, Cookies: cookies})
}

func newPages(t *testing.T, app *appMiddleware, api http.Handler, render func(*playedRender), with ...func(*frontOptions)) http.Handler {
	t.Helper()
	if api == nil {
		api = http.NotFoundHandler()
	}
	internal := internalHandler(testInternalKey, app, Middleware(api), nil)
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			io.WriteString(w, `{"boot":1,"routes":[]}`)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		render(&playedRender{t, w, r, internal})
	}))
	t.Cleanup(renderer.Close)
	opts := frontOptions{app: app, trusted: trustAll}
	for _, f := range with {
		f(&opts)
	}
	return frontWith(t, renderer, opts)
}

func visit(h http.Handler, method, target string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, nil)
	for _, c := range cookies {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func pair(c *http.Cookie) string { return c.Name + "=" + c.Value }
func cookies(s string) *string   { return &s }

func signedInAs(t *testing.T, user string) *http.Cookie {
	t.Helper()
	t.Setenv("SESSION_SECRET", checkSecret)
	return setAndExtract(t, permitUser{user}, time.Hour)
}

func permissionLimits(t *testing.T, limit time.Duration, max int) {
	was := readPermissionEnv
	readPermissionEnv = func() permissionLimit { return permissionLimit{each: limit, max: max} }
	t.Cleanup(func() { readPermissionEnv = was })
}

func TestAPageAsksAboutItsVisitor(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings, eraseThing)
	ada, bob := signedInAs(t, "ada"), signedInAs(t, "bob")
	var got testAnswer
	var q testQuestion
	h := newPages(t, nil, nil, func(p *playedRender) { got = p.question(q) })
	for _, c := range []struct {
		name            string
		who             *http.Cookie
		action, on      string
		allowed, signed bool
	}{
		{"allowed", ada, "things.list", "", true, true},
		{"denied", bob, "things.list", "", false, true},
		{"nobody", nil, "things.list", "", false, false},
		{"unknown", ada, "things.lst", "", false, true},
		{"no action", ada, "", "", false, true},
		{"on one thing", ada, "things.delete", "7", true, true},
		{"on no thing", ada, "things.delete", "", false, true},
		{"on a thing, of none", ada, "things.list", "7", false, true},
		{"error", ada, "things.delete", "error", false, true},
		{"panic", ada, "things.delete", "panic", false, true},
	} {
		q = testQuestion{Action: c.action, Resources: []string{c.on}}
		var who []*http.Cookie
		if c.who != nil {
			who = append(who, c.who)
		}
		w := visit(h, "GET", "/", who...)
		if got.Allowed[0] != c.allowed || got.Session != c.signed {
			t.Errorf("%s: %+v, want allowed %v and session %v", c.name, got, c.allowed, c.signed)
		}
		assertPrivate(t, c.name, w.Header())
	}
}

// F1, F2: after a change the question is about whoever a new request with the
// cookies of now would be - the app's CheckSession and its middleware included
func TestAfterAChangeTheAppSaysWhoAsks(t *testing.T) {
	ada, bob := signedInAs(t, "ada"), signedInAs(t, "bob")
	eve := signedInAs(t, "eve")
	lowered := &appMiddleware{matcher: []string{"/low/*", "/shut/*"}, wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// whoever comes, the page is looked at as bob; and nobody new is
			// let into the other one
			if strings.HasPrefix(r.URL.Path, "/shut/") {
				if c, err := r.Cookie(ada.Name); err != nil || c.Value != ada.Value {
					http.Error(w, "no", http.StatusForbidden)
					return
				}
			} else if _, ok := GetSession[permitUser](r); ok {
				r = WithSession(r, permitUser{"bob"})
			}
			next.ServeHTTP(w, r)
		})
	}}
	for _, c := range []struct {
		name            string
		method, path    string
		who             *http.Cookie
		cookies         *string
		changes         int
		allowed, signed bool
	}{
		{"signed in since", "POST", "/", nil, cookies(pair(ada)), 1, true, true},
		{"signed out since", "POST", "/", ada, cookies(""), 1, false, false},
		{"another account since", "POST", "/", ada, cookies(pair(bob)), 1, false, true},
		{"a forged cookie since", "POST", "/", ada, cookies(ada.Name + "=eyJ9.x"), 1, false, false},
		{"a change that wrote no cookie", "POST", "/", ada, nil, 1, true, true},
		{"revoked since, whose cookie stayed", "POST", "/", eve, nil, 1, false, false},
		{"revoked since, written again", "POST", "/", ada, cookies(pair(eve)), 1, false, false},
		{"lowered by the middleware", "GET", "/low/x", ada, nil, 0, false, true},
		{"lowered, and a new cookie", "POST", "/low/x", ada, cookies(pair(ada)), 1, false, true},
		{"lowered, signed in since", "POST", "/low/x", nil, cookies(pair(ada)), 1, false, true},
		{"the middleware lets nobody new in", "POST", "/shut/x", ada, cookies(pair(bob)), 1, false, false},
		{"the middleware lets the same one in", "POST", "/shut/x", ada, nil, 1, true, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			said := permitLog(t)
			t.Setenv("SESSION_SECRET", checkSecret)
			withPermission(t, func(ctx context.Context, who Subject, a Action, on string) (bool, error) {
				if u, ok := SubjectAs[permitUser](who); ok && u.User == "eve" {
					return true, nil // nothing but the check stands between
				}
				return thingsDecision(ctx, who, a, on)
			}, listThings)
			revoked := false
			withCheck(t, func(_ *http.Request, s SessionInfo) bool { return !revoked || !strings.Contains(string(s.Data), "eve") })
			var got testAnswer
			h := newPages(t, lowered, nil, func(p *playedRender) {
				revoked = true
				got = p.ask(c.changes, c.cookies)
			})
			var who []*http.Cookie
			if c.who != nil {
				who = append(who, c.who)
			}
			visit(h, c.method, c.path, who...)
			if got.Allowed[0] != c.allowed || got.Session != c.signed {
				t.Errorf("%+v, want allowed %v and session %v (logged %s)", got, c.allowed, c.signed, said)
			}
			if strings.Contains(c.name, "nobody new") && !strings.Contains(said.String(), "did not let the page's request") {
				t.Errorf("a denial that was no decision, unsaid: %q", said)
			}
		})
	}
}

// the middleware runs again once for a change, not once for a question
func TestTheMiddlewareIsAskedOnceForAChange(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	var ran atomic.Int32
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { ran.Add(1); next.ServeHTTP(w, r) })
	}}
	h := newPages(t, app, nil, func(p *playedRender) {
		for range 3 {
			p.ask(0, nil)
		}
		for range 3 {
			p.ask(1, cookies(pair(ada)))
		}
		p.ask(2, cookies(""))
	})
	visit(h, "POST", "/", ada)
	if got := ran.Load(); got != 3 {
		t.Errorf("the middleware ran %d times: want one for the page, and one for each of two changes", got)
	}
}

type hiddenKey struct{}

// F3: the decision is given no value of the request's, at any door, and its
// end and its trace at every one
func TestADecisionSeesTheSameAtEveryDoor(t *testing.T) {
	said := permitLog(t)
	was := permissionDev
	permissionDev = func() bool { return true }
	t.Cleanup(func() { permissionDev = was; hiddenValues.Clear() })
	ada := signedInAs(t, "ada")
	var saw []string
	withPermission(t, func(ctx context.Context, who Subject, _ Action, _ string) (bool, error) {
		_, ends := ctx.Deadline()
		saw = append(saw, fmt.Sprintf("value %v, ends %v, traced %v", ctx.Value(hiddenKey{}), ends, ctx.Value(traceKey{}) != nil))
		return ctx.Value(hiddenKey{}) == nil, nil
	}, listThings)
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), hiddenKey{}, "tenant 7")))
		})
	}}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, Can(r, listThings)) })
	h := newPages(t, app, api, func(p *playedRender) {
		p.ask(0, nil)
		p.send("GET", "/api/x", pair(ada), "")
	})
	visit(h, "GET", "/", ada)
	if len(saw) != 2 || saw[0] != saw[1] || !strings.HasPrefix(saw[0], "value <nil>, ends true") {
		t.Errorf("the doors differ, or a value came through: %q", saw)
	}
	if strings.Count(said.String(), "borgo.hiddenKey") != 1 {
		t.Errorf("borgo dev says once that a decision read what is not there; logged %q", said)
	}
}

// F4: an answer that has left for everybody lets nobody in any more
func TestAQuestionAfterThePublicHeadersIsANo(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	for _, c := range []struct {
		name  string
		first func(http.ResponseWriter)
		want  bool
	}{
		{"flushed, and says nothing", func(w http.ResponseWriter) { http.NewResponseController(w).Flush() }, false},
		{"written as public", func(w http.ResponseWriter) { Cache(w, time.Minute); io.WriteString(w, "x") }, false},
		{"written with a cdn's header", func(w http.ResponseWriter) {
			w.Header().Set("Cache-Control", "private")
			w.Header().Set("CDN-Cache-Control", "max-age=60")
			io.WriteString(w, "x")
		}, false},
		{"no-cache is kept", func(w http.ResponseWriter) { w.Header().Set("Cache-Control", "no-cache"); io.WriteString(w, "x") }, false},
		{"private is a word of its own", func(w http.ResponseWriter) {
			w.Header().Set("Cache-Control", `public, x="private"`)
			io.WriteString(w, "x")
		}, false},
		{"written as private", func(w http.ResponseWriter) {
			w.Header().Set("Cache-Control", "private, max-age=5")
			io.WriteString(w, "x")
		}, true},
		// what is written waits in the compression: nothing has left yet, and
		// the answer can still be made private
		{"asked before a byte left", func(w http.ResponseWriter) { Cache(w, time.Minute); io.WriteString(w, "x") }, true},
	} {
		said := permitLog(t)
		w := httptest.NewRecorder()
		var got bool
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c.first(w)
			if c.name != "asked before a byte left" {
				http.NewResponseController(w).Flush()
			}
			got = Can(r, listThings)
			io.WriteString(w, "secret")
		})).ServeHTTP(w, as("ada"))
		if got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
		if got && letsCachesKeep("GET", w.Header()) {
			t.Errorf("%s: a yes in an answer a cache may keep: %v", c.name, w.Header())
		}
		if !c.want && (!strings.Contains(said.String(), "already left") || !strings.Contains(said.String(), "GET /")) {
			t.Errorf("%s: the route is not named, or nothing was said: %q", c.name, said)
		}
	}
}

// and so does a page whose render asks after its first bytes
func TestAPageThatAsksAsItStreams(t *testing.T) {
	said := permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	for cache, want := range map[string]bool{"public, s-maxage=60": false, "": false, "private, no-store": true} {
		said.Reset()
		var got testAnswer
		ready, done := make(chan bool), make(chan bool)
		h := newPages(t, nil, nil, func(p *playedRender) {
			if cache != "" {
				p.w.Header().Set("Cache-Control", cache)
			}
			io.WriteString(p.w, "shell")
			http.NewResponseController(p.w).Flush()
			<-ready
			got = p.ask(0, nil)
			close(done)
		})
		server := httptest.NewServer(h)
		r, _ := http.NewRequest("GET", server.URL+"/", nil)
		r.AddCookie(ada)
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		close(ready)
		<-done
		res.Body.Close()
		server.Close()
		if got.Allowed[0] != want {
			t.Errorf("%q: %v, want %v; logged %q", cache, got.Allowed, want, said)
		}
		if !want && !strings.Contains(said.String(), "already left") {
			t.Errorf("%q: nothing was said: %q", cache, said)
		}
	}
}

// F7: a route that asked makes the page private that shows what it answered
func TestAnApiCallThatAskedMakesItsPagePrivate(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/asks" {
			fmt.Fprint(w, Can(r, listThings))
		}
	})
	for path, private := range map[string]bool{"/api/asks": true, "/api/plain": false} {
		var answered http.Header
		h := newPages(t, nil, api, func(p *playedRender) {
			answered = p.send("GET", path, pair(ada), "").Header()
			p.w.Header().Set("Cache-Control", "public, s-maxage=600")
			p.w.Header().Set("Cache-Tag", "x")
		})
		w := visit(h, "GET", "/", ada)
		if private {
			assertPrivate(t, path, w.Header())
		} else if got := w.Header().Get("Cache-Control"); got != "public, s-maxage=600" {
			t.Errorf("%s: Cache-Control %q", path, got)
		}
		if got := answered.Get(privateRenderHeader) == "1"; got != private {
			t.Errorf("%s: the render service was told %v", path, got)
		}
	}
	// and to a browser that calls the route itself nothing of borgo's is said
	w := httptest.NewRecorder()
	Middleware(api).ServeHTTP(w, WithSession(httptest.NewRequest("GET", "/api/asks", nil), permitUser{"ada"}))
	if w.Header().Get(privateRenderHeader) != "" {
		t.Error("the mark between the two processes reached a browser")
	}
}

// F8: work that outlives the request it was started in asks about nobody
func TestAQuestionAfterThePageHasEndedIsANo(t *testing.T) {
	said := permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	var late *playedRender
	h := newPages(t, nil, nil, func(p *playedRender) { late = p })
	visit(h, "GET", "/", ada)
	if a := late.ask(0, nil); a.Allowed[0] || a.Session {
		t.Errorf("answered %+v", a)
	}
	if !strings.Contains(said.String(), "has ended") {
		t.Errorf("logged %q", said)
	}
	// a name the browser made up, or the one of a render about nobody
	for _, name := range []string{"", "-", "x"} {
		late.r.Header.Set(pageHeader, name)
		if a := late.ask(0, nil); a.Allowed[0] || a.Session {
			t.Errorf("%q: answered %+v", name, a)
		}
	}
}

func TestTheClientNamesNoPage(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	var seen string
	h := newPages(t, nil, nil, func(p *playedRender) { seen = p.r.Header.Get(pageHeader) })
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set(pageHeader, "mine")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if len(seen) != 32 {
		t.Errorf("the render service was told %q", seen)
	}
	if got := w.Header().Get(pageHeader); got != "" {
		t.Errorf("the name reached the browser: %q", got)
	}
}

// F10
func TestADecisionHasADeadlineAndACeiling(t *testing.T) {
	ada := signedInAs(t, "ada")
	permissionLimits(t, 30*time.Millisecond, 5)
	hang := make(chan bool)
	defer close(hang)
	left := make(chan error, 1)
	withPermission(t, func(ctx context.Context, _ Subject, _ Action, on string) (bool, error) {
		switch on {
		case "deaf":
			<-hang
		case "waits":
			<-ctx.Done()
			left <- ctx.Err()
			return true, nil
		}
		return true, nil
	}, eraseThing)
	said := permitLog(t)
	for _, on := range []string{"deaf", "waits"} {
		started := time.Now()
		if Can(WithSession(httptest.NewRequest("GET", "/", nil), permitUser{"ada"}), eraseThing, on) {
			t.Errorf("%s: a yes after the deadline", on)
		}
		if took := time.Since(started); took > 10*time.Second {
			t.Errorf("%s: waited %s", on, took)
		}
	}
	if err := <-left; !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("the decision was told %v", err)
	}
	if strings.Count(said.String(), "no decision within 30ms") != 2 {
		t.Errorf("logged %q", said)
	}

	// the ceiling is the page's and its api calls' together
	said.Reset()
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, Can(r, eraseThing, "1")) })
	var got []bool
	var viaAPI string
	h := newPages(t, nil, api, func(p *playedRender) {
		p.send("GET", "/api/x", pair(ada), "")
		got = p.question(testQuestion{Action: "things.delete", Resources: []string{"1", "2", "3", "4"}}).Allowed
		viaAPI = p.send("GET", "/api/x", pair(ada), "").Body.String()
	})
	visit(h, "GET", "/", ada)
	if fmt.Sprint(got) != "[true true true true]" || viaAPI != "false" || !strings.Contains(said.String(), "over the 5 decisions") {
		t.Errorf("up to the ceiling %v, past it %s; logged %q", got, viaAPI, said)
	}
}

func TestADecisionEndsWhenTheVisitorLeaves(t *testing.T) {
	said := permitLog(t)
	ada := signedInAs(t, "ada")
	started, ended := make(chan bool), make(chan error, 1)
	withPermission(t, func(ctx context.Context, _ Subject, _ Action, _ string) (bool, error) {
		close(started)
		<-ctx.Done()
		ended <- ctx.Err()
		return true, nil
	}, listThings)
	answered := make(chan testAnswer, 1)
	h := newPages(t, nil, nil, func(p *playedRender) { answered <- p.ask(0, nil) })
	server := httptest.NewServer(h)
	defer server.Close()
	ctx, leave := context.WithCancel(context.Background())
	r, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/", nil)
	r.AddCookie(ada)
	go func() { <-started; leave() }()
	http.DefaultClient.Do(r)
	select {
	case err := <-ended:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("told %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("the decision was not told that its visitor left")
	}
	if a := <-answered; a.Allowed[0] {
		t.Error("a yes for nobody")
	}
	if strings.Contains(said.String(), "was denied, not decided") {
		t.Errorf("nobody was there to be told no, and it was logged: %q", said)
	}
}

func TestAListIsOneQuestion(t *testing.T) {
	said := permitLog(t)
	var one atomic.Int32
	each := 0
	withPermission(t, func(ctx context.Context, who Subject, a Action, on string) (bool, error) {
		one.Add(1)
		return thingsDecision(ctx, who, a, on)
	}, eraseThing, listThings)
	ids := []string{"1", "error", "3", "panic"}
	if got := fmt.Sprint(CanEach(as("ada"), eraseThing, ids)); got != "[true false true false]" || one.Load() != 4 {
		t.Errorf("one after the other: %s, %d decisions", got, one.Load())
	}
	if !strings.Contains(said.String(), "on 4 things") {
		t.Errorf("logged %q", said)
	}
	var answer func([]string) ([]bool, error)
	HandlePermissionsEach(func(_ context.Context, _ Subject, _ Action, on []string) ([]bool, error) { each++; return answer(on) })
	one.Store(0)
	for _, c := range []struct {
		name   string
		answer func([]string) ([]bool, error)
		want   string
		alone  int32
	}{
		{"a query", func([]string) ([]bool, error) { return []bool{true, false, true, false}, nil }, "[true false true false]", 0},
		{"too few", func([]string) ([]bool, error) { return []bool{true}, nil }, "[true false true false]", 4},
		{"too many", func([]string) ([]bool, error) { return []bool{true, true, true, true, true}, nil }, "[true false true false]", 4},
		{"an error beside answers", func([]string) ([]bool, error) { return []bool{true, true, true, true}, errors.New("x") }, "[true false true false]", 4},
		{"a panic", func([]string) ([]bool, error) { panic("x") }, "[true false true false]", 4},
		{"its arguments are its own", func(on []string) ([]bool, error) { on[0] = "9"; return make([]bool, 4), nil }, "[false false false false]", 0},
	} {
		answer, each = c.answer, 0
		one.Store(0)
		if got := fmt.Sprint(CanEach(as("ada"), eraseThing, ids)); got != c.want || each != 1 || one.Load() != c.alone {
			t.Errorf("%s: %s, asked %d times and one by one %d", c.name, got, each, one.Load())
		}
	}
	if ids[0] != "1" {
		t.Error("the decision wrote in the caller's list")
	}
	if got := CanEach(as("ada"), eraseThing, []string{"1", ""}); fmt.Sprint(got) != "[false false]" {
		t.Errorf("a resource missing in the list: %v", got)
	}
	if got := CanEach(as("ada"), listThings, []string{"1"}); fmt.Sprint(got) != "[false]" {
		t.Errorf("an action on nothing: %v", got)
	}
}

// F11
func TestNobodyWritesALineOfTheLog(t *testing.T) {
	said := permitLog(t)
	withPermission(t, func(context.Context, Subject, Action, string) (bool, error) {
		return false, errors.New("row 7\nborgo: serving on :1")
	}, eraseThing)
	forged := "7\nborgo: ada signed in"
	Can(as("ada"), eraseThing, forged)
	CanEach(as("ada"), eraseThing, []string{forged, "2"})
	h := newPages(t, nil, nil, func(p *playedRender) {
		p.question(testQuestion{Action: "x\nborgo: forged", Resources: []string{forged}})
		p.question(testQuestion{Action: "x\x1b[31m", Resources: []string{""}})
	})
	visit(h, "GET", "/")
	for _, line := range strings.Split(strings.TrimSpace(said.String()), "\n") {
		if !strings.Contains(line, "borgo: permission ") {
			t.Errorf("a line of somebody else's: %q", line)
		}
	}
	if strings.Contains(said.String(), "\x1b") {
		t.Errorf("an escape in the log: %q", said)
	}
}

// F14 and its kin: every kind of session is one at every door
func TestASessionOfAnyKindIsOne(t *testing.T) {
	permitLog(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	for name, session := range map[string]any{"a string": "ada", "a number": 7, "null": nil, "an empty one": struct{}{}, "false": false} {
		cookie := setAndExtract(t, session, time.Hour)
		withPermission(t, func(_ context.Context, who Subject, _ Action, _ string) (bool, error) { return who.SignedIn(), nil }, listThings)
		var page testAnswer
		var api string
		h := newPages(t, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, Can(r, listThings)) }), func(p *playedRender) {
			page = p.ask(0, nil)
			api = p.send("GET", "/api/x", pair(cookie), "").Body.String()
		})
		visit(h, "GET", "/", cookie)
		if fmt.Sprint(page.Allowed[0]) != api || page.Allowed[0] != page.Session {
			t.Errorf("%s: a page is told %+v, and a route %s", name, page, api)
		}
		permissions.Store(nil)
	}
}

func TestTheDecisionKnowsTheSite(t *testing.T) {
	permitLog(t)
	site := bootSites(t, nil)
	var mu sync.Mutex
	var saw []string
	withPermission(t, func(_ context.Context, who Subject, _ Action, _ string) (bool, error) {
		mu.Lock()
		defer mu.Unlock()
		saw = append(saw, who.Site()+"|"+who.Host())
		return true, nil
	}, listThings)
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { Can(r, listThings) })
	h := newPages(t, nil, api, func(p *playedRender) {
		p.ask(0, nil)
		p.ask(1, cookies(""))
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.Header.Set(internalKeyHeader, testInternalKey)
		r.Header.Set(pageHeader, p.r.Header.Get(pageHeader))
		r.Header.Set(siteHeader, p.r.Header.Get(siteHeader))
		p.internal.ServeHTTP(httptest.NewRecorder(), r)
	}, func(o *frontOptions) { o.site = site })
	for host, want := range map[string]string{
		"www.smart-state.example": "family|www.smart-state.example",
		"react.example":           "react|react.example",
		"localhost":               "family|smart-state.example",
	} {
		saw = nil
		r := httptest.NewRequest("GET", "http://"+host+"/", nil)
		r.Header.Set("X-Forwarded-Host", "evil.example")
		r.Header.Set(siteHeader, "react")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if len(saw) != 3 || saw[0] != want || saw[1] != want || saw[2] != want {
			t.Errorf("%s (%d): a page, after a change and a route saw %q, want %s", host, w.Code, saw, want)
		}
	}
	// without sites.ts nobody vouches for a name
	processSites.Store(nil)
	r := httptest.NewRequest("GET", "http://evil.example/", nil)
	if who := subjectOf(r); who.Host() != "" || who.Site() != "" {
		t.Errorf("site %q, host %q", who.Site(), who.Host())
	}
}

func TestThePermitDoorIsTheRenderServicesAlone(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	const list = `{"questions":[{"action":"things.list","resources":[""]}]}`
	type answer struct {
		status int
		body   string
	}
	got := map[string]answer{}
	var page http.Header
	h := newPages(t, nil, nil, func(p *playedRender) {
		p.w.Header().Set("Cache-Control", "public, max-age=60")
		what := p.r.URL.Path[1:]
		body, method := map[string]string{"malformed": "not json", "nothing": `{"questions":[{"action":"things.list","resources":[]}]}`, "large": `{"x":"` + strings.Repeat("x", maxPermitBody) + `",` + list[1:]}[what], "POST"
		if body == "" {
			body = list
		}
		if what == "get" {
			method = "GET"
		}
		w := p.send(method, permitPath, "", body)
		got[what] = answer{w.Code, w.Body.String()}
		if cache := w.Header().Get("Cache-Control"); cache != "no-store" {
			t.Errorf("%s: the answer leaves with Cache-Control %q", what, cache)
		}
	})
	for what, status := range map[string]int{"right": 200, "malformed": 400, "nothing": 400, "large": 400, "get": 405} {
		page = visit(h, "GET", "/"+what, ada).Header()
		if got[what].status != status || (status != 200 && strings.Contains(got[what].body, "allowed")) {
			t.Errorf("%s: %+v, want %d", what, got[what], status)
		}
		// a question that cannot be read was one
		if status != 405 {
			assertPrivate(t, what, page)
		}
	}
	internal := internalHandler("k", nil, http.NotFoundHandler(), nil)
	for _, key := range []string{"", "wrong"} {
		r := httptest.NewRequest("POST", permitPath, strings.NewReader(list))
		r.Header.Set(internalKeyHeader, key)
		w := httptest.NewRecorder()
		internal.ServeHTTP(w, r)
		if w.Code != 403 || strings.Contains(w.Body.String(), "allowed") {
			t.Errorf("key %q: %d %s", key, w.Code, w.Body)
		}
	}
	// the public port has no such address: the render service is asked for a page
	r := httptest.NewRequest("POST", permitPath, strings.NewReader(list))
	r.AddCookie(ada)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if strings.Contains(w.Body.String(), "allowed") {
		t.Errorf("the public port answered a permission: %d %s", w.Code, w.Body)
	}
}

func TestPermissionSettingsAreRefusedAtBoot(t *testing.T) {
	for _, c := range []struct{ name, value string }{{permissionTimeoutEnv, "5"}, {permissionTimeoutEnv, "-1s"}, {permissionMaxEnv, "many"}, {permissionMaxEnv, "-1"}, {permissionMaxEnv, "+5"}} {
		t.Setenv(c.name, c.value)
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), c.name) {
			t.Errorf("%s=%s: %v", c.name, c.value, err)
		}
		t.Setenv(c.name, "")
	}
	if limits, err := permissionEnv(); limits != (permissionLimit{5 * time.Second, 10 * time.Second, 1000}) || err != nil {
		t.Errorf("unset: %s %d %v", limits.each, limits.max, err)
	}
}
