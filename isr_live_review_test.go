package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func itoa(n int) string { return strconv.Itoa(n) }

func lineOf(w http.ResponseWriter) func(string) {
	return func(line string) { io.WriteString(w, line+"\n") }
}

func contextWithMirror(r *http.Request) context.Context {
	return context.WithValue(r.Context(), mirrorFactsKey{}, &mirrorFacts{})
}

// a page kept without a guard, and a render service that is started again on a
// build that guards it
type turnedService struct {
	guarded atomic.Bool
	asked   atomic.Int32
}

func (s *turnedService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	boot := "1"
	if s.guarded.Load() {
		boot = "2"
	}
	w.Header().Set(bootHeader, boot)
	switch {
	case r.URL.Path == routesPath:
		fmt.Fprintf(w, `{"boot":%s,"routes":[{"pattern":"/","seconds":3600,"tags":[],"guarded":%v},{"pattern":"/doc/:id","seconds":3600,"tags":[],"guarded":%v},{"pattern":"/news","seconds":3600,"tags":[]},{"pattern":"/other","seconds":null,"tags":[]}]}`, boot, s.guarded.Load(), s.guarded.Load())
	case r.URL.Path == "/healthz":
		io.WriteString(w, "{}")
	default:
		w.Header().Set("Content-Type", "text/html")
		if s.guarded.Load() && r.URL.Path != "/news" && r.Header.Get(sharedRenderHeader) == "" {
			s.asked.Add(1)
			w.Header().Set("Location", "/login")
			w.WriteHeader(http.StatusSeeOther)
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		io.WriteString(w, "<html>OLD-COPY</html>")
	}
}

func turnedFront(t *testing.T, persist *isrPersist) (*turnedService, *isr, func(path string) (int, string)) {
	t.Helper()
	s := &turnedService{}
	renderer := httptest.NewServer(s)
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	pages := newIsr(nil, persist, func(string) {})
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: pages}, u, testInternalKey, testRenderWait))
	t.Cleanup(front.Close)
	client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return s, pages, func(path string) (int, string) {
		t.Helper()
		res, err := client.Get(front.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
}

func TestACopyFromBeforeTheGuardIsNotServed(t *testing.T) {
	for _, dir := range []string{"", t.TempDir()} {
		var persist *isrPersist
		if dir != "" {
			persist = &isrPersist{dir: dir, buildID: "one"}
		}
		s, pages, get := turnedFront(t, persist)
		if code, body := get("/"); code != 200 || !strings.Contains(body, "OLD-COPY") {
			t.Fatalf("%d %s", code, body)
		}
		s.guarded.Store(true)
		get("/other") // (the word of the new boot)
		for range 2 {
			if code, body := get("/"); code != http.StatusSeeOther || strings.Contains(body, "OLD-COPY") {
				t.Errorf("on disk %v: %d %s", persist != nil, code, body)
			}
		}
		if s.asked.Load() == 0 {
			t.Error("nobody asked the guard")
		}
		_ = pages
	}
}

// whatever let the copy stay, it is judged where it would be sent: one read
// from the disk of a front that was started again among them
func TestAGuardedPageIsAnsweredFromACopyMadeForItAlone(t *testing.T) {
	dir := t.TempDir()
	render, _ := countingRenderer(plainPage("<html>OLD-COPY</html>"))
	before := newIsr(render, &isrPersist{dir: dir, buildID: "one"}, func(string) {})
	serve(t, before, &isrPolicy{manual: true, pattern: "/"}, "/")
	waitForPairs(t, dir, 2)
	i := newIsr(render, &isrPersist{dir: dir, buildID: "one"}, func(string) {})
	if cachedPages(i) != 1 {
		t.Fatal("the copy was not read back")
	}
	policy := &isrPolicy{manual: true, pattern: "/", guarded: true}
	if w, out := serve(t, i, policy, "/"); out != isrBypass || w.Body.Len() != 0 || cachedPages(i) != 0 {
		t.Errorf("%v %q, %d copies", out, w.Body, cachedPages(i))
	}
	if again := newIsr(render, &isrPersist{dir: dir, buildID: "one"}, func(string) {}); cachedPages(again) != 0 {
		t.Error("it is on the disk still")
	}
}

func TestAFrontHearsOfANewBuildWithNoVisitorToTell(t *testing.T) {
	wasBridge, wasEvery, wasCheck := bridge, bridgeEvery, frontBridge.Load()
	bridge, bridgeEvery = "aaaaaaaaaaaa", 10*time.Millisecond
	t.Cleanup(func() {
		bridge, bridgeEvery = wasBridge, wasEvery
		frontBridge.Store(wasCheck)
		purgeHookMu.Lock()
		purgeHook = nil
		purgeHookMu.Unlock()
	})
	isolateRegistry(t)
	var mu sync.Mutex
	purged := map[string]bool{}
	OnPurge(func(p Purge) { mu.Lock(); purged[p.Kind+" "+p.Value] = true; mu.Unlock() })
	defer startPurges(nil).stop()
	s, pages, get := turnedFront(t, nil)
	for _, path := range []string{"/", "/doc/ada", "/news"} {
		get(path)
	}
	if n := cachedPages(pages); n != 3 {
		t.Fatalf("%d copies", n)
	}
	s.guarded.Store(true)
	want := []string{"path /", "prefix /doc/", "path /doc"}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		mu.Lock()
		all := !slices.ContainsFunc(want, func(one string) bool { return !purged[one] })
		mu.Unlock()
		if all && cachedPages(pages) == 1 {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("%d copies are kept, and %v was purged", cachedPages(pages), slices.Sorted(maps.Keys(purged)))
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(purged) != len(want) {
		t.Errorf("purged %v", slices.Sorted(maps.Keys(purged)))
	}
}

// what the render service is told when it draws for everybody, of two visitors
// who differ in all a browser can say. Each name is listed here on purpose
func TestASharedRenderIsToldNothingOfWhoAsked(t *testing.T) {
	var mu sync.Mutex
	var told []http.Header
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			io.WriteString(w, `{"boot":1,"routes":[{"pattern":"/","seconds":3600,"tags":[]}]}`)
			return
		}
		if r.Header.Get(sharedRenderHeader) == "1" {
			mu.Lock()
			told = append(told, r.Header.Clone())
			mu.Unlock()
		}
		plain := http.Header{"Content-Type": {"text/html"}}
		maps.Copy(w.Header(), plain)
		io.WriteString(w, "<html>x</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	for _, who := range []string{"ada", "bob"} {
		front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, testRenderWait))
		req, _ := http.NewRequest("GET", front.URL+"/", nil)
		req.Host = "app.example"
		for _, name := range []string{"User-Agent", "Accept", "Accept-Language", "Cookie", "Authorization", "Referer", "Via", "X-Real-Ip", "Forwarded", "X-Forwarded-For", "Cf-Ipcountry", "Sec-Ch-Ua", "Dnt", "Tracestate", "X-Request-Id", "X-Any", sessionHeader, localsHeader, countryHeader, languageHeader, siteHeader, tenantHeader, pageHeader, peerHeader, liveHeader} {
			req.Header.Set(name, "of-"+who)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		front.Close()
	}
	if len(told) != 2 {
		t.Fatalf("%d shared renders", len(told))
	}
	allowed := []string{"Accept", "Accept-Encoding", "Traceparent", "User-Agent", "X-Forwarded-Host", "X-Forwarded-Proto", http.CanonicalHeaderKey(internalKeyHeader), http.CanonicalHeaderKey(sharedRenderHeader), http.CanonicalHeaderKey(purgedHeader)}
	for _, h := range told {
		for name, values := range h {
			if !slices.Contains(allowed, name) || strings.Contains(strings.Join(values, ","), "of-") {
				t.Errorf("a shared render was told %s: %v", name, values)
			}
		}
		// (the number of a trace, which is of the request and says nothing of who made it)
		h.Del("Traceparent")
	}
	if !maps.EqualFunc(told[0], told[1], func(a, b []string) bool { return slices.Equal(a, b) }) {
		t.Errorf("two visitors, two shared renders:\n%v\n%v", told[0], told[1])
	}
}

func TestWhatIsNotForOneVisitorStaysForTheOthers(t *testing.T) {
	word := "no"
	s, front, _ := guardedFront(t, func(w http.ResponseWriter, r *http.Request, line func(string)) {
		if r.Header.Get("Cookie") == "bob=1" {
			w.Header().Set(liveHeader, word)
			w.WriteHeader(http.StatusConflict)
			return
		}
		bothParts(w, r, line)
	})
	fetchLive(t, front.URL, "Cookie", "ada=1")
	for range 5 {
		if _, body := fetchLive(t, front.URL, "Cookie", "bob=1"); body != "<html>whole for bob=1</html>" {
			t.Fatalf("%q", body)
		}
		if res, _ := fetchLive(t, front.URL, "Cookie", "ada=1"); res.Header.Get(cacheStateHeader) != "hit" {
			t.Errorf("ada: %q", res.Header.Get(cacheStateHeader))
		}
	}
	if s.shared.Load() != 1 {
		t.Errorf("drawn %d times for everybody", s.shared.Load())
	}
	word = "old"
	fetchLive(t, front.URL, "Cookie", "bob=1")
	if res, _ := fetchLive(t, front.URL, "Cookie", "ada=1"); res.Header.Get(cacheStateHeader) != "miss" {
		t.Errorf("a copy of another build stayed: %q", res.Header.Get(cacheStateHeader))
	}
}

func TestTheCookieOfAFormDoesNotWaitForTheSlowestPart(t *testing.T) {
	release := make(chan struct{})
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		line(`["c","<script>cookie()</script>"]`)
		line(`["p",0,"<form></form>"]`)
		<-release
		line(`["p",1,"<b>two</b>"]`)
		line(`["z","END"]`)
	}
	_, front, _ := liveFront(t, s)
	res, err := http.Get(front.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	free := sync.OnceFunc(func() { close(release) })
	defer free()
	late := time.AfterFunc(8*time.Second, free)
	defer late.Stop()
	var seen bytes.Buffer
	one := make([]byte, 4096)
	for !strings.Contains(seen.String(), "cookie()") {
		n, err := res.Body.Read(one)
		seen.Write(one[:n])
		if err != nil {
			break
		}
	}
	if !late.Stop() || !strings.Contains(seen.String(), "<form>") {
		t.Errorf("it came with the last part: %s", seen.String())
	}
	free()
	rest, _ := io.ReadAll(res.Body)
	if all := seen.String() + string(rest); strings.Count(all, "cookie()") != 1 || !strings.HasSuffix(all, "END") {
		t.Errorf("%s", all)
	}
}

func TestWhatStaysInsideATemplate(t *testing.T) {
	for html, want := range map[string]bool{
		"":                            true,
		"<b>one</b> two < three &lt;": true,
		`<!--$--><p title="a > b" class='</template>'>x<br/></p><!-- --><!--/$-->`:         true,
		`<script nonce="a">f("x")</script><style>a{}</style><template><i>x</i></template>`: true,
		`<script type="application/json">{"a":"\u003c/template>"}</script>`:                true,
		"</template>": false, "<b></TEMPLATE ></b>": false, "<template></template></template>": false, "<template>": false,
		"<!-- open": false, "<!-->": false, "<!--> </template> -->": false, "<!---> </template> -->": false, "<!--a--!></template>-->": false, "<!x>": false, "<?x>": false, "</ x>": false,
		`<a href="x`: false, "<a href=": false, "<b": false, "<": true, `<a b=c"d>`: false, `<a x=b="></template>">`: false, `<a x= ="></template>">`: false, `<a ="></template>">`: false, `<a x/="></template>">`: false, "<a x=`>`>": false,
		"<script>": false, "<script>a</scriptx>": false, "<style>a</style ></template>": false, "<textarea></template>": false, "<title>": false, "<noscript>x</noscript>": false, "<plaintext>": false,
		`<svg><style><a t="</style><b title='">x</template>'></svg>`: false, "<svg><template><p></template></svg>": false, "<svg><![CDATA[</template>]]></svg>": false,
		"\u0130</template>": false,
	} {
		if got := staysIn(html); got != want {
			t.Errorf("%q: %v", html, got)
		}
	}
}

func TestALatePartThatWouldLeaveItsTemplateComesAsAText(t *testing.T) {
	const out = "</template><p id=out>x</p><!-- <script>"
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		time.Sleep(3 * liveInPlace)
		said, _ := json.Marshal([]any{"p", 0, out})
		line(string(said))
		line(`["p",1,"<b>two</b>"]`)
	}
	_, front, _ := liveFront(t, s)
	_, body := fetchLive(t, front.URL)
	_, late, _ := strings.Cut(body, "<p>end</p>")
	said, after, ok := strings.Cut(strings.TrimPrefix(late, `<script type="application/json">`), "</script>")
	var back string
	if !ok || strings.ContainsAny(said, "<>") || json.Unmarshal([]byte(said), &back) != nil || back != out {
		t.Errorf("%s", late)
	}
	if !strings.Contains(after, `",1)</script>`) && !strings.Contains(after, `0",1)</script>`) || !strings.Contains(after, "<template><b>two</b></template>") {
		t.Errorf("%s", after)
	}
}

// pages whose live parts never come, as many as there are places
func TestLivePartsLeavePlacesForTheOtherPages(t *testing.T) {
	stop := make(chan struct{})
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		select {
		case <-stop:
		case <-r.Context().Done():
		}
	}
	renderer := httptest.NewServer(s)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: newIsr(nil, nil, func(string) {}), maxRenders: 3, renderWait: 200 * time.Millisecond}, u, testInternalKey, 4*time.Second))
	defer front.Close()
	free := sync.OnceFunc(func() { close(stop) })
	defer free()
	var waiting sync.WaitGroup
	defer waiting.Wait()
	first := make(chan struct{}, 8)
	for range 8 {
		waiting.Add(1)
		go func() {
			defer waiting.Done()
			res, err := http.Get(front.URL + "/")
			if err != nil {
				return
			}
			defer res.Body.Close()
			res.Body.Read(make([]byte, 1))
			first <- struct{}{}
			io.Copy(io.Discard, res.Body)
		}()
	}
	for range 8 {
		<-first
	}
	defer free()
	time.Sleep(100 * time.Millisecond)
	for range 3 {
		// (another client: those who wait for the parts are one, at its share)
		req, _ := http.NewRequest("GET", front.URL+"/not-kept", nil)
		req.Header.Set("X-Forwarded-For", "192.0.2.77")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || !strings.Contains(string(body), "whole for") {
			t.Errorf("%d %s", res.StatusCode, body)
		}
	}
}

// with no place among the renders to ask its guard in, a page is not shown and
// its visitor is told to come back
func TestAGuardWithNoPlaceToBeAskedInIsAnError(t *testing.T) {
	i, _, policy := guardedCopyOf(t)
	f := &front{gate: newRenderGate(1, time.Millisecond)}
	f.gate.enter(nil)
	i.parts = f.liveParts(newRenderGate(1, time.Millisecond))
	w, _ := serve(t, i, policy, "/q?id=ada")
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Errorf("%d %v", w.Code, w.Header())
	}
	noneOfTheCopy(t, "busy", w.Body.String())
}

func TestLivePlaces(t *testing.T) {
	for most, want := range map[int]int{1: 1, 2: 1, 3: 2, 4: 3, 64: 48} {
		if got := livePlaces(newRenderGate(most, time.Second)); got != want {
			t.Errorf("%d of %d", got, most)
		}
	}
	if livePlaces(nil) != 0 {
		t.Error("a limit where there is none")
	}
}

// a guarded page with nothing live on it is not drawn for everybody at every
// short clock; one that was not kept for another reason is asked again
func TestAGuardedPageWithNothingLiveIsNotTriedAgain(t *testing.T) {
	for _, never := range []bool{true, false} {
		render, n := countingRenderer(func(*http.Request) (int, http.Header, string) {
			h := http.Header{"Content-Type": {"text/html"}, http.CanonicalHeaderKey(unkeptHeader): {"why"}}
			if never {
				h.Set(noLiveHeader, "1")
			}
			return 200, h, "<html>x</html>"
		})
		i := newIsr(render, nil, func(string) {})
		now := time.Now()
		i.now = func() time.Time { return now }
		policy := &isrPolicy{manual: true, pattern: "/", guarded: true}
		for range 5 {
			if _, out := serve(t, i, policy, "/"); out != isrBypass {
				t.Fatal(out)
			}
			now = now.Add(2 * renderFailureCool)
		}
		if want := map[bool]int32{true: 1, false: 5}[never]; *n != want {
			t.Errorf("nothing live %v: drawn %d times for nobody", never, *n)
		}
		// until the data changes, or the build
		i.invalidatePath("/")
		serve(t, i, policy, "/")
		was := *n
		i.newTable(nil, nil)
		serve(t, i, policy, "/")
		if *n != was+1 {
			t.Error("a new build was not asked")
		}
	}
}

// the same under borgo reload, where one front goes on with the new build
func TestAReloadPurgesWhatIsNoLongerEverybodys(t *testing.T) {
	isolateRegistry(t)
	var mu sync.Mutex
	purged := map[string]bool{}
	OnPurge(func(p Purge) { mu.Lock(); purged[p.Kind+" "+p.Value] = true; mu.Unlock() })
	t.Cleanup(func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() })
	defer startPurges(nil).stop()
	_, bravo, b, _ := twoBuilds(t)
	bravo.guards.Store(true)
	ask(b, "/kept")
	secondBuild(t)
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		mu.Lock()
		got := slices.Sorted(maps.Keys(purged))
		mu.Unlock()
		if slices.Equal(got, []string{"path /held-copy", "path /kept"}) {
			return
		}
		if len(got) > 2 || time.Now().After(end) {
			t.Fatalf("purged %v", got)
		}
	}
}

func TestAPurgeForgetsWhichNamesAPageReads(t *testing.T) {
	c, err := newMirrorCache("", 64<<20, 0, testMirrorKey, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	c.learnQuery("/q", "id", true)
	c.learnQuery("/other", "id", true)
	c.purge(purgeKindPath, "/q")
	if got := c.queryOf("/q", "id=ada&x=1"); got != "id=ada&x=1" {
		t.Errorf("the origin is asked for %q", got)
	}
	if got := c.queryOf("/other", "id=ada&x=1"); got != "id=ada" {
		t.Errorf("%q", got)
	}
}
