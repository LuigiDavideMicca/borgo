package borgo

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// A mirror keeps copies under the address it was asked, query and all, as
// the front's page cache did: the queries of one page could take the room of
// its own copy, and a parameter a page never reads made a copy of its own
// there even after the origin stopped making one.

func keptAt(t *testing.T, c *mirrorCache, target string) bool {
	t.Helper()
	return c.lookup(http.MethodGet+" "+target, "") != nil
}

func keepAt(c *mirrorCache, target string) {
	c.put(&mirrorEntry{
		key: http.MethodGet + " " + target, target: target,
		header: http.Header{"Content-Type": {"text/html"}}, stored: c.now(), life: mirrorLife{fresh: time.Hour},
	}, []byte("copy of "+target), c.generation())
}

func TestTheQueriesOfOnePageNeverTakeItsOwnPlaceOnAMirror(t *testing.T) {
	c, err := newMirrorCache("", 64<<20, 0, testMirrorKey, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	keepAt(c, "/news")
	keepAt(c, "/home")
	for i := range 2000 {
		keepAt(c, fmt.Sprintf("/news?flood=%d", i))
	}
	if !keptAt(t, c, "/news") || !keptAt(t, c, "/home") {
		t.Errorf("the page's own copy, or another page's, went for the queries of /news")
	}
	queries := 0
	for i := range 2000 {
		if keptAt(t, c, fmt.Sprintf("/news?flood=%d", i)) {
			queries++
		}
	}
	if queries > maxQueryCopies {
		t.Errorf("%d copies of the queries of one page, want at most %d", queries, maxQueryCopies)
	}
	if !keptAt(t, c, "/news?flood=1999") {
		t.Error("the query asked last was not kept")
	}
	if entries, _, _ := c.stats(); entries > 2+maxQueryCopies {
		t.Errorf("%d copies kept", entries)
	}
}

func TestAMirrorKeysAPageOnTheQueryThePageDeclared(t *testing.T) {
	c, err := newMirrorCache("", 64<<20, 0, testMirrorKey, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	// before the origin said anything, the query as sent is the key
	if got := c.queryOf("/list", "utm=1&page=2"); got != "utm=1&page=2" {
		t.Errorf("unknown page: %q", got)
	}
	// the origin's word, on an answer of the page: the names it reads
	c.learnQuery("/list", "page,sort", true)
	for raw, want := range map[string]string{"utm=1&page=2": "page=2", "sort=new&page=2&x=y": "page=2&sort=new", "junk=1": "", "": ""} {
		if got := c.queryOf("/list", raw); got != want {
			t.Errorf("%q: %q, want %q", raw, got, want)
		}
	}
	// a page that reads none
	c.learnQuery("/about", "-", true)
	if got := c.queryOf("/about", "ref=home"); got != "" {
		t.Errorf("a page that reads no query: %q", got)
	}
	// the origin stopped saying it: the page declares nothing any more
	c.learnQuery("/list", "", false)
	if got := c.queryOf("/list", "utm=1&page=2"); got != "utm=1&page=2" {
		t.Errorf("after the page stopped declaring: %q", got)
	}
	// what the origin says is names and nothing else, and what is remembered is bounded
	for _, bad := range []string{"a b", "a=b", "a&b", strings.Repeat("n,", 100), "x" + strings.Repeat("y", 100)} {
		c.learnQuery("/bad", bad, true)
		if got := c.queryOf("/bad", "q=1"); got != "q=1" {
			t.Errorf("names %q were believed: %q", bad, got)
		}
	}
	for i := range 3 * mirrorQueryPagesMax {
		c.learnQuery(fmt.Sprintf("/p/%d", i), "page", true)
	}
	c.mu.Lock()
	kept := len(c.queryNames)
	c.mu.Unlock()
	if kept > mirrorQueryPagesMax {
		t.Errorf("%d pages remembered", kept)
	}
	// the copies of a declared query are the page's own pages: forty of them are forty copies
	c.learnQuery("/list", "page", true)
	for i := range 40 {
		keepAt(c, fmt.Sprintf("/list?page=%d", i))
	}
	for i := range 40 {
		if !keptAt(t, c, fmt.Sprintf("/list?page=%d", i)) {
			t.Fatalf("page %d of a declared list was let go", i)
		}
	}
}

// the origin says, to a mirror and to nobody else, which names a cached page
// reads: the mirror cannot know a page's cacheQuery any other way
func TestTheOriginTellsAMirrorTheQueryAPageDeclared(t *testing.T) {
	renderer := newQueryRenderer(t, []map[string]any{
		{"pattern": "/"},
		{"pattern": "/list", "seconds": 60, "query": []string{"page", "sort"}},
		{"pattern": "/about", "seconds": 60, "query": []string{}},
		{"pattern": "/news", "seconds": 60},
	})
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, testRenderWait)
	ask := func(target string, mirrored bool) http.Header {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		if mirrored {
			r = r.WithContext(context.WithValue(r.Context(), mirrorFactsKey{}, &mirrorFacts{name: "fra", proto: "https"}))
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w.Header()
	}
	for target, want := range map[string]string{"/list?page=2&utm=1": "page,sort", "/about?x=1": "-", "/news?page=2": ""} {
		for range 2 {
			if got := ask(target, true).Get(mirrorQueryHeader); got != want {
				t.Errorf("%s through a mirror: %q, want %q", target, got, want)
			}
		}
		if got := ask(target, false).Get(mirrorQueryHeader); got != "" {
			t.Errorf("%s to a visitor: the header %q is the mirror's alone", target, got)
		}
	}
}

// the two halves joined: a mirror in front of an origin that declares "page"
func TestAMirrorAsksAndKeepsADeclaredPageUnderItsDeclaredQuery(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.RequestURI())
		mu.Unlock()
		w.Header().Set("Cache-Control", "public, max-age=0, s-maxage=60")
		w.Header().Set(mirrorQueryHeader, "page")
		// what the origin's cache answers: the copy of the declared pairs
		io.WriteString(w, "list page="+r.URL.Query().Get("page"))
	}))
	defer origin.Close()
	originURL, _ := url.Parse(origin.URL)
	cfg := &mirrorConfig{origin: originURL, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey,
		memMax: 1 << 20, diskMax: 1 << 20, staleIfError: time.Hour, timeout: 2 * time.Second}
	cache, err := newMirrorCache("", cfg.memMax, 0, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	m := newMirror(cfg, cache, []*net.IPNet{loopback}, newMetrics(time.Now()))
	front := httptest.NewServer(m)
	defer front.Close()
	get := func(target string) (string, string, http.Header) {
		req, _ := http.NewRequest("GET", front.URL+target, nil)
		req.Host = "www.example.com"
		req.Header.Set("X-Forwarded-Proto", "https")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return string(body), res.Header.Get(mirrorStateHeader), res.Header
	}
	// the first answer teaches the mirror; what it says is not passed on
	body, state, header := get("/list?page=2&utm=first")
	if body != "list page=2" || state != mirrorMiss || header.Get(mirrorQueryHeader) != "" {
		t.Fatalf("first: %q %q, the origin's word passed on: %q", body, state, header.Get(mirrorQueryHeader))
	}
	// kept under the declared pair: any other spelling of the same page is that copy
	deadline := time.Now().Add(30 * time.Second)
	for !keptAt(t, cache, "/list?page=2") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	for i := range 50 {
		body, state, _ := get(fmt.Sprintf("/list?junk=%d&page=2&more=%d", i, i))
		if body != "list page=2" || state != mirrorHit {
			t.Fatalf("spelling %d: %q %q", i, body, state)
		}
	}
	if entries, _, _ := cache.stats(); entries != 1 {
		t.Errorf("%d copies for one page of the list", entries)
	}
	// another page of the list is another copy, asked with its pair alone
	if body, state, _ := get("/list?utm=x&page=3"); body != "list page=3" || state != mirrorMiss {
		t.Errorf("page 3: %q %q", body, state)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(asked) != 2 || asked[0] != "/list?page=2&utm=first" || asked[1] != "/list?page=3" {
		t.Errorf("the origin was asked %q", asked)
	}
}
