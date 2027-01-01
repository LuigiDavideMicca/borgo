package borgo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A question nobody could answer is not one that was answered no: it is a
// 503, and what can be told no for good stays a refusal.

func budgets(t *testing.T, limits permissionLimit) {
	t.Helper()
	was := readPermissionEnv
	readPermissionEnv = func() permissionLimit { return limits }
	t.Cleanup(func() { readPermissionEnv = was })
}

func TestWhichNoIsUndecided(t *testing.T) {
	budgets(t, permissionLimit{each: 2 * time.Second, whole: 30 * time.Second, max: 4})
	said := permitLog(t)
	withPermission(t, func(ctx context.Context, who Subject, a Action, on string) (bool, error) {
		if on == "slow" {
			<-ctx.Done()
			return true, nil
		}
		return thingsDecision(ctx, who, a, on)
	}, listThings, eraseThing)
	guarded := func(a Action, r *http.Request, on string) *httptest.ResponseRecorder {
		var wild []string
		if a.on {
			wild = []string{"id"}
			r.SetPathValue("id", on)
		}
		w := httptest.NewRecorder()
		Middleware(Permit(a, wild...)(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "ran") })).ServeHTTP(w, r)
		return w
	}
	for _, c := range []struct {
		name string
		a    Action
		on   string
		open bool
	}{
		{"an error", eraseThing, "error", true},
		{"a panic", eraseThing, "panic", true},
		{"too slow", eraseThing, "slow", true},
		{"a clean no", listThings, "", false},
		{"an action nobody declared", undeclared, "", false},
		{"no id", eraseThing, "", false},
	} {
		for _, user := range []string{"bob", ""} {
			said.Reset()
			w := guarded(c.a, as(user), c.on)
			want, body := 503, `{"error":"unavailable"}`
			if !c.open {
				want, body = 403, `{"error":"forbidden"}`
				if user == "" {
					want, body = 401, `{"error":"unauthenticated"}`
				}
			}
			if w.Code != want || strings.TrimSpace(w.Body.String()) != body || (w.Header().Get("Retry-After") == "1") != c.open {
				t.Errorf("%s, %q: %d %s Retry-After %q", c.name, user, w.Code, w.Body, w.Header().Get("Retry-After"))
			}
			assertPrivate(t, c.name, w.Header())
			if c.open && !strings.Contains(said.String(), "not decided") {
				t.Errorf("%s: logged %q", c.name, said)
			}
			allowed, err := Decide(as(user), c.a, slices.DeleteFunc([]string{c.on}, func(s string) bool { return s == "" })...)
			if allowed || errors.Is(err, ErrUndecided) != c.open {
				t.Errorf("%s: Decide says %v %v", c.name, allowed, err)
			}
		}
	}

	// the same to the render service, and what a client can bring about at
	// will: the ceiling and cookies that leave it open who asks are a no
	ada := signedInAs(t, "ada")
	app := &appMiddleware{wrap: func(n http.Handler) http.Handler { return n }}
	visit(newPages(t, app, nil, func(p *playedRender) {
		ask := func(on ...string) permitAnswer {
			return p.questions(permitQuestions{Questions: []permitQuestion{{"things.delete", on}}}).Answers[0]
		}
		if a := ask("error"); !slices.Equal(a.Undecided, []int{0}) || a.Allowed[0] {
			t.Errorf("an error: %+v", a)
		}
		if a := ask("7"); a.Undecided != nil || !a.Allowed[0] {
			t.Errorf("a yes: %+v", a)
		}
		jars := make([]string, maxJars+1)
		for i := range jars {
			jars[i] = pair(ada)
		}
		for i, sent := range [][]string{jars, {pair(ada), ""}} {
			q := permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}, Changes: i + 1, Cookies: sent}
			if a := p.questions(q).Answers[0]; a.Undecided != nil || a.Allowed[0] {
				t.Errorf("%d jars: %+v", len(sent), a)
			}
		}
		if a := ask("7"); a.Undecided != nil || a.Allowed[0] {
			t.Errorf("over the ceiling: %+v", a)
		}
	}), "GET", "/", ada)
}

func TestAReplayThatCouldNotFinishSaidNothing(t *testing.T) {
	permitLog(t)
	budgets(t, permissionLimit{each: 2 * time.Second, whole: 30 * time.Second, max: 100})
	// who is not signed in may as well: a replay cut short must not turn a
	// visitor into nobody
	withPermission(t, func(_ context.Context, who Subject, _ Action, _ string) (bool, error) { return !who.SignedIn(), nil }, listThings)
	ada := signedInAs(t, "ada")
	for _, c := range []struct {
		name  string
		again func(w http.ResponseWriter, r *http.Request, next http.Handler)
		open  bool
	}{
		{"it hangs", func(_ http.ResponseWriter, r *http.Request, _ http.Handler) { <-r.Context().Done() }, true},
		{"it hangs, and lets somebody else in", func(w http.ResponseWriter, r *http.Request, next http.Handler) {
			<-r.Context().Done()
			r.Header.Del("Cookie")
			next.ServeHTTP(w, r)
		}, true},
		{"it panics", func(http.ResponseWriter, *http.Request, http.Handler) { panic("x") }, true},
		// the one panic nothing answers a 500 for
		{"it gives the answer up", func(http.ResponseWriter, *http.Request, http.Handler) { panic(http.ErrAbortHandler) }, true},
		{"its store is down", func(w http.ResponseWriter, _ *http.Request, _ http.Handler) {
			http.Error(w, "down", http.StatusServiceUnavailable)
		}, true},
		{"it sends the visitor away", func(w http.ResponseWriter, r *http.Request, _ http.Handler) {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
		}, false},
		{"it says nothing", func(http.ResponseWriter, *http.Request, http.Handler) {}, false},
	} {
		app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if IsReplay(r) {
					c.again(w, r, next)
					return
				}
				next.ServeHTTP(w, r)
			})
		}}
		visit(newPages(t, app, nil, func(p *playedRender) {
			// the second is told what the first found out
			for i := range 2 {
				a := p.questions(permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}, Changes: 1}).Answers[0]
				if a.Allowed[0] || (a.Undecided != nil) != c.open {
					t.Errorf("%s, question %d: %+v", c.name, i, a)
				}
			}
		}), "GET", "/", ada)
	}
}

// T4
func TestOneThingAListFailsOn(t *testing.T) {
	budgets(t, permissionLimit{each: 5 * time.Second, whole: 10 * time.Second, max: 1000})
	said := permitLog(t)
	var alone, most, now atomic.Int32
	down := false
	withPermission(t, func(ctx context.Context, who Subject, a Action, on string) (bool, error) {
		alone.Add(1)
		n := now.Add(1)
		defer now.Add(-1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		time.Sleep(time.Millisecond)
		if down {
			return true, errors.New("the store is down")
		}
		if on == "hidden" {
			return false, nil
		}
		return thingsDecision(ctx, who, a, on)
	}, eraseThing)
	HandlePermissionsEach(func(context.Context, Subject, Action, []string) ([]bool, error) {
		return []bool{true, true, true}, errors.New("a row that is no row")
	})
	ada := signedInAs(t, "ada")
	ids := make([]string, 200)
	for i := range ids {
		ids[i] = fmt.Sprint(i)
	}
	visit(newPages(t, nil, nil, func(p *playedRender) {
		a := p.questions(permitQuestions{Questions: []permitQuestion{{"things.delete", []string{"1", "error", "hidden", "4"}}}}).Answers[0]
		if !slices.Equal(a.Allowed, []bool{true, false, false, true}) || !slices.Equal(a.Undecided, []int{1}) {
			t.Errorf("one that fails: %+v", a)
		}
		if a = p.questions(permitQuestions{Questions: []permitQuestion{{"things.delete", ids}}}).Answers[0]; slices.Contains(a.Allowed, false) || a.Undecided != nil {
			t.Errorf("none that fails: %+v", a)
		}
		if most.Load() > decisionsAtOnce {
			t.Errorf("%d at once", most.Load())
		}
		// and a store that is down is not asked two hundred times
		down = true
		alone.Store(0)
		if a = p.questions(permitQuestions{Questions: []permitQuestion{{"things.delete", ids}}}).Answers[0]; slices.Contains(a.Allowed, true) || len(a.Undecided) != len(ids) {
			t.Errorf("all that fail: %+v", a)
		}
		if n := alone.Load(); n > 2*decisionsAtOnce {
			t.Errorf("a store that is down was asked %d times", n)
		}
	}), "GET", "/", ada)
	if !strings.Contains(said.String(), "failed as a list, and each is asked alone: a row that is no row") {
		t.Errorf("logged %q", said)
	}
}

func TestTheTimeOfARequestEndsADecisionThatRuns(t *testing.T) {
	budgets(t, permissionLimit{each: 30 * time.Second, whole: time.Second, max: 1000})
	said := permitLog(t)
	told := make(chan error, 1)
	withPermission(t, func(ctx context.Context, _ Subject, _ Action, _ string) (bool, error) {
		select {
		case <-ctx.Done():
			told <- ctx.Err()
		case <-time.After(20 * time.Second):
			told <- nil
		}
		return true, nil
	}, listThings)
	ada := signedInAs(t, "ada")
	visit(newPages(t, nil, nil, func(p *playedRender) {
		began := time.Now()
		a := p.questions(permitQuestions{Questions: []permitQuestion{{"things.list", []string{""}}}}).Answers[0]
		if took := time.Since(began); took > 10*time.Second || a.Allowed[0] || a.Undecided == nil {
			t.Errorf("after %s: %+v", took, a)
		}
	}), "GET", "/", ada)
	var err error
	select {
	case err = <-told:
	case <-time.After(30 * time.Second):
		t.Fatal("the decision was never asked, or never told")
	}
	if !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(said.String(), permissionBudgetEnv) {
		t.Errorf("told %v, logged %q", err, said)
	}
}
