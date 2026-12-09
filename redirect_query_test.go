package borgo

import (
	"encoding/json"
	"testing"
)

// keepQuery: false leaves the request's query behind: an old card address
// whose hash a card has no use for, and which a card answers 404 with
func TestARedirectThatKeepsNoQueryDropsTheRequests(t *testing.T) {
	rules := parseRedirects([]json.RawMessage{
		json.RawMessage(`{"from":"/:lang/:section/:slug/opengraph-image","to":"/og/[lang]/[section]/[slug].png","status":301,"keepQuery":false}`),
		json.RawMessage(`{"from":"/old","to":"/new?a=1","status":308,"keepQuery":true}`),
		json.RawMessage(`{"from":"/older","to":"/new","status":308}`),
	})
	table := compileRedirectTable(rules)
	for _, c := range []struct{ path, query, want string }{
		{"/es/proyectos/ferry/opengraph-image", "4f2a9c1b", "/og/es/proyectos/ferry.png"},
		{"/en/blog/caf%C3%A9/opengraph-image", "x=1&y=2", "/og/en/blog/caf%C3%A9.png"},
		{"/old", "b=2", "/new?a=1&b=2"},
		{"/older", "b=2", "/new?b=2"},
	} {
		if _, got, ok := table.lookup(c.path, c.query); !ok || got != c.want {
			t.Errorf("%s?%s: %q %v, want %q", c.path, c.query, got, ok, c.want)
		}
	}
}
