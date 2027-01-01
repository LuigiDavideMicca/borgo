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

// What docs/security.md and docs/sites.md promise of a process that serves
// several sites, held on every release: docs/design/security-tests.md is the
// matrix these tests fill. Group 1, site selection.

// a render service for the security tests: a route table whose pages, site
// files and cards are all kept by the front, every answer naming the site the
// front stated, and every request it saw kept by "method uri"
type securityRenderer struct {
	mu      sync.Mutex
	seen    map[string]http.Header
	renders int32
	url     *url.URL
}

func newSecurityRenderer(t *testing.T) *securityRenderer {
	t.Helper()
	s := &securityRenderer{seen: map[string]http.Header{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{
				"boot": 1,
				"routes": []map[string]any{
					{"pattern": "/"},
					{"pattern": "/news", "seconds": 60, "tags": []string{"news"}},
					{"pattern": "/sitemap.xml", "seconds": 60},
					{"pattern": "/robots.txt", "seconds": 60},
					{"pattern": "/llms.txt", "seconds": 60},
					{"pattern": "/feed.xml", "seconds": 60},
					{"pattern": "/og/:path+", "seconds": 60},
					{"pattern": "/form"},
				},
			})
			return
		}
		atomic.AddInt32(&s.renders, 1)
		s.mu.Lock()
		s.seen[r.Method+" "+r.URL.RequestURI()+" shared="+r.Header.Get(sharedRenderHeader)] = r.Header.Clone()
		s.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		// what a site's own answer holds: its canonical, its counter's id, its sitemap
		site := r.Header.Get(siteHeader)
		fmt.Fprintf(w, "<html>site=%s canonical=https://%s.example%s analytics=id-%s</html>", site, site, r.URL.Path, site)
	}))
	t.Cleanup(server.Close)
	s.url, _ = url.Parse(server.URL)
	return s
}

func (s *securityRenderer) count() int32 { return atomic.LoadInt32(&s.renders) }

// a front with every door a request can be answered by: pages, the page
// cache, public/, /_vitals, /_image's path, a websocket relay and an api
func everyDoorFront(t *testing.T, renderer *securityRenderer, site bootSite, api http.Handler) http.Handler {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"logo.svg": "<svg/>", "assets/app-1a2b3c4d.js": "console.log(1)"} {
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ws := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusSwitchingProtocols) })
	if api == nil {
		api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "api") })
	}
	return newFrontHandler(api, frontOptions{
		trusted: nil, site: site, isr: newIsr(nil, nil, func(string) {}), ws: ws,
		assets: newAssetIndex(root, buildOutputs{}, false), vitals: newVitalsBook(), metrics: newMetrics(time.Now()),
	}, renderer.url, testInternalKey, testRenderWait)
}

// 1a. A name no site answers under is refused at the door, whatever was asked
// and however: nothing is rendered, read from disk, counted or handed to a
// handler under a name the table does not have.
func TestANameNoSiteAnswersIsRefusedOnEveryDoor(t *testing.T) {
	renderer := newSecurityRenderer(t)
	var apiCalls int32
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { atomic.AddInt32(&apiCalls, 1) })
	front := everyDoorFront(t, renderer, bootSites(t, nil), api)
	// the tables are read by a first request of a real site
	if w := hostGet(t, front, "GET", "react.example", "/"); w.Code != 200 {
		t.Fatalf("react's home: %d", w.Code)
	}
	before := renderer.count()
	doors := []struct{ method, target string }{
		{"GET", "/"}, {"HEAD", "/"}, {"GET", "/news"}, {"GET", "/news?__borgo=props"}, {"POST", "/form"}, {"POST", "/form?/save"},
		{"GET", "/api/hello"}, {"POST", "/api/tasks"}, {"OPTIONS", "/api/tasks"},
		{"GET", "/assets/app-1a2b3c4d.js"}, {"GET", "/logo.svg"}, {"GET", "/favicon.ico"},
		{"POST", "/_vitals"}, {"POST", "/_theme"}, {"GET", "/_image?src=%2Flogo.svg&w=640"},
		{"GET", "/sitemap.xml"}, {"GET", "/sitemaps/1.xml"}, {"GET", "/robots.txt"}, {"GET", "/llms.txt"}, {"GET", "/llms-full.txt"},
		{"GET", "/feed.xml"}, {"GET", "/og/news.png"}, {"GET", "/ws"}, {"GET", "/no-such-page"}, {"DELETE", "/news"},
	}
	for _, host := range []string{"evil.example", "react.example.evil.example", "evil.example:443", "203.0.113.9", "xn--80ak6aa92e.com", ""} {
		for _, door := range doors {
			r := httptest.NewRequest(door.method, door.target, strings.NewReader("theme=dark"))
			r.Host = host
			r.RemoteAddr = "203.0.113.7:4000"
			if door.target == "/ws" {
				r.Header.Set("Upgrade", "websocket")
				r.Header.Set("Connection", "Upgrade")
			}
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			if w.Code != http.StatusMisdirectedRequest {
				t.Errorf("Host %q, %s %s: %d, want 421 (%q)", host, door.method, door.target, w.Code, w.Body.String())
			}
			if strings.Contains(w.Body.String(), "site=") || w.Header().Get("Set-Cookie") != "" {
				t.Errorf("Host %q, %s %s: answered as a site: %q %q", host, door.method, door.target, w.Body.String(), w.Header().Get("Set-Cookie"))
			}
			// a refusal is nobody's page: no cache in front may keep it for the name
			if cc := w.Header().Get("Cache-Control"); strings.Contains(cc, "public") || strings.Contains(cc, "s-maxage") {
				t.Errorf("Host %q, %s %s: the refusal may be stored: %q", host, door.method, door.target, cc)
			}
		}
	}
	if got := renderer.count(); got != before {
		t.Errorf("the render service was asked %d times under a name no site has", got-before)
	}
	if got := atomic.LoadInt32(&apiCalls); got != 0 {
		t.Errorf("an api handler ran %d times under a name no site has", got)
	}
	// and the refusals stored nothing: the real site's page is rendered for it, not answered from a refusal
	if w := hostGet(t, front, "GET", "react.example", "/news"); w.Code != 200 || !strings.Contains(w.Body.String(), "site=react") {
		t.Errorf("react after the refusals: %d %q", w.Code, w.Body.String())
	}
}

// the monitors are asked by address, by a load balancer that knows no name:
// answered whatever the Host. The names of the two processes are nobody's.
func TestTheMonitorsAnswerAnyNameAndTheInternalNamesNone(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := everyDoorFront(t, renderer, bootSites(t, nil), nil)
	for _, target := range []string{"/healthz", "/readyz"} {
		if w := hostGet(t, front, "GET", "10.0.0.7:3000", target); w.Code == http.StatusMisdirectedRequest {
			t.Errorf("%s under an address was refused as a name", target)
		}
	}
	for _, host := range []string{"evil.example", "react.example", "127.0.0.1:3000"} {
		for _, target := range []string{"/__borgo/routes", "/__borgo/render", "/x/../__borgo/routes"} {
			if w := hostGet(t, front, "GET", host, target); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "routes") {
				t.Errorf("Host %s, %s: %d %q, want a 404 that says nothing", host, target, w.Code, w.Body.String())
			}
		}
	}
}

// 1b. A name is the site's however a client spells it: with a port, a dot at
// its end, in capitals. One site, and one cached copy of each of its pages.
func TestASiteIsItsNameHoweverItIsSpelled(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := everyDoorFront(t, renderer, bootSites(t, nil), nil)
	if w := hostGet(t, front, "GET", "react.example", "/news"); !strings.Contains(w.Body.String(), "site=react") {
		t.Fatalf("react: %d %q", w.Code, w.Body.String())
	}
	for _, host := range []string{"react.example:443", "react.example.", "React.Example", "REACT.EXAMPLE.:8443", "react.example:80"} {
		w := hostGet(t, front, "GET", host, "/news")
		if w.Code != 200 || !strings.Contains(w.Body.String(), "site=react") {
			t.Errorf("Host %q: %d %q, want react's page", host, w.Code, w.Body.String())
		}
		if got := w.Header().Get("X-Borgo-Cache"); got != "hit" {
			t.Errorf("Host %q: the copy of react.example was not this spelling's (%q): a spelling of a name is a second cache", host, got)
		}
	}
	for _, host := range []string{"WWW.Smart-State.Example", "smart-state.example.:3000"} {
		if w := hostGet(t, front, "GET", host, "/news"); !strings.Contains(w.Body.String(), "site=family") {
			t.Errorf("Host %q: %q, want the family's page", host, w.Body.String())
		}
	}
	// what is not the name is not the site: a label more, a label less, a look-alike
	for _, host := range []string{"react.example.com", "areact.example", "example", "react.example@evil.example", "react.example/", "react.example\\@evil.example"} {
		if w := hostGet(t, front, "GET", host, "/news"); w.Code == 200 {
			t.Errorf("Host %q was answered as a site: %q", host, w.Body.String())
		}
	}
}

// 1c. The site is decided from the request's own Host and from nothing a
// client can add beside it - from a trusted proxy's word neither, since a
// proxy passes the Host on as the browser sent it.
func TestNoHeaderBesideTheHostSelectsASite(t *testing.T) {
	renderer := newSecurityRenderer(t)
	forged := func(name string) map[string]string {
		return map[string]string{
			"X-Forwarded-Host": name, "Forwarded": "for=1.2.3.4;host=" + name + ";proto=https", "X-Host": name, "X-Original-Host": name,
			"X-Forwarded-Server": name, "X-HTTP-Host-Override": name, siteHeader: strings.TrimSuffix(name, ".example"), "Origin": "https://" + name, "Referer": "https://" + name + "/",
		}
	}
	for _, trusted := range [][]*net.IPNet{nil, trustAll} {
		site := bootSites(t, nil)
		front := newFrontHandler(http.NotFoundHandler(), frontOptions{trusted: trusted, site: site, isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
		ask := func(host string, headers map[string]string, target string) *httptest.ResponseRecorder {
			r := httptest.NewRequest("GET", target, nil)
			r.Host = host
			r.RemoteAddr = "203.0.113.7:4000"
			for k, v := range headers {
				r.Header.Set(k, v)
			}
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			return w
		}
		// a name no site has stays refused, whatever real site the headers name
		for _, target := range []string{"/", "/news", "/sitemap.xml"} {
			if w := ask("evil.example", forged("react.example"), target); w.Code != http.StatusMisdirectedRequest {
				t.Errorf("trusted=%v: evil.example with headers naming react, %s: %d %q", trusted != nil, target, w.Code, w.Body.String())
			}
		}
		// and a site stays itself, whatever other site the headers name - on the copy the cache keeps too
		for range 2 {
			w := ask("smart-state.example", forged("react.example"), "/news")
			if !strings.Contains(w.Body.String(), "site=family") || strings.Contains(w.Body.String(), "react") {
				t.Errorf("trusted=%v: the family's page under headers naming react: %q", trusted != nil, w.Body.String())
			}
		}
		if w := ask("react.example", nil, "/news"); !strings.Contains(w.Body.String(), "site=react") {
			t.Errorf("trusted=%v: react's own page after the forged requests: %q", trusted != nil, w.Body.String())
		}
	}
}

// An absolute request target - GET http://name/path - carries a name of its
// own, and HTTP says it is the request's host, in place of the Host header
// (RFC 9112, 3.2.2). So there is one name, never two: the site, the page the
// render service is asked for and the key of the cached copy are all decided
// from it, and a Host header that disagrees decides nothing. Sent over a real
// connection, since no http.Request built by hand says what the parser does.
func TestAnAbsoluteRequestTargetIsTheOneNameOfTheRequest(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := everyDoorFront(t, renderer, bootSites(t, nil), nil)
	server := httptest.NewServer(front)
	defer server.Close()
	raw := func(requestLine, host string) (int, string) {
		t.Helper()
		conn, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		fmt.Fprintf(conn, "%s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", requestLine, host)
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatalf("%s: %v", requestLine, err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	// the target's name is a site: that site, though the Host header names another
	for range 2 {
		if code, body := raw("GET http://react.example/news", "smart-state.example"); code != 200 || !strings.Contains(body, "site=react") || strings.Contains(body, "family") {
			t.Errorf("target react, Host family: %d %q", code, body)
		}
	}
	// the copy it stored is react's alone: the family's own request is the family's page
	if code, body := raw("GET /news", "smart-state.example"); code != 200 || !strings.Contains(body, "site=family") {
		t.Errorf("the family's page after it: %d %q", code, body)
	}
	// the target's name is no site: refused, though the Host header names a real one
	for _, host := range []string{"react.example", "smart-state.example"} {
		if code, body := raw("GET http://evil.example/news", host); code != http.StatusMisdirectedRequest || strings.Contains(body, "site=") {
			t.Errorf("target evil, Host %s: %d %q", host, code, body)
		}
	}
	if code, body := raw("GET /news", "react.example"); code != 200 || !strings.Contains(body, "site=react") {
		t.Errorf("react's page at the end: %d %q", code, body)
	}
}

// 1d. What the front keeps of one site is never an answer of another: a page,
// the sitemap, robots.txt, llms.txt, a feed and a card, each asked under one
// name first and then under the other, in both orders, by a GET and a HEAD.
func TestNoCopyOfOneSiteIsAnAnswerOfAnother(t *testing.T) {
	for _, order := range [][2]string{{"react.example", "smart-state.example"}, {"smart-state.example", "react.example"}} {
		renderer := newSecurityRenderer(t)
		front := everyDoorFront(t, renderer, bootSites(t, nil), nil)
		idOf := map[string]string{"react.example": "react", "smart-state.example": "family"}
		for _, target := range []string{"/news", "/sitemap.xml", "/robots.txt", "/llms.txt", "/feed.xml", "/og/news.png"} {
			for _, host := range []string{order[0], order[1], order[0], order[1]} {
				id, other := idOf[host], idOf[order[0]]
				if host == order[0] {
					other = idOf[order[1]]
				}
				w := hostGet(t, front, "GET", host, target)
				body := w.Body.String()
				if w.Code != 200 || !strings.Contains(body, "site="+id+" ") || !strings.Contains(body, "analytics=id-"+id) || !strings.Contains(body, "canonical=https://"+id+".example") {
					t.Errorf("%s then %s, %s%s: %d %q", order[0], order[1], host, target, w.Code, body)
				}
				if strings.Contains(body, "id-"+other) || strings.Contains(body, "site="+other+" ") {
					t.Errorf("%s%s holds what is %s's: %q", host, target, other, body)
				}
				// a HEAD reads the same copy's headers, never the other site's
				if h := hostGet(t, front, "HEAD", host, target); h.Code != 200 {
					t.Errorf("HEAD %s%s: %d", host, target, h.Code)
				}
			}
			// the second pass was answered from the cache: each name has its own copy
			for host, id := range idOf {
				w := hostGet(t, front, "GET", host, target)
				if w.Header().Get("X-Borgo-Cache") != "hit" || !strings.Contains(w.Body.String(), "site="+id+" ") {
					t.Errorf("%s%s: cache %q, body %q", host, target, w.Header().Get("X-Borgo-Cache"), w.Body.String())
				}
			}
		}
	}
}

// with a copy kept on disk too: what a restart reads back is filed under its site
func TestACopyKeptOnDiskIsItsSitesAfterARestart(t *testing.T) {
	// not t.TempDir: the cache writes its files behind the answer, and a
	// directory still being written to is not one the cleanup can remove
	dir, err := os.MkdirTemp("", "borgo-security-sites-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for range 20 {
			if os.RemoveAll(dir) == nil {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
	})
	renderer := newSecurityRenderer(t)
	site := bootSites(t, nil)
	boot := func() http.Handler {
		pages := newIsr(nil, &isrPersist{dir: dir, buildID: "b"}, func(string) {})
		return newFrontHandler(http.NotFoundHandler(), frontOptions{site: site, isr: pages}, renderer.url, testInternalKey, testRenderWait)
	}
	front := boot()
	if w := hostGet(t, front, "GET", "react.example", "/news"); !strings.Contains(w.Body.String(), "site=react") {
		t.Fatalf("%d %q", w.Code, w.Body.String())
	}
	// a new process over the same directory: the family asks first
	front = boot()
	if w := hostGet(t, front, "GET", "smart-state.example", "/news"); !strings.Contains(w.Body.String(), "site=family") || strings.Contains(w.Body.String(), "react") {
		t.Errorf("the family was answered from react's file: %q", w.Body.String())
	}
	if w := hostGet(t, front, "GET", "react.example", "/news"); !strings.Contains(w.Body.String(), "site=react") {
		t.Errorf("react after the restart: %q", w.Body.String())
	}
}
