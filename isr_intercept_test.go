package borgo

import (
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// A client navigation that is shown over the page it comes from (2.0) says
// that page in __borgo_from: the answer depends on where the visitor was, so
// it is never the page's kept copy and never becomes it - also for a page
// whose cacheQuery names no such parameter, which drops every other one
func TestIsrAnInterceptedNavigationIsNeverTheKeptCopy(t *testing.T) {
	for name, policy := range map[string]*isrPolicy{
		"a kept page":                      {seconds: 300},
		"a kept page that names its query": {seconds: 300, queryDeclared: true, query: []string{"page"}},
	} {
		t.Run(name, func(t *testing.T) {
			render, n := countingRenderer(plainPage(`{"props":{}}`))
			i := newIsr(render, nil, func(string) {})
			if _, outcome := serve(t, i, policy, "/photos/7?__borgo=props"); outcome != isrServed {
				t.Fatalf("the page's props were not served from the cache's render: %v", outcome)
			}
			before := atomic.LoadInt32(n)
			for _, path := range []string{
				"/photos/7?__borgo=props&__borgo_from=%2Fphotos",
				"/photos/7?__borgo_from=%2Fphotos&__borgo=props",
				"/photos/7?__borgo=props&%5F_borgo_from=%2Fphotos",
			} {
				w, outcome := serve(t, i, policy, path)
				if outcome != isrBypass {
					t.Errorf("%s: outcome %v, want a bypass", path, outcome)
				}
				if w.Body.Len() != 0 {
					t.Errorf("%s: answered from the cache: %q", path, w.Body.String())
				}
			}
			if after := atomic.LoadInt32(n); after != before {
				t.Errorf("an intercepted request was rendered for the cache: %d renders, want %d", after, before)
			}
		})
	}
}

// The parameter means something on a request for props alone. On a document
// it is a parameter like any other a visitor can add: a link that carried it
// must not be a way past the page cache, one render per request
func TestIsrADocumentThatNamesWhereItComesFromIsStillTheKeptCopy(t *testing.T) {
	for name, policy := range map[string]*isrPolicy{
		"a kept page":                      {seconds: 300},
		"a kept page that names its query": {seconds: 300, queryDeclared: true, query: []string{"page"}},
	} {
		t.Run(name, func(t *testing.T) {
			render, n := countingRenderer(plainPage("<html>photo</html>"))
			i := newIsr(render, nil, func(string) {})
			for k := 0; k < 3; k++ {
				if _, outcome := serve(t, i, policy, "/photos/7?__borgo_from=%2Fphotos"); outcome != isrServed {
					t.Fatalf("a document with __borgo_from: outcome %v, want it served by the cache", outcome)
				}
			}
			if got := atomic.LoadInt32(n); got != 1 {
				t.Errorf("%d renders for three requests of one document, want 1", got)
			}
		})
	}
}

// The answer to a navigation (BORGO_NAVIGATION) says where it comes from as a request for props does, and is kept no more
// than those: whatever is written there, no copy is made of it, and it is given none
func TestIsrAnAnswerThatNamesWhereItComesFromIsNeverTheKeptCopy(t *testing.T) {
	render, n := countingRenderer(plainPage("[]"))
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{seconds: 300}
	for _, on := range []bool{true, false} {
		before := atomic.LoadInt32(n)
		for _, path := range []string{"/photos/7?__borgo=nav&__borgo_from=%2Fphotos", "/photos/7?__borgo_from=x&__borgo=nav", "/photos/7?__borgo=nav&%5F_borgo_from="} {
			w := httptest.NewRecorder()
			outcome := i.handle(w, withNavigation(httptest.NewRequest("GET", path, nil), on), policy)
			if on && (outcome != isrBypass || w.Body.Len() != 0) {
				t.Errorf("%s: outcome %v, %q", path, outcome, w.Body.String())
			}
			// (without the switch it is a document, and the name a name like any other)
			if !on && outcome != isrServed {
				t.Errorf("%s without navigation: outcome %v", path, outcome)
			}
		}
		if on && atomic.LoadInt32(n) != before {
			t.Errorf("%d renders for the cache", atomic.LoadInt32(n)-before)
		}
	}
}

func TestInterceptedQuery(t *testing.T) {
	for raw, want := range map[string]bool{
		"__borgo=nav&__borgo_from=/a":             false,
		"":                                        false,
		"__borgo=props":                           false,
		"__borgo=props&__borgo_from=%2Fa":         true,
		"__borgo_from=%2Fa&__borgo=props":         true,
		"__borgo_from":                            false,
		"__borgo_from=/a":                         false,
		"__borgo=view&__borgo_from=/a":            false,
		"__borgo=props&x=__borgo_from":            false,
		"__borgo=props&__borgo_from_x=1":          false,
		"%5F%5Fborgo_from=/a&__borgo=props":       true,
		"__borgo_fro%6D=/a&%5F_borgo=props":       true,
		"__borgo=x&__borgo=props&__borgo_from=/a": false,
		"q=50%25": false,
	} {
		if got := interceptedQuery(raw, false); got != want {
			t.Errorf("interceptedQuery(%q) = %v, want %v", raw, got, want)
		}
	}
}
