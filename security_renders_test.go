package borgo

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// docs/design/security-tests.md, the limits: BORGO_MAX_INFLIGHT bounded the
// api and nothing bounded the renders. Addresses no page answers, a few
// hundred a second, are each a render: the live sites served 2 to 17 requests
// a second under them, failed most visitors of pages that were cached, and
// the front was killed at its memory limit.

// a render service whose pages wait until they are let go: how many are in
// flight at once, and the most there ever were
type heldRenders struct {
	url      *url.URL
	release  chan struct{}
	inflight int32
	most     int32
	total    int32
}

func newHeldRenders(t *testing.T) *heldRenders {
	t.Helper()
	h := &heldRenders{release: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/"}, {"pattern": "/news", "seconds": 60}, {"pattern": "/:slug"}}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		// the cached page and the home page answer at once: they are how the test warms the front
		// and so do the names the front asks the render service by itself, a probe among them
		if r.URL.Path == "/news" || r.URL.Path == "/" || strings.HasPrefix(r.URL.Path, "/__borgo") || r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
			io.WriteString(w, "<html>"+r.URL.Path+"</html>")
			return
		}
		now := atomic.AddInt32(&h.inflight, 1)
		atomic.AddInt32(&h.total, 1)
		for {
			most := atomic.LoadInt32(&h.most)
			if now <= most || atomic.CompareAndSwapInt32(&h.most, most, now) {
				break
			}
		}
		select {
		case <-h.release:
		case <-r.Context().Done():
		}
		atomic.AddInt32(&h.inflight, -1)
		io.WriteString(w, "<html>slow</html>")
	}))
	t.Cleanup(server.Close)
	h.url, _ = url.Parse(server.URL)
	return h
}

func TestTheRenderServiceIsAskedForAsManyPagesAsTheLimitAndNoMore(t *testing.T) {
	renders := newHeldRenders(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "logo.svg"), []byte("<svg/>"), 0o644); err != nil {
		t.Fatal(err)
	}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "api") })
	front := newFrontHandler(api, frontOptions{
		maxRenders: 4, renderWait: 150 * time.Millisecond,
		isr: newIsr(nil, nil, func(string) {}), assets: newAssetIndex(root, buildOutputs{}, false),
		security: &securityConfig{enabled: true, csp: cspDefault},
	}, renders.url, testInternalKey, 30*time.Second)
	var client atomic.Int32
	get := func(target string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		// (each from an address of its own: one has a share)
		r.RemoteAddr = fmt.Sprintf("192.0.2.%d:9", client.Add(1)%250)
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	// the cached page is in the cache before the flood
	if w := get("/news"); w.Code != 200 {
		t.Fatalf("warming /news: %d", w.Code)
	}
	if w := get("/news"); w.Header().Get("X-Borgo-Cache") != "hit" {
		t.Fatalf("/news is not cached: %q", w.Header().Get("X-Borgo-Cache"))
	}

	// sixty addresses no page was written for, at once
	const flood = 60
	var wg sync.WaitGroup
	codes := make([]int, flood)
	retry := make([]string, flood)
	for i := range flood {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := get(fmt.Sprintf("/nothing-%d", i))
			codes[i], retry[i] = w.Code, w.Header().Get("Retry-After")
			if w.Code == http.StatusServiceUnavailable && (w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Cache-Control") != "no-store") {
				t.Errorf("the 503's headers: %v", w.Header())
			}
		}()
	}
	// while they wait: four are being rendered, and everything that needs no render is served
	deadline := time.Now().Add(5 * time.Second)
	for atomic.LoadInt32(&renders.inflight) < 4 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if got := atomic.LoadInt32(&renders.inflight); got != 4 {
		t.Fatalf("%d renders in flight, want the limit, 4", got)
	}
	started := time.Now()
	for range 20 {
		if w := get("/news"); w.Code != 200 || w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("a cached page while the renders are saturated: %d %q", w.Code, w.Header().Get("X-Borgo-Cache"))
		}
		if w := get("/logo.svg"); w.Code != 200 {
			t.Errorf("a file of public/ while the renders are saturated: %d", w.Code)
		}
		if w := get("/api/hello"); w.Code != 200 || w.Body.String() != "api" {
			t.Errorf("the api while the renders are saturated: %d", w.Code)
		}
		if w := get("/healthz"); w.Code == http.StatusServiceUnavailable && strings.Contains(w.Body.String(), "rendering as many") {
			t.Errorf("/healthz was queued behind the renders")
		}
	}
	if took := time.Since(started); took > 2*time.Second {
		t.Errorf("what needs no render took %s while the renders were saturated", took)
	}
	// everybody past the limit and its queue is told to come back, in the moment the queue waits
	time.Sleep(400 * time.Millisecond)
	if got := atomic.LoadInt32(&renders.most); got > 4 {
		t.Errorf("%d renders were in flight at once, past the limit of 4", got)
	}
	close(renders.release)
	wg.Wait()
	served, turnedAway := 0, 0
	for i, code := range codes {
		switch code {
		case 200:
			served++
		case http.StatusServiceUnavailable:
			turnedAway++
			if retry[i] == "" {
				t.Errorf("request %d: a 503 without Retry-After", i)
			}
		default:
			t.Errorf("request %d: %d", i, code)
		}
	}
	if served != 4 || turnedAway != flood-4 {
		t.Errorf("%d served and %d turned away, want 4 and %d", served, turnedAway, flood-4)
	}
	if got := atomic.LoadInt32(&renders.total); got != 4 {
		t.Errorf("the render service was asked %d times for %d requests under a limit of 4", got, flood)
	}
	// the places are given back: the next page is rendered
	if w := get("/after"); w.Code != 200 {
		t.Errorf("after the flood: %d", w.Code)
	}
}

// a request that waited for a place and got one in the moment is served, not refused
func TestARequestWaitsAMomentForAPlace(t *testing.T) {
	gate := newRenderGate(1, 30*time.Second)
	if !gate.enter(nil) {
		t.Fatal("an empty gate refused")
	}
	entered := make(chan bool, 1)
	go func() { entered <- gate.enter(nil) }()
	waitFor(t, func() bool { return gate.waiting.Load() == 1 }, "the one that waits")
	gate.leave()
	select {
	case ok := <-entered:
		if !ok {
			t.Error("a request that waited was refused though a place came free")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the waiter never entered")
	}
	// one waits, as many as the room; the next is turned away at once, with no wait
	go func() { entered <- gate.enter(nil) }()
	waitFor(t, func() bool { return gate.waiting.Load() == 1 }, "the one that waits")
	started := time.Now()
	if gate.enter(nil) {
		t.Error("past the queue, a request entered")
	}
	if time.Since(started) > 10*time.Second {
		t.Error("a request past the queue waited before it was refused")
	}
	// a visitor who left gives its place in the queue back
	gate.leave()
	<-entered
	done := make(chan struct{})
	close(done)
	if gate.enter(done) {
		t.Error("a request that had ended took a place")
	}
	gate.leave()
	// no gate, no limit
	var none *renderGate
	if !none.enter(nil) {
		t.Error("a nil gate refused")
	}
	none.leave()
}

func TestTheLimitOfRendersIsTheOperatorsToSay(t *testing.T) {
	for value, want := range map[string]int{"": defaultMaxRenders, "8": 8, "0": 0, "512": 512} {
		t.Setenv("BORGO_MAX_RENDERS", value)
		if got, err := envMaxRenders(); err != nil || got != want {
			t.Errorf("BORGO_MAX_RENDERS=%q: %d %v, want %d", value, got, err, want)
		}
	}
	for _, bad := range []string{"many", "-1", "1.5", "8 "} {
		t.Setenv("BORGO_MAX_RENDERS", bad)
		if _, err := envMaxRenders(); err == nil || !strings.Contains(err.Error(), "BORGO_MAX_RENDERS") {
			t.Errorf("BORGO_MAX_RENDERS=%q booted: %v", bad, err)
		}
	}
	if newRenderGate(0, time.Second) != nil || newRenderGate(-1, time.Second) != nil {
		t.Error("no limit asked, and a gate was made")
	}
}

// the page cache's own renders - a cold page, a regeneration behind a stale
// copy - are renders too: bounded with the rest, and a stale copy keeps
// being served while there is no place to render its successor
func TestASharedRenderTakesAPlaceLikeAnyOther(t *testing.T) {
	renders := newHeldRenders(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 1, renderWait: 50 * time.Millisecond, isr: newIsr(nil, nil, func(string) {})}, renders.url, testInternalKey, 30*time.Second)
	get := func(target string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	get("/news")
	// the one place is held by a slow page
	go get("/slow")
	deadline := time.Now().Add(5 * time.Second)
	for atomic.LoadInt32(&renders.inflight) < 1 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	for range 5 {
		if w := get("/news"); w.Code != 200 || w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("the cached page: %d %q", w.Code, w.Header().Get("X-Borgo-Cache"))
		}
	}
	if w := get("/other"); w.Code != http.StatusServiceUnavailable {
		t.Errorf("a second page with one place: %d", w.Code)
	}
	close(renders.release)
}

// A file of the build that is not there - /assets/app-old.js after a deploy,
// /assets/wp-login.php from a scanner - was a page render each: the 404 page
// of the app, drawn for a script tag. The front knows what the build wrote
// and what the routes are: it answers these itself.
func TestAMissingFileOfTheBuildIsAnsweredWithoutARender(t *testing.T) {
	renderer := newSecurityRenderer(t)
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "assets", "app-1a2b3c4d.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatal(err)
	}
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{assets: newAssetIndex(root, buildOutputs{}, false), security: &securityConfig{enabled: true, csp: cspDefault}}, renderer.url, testInternalKey, testRenderWait)
	get := func(method, target string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, target, nil)
		r.Host = "app.example"
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	// the table is read by a first page
	if w := get("GET", "/"); w.Code != 200 {
		t.Fatalf("/: %d", w.Code)
	}
	before := renderer.count()
	for _, target := range []string{"/assets/app-00000000.js", "/assets/wp-login.php", "/assets/a/b/c.css", "/assets/app-1a2b3c4d.js.map", "/assets", "/assets/x?y=1"} {
		for _, method := range []string{"GET", "HEAD"} {
			w := get(method, target)
			if w.Code != http.StatusNotFound {
				t.Errorf("%s %s: %d", method, target, w.Code)
			}
			if w.Header().Get("X-Content-Type-Options") != "nosniff" || strings.Contains(w.Header().Get("Cache-Control"), "immutable") || strings.Contains(w.Header().Get("Cache-Control"), "public") {
				t.Errorf("%s %s: headers %v", method, target, w.Header())
			}
			if strings.Contains(w.Body.String(), "<html") {
				t.Errorf("%s %s: a page was drawn: %q", method, target, w.Body.String())
			}
		}
	}
	if got := renderer.count(); got != before {
		t.Errorf("%d renders for files of the build that are not there", got-before)
	}
	// the file that is there is served, and a page elsewhere is still the render service's to answer
	if w := get("GET", "/assets/app-1a2b3c4d.js"); w.Code != 200 || w.Body.String() != "console.log(1)" {
		t.Errorf("the file itself: %d %q", w.Code, w.Body.String())
	}
	if w := get("GET", "/no-such-page"); !strings.Contains(w.Body.String(), "<html") {
		t.Errorf("a page that is not there is the app's 404 to draw: %q", w.Body.String())
	}
	// a POST is not a file's request: the render service answers it as before
	if w := get("POST", "/assets/app-00000000.js"); renderer.count() == before+1 && w.Code == 0 {
		t.Error("unreachable")
	}
}

// under borgo dev the build's files come and go between two saves, and the
// render service answers for them: nothing is refused there
func TestAMissingFileOfTheBuildIsTheRenderServicesInDev(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{dev: true, assets: newAssetIndex(t.TempDir(), buildOutputs{}, true)}, renderer.url, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "app.example", "/")
	before := renderer.count()
	hostGet(t, front, "GET", "app.example", "/assets/client.js")
	if renderer.count() != before+1 {
		t.Error("in dev a file of /assets that the front does not have was not asked of the render service")
	}
}

// An Upgrade header is anybody's to write: a page asked for with one is a
// render like any other, and holds a place. It used to be let past the limit,
// and past the connections the limit leaves, where every other visitor waited
// with no answer.
func TestAnUpgradeHeaderIsNotAWayPastTheLimit(t *testing.T) {
	for name, headers := range map[string][]string{
		"a word":      {"Upgrade", "x"},
		"a handshake": {"Upgrade", "websocket", "Connection", "Upgrade", "Sec-WebSocket-Version", "13", "Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="},
	} {
		renders := newHeldRenders(t)
		front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 4, renderWait: 50 * time.Millisecond}, renders.url, testInternalKey, 10*time.Second)
		var wg sync.WaitGroup
		var refused int32
		for i := range 30 {
			wg.Go(func() {
				r := httptest.NewRequest("GET", fmt.Sprintf("/slow%d", i), nil)
				for k := 0; k < len(headers); k += 2 {
					r.Header.Set(headers[k], headers[k+1])
				}
				w := httptest.NewRecorder()
				front.ServeHTTP(w, r)
				if w.Code == http.StatusServiceUnavailable && w.Header().Get("Retry-After") == "1" {
					atomic.AddInt32(&refused, 1)
				}
			})
		}
		waitUntil(t, "the refusals", func() bool { return atomic.LoadInt32(&refused)+atomic.LoadInt32(&renders.inflight) >= 30 })
		if most := atomic.LoadInt32(&renders.most); most > 4 {
			t.Errorf("%s: %d renders in flight past a limit of 4", name, most)
		}
		close(renders.release)
		wg.Wait()
	}
}

// and an open websocket is not a render: the places are free while it lasts
func TestAnOpenWebsocketHoldsNoPlace(t *testing.T) {
	hold := make(chan struct{})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") == "" {
			io.WriteString(w, "<html>page</html>")
			return
		}
		conn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		<-hold
	}))
	defer renderer.Close()
	defer close(hold)
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 1, renderWait: 50 * time.Millisecond}, u, testInternalKey, testRenderWait))
	defer front.Close()
	for i := range 3 {
		conn, err := net.Dial("tcp", front.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		io.WriteString(conn, "GET /socket HTTP/1.1\r\nHost: app.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil || res.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("socket %d: %v %v", i, res, err)
		}
	}
	res, err := http.Get(front.URL + "/page")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Errorf("a page beside three open sockets, at a limit of 1: %d", res.StatusCode)
	}
}

// A place is for rendering, not for waiting on a client that is still
// sending: posts that never finished, from one address, took them all.
func TestUnfinishedBodiesOfOneClientLeaveTheRendersToOthers(t *testing.T) {
	var got, posts atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			posts.Add(1)
		}
		n, _ := io.Copy(io.Discard, r.Body)
		got.Store(n)
		io.WriteString(w, "<html>page</html>")
	}))
	// closed after the connections below: a server waits for those it has open
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 8, renderWait: 100 * time.Millisecond}, u, testInternalKey, 10*time.Second))
	t.Cleanup(front.Close)
	post := func(head string) net.Conn {
		t.Helper()
		conn, err := net.Dial("tcp", front.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		io.WriteString(conn, "POST /form HTTP/1.1\r\nHost: app.example\r\nContent-Type: text/plain\r\n"+head)
		return conn
	}
	answer := func(conn net.Conn) int {
		t.Helper()
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode
	}
	page := func(when string) {
		t.Helper()
		res, err := http.Get(front.URL + "/page")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Errorf("a page %s: %d", when, res.StatusCode)
		}
	}
	// small ones, of a length stated and not
	for i := range 20 {
		if i%2 == 0 {
			post("Content-Length: 1000\r\n\r\na")
		} else {
			post("Transfer-Encoding: chunked\r\n\r\n1\r\na\r\n")
		}
	}
	time.Sleep(100 * time.Millisecond)
	page("beside twenty small bodies that never end")

	// large ones hold a quarter of the places, two of eight, and the third
	// waits its moment and is told so
	size := receivedBody * 4
	large := fmt.Sprintf("Content-Length: %d\r\n\r\na", size)
	first := post(large)
	second := post(large)
	waitFor(t, func() bool { return posts.Load() == 2 }, "the two large bodies to hold their places")
	if code := answer(post(large)); code != http.StatusTooManyRequests {
		t.Errorf("a third large body of one client: %d, want 429", code)
	}
	page("beside two large bodies that never end")
	// they were only slow: each arrives whole, and gives its place to the next
	for _, conn := range []net.Conn{first, second, nil} {
		if conn == nil {
			conn = post(large)
		}
		io.WriteString(conn, strings.Repeat("a", size-1))
		if code := answer(conn); code != 200 || got.Load() != int64(size) {
			t.Errorf("a slow upload: %d, %d bytes of %d", code, got.Load(), size)
		}
	}
	// chunked and past the size read ahead: nothing of it is lost
	conn := post("Transfer-Encoding: chunked\r\n\r\n")
	for range 5 {
		fmt.Fprintf(conn, "%x\r\n%s\r\n", receivedBody/2, strings.Repeat("b", receivedBody/2))
	}
	io.WriteString(conn, "0\r\n\r\n")
	if code := answer(conn); code != 200 || got.Load() != int64(receivedBody/2*5) {
		t.Errorf("a chunked upload: %d, %d bytes", code, got.Load())
	}
}

// what the body's last byte frees is the client's share, not the place: a
// page that takes its time after a large post does not count as an upload
func TestAnUploadThatArrivedIsNoLongerCountedAsOne(t *testing.T) {
	arrived, release := make(chan struct{}, 4), make(chan struct{})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		if r.Method == http.MethodPost {
			arrived <- struct{}{}
			<-release
		}
		io.WriteString(w, "ok")
	}))
	defer renderer.Close()
	defer close(release)
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 4, renderWait: 50 * time.Millisecond}, u, testInternalKey, 10*time.Second))
	defer front.Close()
	for i := range 3 {
		go func() {
			if res, err := http.Post(front.URL+"/form", "text/plain", strings.NewReader(strings.Repeat("a", receivedBody*2))); err == nil {
				res.Body.Close()
			}
		}()
		select {
		case <-arrived:
		case <-time.After(5 * time.Second):
			t.Fatalf("upload %d waited for one whose body had arrived", i)
		}
	}
}

// a body that goes silent before a render was asked for is said to its sender
func TestASmallBodyThatStallsAnswers408(t *testing.T) {
	renders := newHeldRenders(t)
	srv := httptest.NewUnstartedServer(newFrontHandler(http.NotFoundHandler(), frontOptions{maxRenders: 4}, renders.url, testInternalKey, testRenderWait))
	srv.Config.ReadTimeout = 200 * time.Millisecond
	srv.Start()
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	io.WriteString(conn, "POST /form HTTP/1.1\r\nHost: app.example\r\nContent-Length: 10\r\n\r\na")
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusRequestTimeout {
		t.Errorf("%d, want 408", res.StatusCode)
	}
	if n := atomic.LoadInt32(&renders.total); n != 0 {
		t.Errorf("the render service was asked %d times for a body that never came", n)
	}
}
