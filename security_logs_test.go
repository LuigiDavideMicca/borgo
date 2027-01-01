package borgo

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// docs/design/security-tests.md, the limits: what a stranger can make the
// process write, hold and do. Found on the live 1.4 sites: eight connections
// asking for one cached page with a long query, each query different, wrote
// 415 MiB of log in thirty seconds - the render refused each (431), and the
// cache said so in a line that carried the whole query, once per query.

// a render service that refuses every page with the given status
func refusingRenderer(t *testing.T, status int, renders *int32) *url.URL {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/"}, {"pattern": "/news", "seconds": 60}, {"pattern": "/posts/:slug", "seconds": 60}}})
			return
		}
		atomic.AddInt32(renders, 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(status)
		io.WriteString(w, "<html>refused</html>")
	}))
	t.Cleanup(server.Close)
	u, _ := url.Parse(server.URL)
	return u
}

type lineLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *lineLog) add(line string) {
	l.mu.Lock()
	l.lines = append(l.lines, line)
	l.mu.Unlock()
}

func (l *lineLog) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

// A note of the page cache is said once per page of the app - per route and
// site - not once per address a client can spell, and it holds no query.
func TestTheCacheSaysAThingOncePerRouteAndNeverAQuery(t *testing.T) {
	var renders int32
	var said lineLog
	pages := newIsr(nil, nil, said.add)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: pages}, refusingRenderer(t, http.StatusRequestHeaderFieldsTooLarge, &renders), testInternalKey, testRenderWait)
	const secret = "token-in-a-query-5e1f"
	for i := range 300 {
		// a different query each time, and a different page of one route
		for _, target := range []string{
			fmt.Sprintf("/news?reset=%s&n=%d&pad=%s", secret, i, strings.Repeat("x", 2000)),
			fmt.Sprintf("/posts/p%d?reset=%s", i, secret),
		} {
			r := httptest.NewRequest("GET", target, nil)
			r.Host = "app.example"
			front.ServeHTTP(httptest.NewRecorder(), r)
		}
	}
	pages.drain()
	lines := said.all()
	if len(lines) == 0 {
		t.Fatal("nothing was said of a page that declares revalidate and is never cached")
	}
	// two routes were asked: two notes, whatever was asked of them
	if len(lines) > 2 {
		t.Errorf("%d lines for 600 requests of 2 routes: a client writes the log at will\n%s", len(lines), strings.Join(lines[:3], "\n"))
	}
	total := 0
	for _, line := range lines {
		total += len(line)
		if strings.Contains(line, "?") || strings.Contains(line, secret) || strings.Contains(line, "xxxx") {
			t.Errorf("a query is in the log: %.200q", line)
		}
		if len(line) > 600 {
			t.Errorf("a line of %d bytes", len(line))
		}
		if !strings.Contains(line, "/news") && !strings.Contains(line, "/posts/:slug") {
			t.Errorf("the line does not name its route: %q", line)
		}
	}
	if total > 2000 {
		t.Errorf("%d bytes of log from requests a stranger chose", total)
	}
}

// the label of a key, wherever it is written: no query, no control
// character a client put in a path, and never longer than a line should be
func TestAKeysLabelIsItsPageNotWhatAClientTyped(t *testing.T) {
	r := httptest.NewRequest("GET", "/docs/intro?token=abc&next=%0Aforged", nil)
	r.Host = "app.example"
	label := keyLabel(cacheKey(r, false))
	if label != "http://app.example/docs/intro" {
		t.Errorf("%q", label)
	}
	long := httptest.NewRequest("GET", "/"+strings.Repeat("a", 5000)+"?q=1", nil)
	long.Host = "app.example"
	if label := keyLabel(cacheKey(long, false)); len(label) > 300 || strings.Contains(label, "q=1") {
		t.Errorf("a label of %d bytes", len(label))
	}
	for _, forged := range []string{"/a%0Aborgo:%20forged", "/a%0D%0Ax", "/a%1B[31m", "/a%00b"} {
		r := httptest.NewRequest("GET", forged, nil)
		r.Host = "app.example"
		label := keyLabel(cacheKey(r, false))
		for _, c := range label {
			if c < 0x20 || c == 0x7f {
				t.Errorf("%q: the label holds the control character %U: %q", forged, c, label)
			}
		}
	}
}

// An address longer than any page's is refused at the door, 414, before the
// cache is asked and before the render service is: it is the request that
// made every line above, and no page of an app has one.
func TestAnAddressLongerThanTheLimitIsRefusedAtTheDoor(t *testing.T) {
	renderer := newSecurityRenderer(t)
	var apiCalls int32
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { atomic.AddInt32(&apiCalls, 1) })
	var said lineLog
	pages := newIsr(nil, nil, said.add)
	for name, door := range map[string]http.Handler{
		"the front":    newFrontHandler(api, frontOptions{isr: pages, security: &securityConfig{enabled: true, csp: cspDefault}}, renderer.url, testInternalKey, testRenderWait),
		"an api alone": apiOnlyHandler(&securityConfig{enabled: true, csp: cspDefault}, 0, nil, api, nil),
	} {
		before := renderer.count()
		for _, target := range []string{
			"/news?pad=" + strings.Repeat("x", defaultMaxURL),
			"/" + strings.Repeat("a", defaultMaxURL+1),
			"/api/hello?pad=" + strings.Repeat("x", defaultMaxURL),
			"/assets/app.js?" + strings.Repeat("x", defaultMaxURL),
		} {
			r := httptest.NewRequest("GET", target, nil)
			r.Host = "app.example"
			w := httptest.NewRecorder()
			door.ServeHTTP(w, r)
			if w.Code != http.StatusRequestURITooLong {
				t.Errorf("%s: %d bytes of address: %d, want 414", name, len(target), w.Code)
			}
			if w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("%s: the 414's headers: %v", name, w.Header())
			}
			if w.Body.Len() > 200 {
				t.Errorf("%s: the refusal repeats %d bytes", name, w.Body.Len())
			}
		}
		if renderer.count() != before || atomic.LoadInt32(&apiCalls) != 0 {
			t.Errorf("%s: an address past the limit was rendered or handled", name)
		}
		// one byte under the limit is a request like any other
		r := httptest.NewRequest("GET", "/api/hello?pad="+strings.Repeat("x", defaultMaxURL-len("/api/hello?pad=")), nil)
		r.Host = "app.example"
		w := httptest.NewRecorder()
		door.ServeHTTP(w, r)
		if w.Code == http.StatusRequestURITooLong {
			t.Errorf("%s: an address of exactly the limit was refused", name)
		}
		atomic.StoreInt32(&apiCalls, 0)
	}
	pages.drain()
	if lines := said.all(); len(lines) != 0 {
		t.Errorf("the refusals wrote to the log: %q", lines)
	}
	// the monitors are asked by machines with short addresses: never in the way
	front := newFrontHandler(api, frontOptions{}, renderer.url, testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "10.0.0.7", "/healthz"); w.Code == http.StatusRequestURITooLong {
		t.Error("/healthz was refused")
	}
}

// BORGO_MAX_URL is the limit, in bytes: a number, 0 for none, and anything
// else refuses the boot by name
func TestTheLimitOfAnAddressIsTheOperatorsToSay(t *testing.T) {
	for value, want := range map[string]int{"": defaultMaxURL, "4096": 4096, "0": 0, "65536": 65536} {
		t.Setenv("BORGO_MAX_URL", value)
		if got, err := envMaxURL(); err != nil || got != want {
			t.Errorf("BORGO_MAX_URL=%q: %d %v, want %d", value, got, err, want)
		}
	}
	for _, bad := range []string{"8k", "-1", "1.5", " 8192", "many"} {
		t.Setenv("BORGO_MAX_URL", bad)
		if _, err := envMaxURL(); err == nil || !strings.Contains(err.Error(), "BORGO_MAX_URL") {
			t.Errorf("BORGO_MAX_URL=%q booted: %v", bad, err)
		}
	}
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{maxURL: 64}, renderer.url, testInternalKey, testRenderWait)
	if w := hostGet(t, front, "GET", "app.example", "/news?"+strings.Repeat("x", 64)); w.Code != http.StatusRequestURITooLong {
		t.Errorf("a limit of 64: %d", w.Code)
	}
	off := newFrontHandler(http.NotFoundHandler(), frontOptions{maxURL: -1}, renderer.url, testInternalKey, testRenderWait)
	if w := hostGet(t, off, "GET", "app.example", "/?"+strings.Repeat("x", 3*defaultMaxURL)); w.Code == http.StatusRequestURITooLong {
		t.Error("no limit asked, and a long address was refused")
	}
}

// while the render service is down every page request fails, and each wrote
// a line with its path: one line a second says it as well, with how many
func TestARenderServiceThatIsDownIsSaidOnceAMomentNotOncePerRequest(t *testing.T) {
	dead := httptest.NewServer(http.NotFoundHandler())
	u, _ := url.Parse(dead.URL)
	dead.Close()
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{}, u, testInternalKey, 200*time.Millisecond)
	out := captureLog(t, func() {
		for i := range 200 {
			r := httptest.NewRequest("GET", fmt.Sprintf("/p%d/%s%%0Aborgo:%%20forged", i, strings.Repeat("a", 3000)), nil)
			r.Host = "app.example"
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			if w.Code != http.StatusServiceUnavailable && w.Code != http.StatusGatewayTimeout {
				t.Fatalf("request %d: %d", i, w.Code)
			}
		}
	})
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) > 5 {
		t.Errorf("%d lines for 200 requests in a moment", len(lines))
	}
	if len(out) > 4000 {
		t.Errorf("%d bytes of log", len(out))
	}
	for _, line := range lines {
		if strings.Contains(line, "forged") && strings.HasPrefix(strings.TrimSpace(line), "borgo: forged") {
			t.Errorf("a client wrote a line of the log: %q", line)
		}
	}
}

// the path of a request that made a handler panic is a client's text: a %0A
// in it was a second line of the log
func TestThePanicLineIsOneLineWhateverThePath(t *testing.T) {
	var logs bytes.Buffer
	was := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(was)
	h := recoverMiddleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/a%0Aforged%20line"+strings.Repeat("x", 500), nil))
	first, _, _ := strings.Cut(logs.String(), "\n")
	if !strings.Contains(first, "panic serving GET /api/a?forged line") || !strings.HasSuffix(first, "...: boom") {
		t.Errorf("the panic line: %q", first)
	}
}
