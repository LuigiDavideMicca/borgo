package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// keepsComponents is a process whose render service keeps components, with a
// log of its own
func keepsComponents(t *testing.T) *purgeLog {
	t.Helper()
	fresh := func() {
		purges.mu.Lock()
		purges.epoch, purges.n, purges.last = "", 0, nil
		purges.mu.Unlock()
		purges.on.Store(false)
	}
	fresh()
	t.Cleanup(fresh)
	purges.start()
	return &purges
}

func fillGet(h http.Handler, path string, more ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", path, nil)
	r.Header.Set(internalKeyHeader, testInternalKey)
	r.Header.Set(fillHeader, "-")
	for i := 0; i+1 < len(more); i += 2 {
		r.Header.Set(more[i], more[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// every way a handler has to ask who is there is said on the answer, however
// late it asks
func TestWhatAFillsCallReadsIsSaid(t *testing.T) {
	ada := signedInAs(t, "ada")
	withPermission(t, thingsDecision, listThings, eraseThing)
	reads := map[string]struct {
		read func(r *http.Request)
		says string
	}{
		"nothing":         {func(r *http.Request) { Site(r); r.Cookies() }, "-"},
		"session":         {func(r *http.Request) { GetSession[permitUser](r) }, "session"},
		"country":         {func(r *http.Request) { Country(r) }, "country"},
		"language":        {func(r *http.Request) { Language(r) }, "language"},
		"address":         {func(r *http.Request) { ClientIP(r) }, "address"},
		"a limit's key":   {func(r *http.Request) { ByClient(r) }, "-"},
		"permission":      {func(r *http.Request) { Can(r, listThings) }, `permission:["things.list",""],session`},
		"permission one":  {func(r *http.Request) { Can(r, eraseThing, "a,b é") }, `permission:["things.delete","a,b é"],session`},
		"permission each": {func(r *http.Request) { CanEach(r, eraseThing, []string{"1", "2"}) }, `permission:["things.delete","1"],permission:["things.delete","2"],session`},
		"two":             {func(r *http.Request) { Country(r); GetSession[permitUser](r); Country(r) }, "country,session"},
	}
	for name, c := range reads {
		for when, handler := range map[string]http.HandlerFunc{
			"before": func(w http.ResponseWriter, r *http.Request) { c.read(r); JSON(w, 201, 1) },
			"after the first byte": func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(201)
				io.WriteString(w, "1")
				w.(http.Flusher).Flush()
				c.read(r)
				io.WriteString(w, "\n")
			},
			"in a goroutine": func(w http.ResponseWriter, r *http.Request) {
				var wg sync.WaitGroup
				wg.Go(func() { c.read(r.WithContext(context.WithValue(r.Context(), t, 1))) })
				wg.Wait()
				JSON(w, 201, 1)
			},
		} {
			for _, cookie := range []string{"", pair(ada)} {
				w := fillGet(internalHandler(testInternalKey, nil, Middleware(handler), nil), "/api/x", "Cookie", cookie)
				said, err := url.PathUnescape(w.Header().Get(readHeader))
				if err != nil || said != c.says || w.Code != 201 || w.Body.String() != "1\n" {
					t.Errorf("%s, %s, cookie %v: %d %q says %q, want %q", name, when, cookie != "", w.Code, w.Body, said, c.says)
				}
			}
		}
	}
}

func TestAMiddlewaresReadIsSaidAndIsFillSkipsIt(t *testing.T) {
	signedInAs(t, "ada")
	plain := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { JSON(w, 200, IsFill(r)) })
	for _, skips := range []bool{false, true} {
		app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !skips || !IsFill(r) {
					GetSession[permitUser](r)
				}
				next.ServeHTTP(w, r)
			})
		}}
		w := fillGet(internalHandler(testInternalKey, app, plain, nil), "/api/x")
		if want := map[bool]string{false: "session", true: "-"}[skips]; w.Header().Get(readHeader) != want || strings.TrimSpace(w.Body.String()) != "true" {
			t.Errorf("skips %v: read %q, body %s", skips, w.Header().Get(readHeader), w.Body)
		}
	}
}

// a call that is no fill's is answered as it was, and a client cannot say
// that its own is one, nor what was purged
func TestOnlyTheRenderServiceAsksForAFill(t *testing.T) {
	log := keepsComponents(t)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		JSON(w, 200, []any{IsFill(r), r.Header.Get(fillHeader), r.Header.Get(purgedHeader)})
	})
	inside := internalHandler(testInternalKey, nil, handler, nil)
	r := httptest.NewRequest("GET", "/api/x", nil)
	r.Header.Set(internalKeyHeader, testInternalKey)
	w := httptest.NewRecorder()
	inside.ServeHTTP(w, r)
	if got := strings.TrimSpace(w.Body.String()); got != `[false,"",""]` || w.Header().Get(readHeader) != "" || w.Header().Get(purgedHeader) != log.stated() {
		t.Errorf("a loader's call: %s %v", got, w.Header())
	}
	var asked http.Header
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			io.WriteString(w, `{"boot":1,"keep":true,"routes":[]}`)
			return
		}
		asked = r.Header
	}))
	defer renderer.Close()
	at, _ := url.Parse(renderer.URL)
	front := newFrontHandler(handler, frontOptions{trusted: trustAll}, at, testInternalKey, testRenderWait)
	for _, path := range []string{"/api/x", "/page"} {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set(fillHeader, "-")
		r.Header.Set(purgedHeader, "forged.9")
		r.Header.Set(unkeptHeader, "x")
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if path == "/api/x" && strings.TrimSpace(w.Body.String()) != `[false,"",""]` {
			t.Errorf("the public port: %s", w.Body)
		}
		if w.Header().Get(readHeader) != "" || w.Header().Get(purgedHeader) != "" {
			t.Errorf("%s: the public answer says %v", path, w.Header())
		}
	}
	if asked.Get(fillHeader) != "" || asked.Get(purgedHeader) != log.stated() {
		t.Errorf("the render service was told %q and %q", asked.Get(fillHeader), asked.Get(purgedHeader))
	}
	r = httptest.NewRequest("GET", purgedPath, nil)
	w = httptest.NewRecorder()
	inside.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Errorf("the log without the key: %d", w.Code)
	}
	w = httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", purgedPath, nil))
	if strings.Contains(w.Body.String(), "purges") {
		t.Errorf("the log on the public port: %d %s", w.Code, w.Body)
	}
}

// what is too long to be held is sent, and not called watched
func TestALongAnswerIsNotWatched(t *testing.T) {
	block := strings.Repeat("x", 1<<20)
	w := fillGet(internalHandler(testInternalKey, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for range 9 {
			io.WriteString(w, block)
		}
		Country(r)
	}), nil), "/api/x")
	if w.Header().Get(readHeader) != readUnwatched || w.Body.Len() != 9<<20 {
		t.Errorf("%q, %d bytes", w.Header().Get(readHeader), w.Body.Len())
	}
}

// a route of TypeScript: borgo reads the session to state it, and that alone
// marks nothing. What the handler read, its render process says
func TestARouteOfTypeScriptSaysWhatItRead(t *testing.T) {
	ada := signedInAs(t, "ada")
	var filled, says string
	tsFront(t, frontOptions{trusted: trustAll}, time.Second, func(w http.ResponseWriter, r *http.Request) {
		filled = r.Header.Get(fillHeader)
		if says != "" {
			w.Header().Set(readHeader, says)
		}
		tsAnswer(w, "1")
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/open/{id}", TypeScript(TypeScriptRoute{Declared: "GET /api/open/{id}"}))
	mux.HandleFunc("GET /api/in", TypeScript(TypeScriptRoute{Declared: "GET /api/in session=required", Session: true}))
	inside := internalHandler(testInternalKey, nil, mux, nil)
	for _, c := range []struct{ path, says, want string }{
		{"/api/open/1", "-", "-"},
		{"/api/open/1", "session", "session"},
		{"/api/open/1", "", readUnwatched},
		{"/api/in", "-", "session"},
	} {
		says = c.says
		for _, cookie := range []string{"", pair(ada)} {
			w := fillGet(inside, c.path, "Cookie", cookie)
			if c.path == "/api/in" && cookie == "" {
				if w.Code != 401 || w.Header().Get(readHeader) != "session" {
					t.Errorf("without a session: %d %q", w.Code, w.Header().Get(readHeader))
				}
				continue
			}
			if w.Header().Get(readHeader) != c.want || filled != "1" || w.Header().Get("Cache-Control") != "" {
				t.Errorf("%+v: %q, asked with %q, %q", c, w.Header().Get(readHeader), filled, w.Header().Get("Cache-Control"))
			}
		}
	}
	r := httptest.NewRequest("GET", "/api/open/1", nil)
	r.Header.Set(internalKeyHeader, testInternalKey)
	w := httptest.NewRecorder()
	inside.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" || filled != "" {
		t.Errorf("a loader's call: %q, asked with %q", w.Header().Get("Cache-Control"), filled)
	}
}

type purgedAnswer struct {
	Now    string
	Known  bool
	Purges []onePurge
}

func askPurged(t *testing.T, since string) purgedAnswer {
	t.Helper()
	r := httptest.NewRequest("GET", purgedPath+"?since="+url.QueryEscape(since), nil)
	r.Header.Set(internalKeyHeader, testInternalKey)
	w := httptest.NewRecorder()
	internalHandler(testInternalKey, nil, http.NotFoundHandler(), nil).ServeHTTP(w, r)
	var a purgedAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	return a
}

func TestEveryPurgeIsWrittenDownBeforeThePagesAreDropped(t *testing.T) {
	log := keepsComponents(t)
	since := log.stated()
	if err := RevalidateTag(" tasks "); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/tasks", "/tasks/*", "/*"} {
		if err := Revalidate(path); err != nil {
			t.Fatal(err)
		}
	}
	got := askPurged(t, since)
	if want := []onePurge{{"", "tasks"}, {"", ""}}; !got.Known || got.Now != log.stated() || fmt.Sprint(got.Purges) != fmt.Sprint(want) {
		t.Errorf("%+v", got)
	}
	// with tenants, whose it was
	withShops(t)
	since = log.stated()
	in, err := InTenant(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	RevalidateTagIn(in, "news")
	RevalidateIn(in, "/x")
	RevalidateIn(in, "/*")
	RevalidateTagIn(AcrossTenants(context.Background(), "a test"), "news")
	RevalidateIn(AcrossTenants(context.Background(), "a test"), "/*")
	ForgetTenant("b")
	if got, want := askPurged(t, since), []onePurge{{"a", "news"}, {"a", ""}, {"", "news"}, {"", ""}, {"b", ""}}; !got.Known || fmt.Sprint(got.Purges) != fmt.Sprint(want) {
		t.Errorf("%+v", got)
	}
}

// a page that asks in the middle of a purge finds it in the log as soon as
// its own copy is gone
func TestThePurgeIsInTheLogOnceThePageIsGone(t *testing.T) {
	log := keepsComponents(t)
	since := log.stated()
	pages := newIsr(nil, nil, func(string) {})
	pages.log = func(string) {
		if _, missed, _ := log.since(since); len(missed) != 1 {
			t.Error("the pages were dropped first")
		}
	}
	prev := localIsr()
	setFrontIsr(pages)
	defer setFrontIsr(prev)
	RevalidateTag("tasks")
}

func TestAGapInTheLogIsSaid(t *testing.T) {
	log := keepsComponents(t)
	first := log.stated()
	for i := range 5000 {
		log.note("", fmt.Sprint(i))
	}
	epoch, _, _ := strings.Cut(first, ".")
	for since, want := range map[string]int{
		first: -1, "": -1, "other.4999": -1, epoch + ".5001": -1, epoch + ".x": -1, epoch + ".-1": -1,
		epoch + ".5000": 0, epoch + ".4999": 1, epoch + ".3977": purgesHeld - 1,
	} {
		got := askPurged(t, since)
		if got.Known != (want >= 0) || got.Known && len(got.Purges) != want || got.Now != epoch+".5000" {
			t.Errorf("since %q: %v, %d purges, want %d", since, got.Known, len(got.Purges), want)
		}
		if want > 0 && got.Purges[want-1].Tag != "4999" {
			t.Errorf("the last is %+v", got.Purges[want-1])
		}
	}
	if len(log.last) > 2*purgesHeld {
		t.Errorf("%d held", len(log.last))
	}
}

// the handler that purges says so on its own answer: the page drawn next in
// the same request sees it
func TestAnApiAnswerSaysWhatItPurged(t *testing.T) {
	log := keepsComponents(t)
	was := log.stated()
	for name, answer := range map[string]http.HandlerFunc{
		"json":   func(w http.ResponseWriter, r *http.Request) { RevalidateTag("a"); JSON(w, 200, 1) },
		"empty":  func(w http.ResponseWriter, r *http.Request) { RevalidateTag("a"); w.WriteHeader(204) },
		"filled": func(w http.ResponseWriter, r *http.Request) { RevalidateTag("a"); io.WriteString(w, "x") },
	} {
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.Header.Set(internalKeyHeader, testInternalKey)
		if name == "filled" {
			r.Header.Set(fillHeader, "-")
		}
		w := httptest.NewRecorder()
		internalHandler(testInternalKey, nil, answer, nil).ServeHTTP(w, r)
		if got := w.Header().Get(purgedHeader); got != log.stated() || got == was {
			t.Errorf("%s says %q, the log is at %q", name, got, log.stated())
		}
		was = log.stated()
	}
}

// an app that keeps no component: no log, no header, nothing written down
func TestNothingIsWrittenDownWithoutKeptComponents(t *testing.T) {
	log := keepsComponents(t)
	log.on.Store(false)
	RevalidateTag("a")
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/api/x", nil)
	r.Header.Set(internalKeyHeader, testInternalKey)
	internalHandler(testInternalKey, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { JSON(w, 200, 1) }), nil).ServeHTTP(w, r)
	if log.n != 0 || log.stated() != "" || w.Header().Get(purgedHeader) != "" {
		t.Errorf("n %d, stated %q, header %q", log.n, log.stated(), w.Header().Get(purgedHeader))
	}
	if tableKeeps([]byte(`{"boot":1,"routes":[]}`)) || !tableKeeps([]byte(`{"boot":1,"keep":true,"routes":[]}`)) {
		t.Error("the table is misread")
	}
}

func TestAPageWithAComponentThatWasNotKeptIsNotKept(t *testing.T) {
	h := http.Header{}
	if why := unstorable(200, h, "<html></html>"); why != "" {
		t.Fatal(why)
	}
	h.Set(unkeptHeader, "mine is one visitor's")
	if why := unstorable(200, h, "<html></html>"); !strings.Contains(why, "mine is one visitor's") {
		t.Errorf("it is kept: %q", why)
	}
}
