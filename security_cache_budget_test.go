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

// docs/design/security-tests.md, the limits of the page cache. It kept 512
// copies and counted no bytes, and a copy's key held the query as sent: one
// client asking for a cached page with a query it changed each time evicted
// the home page and held most of the process's memory.

// a render service whose pages say the query they were asked with
type queryRenderer struct {
	url     *url.URL
	mu      sync.Mutex
	queries map[string][]string
	renders int32
	size    int
}

func newQueryRenderer(t *testing.T, routes []map[string]any) *queryRenderer {
	t.Helper()
	q := &queryRenderer{queries: map[string][]string{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": routes})
			return
		}
		atomic.AddInt32(&q.renders, 1)
		q.mu.Lock()
		q.queries[r.URL.Path] = append(q.queries[r.URL.Path], r.URL.RawQuery)
		q.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>"+r.URL.Path+"?"+r.URL.RawQuery+strings.Repeat(" ", q.size)+"</html>")
	}))
	t.Cleanup(server.Close)
	q.url, _ = url.Parse(server.URL)
	return q
}

func (q *queryRenderer) asked(path string) []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	return append([]string(nil), q.queries[path]...)
}

func cacheGet(front http.Handler, target string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", target, nil)
	r.Host = "app.example"
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	return w
}

// A page that says which names of the query it reads is one copy per value
// of those, whatever else a client appends: a parameter it did not declare
// is not in the key, and not in what the shared render is asked with either -
// what is not in the key must not be able to change the copy.
func TestAPageThatDeclaresItsQueryIsKeyedOnThoseNamesAlone(t *testing.T) {
	renderer := newQueryRenderer(t, []map[string]any{
		{"pattern": "/"},
		{"pattern": "/list", "seconds": 60, "query": []string{"page", "sort"}},
		{"pattern": "/about", "seconds": 60, "query": []string{}},
	})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	if w := cacheGet(front, "/list?page=2&utm_source=mail&fbclid=abc"); !strings.Contains(w.Body.String(), "/list?page=2<") && !strings.Contains(w.Body.String(), "/list?page=2 ") && !strings.HasSuffix(strings.TrimSuffix(w.Body.String(), "</html>"), "/list?page=2") {
		t.Fatalf("the first render: %q", w.Body.String())
	}
	// the same page, however the rest of the query is spelled: one copy
	for _, target := range []string{
		"/list?page=2", "/list?utm_source=other&page=2", "/list?page=2&x=" + strings.Repeat("y", 500), "/list?cachebuster=1&page=2&cachebuster=2",
	} {
		w := cacheGet(front, target)
		if w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("%s: %q - an undeclared parameter made a copy of its own", target, w.Header().Get("X-Borgo-Cache"))
		}
		if strings.Contains(w.Body.String(), "utm") || strings.Contains(w.Body.String(), "cachebuster") || strings.Contains(w.Body.String(), "yyy") {
			t.Errorf("%s: the copy holds an undeclared parameter: %.120q", target, w.Body.String())
		}
	}
	// a declared name is the key: another value is another copy, and both names in the order declared
	for target, want := range map[string]string{
		"/list?page=3":                 "page=3",
		"/list?sort=new&page=2":        "page=2&sort=new",
		"/list?sort=new&junk=1&page=2": "page=2&sort=new",
		"/list?junk=1":                 "",
		"/list":                        "",
		"/list?page=2&page=9":          "page=2&page=9",
		"/list?page":                   "page",
		// a name is matched as it is written: an encoded spelling is no declared name, and is dropped whole
		"/list?%70age=4": "",
	} {
		w := cacheGet(front, target)
		if !strings.Contains(w.Body.String(), "/list?"+want) {
			t.Errorf("%s: %.80q, want the page asked with %q", target, w.Body.String(), want)
		}
	}
	for _, sent := range renderer.asked("/list") {
		if strings.Contains(sent, "utm") || strings.Contains(sent, "junk") || strings.Contains(sent, "cachebuster") || strings.Contains(sent, "fbclid") {
			t.Errorf("the shared render was asked with an undeclared parameter: %q", sent)
		}
	}
	// a page that declares it reads none is one copy, whatever is asked
	cacheGet(front, "/about?ref=home")
	before := atomic.LoadInt32(&renderer.renders)
	for i := range 50 {
		if w := cacheGet(front, fmt.Sprintf("/about?n=%d", i)); w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Fatalf("/about?n=%d: %q", i, w.Header().Get("X-Borgo-Cache"))
		}
	}
	if got := atomic.LoadInt32(&renderer.renders); got != before {
		t.Errorf("%d renders more of a page that reads no query", got-before)
	}
	for _, sent := range renderer.asked("/about") {
		if sent != "" {
			t.Errorf("/about was rendered with the query %q", sent)
		}
	}
}

// A page that declares nothing is as it was: a query is a copy of its own.
// But the copies of one page's queries are few, and they are the first to go:
// no number of them takes the place of another page, or of the page itself.
func TestQueriesOfOnePageNeverEvictAnotherPage(t *testing.T) {
	renderer := newQueryRenderer(t, []map[string]any{{"pattern": "/"}, {"pattern": "/home", "seconds": 600}, {"pattern": "/news", "seconds": 600}, {"pattern": "/posts/:slug", "seconds": 600}})
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: pages}, renderer.url, testInternalKey, testRenderWait)
	for _, target := range []string{"/home", "/news", "/posts/a", "/posts/b"} {
		cacheGet(front, target)
	}
	// as before: a query is its own copy, and is served from the cache when asked again
	cacheGet(front, "/news?page=2")
	if w := cacheGet(front, "/news?page=2"); w.Header().Get("X-Borgo-Cache") != "hit" || !strings.Contains(w.Body.String(), "/news?page=2") {
		t.Fatalf("/news?page=2: %q %.60q", w.Header().Get("X-Borgo-Cache"), w.Body.String())
	}
	for i := range 3000 {
		cacheGet(front, fmt.Sprintf("/news?flood=%d", i))
		cacheGet(front, fmt.Sprintf("/posts/a?x=%d", i))
	}
	pages.mu.Lock()
	kept := pages.cache.size()
	pages.mu.Unlock()
	if kept > 4+2*maxQueryCopies {
		t.Errorf("%d copies kept after 6000 queries of two pages: more than the pages and %d queries each", kept, maxQueryCopies)
	}
	for _, target := range []string{"/home", "/news", "/posts/a", "/posts/b"} {
		if w := cacheGet(front, target); w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("%s was evicted by the queries of another page: %q", target, w.Header().Get("X-Borgo-Cache"))
		}
	}
	// the newest queries are the ones kept
	if w := cacheGet(front, "/news?flood=2999"); w.Header().Get("X-Borgo-Cache") != "hit" {
		t.Errorf("the last query asked was not kept: %q", w.Header().Get("X-Borgo-Cache"))
	}
}

// The cache counts bytes too, and stays under BORGO_CACHE_BYTES: the copies
// longest unread go first, a query's before a page's.
func TestThePageCacheStaysUnderItsBytes(t *testing.T) {
	c := newPageCache(nil)
	c.budget = 1000
	page := func(n int) *cachedPage { return &cachedPage{body: make([]byte, n), gz: make([]byte, n/10)} }
	c.store("https://a\x00/one", page(300))
	c.store("https://a\x00/two", page(300))
	c.store("https://a\x00/one?q=1", page(300))
	if c.bytes != 990 || c.size() != 3 {
		t.Fatalf("%d bytes in %d copies", c.bytes, c.size())
	}
	// past the budget: the query's copy goes first, though the pages are older
	c.store("https://a\x00/three", page(300))
	if c.get("https://a\x00/one?q=1") != nil || c.get("https://a\x00/one") == nil || c.get("https://a\x00/two") == nil || c.get("https://a\x00/three") == nil {
		t.Errorf("the copy of a query outlived the budget, or a page did not")
	}
	// then the page longest unread
	c.get("https://a\x00/one")
	c.store("https://a\x00/four", page(300))
	if c.get("https://a\x00/two") != nil || c.get("https://a\x00/one") == nil {
		t.Errorf("the page read last went before the one longest unread")
	}
	if c.bytes > c.budget {
		t.Errorf("%d bytes kept under a budget of %d", c.bytes, c.budget)
	}
	// a copy replaced is counted once, and one removed is given back
	c.store("https://a\x00/four", page(100))
	c.remove("https://a\x00/one", false)
	sum := int64(0)
	for _, el := range c.pages {
		e := el.Value.(*cacheItem).entry
		sum += int64(len(e.body) + len(e.gz))
	}
	if c.bytes != sum {
		t.Errorf("the count says %d bytes and the copies hold %d", c.bytes, sum)
	}
	// one copy larger than the whole budget is not kept, and takes nothing with it
	before := c.size()
	c.store("https://a\x00/huge", page(5000))
	if c.get("https://a\x00/huge") != nil || c.size() != before {
		t.Errorf("a copy larger than the budget: kept, or kept at the price of %d others", before-c.size())
	}

	for value, want := range map[string]int64{"": defaultCacheBytes, "1048576": 1 << 20, "0": 0} {
		t.Setenv("BORGO_CACHE_BYTES", value)
		if got, err := envCacheBytes(); err != nil || got != want {
			t.Errorf("BORGO_CACHE_BYTES=%q: %d %v, want %d", value, got, err, want)
		}
	}
	for _, bad := range []string{"64m", "-1", "1.5"} {
		t.Setenv("BORGO_CACHE_BYTES", bad)
		if _, err := envCacheBytes(); err == nil || !strings.Contains(err.Error(), "BORGO_CACHE_BYTES") {
			t.Errorf("BORGO_CACHE_BYTES=%q booted: %v", bad, err)
		}
	}
}

func TestTheQueryOfAKeyIsWhatThePageDeclared(t *testing.T) {
	declared := &isrPolicy{queryDeclared: true, query: []string{"page", "q"}}
	for raw, want := range map[string]string{
		"":                               "",
		"page=2":                         "page=2",
		"utm=1":                          "",
		"q=a+b&page=2&utm=1":             "page=2&q=a+b",
		"page=2&&q=&=x":                  "page=2&q=",
		"Page=2":                         "",
		"page=1&page=2":                  "page=1&page=2",
		"q=%26page%3D9":                  "q=%26page%3D9",
		"%71=x":                          "",
		"page=2;q=1":                     "page=2;q=1",
		"q=" + strings.Repeat("a", 9000): "q=" + strings.Repeat("a", 9000),
	} {
		if got := keyQuery(raw, declared); got != want {
			t.Errorf("%.40q: %.40q, want %.40q", raw, got, want)
		}
	}
	// a page that declares nothing keeps the query as sent, as it always did
	if got := keyQuery("b=2&a=1", &isrPolicy{}); got != "b=2&a=1" {
		t.Errorf("undeclared: %q", got)
	}
	if got := keyQuery("b=2&a=1", &isrPolicy{queryDeclared: true}); got != "" {
		t.Errorf("declared empty: %q", got)
	}
}

// the queries a page declared are its pages, not a client's inventions: a
// list of forty is forty copies, where an undeclared page keeps sixteen
func TestTheQueriesAPageDeclaredAreNotAmongTheFew(t *testing.T) {
	renderer := newQueryRenderer(t, []map[string]any{{"pattern": "/"}, {"pattern": "/list", "seconds": 600, "query": []string{"page"}}})
	pages := newIsr(nil, nil, func(string) {})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: pages}, renderer.url, testInternalKey, testRenderWait)
	for i := range 40 {
		cacheGet(front, fmt.Sprintf("/list?page=%d", i))
	}
	for i := range 40 {
		if w := cacheGet(front, fmt.Sprintf("/list?page=%d&junk=%d", i, i)); w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Fatalf("page %d of a declared list was let go: %q", i, w.Header().Get("X-Borgo-Cache"))
		}
	}
}

// A client navigation asks for a page's props at the page's address, with a
// parameter no page declares. Left out of the key with the rest, the answer
// was the document, and every link to such a page was a full page load.
func TestThePropsOfAPageThatDeclaresItsQueryAreNotItsDocument(t *testing.T) {
	var renders int32
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			io.WriteString(w, `{"boot":1,"routes":[{"pattern":"/list","seconds":600,"tags":[],"query":["page"]},{"pattern":"/none","seconds":600,"tags":[],"query":[]}]}`)
			return
		}
		atomic.AddInt32(&renders, 1)
		if r.URL.Query().Get("__borgo") == "props" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, "props %s page=%s held=%s", r.URL.Path, r.URL.Query().Get("page"), r.URL.Query().Get("__borgo_i18n"))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "document "+r.URL.Path+"?"+r.URL.RawQuery)
	}))
	t.Cleanup(renderer.Close)
	front := frontWith(t, renderer, frontOptions{isr: newIsr(nil, nil, func(string) {})})
	for _, step := range []struct{ target, body, state string }{
		{"/list?page=2", "document /list?page=2", "miss"},
		{"/list?page=2&__borgo=props", "props /list page=2 held=", "miss"},
		{"/list?page=2&__borgo=props&utm=1", "props /list page=2 held=", "hit"},
		{"/list?__borgo=props&page=2", "props /list page=2 held=", "hit"},
		{"/list?page=2&%5F_borgo=props", "props /list page=2 held=", "hit"},
		{"/list?page=2&__borgo=props&__borgo_i18n=en-1", "props /list page=2 held=en-1", "miss"},
		{"/list?page=3&__borgo=props", "props /list page=3 held=", "miss"},
		{"/list?page=2", "document /list?page=2", "hit"},
		// no request for props: a parameter like any the page did not declare
		{"/list?page=2&__borgo=x&__borgo_i18n=y", "document /list?page=2", "hit"},
		{"/list?page=2&__borgo=x&__borgo=props", "document /list?page=2", "hit"},
		{"/none?__borgo=props", "props /none page= held=", "miss"},
		{"/none", "document /none?", "miss"},
	} {
		w := cacheGet(front, step.target)
		if w.Body.String() != step.body || w.Header().Get(cacheStateHeader) != step.state {
			t.Errorf("%s: %q %q, want %q %q", step.target, w.Header().Get(cacheStateHeader), w.Body.String(), step.state, step.body)
		}
	}
	// the version a tab says it holds is a client's word: however many are
	// made up, the page's own copies stay
	for i := range 3 * maxCachedPages / 2 {
		cacheGet(front, fmt.Sprintf("/list?page=2&__borgo=props&__borgo_i18n=made-up-%d", i))
	}
	for _, target := range []string{"/list?page=2", "/list?page=2&__borgo=props"} {
		if w := cacheGet(front, target); w.Header().Get(cacheStateHeader) != "hit" {
			t.Errorf("%s was pushed out by made-up versions: %q", target, w.Header().Get(cacheStateHeader))
		}
	}
}
