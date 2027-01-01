package borgo

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// Every address no page answers is a render of the app's 404 page: five
// times the cost of a real page on the sites that measured it, for whoever
// scans them all day. A _404.tsx that exports revalidate says its answer is
// the same for everybody: the front then keeps one copy per site, language
// and theme, and gives it to every address no route answers. Without the
// export nothing changes.

type notFoundRenderer struct {
	url     *url.URL
	mu      sync.Mutex
	asked   []string
	shared  []http.Header
	renders int32
}

func newNotFoundRenderer(t *testing.T, notFound map[string]any) *notFoundRenderer {
	t.Helper()
	n := &notFoundRenderer{}
	routes := []map[string]any{{"pattern": "/"}, {"pattern": "/about"}, {"pattern": "/news", "seconds": 60}}
	if notFound != nil {
		entry := map[string]any{"pattern": notFoundSharedPath, "notFound": true}
		for k, v := range notFound {
			entry[k] = v
		}
		routes = append(routes, entry)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": routes})
			return
		}
		atomic.AddInt32(&n.renders, 1)
		n.mu.Lock()
		n.asked = append(n.asked, r.Method+" "+r.URL.RequestURI())
		if r.Header.Get(sharedRenderHeader) == "1" {
			n.shared = append(n.shared, r.Header.Clone())
		}
		n.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		switch r.URL.Path {
		case "/", "/about", "/news":
			io.WriteString(w, "<html>page "+r.URL.Path+"</html>")
		default:
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprintf(w, "<html>no page here site=%s theme=%s asked=%s</html>", r.Header.Get(siteHeader), r.Header.Get("Cookie"), r.URL.RequestURI())
		}
	}))
	t.Cleanup(server.Close)
	n.url, _ = url.Parse(server.URL)
	return n
}

func (n *notFoundRenderer) count() int32 { return atomic.LoadInt32(&n.renders) }

func TestA404PageThatDeclaresRevalidateIsKeptAndGivenToEveryAddressNoPageAnswers(t *testing.T) {
	renderer := newNotFoundRenderer(t, map[string]any{"seconds": 60})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {}), cdn: true}, renderer.url, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "app.example", "/")
	first := hostGet(t, front, "GET", "app.example", "/wp-login.php?x=secret-of-the-first")
	if first.Code != http.StatusNotFound || !strings.Contains(first.Body.String(), "no page here") {
		t.Fatalf("the first address no page answers: %d %q", first.Code, first.Body.String())
	}
	before := renderer.count()
	for i := range 200 {
		target := fmt.Sprintf("/scan-%d/.env?n=%d", i, i)
		w := hostGet(t, front, "GET", "app.example", target)
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s: %d, want the 404 it is", target, w.Code)
		}
		if w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Fatalf("%s: %q - rendered again", target, w.Header().Get("X-Borgo-Cache"))
		}
		body := w.Body.String()
		// nothing of the address that made the copy, nor of this one, is in it
		if strings.Contains(body, "secret-of-the-first") || strings.Contains(body, "wp-login") || strings.Contains(body, "scan-") {
			t.Fatalf("%s: the copy holds an address: %q", target, body)
		}
		// a 404 is this visitor's answer to this address: never one a cache further out keeps for another
		if cc := w.Header().Get("Cache-Control"); strings.Contains(cc, "public") || strings.Contains(cc, "s-maxage") {
			t.Fatalf("%s: Cache-Control %q", target, cc)
		}
	}
	if got := renderer.count(); got != before {
		t.Errorf("%d renders for 200 addresses no page answers", got-before)
	}
	// the copy was asked for under the one name the two processes use for it, with no query and nobody's headers
	renderer.mu.Lock()
	if len(renderer.shared) != 1 {
		t.Fatalf("%d shared renders: %q", len(renderer.shared), renderer.asked)
	}
	for _, asked := range renderer.asked {
		if strings.Contains(asked, notFoundSharedPath) && asked != "GET "+notFoundSharedPath {
			t.Errorf("the copy was asked for as %q", asked)
		}
	}
	renderer.mu.Unlock()
	// a HEAD is the same answer without its body, and a page that is there is still itself
	if w := hostGet(t, front, "HEAD", "app.example", "/gone"); w.Code != http.StatusNotFound || w.Body.Len() != 0 {
		t.Errorf("HEAD: %d, %d bytes", w.Code, w.Body.Len())
	}
	if w := hostGet(t, front, "GET", "app.example", "/about"); w.Code != 200 || !strings.Contains(w.Body.String(), "page /about") {
		t.Errorf("/about: %d %q", w.Code, w.Body.String())
	}
	// what is not a visit of a document is not answered with the copy: a post, the data of a client navigation
	before = renderer.count()
	if w := hostGet(t, front, "POST", "app.example", "/gone"); w.Header().Get("X-Borgo-Cache") == "hit" {
		t.Error("a POST was answered from the copy")
	}
	if w := hostGet(t, front, "GET", "app.example", "/gone?__borgo=props"); w.Header().Get("X-Borgo-Cache") == "hit" || strings.Contains(w.Header().Get("Content-Type"), "text/html") && w.Header().Get("X-Borgo-Cache") == "hit" {
		t.Error("the data of a client navigation was answered with the document's copy")
	}
	if renderer.count() != before+2 {
		t.Errorf("a POST and a props request: %d renders, want one each", renderer.count()-before)
	}
	// the name the copy is asked under is nobody's to ask
	if w := hostGet(t, front, "GET", "app.example", notFoundSharedPath); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "no page here") {
		t.Errorf("%s from outside: %d %q", notFoundSharedPath, w.Code, w.Body.String())
	}
}

func TestA404PageThatDeclaresNothingIsRenderedEveryTimeAsBefore(t *testing.T) {
	renderer := newNotFoundRenderer(t, nil)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "app.example", "/")
	before := renderer.count()
	for i := range 5 {
		w := hostGet(t, front, "GET", "app.example", fmt.Sprintf("/gone-%d", i))
		if w.Header().Get("X-Borgo-Cache") == "hit" || !strings.Contains(w.Body.String(), fmt.Sprintf("asked=/gone-%d", i)) {
			t.Errorf("request %d: %q %q", i, w.Header().Get("X-Borgo-Cache"), w.Body.String())
		}
	}
	if got := renderer.count() - before; got != 5 {
		t.Errorf("%d renders for 5 addresses, want one each", got)
	}
}

func TestTheKept404IsOnePerSiteAndPerTheme(t *testing.T) {
	renderer := newNotFoundRenderer(t, map[string]any{"seconds": 60, "theme": "system"})
	site := bootSites(t, nil)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{site: site, isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	get := func(host, target, cookie string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = host
		if cookie != "" {
			r.Header.Set("Cookie", cookie)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	get("react.example", "/", "")
	for _, host := range []string{"react.example", "smart-state.example"} {
		id := map[string]string{"react.example": "react", "smart-state.example": "family"}[host]
		for round := range 2 {
			for _, theme := range []string{"", "dark"} {
				cookie := ""
				if theme != "" {
					cookie = "borgo_theme=" + theme + "; session=one-visitor"
				}
				w := get(host, fmt.Sprintf("/gone-%d-%s", round, theme), cookie)
				body := w.Body.String()
				if w.Code != http.StatusNotFound || !strings.Contains(body, "site="+id+" ") {
					t.Errorf("%s theme %q: %d %q", host, theme, w.Code, body)
				}
				if strings.Contains(body, "one-visitor") {
					t.Errorf("%s: a visitor's cookie is in the copy: %q", host, body)
				}
				if theme == "dark" && !strings.Contains(body, "borgo_theme=dark") || theme == "" && strings.Contains(body, "borgo_theme=dark") {
					t.Errorf("%s theme %q: painted as %q", host, theme, body)
				}
				if round == 1 && w.Header().Get("X-Borgo-Cache") != "hit" {
					t.Errorf("%s theme %q, the second time: %q", host, theme, w.Header().Get("X-Borgo-Cache"))
				}
			}
		}
	}
	// two sites, two themes: four copies and no more, and a site's tag drops its own
	renderer.mu.Lock()
	shared := len(renderer.shared)
	renderer.mu.Unlock()
	if shared != 4 {
		t.Errorf("%d shared renders, want 4", shared)
	}
}

// under api/middleware.go the copy is still behind the guard, and a 404 the
// render refuses to share - it set a cookie - is rendered for each visitor
func TestAKept404ThatSetsACookieIsNotKept(t *testing.T) {
	routes := []map[string]any{{"pattern": "/"}, {"pattern": notFoundSharedPath, "notFound": true, "seconds": 60}}
	var renders int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": routes})
			return
		}
		atomic.AddInt32(&renders, 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Path != "/" {
			w.Header().Set("Set-Cookie", "seen=1; Path=/")
			w.WriteHeader(http.StatusNotFound)
		}
		io.WriteString(w, "<html>x</html>")
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "app.example", "/")
	for i := range 3 {
		if w := hostGet(t, front, "GET", "app.example", fmt.Sprintf("/gone-%d", i)); w.Header().Get("X-Borgo-Cache") == "hit" || w.Code != http.StatusNotFound {
			t.Errorf("request %d: %d %q", i, w.Code, w.Header().Get("X-Borgo-Cache"))
		}
	}
}
