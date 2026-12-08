package borgo

import (
	"encoding/json"
	"net"
	"net/http"
	"net/url"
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
		if to, host, ok := hostOrigin(c.To); ok && !sends(host) {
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

// loopbackHost: what a health check, a local run and a test speak. Never
// sent to the canonical name, which would put a local run on the live site
func loopbackHost(host string) bool {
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
	if t.canonical != nil && host != t.canonicalHost && !loopbackHost(host) {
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

// siteTable is the table as read so far: what is loaded, and for a path a
// page could be, loaded now - the page request is about to read it anyway.
// nil while the render service is not answering.
func (f *front) siteTable(cleaned string) *routeTable {
	if f.policies == nil {
		return nil
	}
	if t := f.policies.current.Load(); t != nil {
		return t
	}
	// an /api call or a file asks the render service nothing, as before: it
	// is answered by the table once the first page request has read it
	if inProcess(cleaned) || !pageLike(cleaned) {
		return nil
	}
	t, _ := f.policies.routes()
	return t
}

// slashedPage: under trailingSlash "always", whether the path is a page's,
// and so spelled with a slash. A file of public/ under a catch-all is the
// file's, as routeOwns decides
func (f *front) slashedPage(t *routeTable, cleaned string) bool {
	if cleaned == "/" || !pageLike(cleaned) {
		return false
	}
	i, ok := t.match(cleaned)
	if !ok {
		return false
	}
	return t.routes[i].rest == 0 || f.assets == nil || !f.assets.has(cleaned)
}

// pageSpelling is the spelling the front answers a path under, and whether
// the request goes on without its trailing slash: the app's middleware, the
// cache and the render service see one spelling of a page, /about, whichever
// one the site writes. Before the table is read, a trailing slash is neither
// asked for nor refused - the table says which it is, and a permanent
// redirect the browser remembers must never be answered both ways.
func (f *front) pageSpelling(r *http.Request, cleaned string) (string, bool) {
	escaped := r.URL.EscapedPath()
	canonical := canonicalPath(escaped)
	if f.policies == nil {
		return canonical, false
	}
	t := f.siteTable(cleaned)
	switch {
	case t == nil:
		if canonical != "/" && escaped == canonical+"/" && pageLike(cleaned) {
			return escaped, true
		}
		return canonical, false
	case t.trailingSlash && f.slashedPage(t, cleaned):
		return canonical + "/", true
	}
	return canonical, false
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
// Monitors and the names the two processes use are never asked about
func (f *front) serveHost(w http.ResponseWriter, r *http.Request, cleaned string) bool {
	t := f.siteTable(cleaned)
	if t == nil || t.hosts == nil {
		return false
	}
	rule, ok := t.hosts.lookup(r.Host)
	if !ok {
		return false
	}
	spelled := r.URL.EscapedPath()
	if !inProcess(cleaned) {
		spelled, _ = f.pageSpelling(r, cleaned)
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
