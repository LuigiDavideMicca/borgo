package borgo

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"
)

// The names a site is reached at, and the spelling of its pages: redirects.ts
// exports hosts and trailingSlash beside its table, the build checks them,
// and they arrive with the route table. Both are answered here, before the
// app's middleware, so a request for www.example.com/news/ reaches the
// canonical address in one 308 and the reverse proxy keeps none of it.
//
// Where a request is sent is always the table's: the Host header only picks
// which line applies. The to of every line is an origin the build wrote, the
// path and the query are the request's own, put after it - a request cannot
// name the host it is sent to, so there is no open redirect to make of it.

type hostRule struct {
	// a host name, lowercase, or *.example.com for the names under one
	from string
	// scheme://host[:port], no path
	to     string
	status int
}

type hostTable struct {
	exact map[string]hostRule
	// longest first: *.a.example.com before *.example.com
	wild []hostRule
	// every host but loopback and the canonical's own is sent there; nil for none
	canonical     *hostRule
	canonicalHost string
	// sites.ts: the names of every site are their own, never the canonical's
	sites *siteTable
}

var hostLabelsRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)

// hostFrom keeps what the build would have accepted as a from
func hostFrom(from string) (string, bool) {
	from = strings.TrimSuffix(strings.ToLower(from), ".")
	rest := strings.TrimPrefix(from, "*.")
	if len(rest) > 253 || !hostLabelsRe.MatchString(rest) || rest == "localhost" || strings.HasSuffix(rest, ".localhost") {
		return "", false
	}
	if rest != from && !strings.Contains(rest, ".") {
		return "", false
	}
	return from, true
}

// hostOrigin keeps an origin the build would have written: http(s), a host,
// nothing else
func hostOrigin(to string) (string, string, bool) {
	u, err := url.Parse(to)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return "", "", false
	}
	host := strings.ToLower(u.Hostname())
	if !hostLabelsRe.MatchString(host) && net.ParseIP(host) == nil {
		return "", "", false
	}
	return u.Scheme + "://" + u.Host, host, true
}

func hostStatus(status int) bool {
	switch status {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		return true
	}
	return false
}

func (r hostRule) covers(host string) bool {
	if strings.HasPrefix(r.from, "*.") {
		return strings.HasSuffix(host, r.from[1:]) && len(host) > len(r.from)-1
	}
	return host == r.from
}

// parseHosts reads the hosts of what ROUTES_PATH answers, nil for none. A
// line this side could not have been handed by the build is dropped rather
// than believed, and so is one whose to another line would send on.
func parseHosts(raw []byte) *hostTable {
	return parseHostsAt(raw, "")
}

// parseHostsAt is parseHosts with the origin a canonical line without a to
// of its own goes to: BORGO_ORIGIN, read at boot. Without one such a line is
// dropped, which the boot has already refused
func parseHostsAt(raw []byte, origin string) *hostTable {
	var parsed struct {
		Hosts *struct {
			Redirects []struct {
				From   string `json:"from"`
				To     string `json:"to"`
				Status int    `json:"status"`
			} `json:"redirects"`
			Canonical *struct {
				To     string `json:"to"`
				Status int    `json:"status"`
			} `json:"canonical"`
		} `json:"hosts"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.Hosts == nil {
		return nil
	}
	t := &hostTable{exact: map[string]hostRule{}}
	var rules []hostRule
	for _, e := range parsed.Hosts.Redirects {
		from, ok := hostFrom(e.From)
		to, _, okTo := hostOrigin(e.To)
		if !ok || !okTo || !hostStatus(e.Status) {
			continue
		}
		rules = append(rules, hostRule{from: from, to: to, status: e.Status})
	}
	sends := func(host string) bool {
		for _, r := range rules {
			if r.covers(host) {
				return true
			}
		}
		return false
	}
	for _, r := range rules {
		_, host, _ := hostOrigin(r.to)
		if sends(host) {
			continue
		}
		if strings.HasPrefix(r.from, "*.") {
			t.wild = append(t.wild, r)
		} else {
			t.exact[r.from] = r
		}
	}
	sort.SliceStable(t.wild, func(i, j int) bool { return len(t.wild[i].from) > len(t.wild[j].from) })
	if c := parsed.Hosts.Canonical; c != nil && hostStatus(c.Status) {
		target := c.To
		if target == "" {
			target = origin
		}
		if to, host, ok := hostOrigin(target); ok && !sends(host) {
			t.canonical = &hostRule{to: to, status: c.Status}
			t.canonicalHost = host
		}
	}
	if len(t.exact) == 0 && len(t.wild) == 0 && t.canonical == nil {
		return nil
	}
	return t
}

// requestHost is the name a request asked for: lowercase, without its port
// or a trailing dot. "" for none a browser would send
func requestHost(hostport string) string {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	} else if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	return strings.TrimSuffix(strings.ToLower(host), ".")
}

// siteFile is what the build writes of redirects.ts for the front to read at
// boot: its hosts and its trailing slash. Read before the port is bound, so
// a name the site moved is answered from the first request - an /api call
// and a file too - and not once a page has had the render service hand the
// route table over
const siteFile = ".borgo/site.json"

// bootSite is the site file as this deployment applies it
type bootSite struct {
	// the file was there: the build said, and the table need not
	known bool
	rules siteRules
}

// siteFromBuild reads the site file under BORGO_HOSTS and BORGO_ORIGIN.
// BORGO_HOSTS=off answers no host line and no canonical name, for a copy of
// the build served under another name - a staging deployment; a canonical
// line without a to goes to BORGO_ORIGIN, and with neither the boot is
// refused rather than the line silently dropped
func siteFromBuild(file string) (bootSite, error) {
	site, err := readSiteFile(file)
	if err == nil {
		processSites.Store(site.rules.sites)
	}
	return site, err
}

// readSiteFile is siteFromBuild for a build that is not served yet
func readSiteFile(file string) (bootSite, error) {
	enabled := true
	if v := os.Getenv("BORGO_HOSTS"); v != "" {
		if err := envTextRefusal("BORGO_HOSTS", v); err != nil {
			return bootSite{}, err
		}
		switch strings.ToLower(v) {
		case "on", "1", "true":
		case "off", "0", "false":
			enabled = false
		default:
			return bootSite{}, fmt.Errorf(`borgo: BORGO_HOSTS: invalid value %q (want "off" to answer none of redirects.ts's hosts, as a copy of the build under another name does; unset answers them)`, v)
		}
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		if os.IsNotExist(err) {
			if pin := os.Getenv("BORGO_SITE"); pin != "" {
				return bootSite{}, fmt.Errorf("borgo: BORGO_SITE is %q, and the build has no sites.ts: unset it, or run borgo build", pin)
			}
			return bootSite{}, nil
		}
		return bootSite{}, fmt.Errorf("borgo: %s: %v", file, err)
	}
	origin := ""
	if v := os.Getenv("BORGO_ORIGIN"); v != "" {
		if origin, err = parseOrigin("BORGO_ORIGIN", v); err != nil {
			return bootSite{}, err
		}
	}
	sites, err := sitesFromFile(raw)
	if err != nil {
		return bootSite{}, err
	}
	// with sites.ts, a name no site answers under goes to the default site
	if sites != nil {
		origin = sites.origins[sites.def]
	}
	var shape struct {
		Hosts *struct {
			Canonical *struct {
				To string `json:"to"`
			} `json:"canonical"`
		} `json:"hosts"`
	}
	if err := json.Unmarshal(raw, &shape); err != nil {
		return bootSite{}, fmt.Errorf("borgo: %s is not the file a build writes (%v): run borgo build", file, err)
	}
	if enabled && shape.Hosts != nil && shape.Hosts.Canonical != nil && shape.Hosts.Canonical.To == "" && origin == "" {
		return bootSite{}, fmt.Errorf("borgo: redirects.ts names a canonical host without a to, which is BORGO_ORIGIN, and BORGO_ORIGIN is not set: set it to the origin the site answers under (https://example.com), or BORGO_HOSTS=off for a copy of the build that moves no name")
	}
	site := bootSite{known: true, rules: siteRules{trailingSlash: parseTrailingSlash(raw), sites: sites}}
	if enabled {
		site.rules.hosts = parseHostsAt(raw, origin)
		// a site's own names are answered, never sent to the canonical one
		if site.rules.hosts != nil {
			site.rules.hosts.sites = sites
		}
	}
	processSites.Store(sites)
	return site, nil
}

// loopbackName: what a health check, a local run and a test speak. Never
// sent to the canonical name, which would put a local run on the live site
func loopbackName(host string) bool {
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// lookup is the line a request's Host falls under
func (t *hostTable) lookup(hostport string) (hostRule, bool) {
	host := requestHost(hostport)
	if host == "" {
		return hostRule{}, false
	}
	if r, ok := t.exact[host]; ok {
		return r, true
	}
	for _, r := range t.wild {
		if r.covers(host) {
			return r, true
		}
	}
	if t.canonical != nil && host != t.canonicalHost && !loopbackName(host) && !t.sites.answers(host) {
		return *t.canonical, true
	}
	return hostRule{}, false
}

// parseTrailingSlash reads trailingSlash: true is "always", and anything but
// that word is borgo's own spelling, without one
func parseTrailingSlash(raw []byte) bool {
	var parsed struct {
		TrailingSlash string `json:"trailingSlash"`
	}
	return json.Unmarshal(raw, &parsed) == nil && parsed.TrailingSlash == "always"
}

// pageLike: a path whose last segment has no dot, which is the only kind
// routeOwns lets a page claim
func pageLike(cleaned string) bool {
	return !strings.Contains(path.Base(cleaned), ".")
}

// alwaysSlash: whether the site spells its pages with a slash - the build's
// word read at boot, or for a front that read none, the table's
func (f *front) alwaysSlash(t *routeTable) bool {
	if f.site.known {
		return f.site.rules.trailingSlash
	}
	return t != nil && t.trailingSlash
}

// themePath is where a theme switcher without javascript posts its choice
// (theme.ts), answered by the render service ahead of every page. A host
// redirect or a slash would send the post somewhere it is not answered, or
// to another origin, so it is spelled as written and never moved
const themePath = "/_theme"

// loadedTable is the route table if it has been read, without asking for
// it: before the app's middleware, a request that may be refused, an /api
// call or a file must not cost the render service a read it had no use for
func (f *front) loadedTable() *routeTable {
	if f.policies == nil {
		return nil
	}
	return f.policies.current.Load()
}

// hostTable is the hosts the front answers: the build's, read at boot, and
// for a front that read no site file, the table's once it is loaded
func (f *front) hostRules() *hostTable {
	if f.site.known {
		return f.site.rules.hosts
	}
	if t := f.loadedTable(); t != nil {
		return t.hosts
	}
	return nil
}

// slashedPage: under trailingSlash "always", whether the path is a page's,
// and so spelled with a slash. A file of public/ under a catch-all is the
// file's, as routeOwns decides
func (f *front) slashedPage(t *routeTable, cleaned string) bool {
	if cleaned == "/" || cleaned == themePath || !pageLike(cleaned) {
		return false
	}
	i, ok := t.matchDecoded(cleaned)
	if !ok {
		return false
	}
	return t.routes[i].rest == 0 || f.assets == nil || !f.assets.has(cleaned)
}

// pageSpelling is the spelling the front answers a path under, and whether
// the request goes on without its trailing slash: the app's middleware, the
// cache and the render service see one spelling of a page, /about, whichever
// one the site writes. Which one that is the route table says, so a path
// that differs from borgo's own spelling by its trailing slash alone has the
// table read first when nothing has read it yet - a 308 is remembered by the
// browser, and one answered against what the table says would loop with the
// next. Without a table to read, the answer is borgo's own spelling, but
// temporary: the table may say "always" once it is read, and a browser that
// kept a permanent redirect the other way would loop. The status is that of
// the redirect, 308 or 307, when there is one to answer.
func (f *front) pageSpelling(r *http.Request, cleaned string) (string, bool, int) {
	escaped := r.URL.EscapedPath()
	canonical := canonicalPath(escaped)
	// /_theme is never a page, whatever a catch-all says: no slash is asked
	// for, and one written is dropped on the way rather than answered
	if canonical == themePath {
		if escaped == canonical+"/" {
			return escaped, true, http.StatusPermanentRedirect
		}
		return canonical, false, http.StatusPermanentRedirect
	}
	t := f.loadedTable()
	unsure := false
	// a build that said "never", or said nothing, at boot: no table to wait for
	always := !f.site.known || f.site.rules.trailingSlash
	if t == nil && always && f.policies != nil && escaped == canonical+"/" && pageLike(cleaned) {
		t, _ = f.policies.routes()
		unsure = t == nil
	}
	if t != nil && f.alwaysSlash(t) && f.slashedPage(t, cleaned) {
		return canonical + "/", true, http.StatusPermanentRedirect
	}
	if unsure {
		return canonical, false, http.StatusTemporaryRedirect
	}
	return canonical, false, http.StatusPermanentRedirect
}

// slashLocation spells a redirect a loader or middleware.ts returned as the
// site spells its pages: under trailingSlash "always", a Location that is a
// path of this site naming a page gets its slash, so the browser is not sent
// on a second hop. Another origin, an absolute url and an address no page
// answers are left as they were written
func (f *front) slashLocation(h http.Header) {
	location := h.Get("Location")
	t := f.loadedTable()
	if location == "" || t == nil || !f.alwaysSlash(t) {
		return
	}
	if !strings.HasPrefix(location, "/") || strings.HasPrefix(location, "//") || strings.HasPrefix(location, "/\\") {
		return
	}
	head, tail := location, ""
	if cut := strings.IndexAny(location, "?#"); cut >= 0 {
		head, tail = location[:cut], location[cut:]
	}
	decoded, err := url.PathUnescape(head)
	if err != nil || strings.HasSuffix(head, "/") || !f.slashedPage(t, path.Clean(decoded)) {
		return
	}
	h.Set("Location", head+"/"+tail)
}

// withoutTrailingSlash sends the request on as /about for /about/
func withoutTrailingSlash(r *http.Request) {
	if len(r.URL.Path) > 1 {
		r.URL.Path = strings.TrimSuffix(r.URL.Path, "/")
	}
	if len(r.URL.RawPath) > 1 {
		r.URL.RawPath = strings.TrimSuffix(r.URL.RawPath, "/")
	}
}

// serveHost answers a request for a host hosts names, and reports whether it
// did: the line's origin, then the path as the site spells it and the query.
// Asked of the table as it is loaded: the front asks before the app's
// middleware with whatever has been read, and again for a page once its
// request has read the table. The monitors and the names the two processes
// use are never asked about
func (f *front) serveHost(w http.ResponseWriter, r *http.Request, cleaned string) bool {
	hosts := f.hostRules()
	if hosts == nil || cleaned == themePath {
		return false
	}
	rule, ok := hosts.lookup(r.Host)
	if !ok {
		return false
	}
	spelled := r.URL.EscapedPath()
	// OPTIONS * names no path to put after the origin
	if !strings.HasPrefix(spelled, "/") {
		return false
	}
	if !inProcess(cleaned) {
		spelled, _, _ = f.pageSpelling(r, cleaned)
	}
	location := rule.to + escapeLocation(spelled)
	if r.URL.RawQuery != "" {
		location += "?" + escapeLocation(r.URL.RawQuery)
	}
	if l := labelOf(r); l != nil {
		l.redirect = rule.to
		l.kind = kindRedirect
	}
	w.Header().Set("Location", location)
	w.WriteHeader(rule.status)
	return true
}
