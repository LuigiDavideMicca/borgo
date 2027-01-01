package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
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
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// read first, as the render service does: a server is told that its
		// client has gone once there is nothing left to read
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		render(w, r)
	}))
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
	want := url.Values{"route": {"POST /api/in/{a}/{rest...} session=required body=64"}}
	if got.Method != "POST" || got.URL.Path != typeScriptPath || got.URL.Query().Encode() != want.Encode() || body != `{"at":"/api/in/a%2Fb/c%20d/e","params":{"a":"a/b","rest":"c d/e"}}`+"\n"+`{"title":"a"}` {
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

// a body that is stated is refused as it is stated: nothing waits for it
func TestAStatedBodyIsNotWaitedFor(t *testing.T) {
	front := tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) { tsAnswer(w, "1") })
	never, _ := io.Pipe()
	r := httptest.NewRequest("GET", "/api/open/1", never)
	r.ContentLength = 5
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { front.ServeHTTP(w, r); close(done) }()
	select {
	case <-done:
		if w.Code != 400 {
			t.Errorf("%d", w.Code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("still waiting for the body")
	}
}

func TestObjectsAreCountedOutsideOfTexts(t *testing.T) {
	most := typeScriptObjects - 1
	for name, c := range map[string]struct {
		body string
		past bool
	}{
		"as many as it may":   {`{"rows":[` + strings.Repeat("{},", most) + `]}`, false},
		"one more":            {`{"rows":[` + strings.Repeat("{},", most+1) + `]}`, true},
		"in lists of lists":   {`{"rows":[` + strings.Repeat(`{"in":[{},{}]},`, most/3+1) + `]}`, true},
		"none of them there":  {`{"rows":[` + strings.Repeat("null , ", most+1) + `]}`, true},
		"on lines":            {`{"rows":[` + strings.Repeat("\n\tnull,", most+1) + `]}`, true},
		"values that are not": {`{"rows":[` + strings.Repeat(`{"a":null,"b" : null,"c":[true,false]},`, most) + `]}`, false},
		"in a text":           {`{"a":"` + strings.Repeat(`{,null`, most+1) + `"}`, false},
	} {
		if err := pastBounds([]byte(c.body)); (err != nil) != c.past {
			t.Errorf("%s: %v", name, err)
		}
	}
	// and maxBody raises nothing: the bound is of the route's handler, whatever its cap
	route := TypeScriptRoute{Declared: "POST /api/x body=8388608", MaxBody: 8 << 20}
	r := httptest.NewRequest("POST", "/api/x", strings.NewReader(`{"rows":[`+strings.Repeat("{},", most+1)+`{}]}`))
	r.Header.Set("Content-Type", "application/json")
	if _, err := route.body(r); err == nil {
		t.Error("a larger body holds more objects")
	}
}

func TestNestingIsCountedOutsideOfTexts(t *testing.T) {
	deep := strings.Repeat("[", 64)
	for body, want := range map[string]bool{
		deep: false, deep + "[": true, deep + "{": true, `"` + deep + `[["`: false, `"\"` + deep + `[["`: false, `"\\"` + deep + "[": true,
		strings.Repeat("[]", 1000): false, `{"a":"` + deep + `","b":` + deep: true, "": false, `"\`: false,
	} {
		if got := pastBounds([]byte(body)) != nil; got != want {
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
		"a redirect":    {func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/elsewhere", http.StatusFound) }, 503, "answered 302"},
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
		"never": {func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, 504, "it took longer than 300ms"},
		"never the end": {func(w http.ResponseWriter, r *http.Request) {
			tsAnswer(w, "{")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}, 504, "it took longer than 300ms"},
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
	for n := range 12 {
		all.Go(func() {
			// (each from an address of its own: one has a share)
			r := httptest.NewRequest("GET", "/api/open/1", nil)
			r.RemoteAddr = fmt.Sprintf("192.0.2.%d:9", n)
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			codes <- w.Code
		})
	}
	// two hold theirs, and the other ten were turned away
	waitFor(t, func() bool { return held.Load() == 2 && len(codes) == 10 }, "ten of the twelve to be answered")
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
	newFrontHandler(apiUnderTest(), frontOptions{}, u, testInternalKey, testRenderWait)
	if typeScript.Load() != nil {
		t.Error("a lane was made")
	}
}

// one client holds 16 of the 32 there are by default, and somebody else finds one
func TestOneClientLeavesTheOthersAPlaceOfTheLane(t *testing.T) {
	let := make(chan struct{})
	var asked atomic.Int32
	front := tsFront(t, frontOptions{maxRenders: 64, renderWait: 100 * time.Millisecond}, 5*time.Second, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		<-let
		tsAnswer(w, "1")
	})
	from := func(addr string) int {
		r := httptest.NewRequest("GET", "/api/open/1", nil)
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w.Code
	}
	var all sync.WaitGroup
	for range 32 {
		all.Go(func() { from("203.0.113.1:1") })
	}
	waitFor(t, func() bool { return asked.Load() >= 16 }, "the requests of one client to take their places")
	time.Sleep(300 * time.Millisecond) // and the others, which are to take none
	if n := asked.Load(); n != 16 {
		t.Errorf("one client holds %d of 32 places, want 16", n)
	}
	other := make(chan int, 1)
	go func() { other <- from("203.0.113.2:1") }()
	time.Sleep(50 * time.Millisecond)
	close(let)
	if code := <-other; code != 200 {
		t.Errorf("somebody else: %d", code)
	}
	all.Wait()
}

// blockedWriter is a client that reads nothing
type blockedWriter struct {
	*httptest.ResponseRecorder
	writing, let chan struct{}
}

func (b *blockedWriter) Write(p []byte) (int, error) {
	close(b.writing)
	<-b.let
	return len(p), nil
}

func TestASlowReaderHoldsNoPlaceOfTheLane(t *testing.T) {
	tsFront(t, frontOptions{maxRenders: 1}, time.Second, func(w http.ResponseWriter, r *http.Request) { tsAnswer(w, "1") })
	lane := typeScript.Load()
	w := &blockedWriter{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	done := make(chan struct{})
	go func() {
		lane.serve(w, httptest.NewRequest("GET", "/api/open/1", nil), TypeScriptRoute{Declared: "GET /api/open/{id}"}, nil, nil)
		close(done)
	}()
	<-w.writing
	if n := len(lane.gate.slots); n != 0 {
		t.Errorf("%d places held while the answer is written", n)
	}
	close(w.let)
	<-done
}

type panics struct{}

func (panics) RoundTrip(*http.Request) (*http.Response, error) { panic("in the way there") }

func TestAPanicGivesThePlaceBack(t *testing.T) {
	u, _ := url.Parse("http://127.0.0.1:1")
	lane := newTypeScriptLane(u, testInternalKey, panics{}, 1, time.Second, time.Second)
	func() {
		defer func() { recover() }()
		lane.serve(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/open/1", nil), TypeScriptRoute{Declared: "GET /api/open/{id}"}, nil, nil)
	}()
	if n := len(lane.gate.slots); n != 0 {
		t.Errorf("%d places lost", n)
	}
}

// a render service of another build is not asked, once the front knows
func TestTypeScriptRoutesOfAnotherBuildAreNotAsked(t *testing.T) {
	var asked atomic.Int32
	front := tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) { asked.Add(1); tsAnswer(w, "1") })
	apart := &bridgeCheck{}
	apart.since.Store(time.Now().Add(-time.Hour).UnixNano())
	was := frontBridge.Swap(apart)
	t.Cleanup(func() { frontBridge.Store(was) })
	asked.Store(0)
	if w := tsGet(front, "/api/open/1"); w.Code != 503 || asked.Load() != 0 {
		t.Errorf("%d, asked %d times", w.Code, asked.Load())
	}
	if w := tsGet(front, "/api/go"); w.Code != 200 {
		t.Errorf("the Go route: %d", w.Code)
	}
}

// BORGO_RENDER_PROCESSES: one that is not there is passed over, with a body too
func TestARouteGoesToTheProcessThatIsThere(t *testing.T) {
	var bodies atomic.Int32
	there := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if strings.HasSuffix(string(b), "\n{}") {
			bodies.Add(1)
		}
		tsAnswer(w, "1")
	}))
	defer there.Close()
	gone, _ := url.Parse("http://127.0.0.1:1")
	u, _ := url.Parse(there.URL)
	lane := newTypeScriptLane(gone, testInternalKey, newRenderPool(&http.Transport{}, gone, []*url.URL{u}), 2, time.Second, 5*time.Second)
	for range 4 {
		w := httptest.NewRecorder()
		lane.serve(w, httptest.NewRequest("POST", "/api/x", nil), TypeScriptRoute{Declared: "POST /api/x body=9"}, nil, []byte("{}"))
		if w.Code != 200 {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	}
	if bodies.Load() != 4 {
		t.Errorf("%d whole bodies of 4", bodies.Load())
	}
}

// 7,000 bytes of %2F are 2,333 characters of a wildcard, and no head of the
// render service's holds what they are escaped again
func TestALongEscapedPathArrives(t *testing.T) {
	var got struct {
		At     string
		Params map[string]string
	}
	front := tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		if json.NewDecoder(r.Body).Decode(&got) != nil {
			w.WriteHeader(400)
		}
		tsAnswer(w, "1")
	})
	path := "/api/open/" + strings.Repeat("%2F", 2333)
	if w := tsGet(front, path); w.Code != 200 || got.At != path || got.Params["id"] != strings.Repeat("/", 2333) {
		t.Errorf("%d, at %d bytes, id %d", w.Code, len(got.At), len(got.Params["id"]))
	}
}

func TestTheExportsLaneIsOnThisMachineAlone(t *testing.T) {
	t.Cleanup(func() { typeScript.Store(nil) })
	t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
	for v, ok := range map[string]bool{"http://127.0.0.1:3500": true, "http://10.0.0.1:3500": false, "https://127.0.0.1": false, "::": false} {
		typeScript.Store(nil)
		if err := exportTypeScript(v); (err == nil) != ok || (typeScript.Load() != nil) != ok {
			t.Errorf("%s: %v", v, err)
		}
	}
	t.Setenv("BORGO_INTERNAL_KEY", "")
	if err := exportTypeScript("http://127.0.0.1:3500"); err == nil {
		t.Error("without a key")
	}
}

// a place is a connection too: with every route held there is one for each page
func TestTheLanesConnectionsAreNotThePages(t *testing.T) {
	let := make(chan struct{})
	var routes, pages atomic.Int32
	front := tsFront(t, frontOptions{maxRenders: 64, renderWait: 5 * time.Second}, 20*time.Second, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == typeScriptPath {
			routes.Add(1)
			<-let
			tsAnswer(w, "1")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/page/") {
			pages.Add(1)
			<-let
		}
		w.Write([]byte("<html></html>"))
	})
	var all sync.WaitGroup
	ask := func(n int, path string) {
		for i := range n {
			all.Go(func() {
				r := httptest.NewRequest("GET", fmt.Sprintf(path, i), nil)
				r.RemoteAddr = fmt.Sprintf("203.0.113.%d:1", i)
				front.ServeHTTP(httptest.NewRecorder(), r)
			})
		}
	}
	ask(32, "/api/open/%d")
	ask(64, "/page/%d")
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline) && (routes.Load() < 32 || pages.Load() < 64); {
		time.Sleep(10 * time.Millisecond)
	}
	if r, p := routes.Load(), pages.Load(); r != 32 || p != 64 {
		t.Errorf("%d routes and %d pages at once, want 32 and 64", r, p)
	}
	close(let)
	all.Wait()
}

// what a route of TypeScript asks is what borgo.Can(r, ...) would say in its
// place, for as long as it runs, and to nobody who only has the name
func TestARouteOfTypeScriptAsksAboutItsRequest(t *testing.T) {
	permitLog(t)
	var asked atomic.Int64
	withPermission(t, func(ctx context.Context, who Subject, action Action, resource string) (bool, error) {
		asked.Add(1)
		return thingsDecision(ctx, who, action, resource)
	}, listThings, eraseThing)
	internal := internalHandler(testInternalKey, nil, http.NotFoundHandler(), nil)
	ask := func(name, key string) (int, permitAnswers) {
		r := httptest.NewRequest("POST", permitPath, strings.NewReader(`{"questions":[{"action":"things.list","resources":[""]},{"action":"things.delete","resources":["7"]}],"changes":0}`))
		r.Header.Set(internalKeyHeader, key)
		r.Header.Set(pageHeader, name)
		w := httptest.NewRecorder()
		internal.ServeHTTP(w, r)
		var a permitAnswers
		json.Unmarshal(w.Body.Bytes(), &a)
		return w.Code, a
	}
	var name string
	var said permitAnswers
	front := tsFront(t, frontOptions{trusted: trustAll}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		name = r.Header.Get(pageHeader)
		before := asked.Load()
		for _, key := range []string{"", "wrong"} {
			if code, a := ask(name, key); code != 403 || len(a.Answers) != 0 || asked.Load() != before {
				t.Errorf("key %q: %d %+v", key, code, a)
			}
		}
		_, said = ask(name, testInternalKey)
		tsAnswer(w, "1")
	})
	// (after the front, which sets a secret of its own)
	ada, bob := signedInAs(t, "ada"), signedInAs(t, "bob")
	for _, c := range []struct {
		who     *http.Cookie
		allowed bool
	}{{ada, true}, {bob, false}, {nil, false}} {
		r := httptest.NewRequest("GET", "/api/open/7", nil)
		r.Header.Set(pageHeader, "mine")
		if c.who != nil {
			r.AddCookie(c.who)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if len(name) != 32 || len(said.Answers) != 2 || said.Answers[0].Allowed[0] != c.allowed || said.Session != (c.who != nil) {
			t.Errorf("%v: named %q, answered %+v", c.who, name, said)
		}
		assertPrivate(t, "a route that asked", w.Header())
		// over: the name says nothing to anybody
		if _, late := ask(name, testInternalKey); late.Answers[0].Allowed[0] || late.Session {
			t.Errorf("after its end: %+v", late)
		}
	}
}

func TestARouteOfAnAppWithoutADecisionIsNotNamed(t *testing.T) {
	named := true
	front := tsFront(t, frontOptions{trusted: trustAll}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		_, named = r.Header[pageHeader]
		w.Header().Set(typeScriptHeader, typeScriptLater)
		w.WriteHeader(503)
		io.WriteString(w, `{}`)
	})
	r := httptest.NewRequest("GET", "/api/open/7", nil)
	r.Header.Set(pageHeader, "mine")
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if named || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("named %v, %v", named, w.Header())
	}
	// and what could not be decided says when to come again
	if w.Code != 503 || w.Header().Get("Retry-After") != "1" {
		t.Errorf("%d %v", w.Code, w.Header())
	}
}

// the call of a component that is drawn to be kept is told what its route asked
func TestAFillHearsWhatItsRouteAsked(t *testing.T) {
	permitLog(t)
	withPermission(t, thingsDecision, listThings)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/open/{id}", TypeScript(TypeScriptRoute{Declared: "GET /api/open/{id}"}))
	internal := internalHandler(testInternalKey, nil, Middleware(mux), nil)
	tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		q := httptest.NewRequest("POST", permitPath, strings.NewReader(`{"questions":[{"action":"things.list","resources":[""]}]}`))
		q.Header.Set(internalKeyHeader, testInternalKey)
		q.Header.Set(pageHeader, r.Header.Get(pageHeader))
		internal.ServeHTTP(httptest.NewRecorder(), q)
		w.Header().Set(readHeader, "-")
		tsAnswer(w, "1")
	})
	w := fillGet(internal, "/api/open/7")
	asked, _ := url.PathUnescape(w.Header().Get(readHeader))
	if w.Code != 200 || asked != `permission:["things.list",""],session` {
		t.Errorf("%d, read %q", w.Code, asked)
	}
}

// the render service of a borgo export says that a route asked: this process
// has no internal listener to have heard it on, and the page must be refused
func TestAnExportIsToldWhichAnswerAsked(t *testing.T) {
	withPermission(t, thingsDecision, listThings)
	strict := ""
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/open/{id}", TypeScript(TypeScriptRoute{Declared: "GET /api/open/{id}"}))
	mux.HandleFunc("GET /api/go", func(w http.ResponseWriter, r *http.Request) { JSON(w, 200, Can(r, listThings)) })
	mux.HandleFunc("GET /api/still", func(w http.ResponseWriter, r *http.Request) { JSON(w, 200, 1) })
	tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		strict = r.Header.Get(strictRenderHeader)
		w.Header().Set(privateRenderHeader, "1")
		tsAnswer(w, "false")
	})
	api := Middleware(mux)
	for _, export := range []bool{true, false} {
		exportAnswers.Store(export)
		t.Cleanup(func() { exportAnswers.Store(false) })
		for path, asks := range map[string]bool{"/api/open/7": true, "/api/go": true, "/api/still": false} {
			w := visit(api, "GET", path)
			if said := w.Header().Get(privateRenderHeader) != ""; said != (asks && export) {
				t.Errorf("export %v, %s: said %v", export, path, said)
			}
		}
		if (strict == "1") != export {
			t.Errorf("export %v: the route was asked with %q", export, strict)
		}
	}
}

// prerenderPaths runs before the render service of an export is up: the log
// says so, of an export and of nothing else
func TestAnExportSaysWhyARouteIsNotAnsweredYet(t *testing.T) {
	var said strings.Builder
	log.SetOutput(&said)
	t.Cleanup(func() { log.SetOutput(os.Stderr); exportAnswers.Store(false) })
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/open/{id}", TypeScript(TypeScriptRoute{Declared: "GET /api/open/{id}"}))
	nobody := httptest.NewServer(http.NotFoundHandler())
	u, _ := url.Parse(nobody.URL)
	nobody.Close()
	for _, export := range []bool{true, false} {
		said.Reset()
		tsFront(t, frontOptions{}, time.Second, func(http.ResponseWriter, *http.Request) {})
		typeScript.Store(newTypeScriptLane(u, testInternalKey, &http.Transport{}, 0, time.Second, 5*time.Second))
		exportAnswers.Store(export)
		if w := tsGet(mux, "/api/open/7"); w.Code != http.StatusServiceUnavailable {
			t.Errorf("export %v: %d", export, w.Code)
		}
		if strings.Contains(said.String(), "GET /api/open/7, a route of TypeScript, was not answered: prerenderPaths names the pages") != export {
			t.Errorf("export %v: %s", export, said.String())
		}
	}
}

// the path a TypeScript route is asked for at is between the two processes:
// 403 on the internal listener without the boot key, and nothing at all for
// the public, whatever it sends
func TestTypeScriptRoutePathIsBehindTheKey(t *testing.T) {
	front := tsFront(t, frontOptions{}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("the render service was asked for %s", r.URL)
		tsAnswer(w, "1")
	})
	reached := 0
	inside := internalHandler(testInternalKey, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++ }), nil)
	target := typeScriptPath + "?route=" + url.QueryEscape("GET /api/open/{id}")
	ask := func(h http.Handler, method, key string) int {
		r := httptest.NewRequest(method, target, strings.NewReader(`{"at":"/api/open/7","params":{"id":"7"}}`+"\n"))
		if key != "" {
			r.Header.Set(internalKeyHeader, key)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for _, method := range []string{"GET", "POST"} {
		for _, key := range []string{"", "wrong", testInternalKey + "x", testInternalKey[1:]} {
			if code := ask(inside, method, key); code != http.StatusForbidden {
				t.Errorf("%s with the key %q on the internal listener: %d", method, key, code)
			}
		}
		// the key is worth nothing on the public port
		for _, key := range []string{"", "wrong", testInternalKey} {
			if code := ask(front, method, key); code != http.StatusNotFound && code != http.StatusMethodNotAllowed {
				t.Errorf("%s with the key %q on the public port: %d", method, key, code)
			}
		}
	}
	if reached != 0 {
		t.Errorf("the api was reached %d times without the key", reached)
	}
	if ask(inside, "POST", testInternalKey); reached != 1 {
		t.Error("with the key it goes on")
	}
}
