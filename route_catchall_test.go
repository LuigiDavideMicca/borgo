package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

type catchAllFixture struct {
	Patterns []string             `json:"patterns"`
	Cases    [][3]json.RawMessage `json:"cases"`
}

func readCatchAllFixture(t *testing.T) catchAllFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/route_catchall.json")
	if err != nil {
		t.Fatal(err)
	}
	var fx catchAllFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx.Patterns) == 0 || len(fx.Cases) == 0 {
		t.Fatal("the shared fixture read as empty")
	}
	return fx
}

// the rows router.test.ts asserts against matchRoute, asserted here against
// the compiled table: one path, one page, on both sides
func TestCatchAllRoutesMatchAsTheRenderServiceDoes(t *testing.T) {
	fx := readCatchAllFixture(t)
	entries := make([]policyEntry, len(fx.Patterns))
	for i, p := range fx.Patterns {
		entries[i] = policyEntry{pattern: p}
	}
	table := compileRoutes("1", entries)
	for _, c := range fx.Cases {
		var path string
		var want *string
		json.Unmarshal(c[0], &path)
		json.Unmarshal(c[1], &want)
		i, ok := table.match(path)
		switch {
		case want == nil && ok:
			t.Errorf("%q matched %q, the render service matches nothing", path, fx.Patterns[i])
		case want != nil && !ok:
			t.Errorf("%q matched nothing, the render service matches %q", path, *want)
		case want != nil && fx.Patterns[i] != *want:
			t.Errorf("%q matched %q, the render service matches %q", path, fx.Patterns[i], *want)
		}
	}
}

func TestCatchAllTableKeepsTheOrderOfTheEntries(t *testing.T) {
	// a catch-all listed before a fixed pattern of the same address wins:
	// the table's order decides, whatever kind of pattern each is
	table := compileRoutes("1", []policyEntry{{pattern: "/:all*"}, {pattern: "/docs"}})
	if i, ok := table.match("/docs"); !ok || i != 0 {
		t.Errorf("the first entry is the page: got %d, %v", i, ok)
	}
	table = compileRoutes("1", []policyEntry{{pattern: "/docs"}, {pattern: "/:all*"}})
	if i, ok := table.match("/docs"); !ok || i != 0 {
		t.Errorf("the fixed entry listed first is the page: got %d, %v", i, ok)
	}
	if i, ok := table.match("/"); !ok || i != 1 {
		t.Errorf("an optional catch-all at the root takes the root: got %d, %v", i, ok)
	}
	if _, ok := compileRoutes("1", []policyEntry{{pattern: "/:all+"}}).match("/"); ok {
		t.Error("[...all] took the root, which has no segment to give it")
	}
	deep := "/docs" + strings.Repeat("/x", routeDepth+4)
	if i, ok := compileRoutes("1", []policyEntry{{pattern: "/docs/:slug+"}}).match(deep); !ok || i != 0 {
		t.Errorf("a path deeper than the stack buffer: got %d, %v", i, ok)
	}
}

// catch-all pages through the front: owned, cached, logged by their file's name
func catchAllRenderer(renders *int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/docs", "seconds": nil, "tags": []string{}},
				{"pattern": "/docs/:slug+", "seconds": "manual", "tags": []string{"docs"}},
			}})
			return
		}
		*renders++
		raw := r.URL.EscapedPath()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if strings.HasPrefix(raw, "/docs/") {
			io.WriteString(w, "<html>doc "+raw+"</html>")
			return
		}
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, "<html>not found</html>")
	})
}

func TestCatchAllPagesAreCachedAndNamedByTheFront(t *testing.T) {
	renders := 0
	renderer := httptest.NewServer(catchAllRenderer(&renders))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	isr := newIsr(nil, nil, func(string) {})
	h := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: isr}, u, testInternalKey, time.Second)
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "http://app.example"+target, nil))
		return w
	}

	first := get("/docs/guide/install")
	second := get("/docs/guide/install")
	if first.Code != 200 || second.Code != 200 {
		t.Fatalf("statuses %d %d", first.Code, second.Code)
	}
	if got := second.Header().Get(cacheStateHeader); got != "hit" {
		t.Errorf("the second request for a catch-all page with revalidate: X-Borgo-Cache %q, want hit", got)
	}
	if renders != 1 {
		t.Errorf("one shared copy for two requests, rendered %d times", renders)
	}
	// a copy of one address is not the copy of another under the same page
	if other := get("/docs/guide/upgrade"); !strings.Contains(other.Body.String(), "/docs/guide/upgrade") {
		t.Errorf("the second address was served another's copy: %q", other.Body.String())
	}
	// an encoded slash is refused before any route is asked: ["a/b"] and
	// ["a", "b"] never name one copy
	before := renders
	for i := 0; i < 2; i++ {
		if w := get("/docs/a%2Fb"); w.Code != http.StatusBadRequest {
			t.Errorf("/docs/a%%2Fb: status %d, cache %q", w.Code, w.Header().Get(cacheStateHeader))
		}
	}
	if renders != before {
		t.Error("/docs/a%2Fb was rendered")
	}
	// the optional catch-all's empty list and a deeper address are copies of their own
	if w := get("/docs"); w.Header().Get(cacheStateHeader) != "" {
		t.Errorf("/docs is the page without revalidate, got cache state %q", w.Header().Get(cacheStateHeader))
	}
}

func TestLoggedPathNamesACatchAllByItsFile(t *testing.T) {
	pages := compileRoutes("1", []policyEntry{{pattern: "/docs"}, {pattern: "/docs/:slug+"}, {pattern: "/files/:path*"}})
	names := newPathNames(nil, func() *routeTable { return pages })
	for path, want := range map[string]string{
		"/docs/guide/" + pathSecret: "/docs/[...slug]",
		"/files":                    "/files/[[...path]]",
		"/files/" + pathSecret:      "/files/[[...path]]",
		"/docs":                     "/docs",
	} {
		if got := loggedPath(path, &routeLabel{}, names); got != want {
			t.Errorf("%q logged as %q, want %q", path, got, want)
		}
	}
	if got := loggedPath("/docs/x", &routeLabel{pattern: "/docs/:slug+"}, names); got != "/docs/[...slug]" {
		t.Errorf("a labelled catch-all logged as %q", got)
	}
}

func TestPageNamedWritesCatchAllsAsTheirFiles(t *testing.T) {
	for pattern, want := range map[string]string{
		"/docs/:slug+":   "/docs/[...slug]",
		"/docs/:slug*":   "/docs/[[...slug]]",
		"/:lang/:rest+":  "/[lang]/[...rest]",
		"/invite/:token": "/invite/[token]",
		"/a+b/c*":        "/a+b/c*",
		"/:all*":         "/[[...all]]",
	} {
		if got := pageNamed(pattern); got != want {
			t.Errorf("pageNamed(%q) = %q, want %q", pattern, got, want)
		}
	}
}
