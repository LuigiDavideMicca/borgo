package borgo

import (
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tagwatch"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// What a mutation tells the browser that sent it (docs/design/mutations.md).
// useMutation names the pages the browser holds, by route, and InvalidateTags
// answers which of them the tags it dropped are for: positions in the list
// that was sent. A tag never crosses, in either direction.
const (
	// the routes the browser holds data of, as "/tasks/:id", each url-encoded
	// and apart by a space; "=/tasks/7" is an address, for a page that knows
	// no route of its own
	heldHeader = "X-Borgo-Held"
	// the positions of those that are stale, "0 2"; "-" for none of them;
	// "*" for all, where nothing could be compared; "none" where the handler
	// named no tag, and so nothing changed
	staleHeader = "X-Borgo-Stale"

	maxHeldPages = 32
	maxHeldBytes = 8 << 10
	// an address is matched against every route, so it is one, alone and short
	maxHeldAddress = 1 << 10
)

// the route table of the front this process serves, for the tags of a page;
// nil in an api with no pages
var frontPolicies atomic.Pointer[policySource]

// InvalidateTags is RevalidateTag for the handler of a mutation: it drops
// every cached page that listed one of the tags, and tells the browser that
// sent r which of the pages it holds listed one too, so that useMutation
// reads those again and no other. Called before the answer is written, once
// the data is stored:
//
//	if err := borgo.InvalidateTags(w, r, "tasks"); err != nil { ... }
//
// The browser is told positions in the list it sent, and no tag. What it
// sent chooses nothing but that answer: only the tags given here are ever
// invalidated. With no tag at all the call says that nothing changed, and
// the browser reads nothing again. An empty tag is an error, and then none
// is invalidated.
func InvalidateTags(w http.ResponseWriter, r *http.Request, tags ...string) error {
	dropped := make([]string, len(tags))
	for i, tag := range tags {
		if dropped[i] = normalizeTag(tag); dropped[i] == "" {
			return fmt.Errorf("borgo.InvalidateTags: an empty tag names no pages")
		}
	}
	for _, tag := range dropped {
		if err := RevalidateTagIn(r.Context(), tag); err != nil {
			return err
		}
	}
	tagwatch.Note(r.Context(), dropped)
	// a page's tags are compared as the tenant's own, as they are kept
	if t := tenant.From(r.Context()); t != nil {
		scoped := make([]string, len(dropped))
		for i, tag := range dropped {
			scoped[i] = tenant.ScopeOf(t.ID) + tag
		}
		dropped = scoped
	}
	if held := r.Header.Get(heldHeader); held != "" {
		w.Header().Set(staleHeader, joinStale(w.Header().Get(staleHeader), stalePages(r, held, dropped)))
	}
	return nil
}

// stalePages is the header's value for the pages held: those whose tags
// share one with dropped. A page that cannot be placed is stale - read once
// too often rather than left old.
func stalePages(r *http.Request, held string, dropped []string) string {
	if len(dropped) == 0 {
		return "none"
	}
	source := frontPolicies.Load()
	if source == nil || len(held) > maxHeldBytes {
		return "*"
	}
	table, ok := source.routes()
	if !ok {
		return "*"
	}
	pages := strings.Fields(held)
	if len(pages) > maxHeldPages {
		return "*"
	}
	// a browser sends an address for the one page that knows no route of its own
	if slices.ContainsFunc(pages, func(page string) bool { return page[0] == '=' }) && (len(pages) > 1 || len(pages[0]) > maxHeldAddress) {
		return "*"
	}
	var stale []string
	for i, page := range pages {
		tags, known := table.pageTags(source, page)
		if !known || slices.ContainsFunc(siteTags(r, tags), func(tag string) bool { return slices.Contains(dropped, tag) }) {
			stale = append(stale, strconv.Itoa(i))
		}
	}
	if stale == nil {
		return "-"
	}
	return strings.Join(stale, " ")
}

// pageTags is what the page of a held route, or of a held address, reads.
func (t *routeTable) pageTags(source *policySource, page string) ([]string, bool) {
	if address, ok := strings.CutPrefix(page, "="); ok {
		route := source.resolveWritten(address)
		if !route.found {
			return nil, false
		}
		page = route.pattern
	} else if name, err := url.PathUnescape(page); err == nil {
		page = name
	}
	for _, entry := range t.entries {
		if entry.pattern == page {
			return entry.tags, true
		}
	}
	return nil, false
}

// joinStale: a handler that calls InvalidateTags twice has invalidated both.
func joinStale(was, now string) string {
	for _, least := range []string{"", "none", "-"} {
		if was == least {
			return now
		}
		if now == least {
			return was
		}
	}
	if was == "*" || now == "*" {
		return "*"
	}
	all := strings.Fields(was)
	for _, at := range strings.Fields(now) {
		if !slices.Contains(all, at) {
			all = append(all, at)
		}
	}
	return strings.Join(all, " ")
}
