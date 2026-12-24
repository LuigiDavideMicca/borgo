package borgo

import (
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

func TestInterceptedQuery(t *testing.T) {
	for raw, want := range map[string]bool{
		"":                                false,
		"__borgo=props":                   false,
		"__borgo=props&__borgo_from=%2Fa": true,
		"__borgo_from":                    true,
		"x=__borgo_from":                  false,
		"__borgo_from_x=1":                false,
		"%5F%5Fborgo_from=/a":             true,
		"__borgo_fro%6D=/a":               true,
		"q=50%25":                         false,
	} {
		if got := interceptedQuery(raw); got != want {
			t.Errorf("interceptedQuery(%q) = %v, want %v", raw, got, want)
		}
	}
}
