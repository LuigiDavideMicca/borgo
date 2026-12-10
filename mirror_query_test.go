package borgo

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{isr: newIsr(nil, nil, func(string) {})}, renderer.url, testInternalKey, time.Second)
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
