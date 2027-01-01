package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// More than one site from one process: sites.ts names each site, the host
// names it answers under and its origin, and the build writes the names and
// the origins into the site file the front reads at boot. The front decides
// which site a request is for from its Host, against that table and nothing
// else, once, at the door; the render service is told in one header a client
// cannot send, and a handler a loader calls reads the site of the loader's
// page. A Host that is no site's is refused, or sent to the default site by
// redirects.ts's hosts.canonical - never rendered as some site by accident.
const siteHeader = "X-Borgo-Site"

// siteTagPrefix: every shared answer of a site carries the tag "site:<id>",
// in the page cache and in the headers a cdn keys its purges on, so
// RevalidateTag("site:react") drops that site and no other
const siteTagPrefix = "site:"

var siteIDRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)

type siteTable struct {
	// the site of a loopback name, and of a request when BORGO_SITE pins none
	def string
	// BORGO_SITE: every request is this site's, whatever its Host
	pinned string
	ids    []string
	// host -> id
	byHost map[string]string
	// id -> origin
	origins map[string]string
}

// parseSites reads the "sites" member of the site file, nil for none. A table
// this side could not have been handed by the build is no table at all: a
// site chosen from half a list is a page of the wrong site
func parseSites(raw []byte) (*siteTable, error) {
	var parsed struct {
		Sites *struct {
			Default string `json:"default"`
			List    []struct {
				ID     string   `json:"id"`
				Origin string   `json:"origin"`
				Hosts  []string `json:"hosts"`
			} `json:"list"`
		} `json:"sites"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.Sites == nil {
		return nil, err
	}
	t := &siteTable{def: parsed.Sites.Default, byHost: map[string]string{}, origins: map[string]string{}}
	for _, s := range parsed.Sites.List {
		origin, _, ok := hostOrigin(s.Origin)
		if !siteIDRe.MatchString(s.ID) || !ok || t.origins[s.ID] != "" {
			return nil, fmt.Errorf("the site %q is not one the build writes", s.ID)
		}
		t.ids = append(t.ids, s.ID)
		t.origins[s.ID] = origin
		for _, h := range s.Hosts {
			host, ok := hostFrom(h)
			if !ok || strings.HasPrefix(host, "*.") || t.byHost[host] != "" {
				return nil, fmt.Errorf("the host %q of the site %q is not one the build writes", h, s.ID)
			}
			t.byHost[host] = s.ID
		}
	}
	if len(t.ids) == 0 || !slices.Contains(t.ids, t.def) {
		return nil, fmt.Errorf("the default site %q is not one of the sites", t.def)
	}
	return t, nil
}

// sitesFromFile reads the sites of the site file, under BORGO_SITE
func sitesFromFile(raw []byte) (*siteTable, error) {
	t, err := parseSites(raw)
	if err != nil {
		return nil, fmt.Errorf("borgo: %s: sites: %v - run borgo build", siteFile, err)
	}
	return pinSites(t)
}

// tableSites reads the sites the render service declares with the route
// table: borgo dev's, whose front may have started before the build that
// writes the site file. Nil for none, or for a table that is not right
func tableSites(raw []byte) *siteTable {
	t, err := parseSites(raw)
	if err != nil || t == nil {
		return nil
	}
	if t, err = pinSites(t); err != nil {
		return nil
	}
	return t
}

// pinSites applies BORGO_SITE: every request is that site's
func pinSites(t *siteTable) (*siteTable, error) {
	pin := os.Getenv("BORGO_SITE")
	if pin != "" {
		if err := envTextRefusal("BORGO_SITE", pin); err != nil {
			return nil, err
		}
		if t == nil {
			return nil, fmt.Errorf("borgo: BORGO_SITE is %q, and the app has no sites.ts: unset it", pin)
		}
		if !slices.Contains(t.ids, pin) {
			return nil, fmt.Errorf("borgo: BORGO_SITE: %q is not a site of sites.ts (want one of %s)", pin, strings.Join(t.ids, ", "))
		}
		t.pinned = pin
	}
	return t, nil
}

// resolve is the site a request's Host is for: BORGO_SITE when it pins one;
// a name of a site; a loopback name - a health check, a local run - the
// default's, and under borgo dev <id>.localhost the site of that id. False
// for any other name.
func (t *siteTable) resolve(hostport string, dev bool) (string, bool) {
	if t.pinned != "" {
		return t.pinned, true
	}
	host := requestHost(hostport)
	if id, ok := t.byHost[host]; ok {
		return id, true
	}
	if loopbackName(host) {
		if dev {
			if id, ok := strings.CutSuffix(host, ".localhost"); ok && t.origins[id] != "" {
				return id, true
			}
		}
		return t.def, true
	}
	return "", false
}

// defaultOrigin is where hosts.canonical without a to sends a name no site
// answers under; "" without sites
func (t *siteTable) defaultOrigin() string {
	if t == nil {
		return ""
	}
	return t.origins[t.def]
}

// answers says whether a name is a site's own: hosts.canonical leaves it be
func (t *siteTable) answers(host string) bool {
	if t == nil {
		return false
	}
	_, ok := t.byHost[host]
	return ok
}

type requestSiteKey struct{}

// siteChoice is the site of a request, and the table that decided it: another
// may be served before the request is answered (reload.go)
type siteChoice struct {
	id    string
	table *siteTable
}

func withSiteID(r *http.Request, id string) *http.Request { return withSiteOf(r, id, nil) }

func withSiteOf(r *http.Request, id string, table *siteTable) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), requestSiteKey{}, siteChoice{id, table}))
}

// Site is the id of the site of sites.ts a request is for, as the front
// decided it from the request's Host - or BORGO_SITE, which pins one. A
// handler a loader calls reads the site of the loader's page. "" in an app
// without sites.ts.
//
//	if borgo.Site(r) == "react" { ... }
func Site(r *http.Request) string {
	c, _ := r.Context().Value(requestSiteKey{}).(siteChoice)
	return c.id
}

// SiteOrigin is the origin of the site a request is for -
// https://react.example.com - which is what an absolute address the handler
// writes goes under, never the request's Host. "" in an app without sites.ts.
func SiteOrigin(r *http.Request) string {
	id := Site(r)
	if id == "" {
		return ""
	}
	if t := sitesFor(r); t != nil {
		return t.origins[id]
	}
	return ""
}

// siteOriginOf is the origin of a site of the table, "" for none
func siteOriginOf(id string) string {
	if t := processSites.Load(); t != nil && id != "" {
		return t.origins[id]
	}
	return ""
}

// the table this process serves, for the internal listener, which believes
// a stated site only when it is one of these, and for SiteOrigin
var processSites atomic.Pointer[siteTable]

// withStatedSite is the internal listener's: the render service restates the
// site of the page whose loader calls the api, and nothing is decided again
func withStatedSite(r *http.Request) *http.Request {
	stated := r.Header.Get(siteHeader)
	r.Header.Del(siteHeader)
	t := sitesFor(r)
	if t == nil || t.origins[stated] == "" {
		return r
	}
	return withSiteOf(r, stated, t)
}

// serveSite decides the site of a request at the door: false when it was
// answered, for a Host that is no site's
func (f *front) serveSite(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	t := f.site.rules.sites
	// borgo dev: the table's, which follows an edit of sites.ts; the site
	// file may be the last run's, or not written yet
	if f.dev && f.policies != nil {
		if table, ok := f.policies.routes(); ok && table.sites != nil {
			t = table.sites
			if processSites.Load() != t {
				processSites.Store(t)
			}
		}
	}
	if t == nil {
		return r, true
	}
	id, ok := t.resolve(r.Host, f.dev)
	if !ok {
		// a name the dns points here and sites.ts does not: no site is
		// rendered for it, since every address it wrote would be another's
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusMisdirectedRequest)
		fmt.Fprintln(w, "this server answers none of its sites under that name")
		return r, false
	}
	if l := labelOf(r); l != nil {
		l.site = id
	}
	return withSiteOf(r, id, t), true
}

// siteTags is a shared answer's tags with its site's
func siteTags(r *http.Request, tags []string) []string {
	if t := tenant.From(r.Context()); t != nil {
		return tenantTags(t, tags)
	}
	id := Site(r)
	if id == "" {
		return tags
	}
	tag := siteTagPrefix + id
	if slices.Contains(tags, tag) {
		return tags
	}
	return append(slices.Clone(tags), tag)
}

// sitePolicy is the page's policy with the site's tag among its tags, so the
// copy is dropped by it here and at the edge. Made for each request: kept by
// the policy it is made of, there was one more for every table ever read
func sitePolicy(r *http.Request, policy *isrPolicy) *isrPolicy {
	if policy != nil {
		if t := tenant.From(r.Context()); t != nil {
			return tenantPolicy(t, policy)
		}
	}
	if policy == nil || Site(r) == "" {
		return policy
	}
	own := *policy
	own.tags = siteTags(r, policy.tags)
	return &own
}
