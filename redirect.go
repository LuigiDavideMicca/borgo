package borgo

import (
	"encoding/json"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
)

// The redirect table: redirects.ts, checked by the build against the pages
// and the files of public/, and handed over with the route table. The front
// answers it behind the app's middleware and ahead of the page cache and the
// render service, so a moved address costs no render.

type redirectRule struct {
	// a route pattern, as pages are matched: /blog/:slug, /docs/:path+
	from string
	// the address as redirects.ts wrote it, [name] standing for a param
	to     string
	status int
	// redirects.ts's keepQuery: false - the request's query is not carried
	// to the target, which names its own or none
	dropQuery bool
}

type redirectTable struct {
	routes *routeTable
	rules  []redirectRule
}

var redirectParamRe = regexp.MustCompile(`\[\[\.\.\.(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\]`)

// parseRedirects keeps what the build would have accepted: the render service
// is trusted, but an entry this side could turn into another host is dropped
// rather than believed.
func parseRedirects(raw []json.RawMessage) []redirectRule {
	var rules []redirectRule
	for _, item := range raw {
		var e struct {
			From      string `json:"from"`
			To        string `json:"to"`
			Status    int    `json:"status"`
			KeepQuery *bool  `json:"keepQuery"`
		}
		if json.Unmarshal(item, &e) != nil {
			continue
		}
		switch e.Status {
		case http.StatusMovedPermanently, http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		default:
			continue
		}
		if !strings.HasPrefix(e.From, "/") || redirectHost(e.To) == "" && !strings.HasPrefix(e.To, "/") {
			continue
		}
		if strings.HasPrefix(e.To, "//") || strings.ContainsAny(e.To, "\\ \t\r\n") {
			continue
		}
		if toHasDotSegment(e.To) {
			continue
		}
		rules = append(rules, redirectRule{from: e.From, to: e.To, status: e.Status, dropQuery: e.KeepQuery != nil && !*e.KeepQuery})
	}
	return rules
}

// parseRedirectTable reads the redirects of what ROUTES_PATH answers
func parseRedirectTable(raw []byte) ([]redirectRule, error) {
	var parsed struct {
		Redirects []json.RawMessage `json:"redirects"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	return parseRedirects(parsed.Redirects), nil
}

// toHasDotSegment: a browser resolves /a/../b to /b, so such a to can send an
// address back to itself
func toHasDotSegment(to string) bool {
	rest := to[len(redirectHost(to)):]
	if cut := strings.IndexAny(rest, "?#"); cut >= 0 {
		rest = rest[:cut]
	}
	for _, segment := range strings.Split(rest, "/") {
		switch strings.ToLower(segment) {
		case ".", "..", "%2e", "%2e%2e", ".%2e", "%2e.":
			return true
		}
	}
	return false
}

func compileRedirectTable(rules []redirectRule) *redirectTable {
	if len(rules) == 0 {
		return nil
	}
	entries := make([]policyEntry, len(rules))
	for i, r := range rules {
		entries[i] = policyEntry{pattern: r.from}
	}
	return &redirectTable{routes: compileRoutes("", entries), rules: rules}
}

// redirectHost is the scheme and host of an absolute to, "" for a path
func redirectHost(to string) string {
	lower := strings.ToLower(to)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return ""
	}
	at := strings.Index(to, "://") + 3
	end := strings.IndexAny(to[at:], "/?#")
	if end < 0 {
		end = len(to) - at
	}
	if end == 0 || strings.ContainsAny(to[at:at+end], "[]@") {
		return ""
	}
	return to[:at+end]
}

// lookup is the rule a path falls under and where it sends it. escaped is the
// cleaned path as the client wrote it; query is appended to the target's own.
// False also for a target that would leave the host the table names: a param
// is escaped as one segment, so that is a defect, and answering nothing is
// the side to fail on.
func (t *redirectTable) lookup(escaped, query string) (redirectRule, string, bool) {
	i, ok := t.routes.match(escaped)
	if !ok {
		return redirectRule{}, "", false
	}
	rule := t.rules[i]
	location, ok := fillRedirect(rule, escaped)
	if !ok {
		return redirectRule{}, "", false
	}
	if query != "" && !rule.dropQuery {
		head, fragment, hasFragment := strings.Cut(location, "#")
		if strings.Contains(head, "?") {
			head += "&" + query
		} else {
			head += "?" + query
		}
		location = head
		if hasFragment {
			location += "#" + fragment
		}
	}
	return rule, location, true
}

func fillRedirect(rule redirectRule, escaped string) (string, bool) {
	params := redirectParams(rule.from, escaped)
	host := redirectHost(rule.to)
	rest := rule.to[len(host):]
	cut := strings.IndexAny(rest, "?#")
	if cut < 0 {
		cut = len(rest)
	}
	filled := redirectParamRe.ReplaceAllStringFunc(rest[:cut], func(m string) string {
		name := redirectParamRe.FindStringSubmatch(m)
		values := params[name[1]+name[2]+name[3]]
		out := make([]string, len(values))
		for k, v := range values {
			if d, err := url.PathUnescape(v); err == nil {
				v = d
			}
			out[k] = url.PathEscape(v)
		}
		return strings.Join(out, "/")
	})
	for strings.Contains(filled, "//") {
		filled = strings.ReplaceAll(filled, "//", "/")
	}
	if len(filled) > 1 {
		filled = strings.TrimRight(filled, "/")
	}
	location := escapeLocation(host + filled + rest[cut:])
	if host == "" {
		// a path: never one a browser reads as another host
		if !strings.HasPrefix(location, "/") || strings.HasPrefix(location, "//") || strings.HasPrefix(location, "/\\") {
			return "", false
		}
		return location, true
	}
	want, err := url.Parse(host)
	if err != nil {
		return "", false
	}
	u, err := url.Parse(location)
	if err != nil || !strings.EqualFold(u.Scheme, want.Scheme) || u.Host != want.Host || u.User != nil {
		return "", false
	}
	return location, true
}

// redirectParams reads the params of from out of the path, each as written
func redirectParams(pattern, escaped string) map[string][]string {
	segments := strings.Split(strings.Trim(pattern, "/"), "/")
	parts := strings.Split(strings.Trim(escaped, "/"), "/")
	if escaped == "/" || escaped == "" {
		parts = nil
	}
	params := map[string][]string{}
	for i, s := range segments {
		if !strings.HasPrefix(s, ":") {
			continue
		}
		name := s[1:]
		if last := name[len(name)-1]; i == len(segments)-1 && (last == '+' || last == '*') {
			if i < len(parts) {
				params[name[:len(name)-1]] = parts[i:]
			} else {
				params[name[:len(name)-1]] = nil
			}
			break
		}
		if i < len(parts) {
			params[name] = []string{parts[i]}
		}
	}
	return params
}

// escapeLocation writes a byte a header should not carry raw as %XX: the
// table may hold /café, and a Location is ascii
func escapeLocation(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= ' ' || c >= 0x7f {
			b.WriteString("%" + strings.ToUpper(hexByte(c)))
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}

func hexByte(c byte) string {
	const digits = "0123456789abcdef"
	return string([]byte{digits[c>>4], digits[c&15]})
}

// withoutBorgoQuery drops the names a client navigation adds to an address:
// the browser is sent to the page, not to its props
func withoutBorgoQuery(query string) string {
	if query == "" {
		return ""
	}
	kept := make([]string, 0, 4)
	for _, pair := range strings.Split(query, "&") {
		name, _, _ := strings.Cut(pair, "=")
		// decoded, as the props check and the render service read it: %5F_borgo is __borgo
		if decoded, err := url.QueryUnescape(name); err == nil {
			name = decoded
		}
		if name == "__borgo" || name == "__borgo_i18n" {
			continue
		}
		kept = append(kept, pair)
	}
	return strings.Join(kept, "&")
}

// serveRedirect answers a path the table names. A client navigation and an
// enhanced form post are told where to go as data, the way a loader's
// redirect() reaches them; everything else gets the status and Location.
// The table as loaded: the page lookup before it loaded it, if the render
// service answers.
func (f *front) serveRedirect(w http.ResponseWriter, r *http.Request) bool {
	loaded := f.policies.current.Load()
	if loaded == nil || loaded.redirects == nil {
		return false
	}
	t := loaded.redirects
	props := r.URL.Query().Get("__borgo") == "props"
	navigation := asksNavigation(r)
	query := r.URL.RawQuery
	if navigation {
		query = withoutNavigation(query)
	} else if props {
		query = withoutBorgoQuery(query)
	}
	rule, location, ok := t.lookup(path.Clean(r.URL.EscapedPath()), query)
	if !ok {
		return false
	}
	// trailingSlash = "always": a page of the site is sent to with its slash,
	// not to the spelling the front would redirect once more
	if f.alwaysSlash(loaded) && strings.HasPrefix(location, "/") {
		head, tail := location, ""
		if cut := strings.IndexAny(location, "?#"); cut >= 0 {
			head, tail = location[:cut], location[cut:]
		}
		if decoded, err := url.PathUnescape(head); err == nil && !strings.HasSuffix(head, "/") && f.slashedPage(loaded, path.Clean(decoded)) {
			location = head + "/" + tail
		}
	}
	setRouteLabel(r, rule.from)
	if l := labelOf(r); l != nil {
		l.redirect = rule.to
		l.kind = kindRedirect
	}
	if navigation {
		goNavigation(w, r, location)
		return true
	}
	action := r.Method == http.MethodPost && r.Header.Get("X-Borgo-Action") == "1"
	if props || action {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "private, no-store")
		if action {
			w.Header().Set("X-Borgo", "action")
		}
		body, _ := json.Marshal(map[string]string{"redirect": location})
		w.WriteHeader(http.StatusOK)
		w.Write(body)
		return true
	}
	w.Header().Set("Location", location)
	w.WriteHeader(rule.status)
	return true
}
