package borgo

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// The page cache's two conversations with the render service: the policy
// table it declares once per boot, and the shared renders it produces on
// request. Both ride the same transport the proxy uses, with the boot key.

// policySource is the table as the render service last declared it, keyed
// to the boot stamp it declared it under: a restarted render service
// (a deploy, a crash) may have new pages, and the stamp on every proxied
// response says when to ask again.
//
// Read the way the health probe reads: one fetch in flight at a time, shared
// by whoever asks meanwhile, outside the lock, and a failure remembered for
// up to a second - the verifier measured five page requests against a hung render
// service queuing behind five thirty-second fetches, one at a time, because
// each took the mutex and fetched for itself.
type policySource struct {
	mu      sync.Mutex
	boot    string
	entries []policyEntry
	// redirects.ts, declared with the table
	redirects []redirectRule
	// its hosts and trailing slash
	site   siteRules
	loaded bool
	// the same table compiled for matching, and what every page request
	// reads, without the lock: set where loaded is, nil whenever it is false
	current  atomic.Pointer[routeTable]
	inflight chan struct{}
	failedAt time.Time
	// how long that failure is remembered
	retryAfter time.Duration
	// said once per outage, not once per page request
	failedOnce bool
	fetch      func() (boot string, entries []policyEntry, redirects []redirectRule, err error)
	// the hosts and trailing slash of the same answer, read by the fetch
	// that read the rest; nil for a source that has none
	fetchSite func() siteRules
	// told a table that took another's place, and what the other said
	onTable func(was, is []policyEntry)
	now     func() time.Time
}

// The longest a failure is remembered. It is for as long as the fetch took: a
// hung render service costs a wait each time, a refused connection costs
// nothing, and what refuses it is a render service about to answer.
const policyRetryAfter = time.Second

// table returns the entries, loading them if nobody has; false while the
// render service is not answering, in which case pages are served fresh
func (p *policySource) table() ([]policyEntry, bool) {
	t, ok := p.routes()
	if !ok {
		return nil, false
	}
	return t.entries, true
}

// routes is the table, compiled: a loaded one is one atomic read away
func (p *policySource) routes() (*routeTable, bool) {
	if t := p.current.Load(); t != nil {
		return t, true
	}
	p.mu.Lock()
	if p.loaded {
		t := p.compiled()
		p.mu.Unlock()
		return t, true
	}
	if !p.failedAt.IsZero() && p.clock().Sub(p.failedAt) < p.retryAfter {
		p.mu.Unlock()
		return nil, false
	}
	if p.inflight != nil {
		wait := p.inflight
		p.mu.Unlock()
		<-wait
		p.mu.Lock()
		defer p.mu.Unlock()
		if !p.loaded {
			return nil, false
		}
		return p.compiled(), true
	}
	done := make(chan struct{})
	p.inflight = done
	p.mu.Unlock()
	return p.read(done)
}

// read fetches the table and swaps it in; done is inflight, closed at its end
func (p *policySource) read(done chan struct{}) (*routeTable, bool) {
	// a fetch that panics is a fetch that failed: left to unwind, inflight
	// was never closed and every request waiting on it waited for good
	began := time.Now()
	boot, entries, redirects, err := func() (boot string, entries []policyEntry, redirects []redirectRule, err error) {
		defer func() {
			if r := recover(); r != nil {
				err = fmt.Errorf("reading them panicked: %v", r)
			}
		}()
		return p.fetch()
	}()

	p.mu.Lock()
	p.inflight = nil
	if err != nil {
		if p.loaded { // read again for the bridge, and the one there is stays
			p.mu.Unlock()
			close(done)
			return nil, false
		}
		p.failedAt, p.retryAfter = p.clock(), min(time.Since(began), policyRetryAfter)
		if !p.failedOnce {
			p.failedOnce = true
			log.Printf("borgo: page policies not read from the render service (%v): pages served fresh until it answers", err)
		}
		p.mu.Unlock()
		close(done)
		return nil, false
	}
	was, another := p.entries, p.boot != "" && p.boot != boot
	p.boot, p.entries, p.redirects, p.loaded, p.failedAt, p.failedOnce = boot, entries, redirects, true, time.Time{}, false
	if p.fetchSite != nil {
		p.site = p.fetchSite()
	}
	// patterns are split here, once per table, not once per request
	t := compileRoutes(boot, entries)
	t.redirects = compileRedirectTable(redirects)
	t.hosts, t.trailingSlash, t.sites, t.navigation = p.site.hosts, p.site.trailingSlash, p.site.sites, p.site.navigation
	p.current.Store(t)
	p.mu.Unlock()
	close(done)
	if another && p.onTable != nil {
		p.onTable(was, entries)
	}
	return t, true
}

func (p *policySource) clock() time.Time {
	if p.now != nil {
		return p.now()
	}
	return time.Now()
}

// compiled is the loaded table's compiled form, made on the spot for a
// source that was handed its entries without a fetch. Called with the lock
// held and loaded true.
func (p *policySource) compiled() *routeTable {
	t := p.current.Load()
	if t == nil {
		t = compileRoutes(p.boot, p.entries)
		t.redirects = compileRedirectTable(p.redirects)
		t.hosts, t.trailingSlash, t.sites, t.navigation = p.site.hosts, p.site.trailingSlash, p.site.sites, p.site.navigation
		p.current.Store(t)
	}
	return t
}

// pageRoute is one reading of the table for one request: whether the table
// could be read at all, and the page the path is if it is one
type pageRoute struct {
	// the table was read: false while the render service is not answering
	loaded bool
	// a route claims the path
	found   bool
	pattern string
	// the pattern ends in [...name] or [[...name]]
	catchAll bool
	policy   *isrPolicy // nil: not cacheable
	// no route claims the path, and the app's 404 page asked to be kept: its policy
	notFound *isrPolicy
}

// resolve reads the table once and matches the path once. The front asks
// three things of a page request - does a route own it, what is it counted
// as, may it be cached - and all three are this one answer.
//
// The path is r.URL.Path's, decoded: it is not decoded again.
func (p *policySource) resolve(pathname string) pageRoute {
	return p.resolvePath(pathname, true)
}

// resolveWritten is resolve for a path as it was written, percent-encoding
// and all: the one a browser reports its web vitals under
func (p *policySource) resolveWritten(pathname string) pageRoute {
	return p.resolvePath(pathname, false)
}

func (p *policySource) resolvePath(pathname string, plain bool) pageRoute {
	t, ok := p.routes()
	if !ok {
		return pageRoute{}
	}
	i, ok := t.matchPath(pathname, plain)
	if !ok {
		return pageRoute{loaded: true, notFound: t.notFound}
	}
	return pageRoute{loaded: true, found: true, pattern: t.entries[i].pattern, policy: t.entries[i].policy, catchAll: t.routes[i].rest != 0}
}

// owns: whether a route claims the path. A table not read yet - the render
// service starting, down, or answering an error - claims everything: the
// file would otherwise win until it is read, and a page served as the
// public/ file of its name is the shadowing the rule exists to prevent
// (found by the verifier of hunt 3's fixes)
func (r pageRoute) owns() bool { return !r.loaded || r.found }

// lookupPattern is the policy and the pattern a path matched, for the cache
// and the counters: a page is a page whether or not it declared a policy
func (p *policySource) lookupPattern(pathname string) (*isrPolicy, string, bool) {
	route := p.resolve(pathname)
	return route.policy, route.pattern, route.found
}

// sawBoot is told the stamp every proxied response carried; a different
// one than the table was read under invalidates the table, not the cache -
// the same build's copies are still that build's. Forgotten at once, and not
// kept until the new one is in, as the watch of bridge.go keeps it: from here
// on the renders are the new boot's, and one stored by the old table has a
// lifetime, an edge header and tags the new build may have taken from it. A
// page asked meanwhile waits for the reading, or is served fresh
func (p *policySource) sawBoot(stamp string) {
	if stamp == "" {
		return
	}
	// the stamp the table was read under, which is every response's between
	// two boots of the render service: nothing to invalidate, no lock taken
	if t := p.current.Load(); t != nil && t.boot == stamp {
		return
	}
	p.mu.Lock()
	if p.loaded && stamp != p.boot {
		p.loaded = false
		p.current.Store(nil)
	}
	p.mu.Unlock()
}

// noLongerShared is the pages whose copies were everybody's and are not in the
// new table: they have a guard now, are not kept any more, or are gone. Each
// as Revalidate takes it, a pattern with a parameter as what is before it
func noLongerShared(was, is []policyEntry) (paths []string) {
	shared := map[string]bool{}
	for _, e := range is {
		shared[e.pattern] = e.policy != nil && !e.policy.guarded
	}
	for _, e := range was {
		if e.policy == nil || e.policy.guarded || e.policy.notFound || shared[e.pattern] {
			continue
		}
		path, _, param := strings.Cut(e.pattern, ":")
		if param {
			path += "*"
		}
		if path = revalidatePath(path); !slices.Contains(paths, path) {
			paths = append(paths, path)
		}
	}
	return paths
}

// newTable is told that the render service was started again, on a build
// that may say something else of its pages. What it refused to have kept is
// asked again; and the copies of a page that has a guard now, or is kept no
// more, are gone from here, from a mirror and from the cdn.
func (i *isr) newTable(was, is []policyEntry) {
	i.mu.Lock()
	clear(i.refused)
	i.mu.Unlock()
	paths := noLongerShared(was, is)
	for _, path := range paths {
		i.invalidatePath(path)
	}
	for _, path := range everybodysPurges(paths) {
		i.purgeInTurn(path)
	}
}

// everybodysPurges is what the pages of these paths are purged by: each path,
// and once the tag of every tenant ("") where a page may be a tenant's, as
// RevalidateIn has it
func everybodysPurges(paths []string) []string {
	if len(paths) > 0 && tenant.On() {
		return append(slices.Clone(paths), "")
	}
	return paths
}

func purgeOfTable(path string) {
	if path == "" {
		emitPurge(purgeKindTag, everyTenantTag)
	} else {
		purgePath(path)
	}
}

// tablePurgeEvery: a path is purged for a new table at most once in this long.
// In a rolling deploy two builds answer in turn behind one address, and each
// answer of the other one is a new table
const tablePurgeEvery = 10 * time.Second

type tablePurge struct {
	at time.Time
	// said again since: purged once more when its time has passed, so what was
	// given out under any table before the last is gone in the end
	again bool
}

func (i *isr) purgeInTurn(path string) {
	i.mu.Lock()
	now := i.now()
	for of, p := range i.tablePurges {
		if !p.again && now.Sub(p.at) >= tablePurgeEvery {
			delete(i.tablePurges, of)
		}
	}
	p := i.tablePurges[path]
	if p != nil {
		if !p.again {
			p.again = true
			after := i.purgeAfter
			if after == nil {
				after = func(d time.Duration, f func()) { time.AfterFunc(d, f) }
			}
			after(tablePurgeEvery-now.Sub(p.at), func() {
				i.mu.Lock()
				p.at, p.again = i.now(), false
				i.mu.Unlock()
				purgeOfTable(path)
			})
		}
		i.mu.Unlock()
		return
	}
	if i.tablePurges == nil {
		i.tablePurges = map[string]*tablePurge{}
	}
	i.tablePurges[path] = &tablePurge{at: now}
	i.mu.Unlock()
	purgeOfTable(path)
}

// look asks the render service which boot of it answers, with no page to
// tell: a front that answers all it is asked from what it keeps would not
// hear of another build, and go on by the table of the one before
func (c *renderClient) look() {
	req, err := http.NewRequest(http.MethodGet, c.renderer.String()+"/healthz", nil)
	if err != nil {
		return
	}
	req.Header.Set(internalKeyHeader, c.key)
	res, err := c.table.Do(req)
	if err != nil {
		return
	}
	res.Body.Close()
	c.onBoot(res.Header.Get(bootHeader))
}

// keepsPages: whether the table that is loaded names a page that is kept
func (p *policySource) keepsPages() bool {
	t := p.current.Load()
	return t != nil && slices.ContainsFunc(t.entries, func(e policyEntry) bool { return e.policy != nil })
}

// renderClient talks to the render service outside the proxy: the policy
// table, and shared renders that must be read whole before they are judged.
type renderClient struct {
	// the front's bound on renders in flight: a shared render takes a place too
	gate     *renderGate
	renderer *url.URL
	key      string
	client   *http.Client
	table    *http.Client
	forward  func(in *http.Request, out http.Header)
	// told the boot stamp of every answer, so a restart of the render
	// service reloads the policy table whatever path the traffic took
	onBoot func(stamp string)
	// the hosts and trailing slash of the last table read
	mu   sync.Mutex
	site siteRules
	// i18n.ts's rules, when it chooses the language per request: read with
	// the policy table, from the same answer (language.go)
	languages liveLanguageRules
	// theme.ts's words, read with them (theme.go)
	themes atomic.Pointer[themeRules]
	// whether the build that answers can talk to this one (bridge.go)
	bridge *bridgeCheck
	// the build it renders, for as long as it renders; nil in a test
	served *servedBuild
}

const policyFetchWait = 2 * time.Second

// wait is BORGO_RENDER_TIMEOUT, the same number the proxy hop honours: a
// shared render is a render, and an operator who shortened the deadline for
// a page meant it for the cacheable ones too. It was hardcoded at 30s here
// while the proxy read the variable, so a 5s deadline did not apply to a
// cold cacheable page and a page that could not render inside 30s was
// rendered twice per request - once here, once through the bypass - for up
// to 60s, which is the public write timeout (found by the verifier of this
// phase). Unlike the hop's, this one bounds the whole request: there is no
// streaming to protect, the body is read to the end before it can be stored.
func newRenderClient(renderer *url.URL, key string, transport http.RoundTripper, forward func(*http.Request, http.Header), wait time.Duration) *renderClient {
	client := &http.Client{Transport: transport, Timeout: wait}
	// a 3xx from the render service is the render's answer, never a place
	// to go: a guard's redirect to /login must reach unstorable and bypass,
	// where a followed redirect fetched /login as a shared render - no csrf
	// mint, nothing for the residue check to see - and cached the login page
	// under the guarded page's key for everyone; and across hosts the client
	// would have carried this boot's key to whatever Location named (found
	// by the verifier of this step, with the real client the test had mocked)
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// the table is a few kilobytes of json, not a render: a hung render
	// service must not hold the first page request for thirty seconds
	table := &http.Client{Transport: transport, Timeout: policyFetchWait, CheckRedirect: client.CheckRedirect}
	return &renderClient{renderer: renderer, key: key, client: client, table: table, forward: forward}
}

func (c *renderClient) policies() (string, []policyEntry, []redirectRule, error) {
	req, err := http.NewRequest(http.MethodGet, c.renderer.String()+routesPath, nil)
	if err != nil {
		return "", nil, nil, err
	}
	req.Header.Set(internalKeyHeader, c.key)
	res, err := c.table.Do(req)
	if err != nil {
		return "", nil, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", nil, nil, fmt.Errorf("%s answered %d", routesPath, res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return "", nil, nil, err
	}
	boot, entries, err := parsePolicyTable(raw)
	if err != nil {
		return "", nil, nil, err
	}
	if tableKeeps(raw) {
		purges.start()
	}
	redirects, err := parseRedirectTable(raw)
	if err == nil {
		c.mu.Lock()
		c.site = siteRules{trailingSlash: parseTrailingSlash(raw), sites: tableSites(raw), navigation: parseNavigation(raw)}
		c.site.hosts = parseHostsAt(raw, c.site.sites.defaultOrigin())
		// a site's own names are its own, as in the site file
		if c.site.hosts != nil {
			c.site.hosts.sites = c.site.sites
		}
		c.mu.Unlock()
		c.languages.store(raw)
		c.themes.Store(parseThemeRules(raw))
		if c.bridge != nil {
			c.bridge.heard(raw)
		}
	}
	return boot, entries, redirects, err
}

// siteRules is redirects.ts's hosts and trailing slash, as the last table read had them
type siteRules struct {
	hosts         *hostTable
	trailingSlash bool
	// sites.ts's names and origins, from the site file alone; nil without one
	sites *siteTable
	// whether its pages answer navigations by data, from the table alone
	navigation bool
}

// lastSite is what the policies fetch just read beside the table
func (c *renderClient) lastSite() siteRules {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.site
}

// shared renders one page as nobody. The request arrives anonymised - no
// cookie, no authorization, no session fact, no negotiation, which is the
// one place that property is built (anonymised, isr.go) - and the forwarded
// facts are the same the proxy would state, so a loader that builds an
// absolute url builds the public one.
var errRendersBusy = fmt.Errorf("the render service is at its limit of renders in flight")

func (c *renderClient) shared(anon *http.Request) (int, http.Header, string, error) {
	if !c.gate.enter(nil) {
		return 0, nil, "", errRendersBusy
	}
	defer c.gate.leave()
	defer c.served.rendering()()
	target := *c.renderer
	target.Path = anon.URL.Path
	target.RawPath = anon.URL.RawPath
	target.RawQuery = anon.URL.RawQuery
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, target.String(), nil)
	if err != nil {
		return 0, nil, "", err
	}
	for name, values := range anon.Header {
		req.Header[name] = values
	}
	req.Host = anon.Host
	c.forward(anon, req.Header)
	// held for as long as this render, whose api calls name it
	named, answered := openTenant(anon)
	defer answered()
	stateTenant(named.Context(), req.Header)
	if t := tenant.From(anon.Context()); t != nil {
		if u, err := url.Parse(t.Origin); err == nil {
			req.Host = u.Host
			req.Header.Set("X-Forwarded-Host", u.Host)
			req.Header.Set("X-Forwarded-Proto", u.Scheme)
		}
	}
	// sites.ts: the copy is the site's, for every name it answers under, so
	// it is rendered under the site's origin and never under the name that
	// happened to ask first
	if origin := c.served.originOf(anon.Header.Get(siteHeader)); origin != "" {
		if u, err := url.Parse(origin); err == nil {
			req.Host = u.Host
			req.Header.Set("X-Forwarded-Host", u.Host)
			req.Header.Set("X-Forwarded-Proto", u.Scheme)
		}
	}
	// the host and the scheme build the page's public url; the address
	// chain is somebody's, and a shared render is about nobody - its loaders
	// would hand it to the api, and the cached copy would replay it (found
	// by the verifier of phase 7)
	req.Header.Del("X-Forwarded-For")
	req.Header.Set(internalKeyHeader, c.key)
	req.Header.Set(sharedRenderHeader, "1")
	statePurged(req.Header)
	// about nobody, in an app whose pages may ask: the render service answers
	// every question of it with a no
	req.Header.Del(pageHeader)
	if permissions.Load() != nil {
		req.Header.Set(pageHeader, "-")
	}
	res, err := c.client.Do(req)
	if err != nil {
		return 0, nil, "", err
	}
	defer res.Body.Close()
	// the stamp says which boot of the render service answered. It used to be
	// read only in the proxy's ModifyResponse, so a render service restarted
	// under a live front was never noticed by the policy table as long as
	// every request was answered from the cache or from a shared render:
	// new pages never became cacheable, a page that dropped revalidate kept
	// being shared, and changed tags dropped the wrong set, forever (found by
	// the verifier of this phase)
	if c.onBoot != nil {
		c.onBoot(res.Header.Get(bootHeader))
	}
	// one byte past the cap says "larger" without reading how much larger: a
	// shared copy is held whole in memory, and a page of any size must not be
	body, err := io.ReadAll(io.LimitReader(res.Body, sharedPageCap+1))
	if err != nil {
		return 0, nil, "", err
	}
	if len(body) > sharedPageCap {
		header := res.Header.Clone()
		header.Set(sharedTooLargeHeader, strconv.Itoa(sharedPageCap))
		return res.StatusCode, header, "", nil
	}
	return res.StatusCode, res.Header, string(body), nil
}

// bypassKey marks a request the cache handed back as unstorable: the proxy
// forwards the visitor's own render and stamps the state so curl can see why
// the page is never cached
type bypassKeyType struct{}

var bypassKey bypassKeyType

func markBypass(r *http.Request) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), bypassKey, true))
}

func isBypass(r *http.Request) bool {
	v, _ := r.Context().Value(bypassKey).(bool)
	return v
}

// isrPersistFromEnv is where the copies survive a restart: BORGO_CACHE_DIR,
// keyed to the build that rendered them.
func isrPersistFromEnv(outputs buildOutputs) *isrPersist {
	dir := os.Getenv(cacheDirEnv)
	if dir == "" {
		dir = defaultCacheDir
	}
	return &isrPersist{dir: dir, buildID: buildIDFromInventory(outputs) + headersKey()}
}

// headersKey is the part of the persisted copies' key that the environment
// decides: a copy keeps the headers its render wrote, so one stored under
// another BORGO_CSP, BORGO_SECURITY_HEADERS or BORGO_ASSET_ORIGIN would be
// served under the policy that was, after a restart that changed it. And it
// keeps the document its render wrote, which carries the vitals script, and
// its sample, when BORGO_VITALS is on. "" with none of them set, so a
// deployment that sets none keeps its copies
func headersKey() string {
	h := sha256.New()
	any := false
	for _, name := range []string{"BORGO_CSP", "BORGO_SECURITY_HEADERS", "BORGO_ASSET_ORIGIN", vitalsEnv, vitalsSampleEnv} {
		v := os.Getenv(name)
		any = any || v != ""
		io.WriteString(h, name+"="+v+";")
	}
	if !any {
		return ""
	}
	return "-" + hex.EncodeToString(h.Sum(nil))[:8]
}
