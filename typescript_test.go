package borgo

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// a front with one route of TypeScript of each kind beside a Go one, before a
// render service that is the test's own
func tsFront(t *testing.T, opts frontOptions, timeout time.Duration, render http.HandlerFunc) http.Handler {
	t.Helper()
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/go", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, 1) })
	mux.HandleFunc("GET /api/open/{id}", TypeScript(TypeScriptRoute{Declared: "GET /api/open/{id}"}))
	mux.HandleFunc("POST /api/in/{a}/{rest...}", TypeScript(TypeScriptRoute{Declared: "POST /api/in/{a}/{rest...} session=required body=64", Session: true, MaxBody: 64}))
	server := httptest.NewServer(render)
	t.Cleanup(server.Close)
	u, _ := url.Parse(server.URL)
	t.Cleanup(func() {
		typeScript.Store(nil)
		typeScriptRoutes.Clear()
	})
	return newFrontHandler(Middleware(mux), opts, u, testInternalKey, timeout)
}

func tsAnswer(w http.ResponseWriter, body string) {
	w.Header().Set(typeScriptHeader, "1")
	io.WriteString(w, body)
}

func tsGet(h http.Handler, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
	return w
}

// what the render service is told is what this process knows, and nothing the
// client wrote but the body
func TestTypeScriptRouteIsAskedForByItsLine(t *testing.T) {
	var got *http.Request
	var body string
	front := tsFront(t, frontOptions{trusted: trustAll}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got, body = r, string(b)
		w.Header().Set("Set-Cookie", "stolen=1")
		w.Header().Set("X-Internal", "1")
		tsAnswer(w, `{"id":7}`)
	})
	signed := httptest.NewRecorder()
	if err := SetSession(signed, map[string]string{"user": "ada"}, time.Hour); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/in/a%2Fb/c%20d/e?route=GET+/api/go&p.a=forged", strings.NewReader(`{"title":"a"}`))
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.Header.Set("Cookie", strings.SplitN(signed.Header().Get("Set-Cookie"), ";", 2)[0])
	r.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	for _, name := range []string{"Authorization", "X-Anything", sessionHeader, tenantHeader} {
		r.Header.Set(name, "the client's")
	}
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if w.Code != 200 || w.Body.String() != `{"id":7}` || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("%d %s %v", w.Code, w.Body, w.Header())
	}
	if w.Header().Get("Set-Cookie") != "" || w.Header().Get("X-Internal") != "" || w.Header().Get(typeScriptHeader) != "" {
		t.Errorf("a header of the render service's went on: %v", w.Header())
	}
	want := url.Values{"route": {"POST /api/in/{a}/{rest...} session=required body=64"}, "at": {"/api/in/a%2Fb/c%20d/e"}, "p.a": {"a/b"}, "p.rest": {"c d/e"}}
	if got.Method != "POST" || got.URL.Path != typeScriptPath || got.URL.Query().Encode() != want.Encode() || body != `{"title":"a"}` {
		t.Errorf("asked %s %s with %q", got.Method, got.URL, body)
	}
	if got.Header.Get(internalKeyHeader) != testInternalKey {
		t.Error("without the key")
	}
	if s := got.Header.Get(sessionHeader); s != "eyJ1c2VyIjoiYWRhIn0" {
		t.Errorf("session: %q", s)
	}
	if p := got.Header.Get("traceparent"); !strings.HasPrefix(p, "00-0af7651916cd43dd8448eb211c80319c-") || strings.Contains(p, "b7ad6b7169203331") {
		t.Errorf("traceparent: %q", p)
	}
	for _, name := range []string{"Authorization", "X-Anything", "Cookie", tenantHeader} {
		if got.Header.Get(name) != "" {
			t.Errorf("%s went on: %q", name, got.Header.Get(name))
		}
	}
}

func TestTypeScriptRouteRefusesBeforeTheRenderServiceIsAsked(t *testing.T) {
	var asked atomic.Int32
	front := tsFront(t, frontOptions{trusted: trustAll}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		tsAnswer(w, "1")
	})
	signed := httptest.NewRecorder()
	SetSession(signed, map[string]string{"user": "ada"}, time.Hour)
	cookie := strings.SplitN(signed.Header().Get("Set-Cookie"), ";", 2)[0]
	for _, c := range []struct {
		name, method, path, kind, body, cookie string
		length                                 int64
		want                                   int
	}{
		{"no session", "POST", "/api/in/a/b", "application/json", "{}", "", 2, 401},
		{"another type", "POST", "/api/in/a/b", "text/plain", "{}", cookie, 2, 415},
		{"two types", "POST", "/api/in/a/b", "text/plain, application/json", "{}", cookie, 2, 415},
		{"over the cap", "POST", "/api/in/a/b", "application/json", `"` + strings.Repeat("x", 64) + `"`, cookie, 66, 413},
		{"over the cap, unsaid", "POST", "/api/in/a/b", "application/json", `"` + strings.Repeat("x", 64) + `"`, cookie, -1, 413},
		{"a body nobody asked for", "GET", "/api/open/1", "application/json", "{}", "", 2, 400},
		{"a body nobody asked for, unsaid", "GET", "/api/open/1", "application/json", "{}", "", -1, 400},
	} {
		r := httptest.NewRequest(c.method, c.path, io.NopCloser(strings.NewReader(c.body)))
		r.ContentLength = c.length
		r.Header.Set("Content-Type", c.kind)
		if c.cookie != "" {
			r.Header.Set("Cookie", c.cookie)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if w.Code != c.want || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d %s, want %d", c.name, w.Code, w.Body, c.want)
		}
	}
	if n := asked.Load(); n != 0 {
		t.Errorf("the render service was asked %d times", n)
	}
}

func TestNestingIsCountedOutsideOfTexts(t *testing.T) {
	deep := strings.Repeat("[", 64)
	for body, want := range map[string]bool{
		deep: false, deep + "[": true, deep + "{": true, `"` + deep + `[["`: false, `"\"` + deep + `[["`: false, `"\\"` + deep + "[": true,
		strings.Repeat("[]", 1000): false, `{"a":"` + deep + `","b":` + deep: true, "": false, `"\`: false,
	} {
		if got := nestsPast([]byte(body), 64); got != want {
			t.Errorf("%.40s... of %d: %t", body, len(body), got)
		}
	}
}

// only what a route answered is passed on: the rest of what a render service
// may say - of another build, out of memory, a page - is a 503 and a log line
func TestOnlyARoutesAnswerIsPassedOn(t *testing.T) {
	for name, c := range map[string]struct {
		render http.HandlerFunc
		want   int
		logged string
	}{
		"no such route": {func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }, 503, "BORGO_E3141"},
		"a page":        {func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "<html>") }, 503, "and not the route"},
		"a redirect":    {func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/elsewhere", 302) }, 503, "answered 302"},
		"cut short": {func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100")
			tsAnswer(w, "{")
		}, 503, "unexpected EOF"},
		"without end": {func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set(typeScriptHeader, "1")
			for chunk := bytes.Repeat([]byte("x"), 1<<20); r.Context().Err() == nil; {
				if _, err := w.Write(chunk); err != nil {
					return
				}
			}
		}, 503, "over 33554432 bytes"},
		"never": {func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, 504, "Timeout"},
		"never the end": {func(w http.ResponseWriter, r *http.Request) {
			tsAnswer(w, "{")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}, 504, "Timeout"},
		"the route's own refusal": {func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set(typeScriptHeader, "1")
			w.WriteHeader(422)
		}, 422, ""},
	} {
		t.Run(name, func(t *testing.T) {
			logged := permitLog(t).String
			wait := 10 * time.Second
			if c.want == 504 {
				wait = 300 * time.Millisecond
			}
			front := tsFront(t, frontOptions{}, wait, c.render)
			w := tsGet(front, "/api/open/1")
			if w.Code != c.want || strings.Contains(w.Body.String(), "html") {
				t.Errorf("%d %s, want %d", w.Code, w.Body, c.want)
			}
			if !strings.Contains(logged(), c.logged) {
				t.Errorf("logged %q, want %q in it", logged(), c.logged)
			}
			if g := tsGet(front, "/api/go"); g.Code != 200 {
				t.Errorf("the Go route: %d", g.Code)
			}
		})
	}
}

func TestTypeScriptRoutesWithoutARenderService(t *testing.T) {
	front := tsFront(t, frontOptions{}, time.Second, func(http.ResponseWriter, *http.Request) {})
	dead, _ := url.Parse("http://127.0.0.1:1")
	typeScript.Store(newTypeScriptLane(dead, testInternalKey, http.DefaultTransport, 2, time.Second, time.Second))
	for _, lane := range []*typeScriptLane{typeScript.Load(), nil} {
		typeScript.Store(lane)
		w := tsGet(front, "/api/open/1")
		if w.Code != 503 || w.Header().Get("Retry-After") == "" {
			t.Errorf("down: %d %s", w.Code, w.Body)
		}
		if g := tsGet(front, "/api/go"); g.Code != 200 {
			t.Errorf("the Go route: %d", g.Code)
		}
	}
}

// half of the pages' places, and none of them: with every one of these held a
// page is still asked for
func TestTypeScriptRoutesLeaveThePagesTheirPlaces(t *testing.T) {
	var held, most atomic.Int32
	let := make(chan struct{})
	front := tsFront(t, frontOptions{maxRenders: 4, renderWait: 100 * time.Millisecond}, 5*time.Second, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != typeScriptPath {
			io.WriteString(w, "<html>page</html>")
			return
		}
		if n := held.Add(1); n > most.Load() {
			most.Store(n)
		}
		<-let
		held.Add(-1)
		tsAnswer(w, "1")
	})
	codes := make(chan int, 12)
	var all sync.WaitGroup
	for range 12 {
		all.Go(func() { codes <- tsGet(front, "/api/open/1").Code })
	}
	time.Sleep(300 * time.Millisecond)
	for range 4 {
		if w := tsGet(front, "/a-page"); w.Code != 200 {
			t.Errorf("a page beside them: %d", w.Code)
		}
	}
	close(let)
	all.Wait()
	close(codes)
	count := map[int]int{}
	for code := range codes {
		count[code]++
	}
	if most.Load() != 2 || count[200] != 2 || count[503] != 10 {
		t.Errorf("%d at once, answers %v", most.Load(), count)
	}
}

func TestTheCountersNameARouteOfTypeScript(t *testing.T) {
	// an app that decides permissions, whose requests are copies past the mark
	withPermission(t, thingsDecision, listThings)
	m := newMetrics(time.Now())
	front := tsFront(t, frontOptions{metrics: m}, time.Second, func(w http.ResponseWriter, r *http.Request) { tsAnswer(w, "1") })
	tsGet(front, "/api/open/1")
	tsGet(front, "/api/go")
	out := m.render(time.Now())
	for _, want := range []string{`{route="GET /api/open/{id}",status="200",runtime="ts"} 1`, `{route="GET /api/go",status="200"} 1`} {
		if !strings.Contains(out, "borgo_http_requests_total"+want) {
			t.Errorf("no %s in\n%s", want, out)
		}
	}
}

func TestAnAppWithoutTypeScriptRoutesHasNoLane(t *testing.T) {
	typeScriptRoutes.Clear()
	u, _ := url.Parse("http://127.0.0.1:1")
	newFrontHandler(apiUnderTest(), frontOptions{}, u, testInternalKey, time.Second)
	if typeScript.Load() != nil {
		t.Error("a lane was made")
	}
}
