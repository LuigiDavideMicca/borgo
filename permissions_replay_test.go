package borgo

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Who asks after a change: the page's request made again. The rule is that
// nobody gains, within one response, a right that neither the request as it
// came nor the same request made with the cookies of now has.

func askJars(p *playedRender, changes int, jars ...string) testAnswer {
	said := p.questions(permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}, Changes: changes, Cookies: jars})
	if len(said.Answers[0].Allowed) != 1 {
		return testAnswer{Allowed: []bool{false}}
	}
	return testAnswer{said.Answers[0].Allowed, said.Session, said.Answers[0].Why}
}

func onlyAda(_ context.Context, who Subject, _ Action, _ string) (bool, error) {
	u, ok := SubjectAs[permitUser](who)
	return ok && u.User == "ada", nil
}

// S1: a middleware that lowers the visitor by something of the request lowers
// it the same after every api call
func TestNobodyGainsARightWithinAResponse(t *testing.T) {
	ada := signedInAs(t, "ada")
	raised := func(r *http.Request, name string) bool { _, err := r.Cookie(name); return err == nil }
	rules := map[string]func(r *http.Request) bool{
		"by method":            func(r *http.Request) bool { return r.Method == "GET" },
		"by content type":      func(r *http.Request) bool { return r.Header.Get("Content-Type") == "" },
		"by borgo's own mark":  func(r *http.Request) bool { return r.Header.Get("X-Borgo-Action") == "" },
		"by a header of its":   func(r *http.Request) bool { return r.Header.Get("X-Kiosk") == "" },
		"by query":             func(r *http.Request) bool { return r.URL.RawQuery == "" },
		"by method and cookie": func(r *http.Request) bool { return r.Method == "GET" || raised(r, "elevate") },
		"by cookie":            func(r *http.Request) bool { return !raised(r, "guest") },
	}
	for name, high := range rules {
		for _, method := range []string{"POST", "PUT", "DELETE", "GET", "HEAD"} {
			for _, now := range []string{pair(ada), pair(ada) + "; elevate=1", pair(ada) + "; guest=1", ""} {
				permitLog(t)
				t.Setenv("SESSION_SECRET", checkSecret)
				withPermission(t, onlyAda, listThings)
				app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
					return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if _, ok := GetSession[permitUser](r); ok && !high(r) {
							r = WithSession(r, permitUser{"bob"})
						}
						next.ServeHTTP(w, r)
					})
				}}
				var before, after bool
				h := newPages(t, app, nil, func(p *playedRender) {
					before = p.ask(0, nil).Allowed[0]
					p.send("POST", "/api/anything", pair(ada), "")
					after = askJars(p, 2, now).Allowed[0]
				})
				request := func(cookie string) bool {
					r, _ := http.NewRequest(method, "http://example.com/x?tab=1", strings.NewReader("a=1"))
					r.RemoteAddr, r.RequestURI = "192.0.2.1:1", "/x?tab=1"
					for k, v := range map[string]string{"Content-Type": "application/x-www-form-urlencoded", "X-Borgo-Action": "1", "X-Kiosk": "1", "Cookie": cookie} {
						if v != "" {
							r.Header.Set(k, v)
						}
					}
					before = false
					h.ServeHTTP(discard(), r)
					return before
				}
				original := request(pair(ada))
				gained := after
				if again := request(now); gained && !original && !again {
					t.Errorf("%s, %s, cookies %.20q: a yes that neither this request nor its next has", name, method, now)
				}
			}
		}
	}
}

func discard() http.ResponseWriter { return &unheardWriter{h: http.Header{}} }

// the request that is made again is the page's own
func TestAReplayIsThePagesRequestWithNoBody(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	var saw []string
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if IsReplay(r) {
				body, _ := io.ReadAll(r.Body)
				_, ends := r.Context().Deadline()
				saw = append(saw, r.Method, r.URL.String(), r.Header.Get("Content-Type"), r.Header.Get("X-Borgo-Action"), r.Header.Get("Cookie"), string(body), fmt.Sprint(r.ContentLength, " ends ", ends))
			}
			next.ServeHTTP(w, r)
		})
	}}
	h := newPages(t, app, nil, func(p *playedRender) { p.ask(1, cookies(pair(ada))) })
	r, _ := http.NewRequest("POST", "/x?tab=1", strings.NewReader("a=1"))
	r.RemoteAddr = "192.0.2.1:1"
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.Header.Set("X-Borgo-Action", "1")
	h.ServeHTTP(discard(), r)
	if want := []string{"POST", "/x?tab=1", "application/x-www-form-urlencoded", "1", pair(ada), "", "0 ends true"}; !slices.Equal(saw, want) {
		t.Errorf("made again as %q, want %q", saw, want)
	}
}

// a middleware that hangs on the replay is a no, and not a page that hangs
func TestAReplayEnds(t *testing.T) {
	said := permitLog(t)
	permissionLimits(t, 80*time.Millisecond, 1000)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	heard := make(chan error, 1)
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if IsReplay(r) {
				select {
				case <-r.Context().Done():
					heard <- r.Context().Err()
				case <-time.After(5 * time.Second):
					heard <- nil
				}
				return
			}
			next.ServeHTTP(w, r)
		})
	}}
	var got testAnswer
	began := time.Now()
	visit(newPages(t, app, nil, func(p *playedRender) { got = p.ask(1, nil) }), "GET", "/", ada)
	if got.Allowed[0] || time.Since(began) > 3*time.Second {
		t.Errorf("%+v after %s", got, time.Since(began))
	}
	if err := <-heard; !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("the middleware's context did not end with the question: %v", err)
	}
	if !strings.Contains(said.String(), permissionTimeoutEnv) {
		t.Errorf("logged %q", said)
	}
}

// what the middleware answers on a replay is not the page's: neither public
// headers nor a question of its own reach the page's answer
func TestAReplayAnswersNobody(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if IsReplay(r) {
				w.Header().Set("Cache-Control", "public, max-age=60")
				w.Header().Set("Set-Cookie", "replayed=1")
				// what an answer that is a stream may do is not the page's either
				w.Header().Set("Content-Type", "text/event-stream")
				http.NewResponseController(w).Flush()
			}
			next.ServeHTTP(w, r)
		}))
	}}
	permissionLimits(t, time.Second, 3)
	var got []bool
	w := visit(newPages(t, app, nil, func(p *playedRender) {
		for i := range 5 {
			got = append(got, p.ask(i+1, nil).Allowed[0])
		}
	}), "GET", "/", ada)
	if !slices.Equal(got, []bool{true, true, true, false, false}) {
		t.Errorf("the replay's headers were taken for the page's: %v", got)
	}
	if w.Header().Get("Set-Cookie") != "" {
		t.Errorf("a replay wrote %v", w.Header())
	}
	assertPrivate(t, "the page", w.Header())
}

// S2: where only the browser knows what it holds, a yes needs every case to
// be about the same person
func TestACookieNobodyCanTell(t *testing.T) {
	ada, bob := signedInAs(t, "ada"), signedInAs(t, "bob")
	many := make([]string, maxJars+1)
	for i := range many {
		many[i] = pair(ada)
	}
	for _, c := range []struct {
		name  string
		jars  []string
		want  bool
		login bool
		said  string
	}{
		{"one", []string{pair(ada)}, true, true, ""},
		{"the same person in each", []string{pair(ada) + "; theme=dark", "theme=light; " + pair(ada)}, true, true, ""},
		{"another person in one", []string{pair(ada), pair(bob)}, false, false, "only the browser knows"},
		{"nobody in one", []string{pair(ada), "x=1"}, false, false, "only the browser knows"},
		{"too many to try", many, false, false, "so many cookies"},
		{"none that could be", []string{}, false, false, "so many cookies"},
	} {
		said := permitLog(t)
		t.Setenv("SESSION_SECRET", checkSecret)
		withPermission(t, thingsDecision, listThings)
		var got testAnswer
		visit(newPages(t, nil, nil, func(p *playedRender) {
			all := permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}, Changes: 1, Cookies: c.jars}
			if len(c.jars) == 0 {
				w := p.send("POST", permitPath, "", `{"questions":[{"action":"things.list","resources":[""]}],"changes":1,"cookies":[]}`)
				got = testAnswer{Allowed: []bool{!strings.Contains(w.Body.String(), "false")}}
				return
			}
			a := p.questions(all)
			got = testAnswer{a.Answers[0].Allowed, a.Session, ""}
		}), "GET", "/", ada)
		if got.Allowed[0] != c.want || got.Session != c.login {
			t.Errorf("%s: %+v", c.name, got)
		}
		if !strings.Contains(said.String(), c.said) {
			t.Errorf("%s: logged %q", c.name, said)
		}
	}
}

// S3: Go counts an api call as it comes in and as it is done, the page's and
// one that names no page; and while one runs nothing is remembered
func TestAnApiCallIsCountedAtBothEnds(t *testing.T) {
	ada := signedInAs(t, "ada")
	for _, named := range []bool{true, false} {
		t.Run(fmt.Sprint("named ", named), func(t *testing.T) {
			permitLog(t)
			t.Setenv("SESSION_SECRET", checkSecret)
			withPermission(t, thingsDecision, listThings)
			var ended atomic.Bool
			withCheck(t, func(*http.Request, SessionInfo) bool { return !ended.Load() })
			started, end, gone, slow := make(chan bool), make(chan bool), make(chan bool), make(chan bool)
			api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(started)
				<-end
				ended.Store(true)
				close(gone)
				<-slow
			})
			app := &appMiddleware{wrap: func(next http.Handler) http.Handler { return next }}
			var got []bool
			h := newPages(t, app, api, func(p *playedRender) {
				ask := func() { got = append(got, p.ask(0, nil).Allowed[0]) }
				ask()
				done := make(chan bool)
				go func() {
					defer close(done)
					q := p
					if !named {
						q = &playedRender{p.t, p.w, &http.Request{Header: http.Header{}}, p.internal}
					}
					q.send("POST", "/api/slowend", pair(ada), "")
				}()
				<-started
				ask()
				end <- true
				<-gone
				// ended, and the handler is still running
				ask()
				close(slow)
				<-done
				ask()
			})
			visit(h, "POST", "/", ada)
			if want := []bool{true, true, false, false}; !slices.Equal(got, want) {
				t.Errorf("named %v: %v, want %v", named, got, want)
			}
		})
	}
}

// S4: one turn's questions are one call and one look at who asks, and what a
// request may spend is counted for all of it
func TestTheDecisionsOfOneRequestShareATime(t *testing.T) {
	said := permitLog(t)
	budgets(t, permissionLimit{each: 100 * time.Millisecond, whole: 250 * time.Millisecond, max: 1000})
	var most, now, slow atomic.Int32
	withPermission(t, func(ctx context.Context, _ Subject, _ Action, on string) (bool, error) {
		n := now.Add(1)
		defer now.Add(-1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		if on == "slow" {
			slow.Add(1)
			<-ctx.Done()
			return true, nil
		}
		if on == "nap" {
			time.Sleep(30 * time.Millisecond)
		}
		return true, nil
	}, listThings, eraseThing)
	ada := signedInAs(t, "ada")
	var answers []testAnswer
	asked := make(chan bool)
	list := make([]string, 60)
	for i := range list {
		list[i] = "nap"
	}
	h := newPages(t, nil, nil, func(p *playedRender) {
		defer close(asked)
		for range 10 {
			answers = append(answers, p.question(testQuestion{Action: "things.delete", Resources: []string{"slow"}}))
		}
		answers = append(answers, p.ask(0, nil))
	})
	visit(h, "GET", "/", ada)
	<-asked
	for i, a := range answers {
		if a.Allowed[0] {
			t.Errorf("question %d was a yes", i)
		}
	}
	// in 250 ms no more than three of 100 ms begin, however slow the machine
	if slow.Load() > 3 || !strings.Contains(said.String(), permissionBudgetEnv) {
		t.Errorf("of ten that hang %d were taken; logged %q", slow.Load(), said)
	}
	budgets(t, permissionLimit{each: 20 * time.Second, whole: 20 * time.Second, max: 1000})
	// side by side they spend it once, and a few at a time
	var many testAnswer
	visit(newPages(t, nil, nil, func(p *playedRender) { many = p.question(testQuestion{Action: "things.delete", Resources: list}) }), "GET", "/", ada)
	if slices.Contains(many.Allowed, false) || most.Load() > decisionsAtOnce || most.Load() < 2 {
		t.Errorf("%d at once: %v", most.Load(), many.Allowed)
	}
	// two lists asked beside each other share the few
	most.Store(0)
	visit(newPages(t, nil, nil, func(p *playedRender) {
		p.questions(permitQuestions{Questions: []permitQuestion{{"things.delete", list}, {"things.delete", list}}})
	}), "GET", "/", ada)
	if most.Load() > decisionsAtOnce {
		t.Errorf("two lists: %d at once", most.Load())
	}
	// one that hangs is a no about itself
	budgets(t, permissionLimit{each: 600 * time.Millisecond, whole: 20 * time.Second, max: 1000})
	var mixed testAnswer
	visit(newPages(t, nil, nil, func(p *playedRender) {
		mixed = p.question(testQuestion{Action: "things.delete", Resources: []string{"a", "slow", "b"}})
	}), "GET", "/", ada)
	if !slices.Equal(mixed.Allowed, []bool{true, false, true}) {
		t.Errorf("%v", mixed.Allowed)
	}
}

// a call the render service knows of and Go has not seen come in yet
func TestNothingIsRememberedWhileACallIsOnItsWay(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	var ended atomic.Bool
	withCheck(t, func(*http.Request, SessionInfo) bool { return !ended.Load() })
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler { return next }}
	var got []bool
	visit(newPages(t, app, nil, func(p *playedRender) {
		ask := func(moving bool) {
			said := p.questions(permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}, Changes: 1, Moving: moving})
			got = append(got, said.Answers[0].Allowed[0])
		}
		ask(false)
		ended.Store(true)
		// nothing was sent since, so nobody is asked again; and then something was
		ask(false)
		ask(true)
	}), "POST", "/", ada)
	if !slices.Equal(got, []bool{true, true, false}) {
		t.Errorf("%v", got)
	}
}

func TestOneTurnIsOneLookAtWhoAsks(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings, eraseThing)
	ada := signedInAs(t, "ada")
	var replays atomic.Int32
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if IsReplay(r) {
				replays.Add(1)
			}
			next.ServeHTTP(w, r)
		})
	}}
	var said permitAnswers
	visit(newPages(t, app, nil, func(p *playedRender) {
		said = p.questions(permitQuestions{Changes: 1, Moving: true, Questions: []permitQuestion{
			{"things.list", []string{""}}, {"things.delete", []string{"1", "2"}}, {"nope", []string{"1"}},
		}})
	}), "POST", "/", ada)
	if got := fmt.Sprint(said.Answers); got != "[{[true] [] } {[true true] [] } {[false] [] }]" || !said.Session || replays.Load() != 1 {
		t.Errorf("%s, session %v, %d replays", got, said.Session, replays.Load())
	}
}

// S5: a replay is nobody's request: borgo's own limiter does not count it,
// and a middleware that rotates a token can leave it alone
func TestAReplayIsNotCounted(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	limit := Limit(2, time.Hour, func(*http.Request) string { return "k" })
	tokens, spent := map[string]bool{"once": true}, atomic.Int32{}
	var mu sync.Mutex
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return limit(func(w http.ResponseWriter, r *http.Request) {
			if !IsReplay(r) {
				mu.Lock()
				if tokens["once"] {
					delete(tokens, "once")
					spent.Add(1)
				}
				mu.Unlock()
			}
			next.ServeHTTP(w, r)
		})
	}}
	var got []bool
	h := newPages(t, app, nil, func(p *playedRender) {
		for i := range 5 {
			got = append(got, p.ask(i+1, nil).Allowed[0])
		}
	})
	r, _ := http.NewRequest("GET", "/", nil)
	r.RemoteAddr = "192.0.2.1:1"
	r.AddCookie(ada)
	// a client that says it is one is a visitor as any other
	for _, name := range []string{"X-Borgo-Replay", "X-Borgo-Page", "X-Replay"} {
		r.Header.Set(name, "1")
	}
	h.ServeHTTP(discard(), r)
	if !slices.Equal(got, []bool{true, true, true, true, true}) || spent.Load() != 1 {
		t.Errorf("%v, the token spent %d times", got, spent.Load())
	}
	if w := visit(h, "GET", "/", ada); w.Code != 200 {
		t.Errorf("the second visit: %d", w.Code)
	}
	if w := visit(h, "GET", "/", ada); w.Code != 429 {
		t.Errorf("the third visit: %d, want the limit", w.Code)
	}
}

// S6: said in production, once on each route
func TestARuleOnWhatADecisionIsNotGivenIsSaid(t *testing.T) {
	said := permitLog(t)
	hiddenValues.Clear()
	hiddenCount.Store(0)
	t.Cleanup(hiddenValues.Clear)
	withPermission(t, func(ctx context.Context, _ Subject, _ Action, _ string) (bool, error) {
		return ctx.Value(hiddenKey{}) == nil, nil
	}, listThings)
	mux := http.NewServeMux()
	ask := func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, Can(r, listThings)) }
	mux.HandleFunc("GET /api/a/{id}", ask)
	mux.HandleFunc("GET /api/b", ask)
	for _, path := range []string{"/api/a/1", "/api/a/2", "/api/b", "/api/b"} {
		r := as("ada")
		r.URL.Path = path
		mux.ServeHTTP(discard(), r.WithContext(context.WithValue(watchedContext(r), hiddenKey{}, 1)))
	}
	if n := strings.Count(said.String(), "refuses nobody"); n != 2 || !strings.Contains(said.String(), "GET /api/a/{id}") || !strings.Contains(said.String(), "GET /api/b") {
		t.Errorf("said %d times: %q", n, said)
	}
}

func watchedContext(r *http.Request) context.Context {
	r, _ = watchPermissions(r)
	return r.Context()
}

// S8, and the streams nobody keeps
func TestWhichEventStreamsACacheKeeps(t *testing.T) {
	for said, kept := range map[string]bool{
		"":                          false,
		"no-cache":                  false,
		"max-age=0":                 false,
		"public":                    true,
		"Public, no-cache":          true,
		"s-maxage=1":                true,
		"max-age=60":                true,
		`max-age="60"`:              true,
		"no-transform, max-age=060": true,
		"private, max-age=60":       false,
		"no-store, public":          false,
	} {
		h := http.Header{"Content-Type": {"text/event-stream"}}
		if said != "" {
			h.Set("Cache-Control", said)
		}
		if got := letsCachesKeep("GET", h); got != kept {
			t.Errorf("%q: kept %v", said, got)
		}
	}
	for value, kept := range map[string]bool{"0": false, "-1": false, "Fri, 01 Jan 2100 00:00:00 GMT": true} {
		if got := letsCachesKeep("GET", http.Header{"Content-Type": {"text/event-stream"}, "Expires": {value}}); got != kept {
			t.Errorf("Expires %s: kept %v", value, got)
		}
	}
}

// S10: an app that wrote its rules twice hears in dev that they differ
func TestTheTwoFormsOfADecisionAreCompared(t *testing.T) {
	was := permissionDev
	t.Cleanup(func() { permissionDev = was; hiddenValues.Clear() })
	for _, dev := range []bool{true, false} {
		for _, ids := range [][]string{{"1"}, {"1", "2"}} {
			for _, same := range []bool{true, false} {
				said := permitLog(t)
				hiddenValues.Clear()
				permissionDev = func() bool { return dev }
				withPermission(t, func(context.Context, Subject, Action, string) (bool, error) { return true, nil }, eraseThing)
				HandlePermissionsEach(func(_ context.Context, _ Subject, _ Action, ids []string) ([]bool, error) {
					out := make([]bool, len(ids))
					for i := range out {
						out[i] = same
					}
					return out, nil
				})
				got := CanEach(as("ada"), eraseThing, ids)
				if want := len(ids) == 1 || same; got[0] != want {
					t.Errorf("%v: %v", ids, got)
				}
				if spoke := strings.Contains(said.String(), "have to agree"); spoke != (dev && !same) {
					t.Errorf("dev %v, %v, same %v: logged %q", dev, ids, same, said)
				}
			}
		}
	}
}

// S11, and the headers of borgo's own no handler of the app's reads
func TestAnApiHandlerSeesNoKeyAndNoPage(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	var saw http.Header
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { saw = r.Header.Clone() })
	visit(newPages(t, nil, api, func(p *playedRender) { p.send("GET", "/api/x", "", "") }), "GET", "/")
	for _, name := range []string{internalKeyHeader, pageHeader, sessionHeader, peerHeader} {
		if v := saw.Get(name); v != "" {
			t.Errorf("%s reached the handler: %q", name, v)
		}
	}
}

// a stream asks for as long as it is open, over the ceiling and the time of
// a request that ends; a list is as many questions as it has things
func TestWhatTheCeilingCounts(t *testing.T) {
	permitLog(t)
	was := readPermissionEnv
	// the time of a request is short for the stream alone: a list that is over
	// its ceiling is refused for the ceiling, and not for a slow machine
	whole := time.Minute
	readPermissionEnv = func() permissionLimit {
		return permissionLimit{each: 10 * time.Second, whole: whole, max: 5}
	}
	t.Cleanup(func() { readPermissionEnv = was })
	withPermission(t, func(context.Context, Subject, Action, string) (bool, error) {
		time.Sleep(5 * time.Millisecond)
		return true, nil
	}, listThings, eraseThing)
	for _, stream := range []bool{true, false} {
		if whole = time.Minute; stream {
			whole = 40 * time.Millisecond
		}
		var yes int
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", map[bool]string{true: "text/event-stream", false: "text/plain"}[stream])
			w.Header().Set("Cache-Control", "no-store")
			http.NewResponseController(w).Flush()
			for range 20 {
				if Can(r, listThings) {
					yes++
				}
			}
		})).ServeHTTP(discard(), as("ada"))
		if stream && yes != 20 || !stream && yes != 5 {
			t.Errorf("stream %v: %d of 20", stream, yes)
		}
	}
	var first, second []bool
	Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		first = CanEach(r, eraseThing, []string{"1", "2", "3"})
		second = CanEach(r, eraseThing, []string{"4", "5", "6"})
	})).ServeHTTP(discard(), as("ada"))
	if !slices.Equal(first, []bool{true, true, true}) || !slices.Equal(second, []bool{false, false, false}) {
		t.Errorf("two lists of three with a ceiling of five: %v %v", first, second)
	}
}

// where no middleware covers the page, the first question reads the session
// again as well: it may have been ended before it was asked
func TestAPostNoMiddlewareCoversReadsTheSessionAgain(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	ada := signedInAs(t, "ada")
	var ended atomic.Bool
	withCheck(t, func(*http.Request, SessionInfo) bool { return !ended.Load() })
	var got testAnswer
	visit(newPages(t, nil, nil, func(p *playedRender) { ended.Store(true); got = p.ask(0, nil) }), "POST", "/", ada)
	if got.Allowed[0] || got.Session {
		t.Errorf("%+v about a session that has ended", got)
	}
}

// a host the front did not decide by is not the site's
func TestTheHostOfAnotherSiteIsNotThisOnes(t *testing.T) {
	bootSites(t, nil)
	r, _ := http.NewRequest("GET", "http://react.example/", nil)
	if got := siteHost(withSiteID(r, "react")); got != "react.example" {
		t.Errorf("its own: %q", got)
	}
	if got := siteHost(withSiteID(r, "family")); got != "smart-state.example" {
		t.Errorf("another site's name came through: %q", got)
	}
}

// a socket and a stream ask while they are open, each time about the session
// as it is then; under Serve's own chain
func TestAnOpenConnectionAsks(t *testing.T) {
	permitLog(t)
	was := readPermissionEnv
	readPermissionEnv = func() permissionLimit {
		return permissionLimit{each: time.Second, whole: 20 * time.Millisecond, max: 3}
	}
	t.Cleanup(func() { readPermissionEnv = was })
	var may atomic.Bool
	may.Store(true)
	withPermission(t, func(_ context.Context, who Subject, _ Action, _ string) (bool, error) {
		time.Sleep(2 * time.Millisecond)
		return who.SignedIn() && may.Load(), nil
	}, listThings)
	ada := signedInAs(t, "ada")
	ask := make(chan bool)
	handler := func(w http.ResponseWriter, r *http.Request) {
		var send func(string)
		if r.URL.Path == "/ws" {
			// a socket's 101 is no answer a cache keeps, whatever was staged
			w.Header().Set("Cache-Control", "public, max-age=60")
			w.Header().Set("Upgrade", "websocket")
			w.Header().Set("Connection", "Upgrade")
			w.WriteHeader(http.StatusSwitchingProtocols)
			conn, rw, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			send = func(s string) { rw.WriteString(s + "\n"); rw.Flush() }
		} else {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			send = func(s string) { io.WriteString(w, s+"\n"); http.NewResponseController(w).Flush() }
		}
		send("open")
		for range ask {
			send(fmt.Sprint(Can(r, listThings)))
		}
	}
	server := httptest.NewServer(Middleware(http.HandlerFunc(handler)))
	defer server.Close()
	for _, path := range []string{"/ws", "/events"} {
		may.Store(true)
		conn, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: x\r\nCookie: %s\r\n\r\n", path, pair(ada))
		in := bufio.NewScanner(conn)
		next := func() string {
			for in.Scan() {
				if s := in.Text(); s == "open" || s == "true" || s == "false" {
					return s
				}
			}
			t.Fatalf("%s ended: %v", path, in.Err())
			return ""
		}
		next()
		var got []string
		for i := range 40 {
			may.Store(i < 39)
			ask <- true
			got = append(got, next())
		}
		if slices.Contains(got[:39], "false") || got[39] != "false" {
			t.Errorf("%s: %v", path, got)
		}
		conn.Close()
		if path == "/ws" {
			close(ask)
			ask = make(chan bool)
		}
	}
	close(ask)
}
