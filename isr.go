package borgo

import (
	"bytes"
	"cmp"
	"compress/gzip"
	"container/list"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// ISR on the go front: a shared html cache for pages that declare themselves
// shareable, ported from isr.ts with its doctrine intact. The property that
// must never fail is the guard, so it is built first and everything sits
// behind it: a page enters the cache only if it was rendered from an
// anonymised request, came back 200, set no cookie under any spelling, and
// its bytes carry no per-request residue. The one exception is the csp nonce:
// the stored copy keeps its render's nonce as the substitution key, and every
// replay swaps it for a fresh one in body and header alike. A page that fails
// the guard is served fresh every time and says so once; the failure
// direction is always "no caching", never "shared what was personal".
//
// What is different from the bun side is only who does what: the render
// service declares each page's policy once (ROUTES_PATH) and renders shared
// copies on request (SHARED_RENDER_HEADER); this side keys, stores, replays,
// invalidates and persists. borgo.Revalidate and RevalidateTag become local
// calls.

const (
	cacheStateHeader    = "X-Borgo-Cache"
	renderErroredHeader = "X-Borgo-Render-Errored"
	// what the front writes on a shared render it read only the head of
	sharedTooLargeHeader = "X-Borgo-Shared-Too-Large"
	sharedRenderHeader   = "X-Borgo-Shared"
	// what borgo export asks its own render service with (2.0): a document
	// drained, and marked when a slot of it failed to load. Never a client's
	strictRenderHeader = "X-Borgo-Strict"
	bootHeader         = "X-Borgo-Boot"
	unmeasuredHeader   = "X-Borgo-Unmeasured"
	routesPath         = "/__borgo/routes"
	// bounded: the key includes the query string, and an attacker who can
	// vary a query must not grow the cache without limit. lru, because
	// refusing new entries would let the same attacker pin the cache full
	maxCachedPages  = 512
	defaultCacheDir = ".borgo/cache/html"
	csrfFieldName   = "__borgo_csrf"
	cacheDirEnv     = "BORGO_CACHE_DIR"
)

// --- policies ---------------------------------------------------------------

type isrPolicy struct {
	manual  bool
	seconds float64
	tags    []string
	// the languages the page is written in, when it declares them: one
	// shared copy is kept for each, and a visitor is served the one their
	// browser asks for. Empty: one copy for everybody
	languages []string
	// the answer does not depend on the Host asked (a social card, drawn at
	// its page's origin): one copy for every host
	anyHost bool
	// in an app with theme.ts, the theme a visitor who chose none is painted
	// in: one copy is kept for each theme visitors chose, the default's under
	// the plain key. Empty: the page does not depend on the theme
	theme string
	// the themes and the axes theme.ts has; nil for the three words alone
	themes *themeRules
	// the route the policy is of, as the table names it: what a note of the
	// cache is said once per, and names
	pattern string
	// the names of the query the page reads, when it says (cacheQuery): the
	// copy is keyed on those and rendered with those, and every other
	// parameter a client appends is neither. Undeclared, the query as sent
	// is the key, as it always was
	queryDeclared bool
	query         []string
	// the policy of the app's 404 page, which opted in (_404.tsx exports
	// revalidate): one copy per site, language and theme, kept under the one
	// name the two processes use for it and given to every address no route
	// answers. Its status is 404, the only one a copy may have beside 200
	notFound bool
	// a guard of the page, or middleware.ts, is asked for each visitor, before
	// a byte of the copy: only a page with a live part is kept so (isr_live.go)
	guarded bool
}

// notFoundSharedPath is the name the shared copy of the 404 page is asked
// for and kept under: one of the two processes' own, which no visitor can ask
const notFoundSharedPath = "/__borgo/not-found"

type policyEntry struct {
	pattern string
	// what the page says it reads, kept or not: InvalidateTags compares them
	// with what a mutation dropped, for the browser that shows the page
	tags   []string
	policy *isrPolicy // nil: not cacheable
}

// normalizeTag is the one spelling of a tag on both sides of the bridge:
// what the page declares and what Go sends must meet on equal bytes. The
// render service sends tags already NFC-normalised and trimmed; this side
// trims, and does not carry a unicode table for the rest.
func normalizeTag(tag string) string { return strings.TrimSpace(tag) }

// parsePolicyTable reads what ROUTES_PATH answers.
func parsePolicyTable(raw []byte) (boot string, entries []policyEntry, err error) {
	var parsed struct {
		Boot   json.RawMessage `json:"boot"`
		Routes []struct {
			Pattern   string          `json:"pattern"`
			Seconds   json.RawMessage `json:"seconds"`
			Tags      []string        `json:"tags"`
			Languages []string        `json:"languages"`
			AnyHost   bool            `json:"anyHost"`
			Theme     string          `json:"theme"`
			Query     *[]string       `json:"query"`
			NotFound  bool            `json:"notFound"`
			Guarded   bool            `json:"guarded"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", nil, err
	}
	themes := parseThemeRules(raw)
	for _, r := range parsed.Routes {
		if r.Pattern == "" {
			continue
		}
		e := policyEntry{pattern: r.Pattern}
		for _, t := range r.Tags {
			if t = normalizeTag(t); t != "" {
				e.tags = append(e.tags, t)
			}
		}
		switch s := strings.TrimSpace(string(r.Seconds)); {
		case s == `"manual"`:
			e.policy = &isrPolicy{manual: true}
		case s == "" || s == "null":
		default:
			var seconds float64
			if json.Unmarshal(r.Seconds, &seconds) == nil && seconds > 0 {
				e.policy = &isrPolicy{seconds: seconds}
			}
		}
		if e.policy != nil {
			e.policy.pattern = r.Pattern
			e.policy.tags = e.tags
			e.policy.languages = policyLanguages(r.Languages)
			e.policy.anyHost = r.AnyHost
			if r.Query != nil {
				e.policy.queryDeclared = true
				e.policy.query = append([]string(nil), (*r.Query)...)
			}
			if rules := cmp.Or(themes, builtinThemes); slices.Contains(rules.themes, r.Theme) {
				e.policy.theme, e.policy.themes = r.Theme, rules
			}
			// said of the one name it is kept under, and of no page's
			e.policy.notFound = r.NotFound && r.Pattern == notFoundSharedPath
			e.policy.guarded = r.Guarded
		}
		entries = append(entries, e)
	}
	return strings.Trim(string(parsed.Boot), `"`), entries, nil
}

// maxPolicyLanguages bounds how many copies one address can hold: the list
// is the page's own, but a cache that keeps a copy per entry should not be
// handed a thousand by a typo in a loop.
const maxPolicyLanguages = 64

// policyLanguages is the list a page declared, as the front will use it:
// language tags only, lower case, each once. Anything else is dropped here -
// what is kept becomes part of a cache key and of a header.
func policyLanguages(declared []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, tag := range declared {
		tag = strings.ToLower(strings.TrimSpace(tag))
		if !languageTag(tag) || seen[tag] || len(out) == maxPolicyLanguages {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	return out
}

// languageTag is safeLang's grammar in router.ts: letters, then groups of
// letters and digits after hyphens, nothing longer than a tag is.
func languageTag(tag string) bool {
	if tag == "" || len(tag) > 35 {
		return false
	}
	for n, part := range strings.Split(tag, "-") {
		if part == "" || len(part) > 8 {
			return false
		}
		for _, c := range part {
			letter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
			if !letter && (n == 0 || c < '0' || c > '9') {
				return false
			}
		}
	}
	return true
}

// acceptLanguageLimit is how much of an Accept-Language header is read: a
// browser's is a few dozen bytes, and what is past this is not negotiated on.
const acceptLanguageLimit = 512

// negotiateLanguage picks, among the languages a page declared, the one a
// browser asks for: by the order of its preferences, an exact tag before
// the same language of another region, and the page's first language when
// nothing it asks for is there. The answer is always one of the page's own
// strings - a visitor's header chooses among them and is never stored.
func negotiateLanguage(accept string, languages []string) string {
	if len(languages) == 0 {
		return ""
	}
	if len(accept) > acceptLanguageLimit {
		accept = accept[:acceptLanguageLimit]
	}
	best, bestQ := "", -1.0
	for _, part := range strings.Split(accept, ",") {
		fields := strings.Split(part, ";")
		tag := strings.ToLower(strings.TrimSpace(fields[0]))
		if tag == "" || tag == "*" {
			continue
		}
		q, readable := 1.0, true
		for _, param := range fields[1:] {
			name, value, ok := strings.Cut(param, "=")
			if !ok || strings.TrimSpace(name) != "q" {
				continue
			}
			parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			// not (0 <= parsed <= 1) rather than its two halves: NaN is
			// neither below 0 nor above 1
			if err != nil || !(parsed >= 0 && parsed <= 1) {
				readable = false
				break
			}
			q = parsed
		}
		if !readable || q == 0 || q <= bestQ {
			continue
		}
		if match := matchLanguage(tag, languages); match != "" {
			best, bestQ = match, q
		}
	}
	if best == "" {
		return languages[0]
	}
	return best
}

// inPageLanguage is the request as a page with languages is to see it:
// Accept-Language is the one tag negotiated for this visitor, and the answer
// says which. A page without languages gets the request as it came.
//
// Since 1.4, in an app whose i18n.ts chooses the language per request, the
// copy is the language decided for the visitor when the page has it - the
// app's word or the cookie before the browser's - and the request is told
// that language, so the render of a visitor's own answers in it too.
func inPageLanguage(w http.ResponseWriter, r *http.Request, policy *isrPolicy) *http.Request {
	language := copyLanguage(r, policy.languages)
	if language == "" {
		return r
	}
	sayLanguage(w.Header(), language, languageVariesOnCookie(r))
	told := r.Clone(r.Context())
	told.Header.Set("Accept-Language", language)
	if Language(r) != "" {
		told = withChosenLanguage(told, language)
	}
	return told
}

// sayLanguage marks an answer as one of several: for a cache further out,
// this address has more than one. Said once however many hands it passes.
// cookie: the language may be the cookie's i18n.ts names, which a cache
// further out keys on only when told to
func sayLanguage(h http.Header, language string, cookie bool) {
	if language == "" {
		return
	}
	h.Set("Content-Language", language)
	addVary(h, "Accept-Language")
	if cookie {
		addVary(h, "Cookie")
	}
}

// addVary names a request header the answer depends on, once.
func addVary(h http.Header, name string) {
	for _, line := range h.Values("Vary") {
		for _, field := range strings.Split(line, ",") {
			if field = strings.TrimSpace(field); field == "*" || strings.EqualFold(field, name) {
				return
			}
		}
	}
	h.Add("Vary", name)
}

// themeCookie is theme.ts's cookie, THEME_COOKIE in theme.ts: the theme the
// visitor chose. Which words it may hold, and the axes beside it: theme.go
const themeCookie = "borgo_theme"

// matchLanguage: the tag itself, or else the page's first tag of the same
// language - "pt-br" is served "pt", and "pt" is served "pt-br" when that
// is the Portuguese the page has.
func matchLanguage(tag string, languages []string) string {
	for _, have := range languages {
		if have == tag {
			return have
		}
	}
	primary, _, _ := strings.Cut(tag, "-")
	for _, have := range languages {
		if p, _, _ := strings.Cut(have, "-"); p == primary {
			return have
		}
	}
	return ""
}

// routeTable is the policy table as the render service declared it, with
// every pattern split into its segments once, when the table is read. A page
// request used to walk the table three times - does a route own the path,
// which pattern labels it, which policy caches it - and each walk split
// every pattern again, and the path again for every pattern: 180 allocations
// a request at 30 routes.
//
// The rule is router.ts's, so the front and the render service agree on
// which page a path is: same number of segments, ":param" takes a non-empty
// segment, a static segment matches its plain or percent-encoded spelling,
// a last ":name+" takes one or more segments and ":name*" zero or more, and
// the first pattern in the table's order that matches is the page.
type routeTable struct {
	// the policy of the app's 404 page, when it asked to be kept; nil otherwise
	notFound *isrPolicy
	// the boot stamp the table was read under
	boot    string
	entries []policyEntry
	routes  []routePattern
	// the patterns of each length, in the table's order: a pattern matches
	// only a path of as many segments, so the others are never looked at
	bySegments map[int][]int
	// the patterns ending in a catch-all, in the table's order: they match
	// paths of any length from their prefix on
	rests []int
	// redirects.ts, matched by the same rule; nil when there is none
	redirects *redirectTable
	// and its hosts, nil for none, and trailingSlash = "always"
	hosts         *hostTable
	trailingSlash bool
	// its pages answer navigations by data (navigation.go)
	navigation bool
	// sites.ts, as the render service declares it: what borgo dev decides by
	sites *siteTable
}

type routePattern struct {
	segments []string
	// segments[i] is a ":param"
	param []bool
	// the last segment is a catch-all, left out of segments: '+' takes one
	// segment or more, '*' any number
	rest byte
}

func compileRoutes(boot string, entries []policyEntry) *routeTable {
	t := &routeTable{boot: boot, entries: entries, routes: make([]routePattern, len(entries)), bySegments: map[int][]int{}}
	for i, e := range entries {
		// the 404 page's policy is no route: it matches no address, and is
		// what an address no route matches is answered under
		if e.policy != nil && e.policy.notFound {
			t.notFound = e.policy
			continue
		}
		if e.pattern == notFoundSharedPath {
			continue
		}
		segments := strings.Split(e.pattern, "/")
		var rest byte
		if last := segments[len(segments)-1]; len(last) > 2 && last[0] == ':' && (last[len(last)-1] == '+' || last[len(last)-1] == '*') {
			rest, segments = last[len(last)-1], segments[:len(segments)-1]
		}
		param := make([]bool, len(segments))
		for k, segment := range segments {
			param[k] = strings.HasPrefix(segment, ":")
		}
		t.routes[i] = routePattern{segments: segments, param: param, rest: rest}
		if rest != 0 {
			t.rests = append(t.rests, i)
		} else {
			t.bySegments[len(segments)] = append(t.bySegments[len(segments)], i)
		}
	}
	return t
}

// what a path's segments are held in while it is matched, on the stack: a
// deeper path than this is matched all the same, from the heap
const routeDepth = 16

// match is the first entry whose pattern the path matches, as an index into
// entries. Trailing slashes are not part of a page's name. The path is one
// as it was written - r.URL.EscapedPath(), an address out of a file: a
// segment is held against a page's name as it is, then decoded, once.
func (t *routeTable) match(pathname string) (int, bool) {
	return t.matchPath(pathname, false)
}

// matchDecoded is match for a path that has been decoded already, which
// r.URL.Path is. Decoding it again read /%256Eews - the address "/%6Eews" -
// as /news, which the render service, decoding once, does not.
func (t *routeTable) matchDecoded(pathname string) (int, bool) {
	return t.matchPath(pathname, true)
}

func (t *routeTable) matchPath(pathname string, plain bool) (int, bool) {
	p := strings.TrimRight(pathname, "/")
	if p == "" {
		p = "/"
	}
	root := p == "/"
	var held [routeDepth]string
	path := held[:0]
	for {
		at := strings.IndexByte(p, '/')
		if at < 0 {
			path = append(path, p)
			break
		}
		path = append(path, p[:at])
		p = p[at+1:]
	}
	candidates := t.bySegments[len(path)]
	if len(candidates) == 0 && len(t.rests) == 0 {
		return 0, false
	}
	// a segment is decoded at most once, however many patterns it is held
	// against: 0 not tried, 1 decoded, 2 not percent-encoding
	var decoded [routeDepth]string
	var tried [routeDepth]uint8
	found, best := false, 0
	for _, index := range candidates {
		if prefixMatches(&t.routes[index], path, &decoded, &tried, plain) {
			found, best = true, index
			break
		}
	}
	for _, index := range t.rests {
		if found && index > best {
			break
		}
		route := &t.routes[index]
		if len(path) < len(route.segments) {
			continue
		}
		tail := path[len(route.segments):]
		if root {
			tail = nil
		}
		if len(tail) == 0 && route.rest == '+' {
			continue
		}
		if prefixMatches(route, path, &decoded, &tried, plain) && !restSegmentRefused(tail, plain) {
			return index, true
		}
	}
	return best, found
}

// restSegmentRefused is router.ts's unsafeRestSegment over a catch-all's
// segments: an empty one, a dot segment, or one whose decoding holds a
// slash, a backslash or a NUL makes the address no page's
func restSegmentRefused(tail []string, plain bool) bool {
	for _, s := range tail {
		if !plain {
			if d, err := url.PathUnescape(s); err == nil {
				s = d
			}
		}
		if s == "" || s == "." || s == ".." || strings.IndexFunc(s, func(r rune) bool { return r == '/' || r == 0 || r == 92 }) >= 0 {
			return true
		}
	}
	return false
}

// prefixMatches holds a pattern's segments against the first segments of
// the path; the caller has seen that the path has as many
func prefixMatches(route *routePattern, path []string, decoded *[routeDepth]string, tried *[routeDepth]uint8, plain bool) bool {
	for i, segment := range route.segments {
		if route.param[i] {
			if path[i] == "" {
				return false
			}
			continue
		}
		if segment == path[i] {
			continue
		}
		// without a percent sign the decoded spelling is the plain one,
		// which has just been compared - as it has in a path decoded already
		if plain || strings.IndexByte(path[i], '%') < 0 {
			return false
		}
		var plain string
		var ok bool
		if i < routeDepth {
			if tried[i] == 0 {
				tried[i] = 2
				if d, err := url.PathUnescape(path[i]); err == nil {
					decoded[i], tried[i] = d, 1
				}
			}
			plain, ok = decoded[i], tried[i] == 1
		} else if d, err := url.PathUnescape(path[i]); err == nil {
			plain, ok = d, true
		}
		if !ok || segment != plain {
			return false
		}
	}
	return true
}
func matchPolicy(entries []policyEntry, pathname string) (*isrPolicy, bool) {
	if i, ok := compileRoutes("", entries).match(pathname); ok {
		return entries[i].policy, true
	}
	return nil, false
}

// --- the guard --------------------------------------------------------------

var (
	csrfFieldRe   = regexp.MustCompile(`<input\b[^>]*\bname="` + csrfFieldName + `"`)
	cspNonceRe    = regexp.MustCompile(`'nonce-([^']+)'`)
	errUnstorable = errors.New("unstorable")
)

// remintableNonce: the render's own nonce, from the csp header, only if every
// nonce attribute in the body equals it - a page nonced by anything other
// than this render is not ours to re-mint. Safe because the key was minted
// during the render itself: content that wants to smuggle a nonce past the
// swap would have to contain a value that did not exist when it was written.
//
// Every nonce attribute counts, read as the browser reads it - any case,
// either quote or none, repeated on one tag: a pattern that knew only
// nonce="..." let a NONCE='other' through, and the page was stored.
func remintableNonce(h http.Header, html string) string {
	m := cspNonceRe.FindStringSubmatch(h.Get("Content-Security-Policy"))
	if m == nil {
		return ""
	}
	values, _ := nonceValues(html)
	for _, v := range values {
		if v != m[1] {
			return ""
		}
	}
	return m[1]
}

// unstorable is the storability question, asked of the finished response:
// the reason, or "" when the copy may be shared.
func unstorable(status int, h http.Header, html string) string {
	if status != 200 {
		return "status " + http.StatusText(status)
	}
	// react completes a render whose suspense boundary threw as a 200: the
	// fallback plus its retry script. the render service marks it, because
	// a degraded document one hiccup produced must not become everyone's
	if errored := h.Get(renderErroredHeader); errored != "" {
		return "the render errored (" + errored + ") and completed as its fallback"
	}
	if why := h.Get(unkeptHeader); why != "" {
		return "a component in it was not kept (" + logText(why, 300) + ")"
	}
	if h.Get(privateRenderHeader) != "" {
		return "the page asked for a permission, and the answer is its visitor's alone"
	}
	// said by this side, of a document it stopped reading: the visitor's own
	// render streams it through, the cache does not hold it
	if limit := h.Get(sharedTooLargeHeader); limit != "" {
		return "the page is over the " + limit + " bytes a shared copy may be"
	}
	if enc := h.Get("Content-Encoding"); enc != "" {
		return "the body is " + enc + "-coded and cannot be inspected"
	}
	if len(h.Values("Set-Cookie")) > 0 {
		return "the response sets a cookie, and a shared copy would hand it to everyone"
	}
	// the render telling us the copy is not universal. Accept-Encoding is the
	// one axis this cache negotiates itself, per replay, so it is not a
	// refusal; anything else - a language, a client hint, an api version -
	// names a header this copy depended on and the next visitor may not send
	if vary := varyBeyondEncoding(h); vary != "" {
		return "the response varies on " + vary + ", which a shared copy cannot honour"
	}
	var residue []string
	if csrfFieldRe.MatchString(html) {
		residue = append(residue, "a <CsrfField /> token")
	}
	if values, _ := nonceValues(html); len(values) > 0 && remintableNonce(h, html) == "" {
		residue = append(residue, "a csp nonce")
	}
	if len(residue) > 0 {
		return "the page carries " + strings.Join(residue, " and ") + " - per-request, like the exporter refuses"
	}
	return ""
}

// varyBeyondEncoding names the first axis a response declares that this
// cache cannot negotiate itself, or "" when it declares none. Read as one
// folded list across repeated field lines, case-insensitively, like every
// other header grammar here: a cache is allowed to be pedantic and a
// framework has to be. "*" means "never shared" and is named as itself.
func varyBeyondEncoding(h http.Header) string {
	for _, line := range h.Values("Vary") {
		for _, field := range strings.Split(line, ",") {
			field = strings.TrimSpace(field)
			if field == "" || strings.EqualFold(field, "Accept-Encoding") {
				continue
			}
			return field
		}
	}
	return ""
}

// transientHeader names what a stored copy must not carry into a replay
var transientHeader = map[string]bool{
	bootHeader: true, keptHeader: true, liveHeader: true, "Date": true, "Content-Length": true, "Content-Encoding": true,
	"Transfer-Encoding": true, "Connection": true, "Keep-Alive": true,
}

// --- the cache --------------------------------------------------------------

type cachedPage struct {
	body  []byte
	gz    []byte // absent for a picture, which is compressed already
	nonce string
	// where the nonce is, in body and in gz: a replay writes its own there.
	// A nonced page without them is compressed again for each replay
	bodyAt, gzAt []int
	status       int
	headers      [][2]string
	storedAt     time.Time
	tags         []string
	// when the first of the components kept in it is old (purgelog.go); zero
	// for none
	until time.Time
	// its live parts, and the page in pieces around them (isr_live.go)
	live *livePage
	// the copy's query is one its page declared (cacheQuery): not one of the
	// few copies a page keeps of queries it never named
	declaredQuery bool
	// the hashes of its inline scripts, for a replay a cdn may keep: cdn.go
	edgeOnce   sync.Once
	edgeHashes string
	edgeOK     bool
}

type pageCache struct {
	order  *list.List // front = least recently used
	pages  map[string]*list.Element
	byTag  map[string]map[string]bool
	onDrop func(key string)
	// the bytes of every copy kept, and the most there may be; 0 for no limit
	bytes  int64
	budget int64
	// how many copies each page keeps of its queries, by the key without one
	queries map[string]int
	// what each tenant holds, by its id; nil in an app without tenants
	held map[string]heldPages
}

type heldPages struct {
	copies int
	bytes  int64
}

// maxQueryCopies is how many copies one page keeps of its queries, when it
// does not say which names it reads: enough for the pages of a list, and not
// a number a client can fill the cache with. The copy longest unread goes
// when a new one arrives; the page's own copy is not one of them.
const maxQueryCopies = 16

// defaultCacheBytes is BORGO_CACHE_BYTES's default: what the copies in
// memory may hold between them. The cache counted copies, 512 of them, and
// a copy may be 8 MiB.
const defaultCacheBytes = 64 << 20

// processCacheBytes is BORGO_CACHE_BYTES as Serve read it: 0 while unread,
// negative for no limit
var processCacheBytes atomic.Int64

// envCacheBytes reads BORGO_CACHE_BYTES: 0 is no limit
func envCacheBytes() (int64, error) {
	v := os.Getenv("BORGO_CACHE_BYTES")
	if v == "" {
		return defaultCacheBytes, nil
	}
	bad := fmt.Errorf(`borgo: BORGO_CACHE_BYTES: invalid value %q (want a whole number of bytes; 0 means no limit; unset uses %d)`, v, defaultCacheBytes)
	if strings.Trim(v, "0123456789") != "" {
		return 0, bad
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return 0, bad
	}
	return n, nil
}

func setCacheBytes(limit int64) {
	if limit == 0 {
		limit = -1
	}
	processCacheBytes.Store(limit)
}

func cacheBudget() int64 {
	switch n := processCacheBytes.Load(); {
	case n < 0:
		return 0
	case n == 0:
		return defaultCacheBytes
	default:
		return n
	}
}

// what a copy weighs in the budget
func (e *cachedPage) weight() int64 { return int64(len(e.body)+len(e.gz)) + e.live.weight() }

// the key of the page a copy is a query of, and whether it is one
func queryBase(key string) (string, bool) {
	host, p, ok := strings.Cut(key, keyHostSep)
	if !ok {
		return key, false
	}
	p, _, query := strings.Cut(p, "?")
	return host + keyHostSep + p, query
}

type cacheItem struct {
	key   string
	entry *cachedPage
}

func newPageCache(onDrop func(string)) *pageCache {
	return &pageCache{order: list.New(), pages: map[string]*list.Element{}, byTag: map[string]map[string]bool{}, onDrop: onDrop, budget: cacheBudget(), queries: map[string]int{}}
}

func (c *pageCache) get(key string) *cachedPage {
	el := c.pages[key]
	if el == nil {
		return nil
	}
	c.order.MoveToBack(el)
	return el.Value.(*cacheItem).entry
}

// holds says whether entry is the copy under key, without counting as a read
func (c *pageCache) holds(key string, entry *cachedPage) bool {
	el := c.pages[key]
	return el != nil && el.Value.(*cacheItem).entry == entry
}

func fresh(entry *cachedPage, policy *isrPolicy, now time.Time) bool {
	if !entry.until.IsZero() && !now.Before(entry.until) {
		return false
	}
	if policy.manual {
		return true
	}
	return now.Sub(entry.storedAt) < time.Duration(policy.seconds*float64(time.Second))
}

// oldestQuery is the copy of a query longest unread: of one page when base is
// given, of any otherwise. "" for none
func (c *pageCache) oldestQuery(base string) string {
	for el := c.order.Front(); el != nil; el = el.Next() {
		item := el.Value.(*cacheItem)
		if of, query := queryBase(item.key); query && !item.entry.declaredQuery && (base == "" || of == base) {
			return item.key
		}
	}
	return ""
}

// evictOne drops the copy that matters least: a query's before a page's,
// each by how long it went unread. The copy just stored is the last resort
//
// With tenants it is one of the tenant that holds the most: what one can
// fill, by asking for its own pages, takes no other's copy.
func (c *pageCache) evictOne() {
	if len(c.held) > 0 {
		c.remove(c.leastOf(c.fullest()), true)
		return
	}
	if len(c.queries) > 0 {
		if key := c.oldestQuery(""); key != "" {
			c.remove(key, true)
			return
		}
	}
	c.remove(c.order.Front().Value.(*cacheItem).key, true)
}

// count keeps what a tenant holds; a key of no tenant is of an app without
func (c *pageCache) count(key string, copies int, bytes int64) {
	id, _ := tenant.Split(key)
	if id == "" {
		return
	}
	if c.held == nil {
		c.held = map[string]heldPages{}
	}
	of := c.held[id]
	of.copies, of.bytes = of.copies+copies, of.bytes+bytes
	if of.copies <= 0 {
		delete(c.held, id)
		return
	}
	c.held[id] = of
}

// fullest is the tenant that holds the largest part of the cache, by number
// or by weight
func (c *pageCache) fullest() string {
	id, most := "", -1.0
	for of, held := range c.held {
		part := float64(held.copies) / maxCachedPages
		if c.budget > 0 {
			part = max(part, float64(held.bytes)/float64(c.budget))
		}
		if part > most || part == most && of < id {
			id, most = of, part
		}
	}
	return id
}

// leastOf is the copy of a tenant that matters least, in evictOne's order
func (c *pageCache) leastOf(id string) string {
	scope, oldest := tenant.ScopeOf(id), ""
	for el := c.order.Front(); el != nil; el = el.Next() {
		item := el.Value.(*cacheItem)
		if !strings.HasPrefix(item.key, scope) {
			continue
		}
		if _, query := queryBase(item.key); query && !item.entry.declaredQuery {
			return item.key
		}
		if oldest == "" {
			oldest = item.key
		}
	}
	return oldest
}

func (c *pageCache) store(key string, entry *cachedPage) {
	if el := c.pages[key]; el != nil {
		c.remove(key, false)
	}
	// a copy the whole budget could not hold is not kept: it would take every other with it
	if c.budget > 0 && entry.weight() > c.budget {
		return
	}
	base, query := queryBase(key)
	if query && !entry.declaredQuery {
		// a page's queries are few: the one longest unread makes room for this one
		for c.queries[base] >= maxQueryCopies {
			oldest := c.oldestQuery(base)
			if oldest == "" {
				break
			}
			c.remove(oldest, true)
		}
		c.queries[base]++
	}
	c.bytes += entry.weight()
	c.count(key, 1, entry.weight())
	el := c.order.PushBack(&cacheItem{key: key, entry: entry})
	c.pages[key] = el
	for _, tag := range entry.tags {
		keys := c.byTag[tag]
		if keys == nil {
			keys = map[string]bool{}
			c.byTag[tag] = keys
		}
		keys[key] = true
	}
	for c.order.Len() > maxCachedPages || (c.budget > 0 && c.bytes > c.budget && c.order.Len() > 1) {
		c.evictOne()
	}
}

func (c *pageCache) remove(key string, notify bool) {
	el := c.pages[key]
	if el == nil {
		return
	}
	entry := el.Value.(*cacheItem).entry
	c.order.Remove(el)
	delete(c.pages, key)
	c.bytes -= entry.weight()
	c.count(key, -1, -entry.weight())
	if base, query := queryBase(key); query && !entry.declaredQuery {
		if c.queries[base]--; c.queries[base] <= 0 {
			delete(c.queries, base)
		}
	}
	for _, tag := range entry.tags {
		if keys := c.byTag[tag]; keys != nil {
			delete(keys, key)
			if len(keys) == 0 {
				delete(c.byTag, tag)
			}
		}
	}
	if notify && c.onDrop != nil {
		c.onDrop(key)
	}
}

func (c *pageCache) invalidatePath(scope, path string) int {
	dropped := 0
	matches := pathMatcherOf(scope, path)
	for key := range c.pages {
		if matches(key) {
			c.remove(key, true)
			dropped++
		}
	}
	return dropped
}

func (c *pageCache) invalidateTag(tag string) int {
	dropped := 0
	for key := range c.byTag[tag] {
		c.remove(key, true)
		dropped++
	}
	return dropped
}

func (c *pageCache) size() int { return c.order.Len() }

// pathMatchesKey: exact, a query variant, or under a trailing star, in both
// the raw and the decoded spelling - decoding both sides can only drop MORE,
// which is the safe direction for an invalidation.
// keyHostSep separates the host from the path inside a key. A NUL can
// reach neither half - net/http refuses it in a header value and a url
// cannot carry it - so no host and no query can spell a separator and
// collide with another site's copy.
const keyHostSep = "\x00"

// keyLangSep separates the host from the language of a copy, for a page
// kept in more than one. It sits in the host's half of the key, so what
// reads the path out of a key - an invalidation by path above all - reads
// the same path for every language and drops them together. Like the NUL,
// no header and no url can carry it.
const keyLangSep = "\x01"

// keyThemeSep separates the host, and the language when there is one, from
// the theme of a copy, for a page of an app with theme.ts. In the host's half
// for the same reason as the language: every theme of a path is dropped by
// an invalidation of that path. No header and no url can carry it.
const keyThemeSep = "\x02"

// themeKey is the key of the copy in one theme; "" is the default's, the
// plain key.
func themeKey(key, theme string) string {
	if theme == "" {
		return key
	}
	host, rest, ok := strings.Cut(key, keyHostSep)
	if !ok {
		return key
	}
	return host + keyThemeSep + theme + keyHostSep + rest
}

// keyTheme reads the theme back out of a key, "" for the default's copy.
func keyTheme(key string) string {
	host, _, _ := strings.Cut(key, keyHostSep)
	_, theme, _ := strings.Cut(host, keyThemeSep)
	return theme
}

// languageKey is the key of the copy in one language.
func languageKey(key, language string) string {
	if language == "" {
		return key
	}
	host, rest, ok := strings.Cut(key, keyHostSep)
	if !ok {
		return key
	}
	return host + keyLangSep + language + keyHostSep + rest
}

// keyLanguage reads the language back out of a key, "" for a page kept in one.
func keyLanguage(key string) string {
	host, _, _ := strings.Cut(key, keyHostSep)
	host, _, _ = strings.Cut(host, keyThemeSep)
	_, language, _ := strings.Cut(host, keyLangSep)
	return language
}

// atPath is the request as if it had asked for another path, with no query:
// a copy of its own to change, the request left as it was
func atPath(r *http.Request, path string) *http.Request {
	at := new(http.Request)
	*at = *r
	u := *r.URL
	u.Path, u.RawPath, u.RawQuery = path, "", ""
	at.URL = &u
	return at
}

// cacheKey is the identity of a shared copy: scheme, host, path, query; the
// path and query alone for an answer no host changes.
func cacheKey(r *http.Request, anyHost bool) string {
	return cacheKeyWith(r, anyHost, r.URL.RawQuery)
}

// keyQuery is the query a copy is keyed on and rendered with: as sent, for a
// page that declares nothing; for one that names what it reads (cacheQuery),
// the pairs of those names alone - in the order the page named them, each
// pair as the client wrote it - and nothing of any other parameter. A name is
// matched as written: "Page" and "%70age" are not "page", and are dropped.
//
// Beside them, whether the request is for the page's props (propsQuery): the
// data of a client navigation is another answer than the document, and the
// two never share a key.
func keyQuery(raw string, policy *isrPolicy) string {
	if policy == nil || !policy.queryDeclared || raw == "" {
		return raw
	}
	pairs := strings.Split(raw, "&")
	var kept []string
	for _, name := range policy.query {
		for _, pair := range pairs {
			if key, _, _ := strings.Cut(pair, "="); key == name {
				kept = append(kept, pair)
			}
		}
	}
	return strings.Join(append(kept, propsQuery(pairs)...), "&")
}

// pageQuery is keyQuery of a request, which may be for the answer to a
// navigation: a third thing, that shares a key with neither
func pageQuery(r *http.Request, policy *isrPolicy) string {
	query := keyQuery(r.URL.RawQuery, policy)
	if policy == nil || !policy.queryDeclared || !asksNavigation(r) {
		return query
	}
	key := navigationKey(r.URL.RawQuery)
	if query != "" {
		key = append([]string{query}, key...)
	}
	return strings.Join(key, "&")
}

// propsQuery is what a request for a page's props says beside the page's own
// query, in one spelling: __borgo=props, and the version of the messages the
// tab holds, which the answer then leaves out. Nothing for a document. The
// first pair of a name is the one read, as the render service reads it.
func propsQuery(pairs []string) []string {
	first := map[string]string{}
	for _, pair := range pairs {
		name, value, _ := strings.Cut(pair, "=")
		if name, err := url.QueryUnescape(name); err == nil && (name == "__borgo" || name == heldMessagesParam) {
			if _, seen := first[name]; !seen {
				first[name], _ = url.QueryUnescape(value)
			}
		}
	}
	if first["__borgo"] != "props" {
		return nil
	}
	if held := first[heldMessagesParam]; held != "" {
		return []string{"__borgo=props", heldMessagesParam + "=" + url.QueryEscape(held)}
	}
	return []string{"__borgo=props"}
}

const heldMessagesParam = "__borgo_i18n"

// interceptedFromParam is what a client navigation adds to its request for a
// page's props when the page it is on has an interceptor for that page (2.0):
// the address being left. The render service decides from it whether the
// props are the page's or the interceptor's.
const interceptedFromParam = "__borgo_from"

// plainQuery: whether a query is in the one form that this side, which keys a
// copy on the pairs as written, and the render service, whose guards read
// them decoded, cannot read apart: each name once and written as it is, each
// value of characters that stand for themselves or are escaped whole. What a
// browser and URLSearchParams write is, but for the space they write as "+".
// Not in it: a repeated name, an escaped one, "+", ";", an escape that is
// broken or is no utf-8, an empty pair, and any other byte.
func plainQuery(raw string) bool {
	if raw == "" {
		return true
	}
	seen := map[string]bool{}
	for _, pair := range strings.Split(raw, "&") {
		name, value, _ := strings.Cut(pair, "=")
		if name == "" || seen[name] || strings.Trim(name, plainNames) != "" {
			return false
		}
		seen[name] = true
		escaped := false
		for i := 0; i < len(value); i++ {
			switch c := value[i]; {
			case c == '%' && i+2 < len(value) && isHexDigit(value[i+1]) && isHexDigit(value[i+2]):
				escaped = true
				i += 2
			case !isUnreserved(c) && strings.IndexByte("!$()*,/:=?@[]", c) < 0:
				return false
			}
		}
		if escaped {
			if out, err := url.PathUnescape(value); err != nil || !utf8.ValidString(out) {
				return false
			}
		}
	}
	return true
}

const plainNames = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~[]:*!$()@/"

// interceptedQuery reports whether a query is an intercepted navigation's:
// a request for props ("__borgo=props", the first __borgo as the render
// service reads it), or for the answer to a navigation where the app has them,
// that names interceptedFromParam, each in any spelling the render service
// would read as that name. The parameter alone, on a document,
// means nothing to the render service and is a parameter like any other here:
// a link that carried it is no way past the page cache.
func interceptedQuery(raw string, navigates bool) bool {
	// the common request names it nowhere, escaped or not
	if raw == "" || (!strings.Contains(raw, interceptedFromParam) && !strings.Contains(raw, "%")) {
		return false
	}
	from, door, doorSeen := false, "", false
	for _, pair := range strings.Split(raw, "&") {
		name, value, _ := strings.Cut(pair, "=")
		name, err := url.QueryUnescape(name)
		if err != nil {
			continue
		}
		switch name {
		case interceptedFromParam:
			from = true
		case "__borgo":
			if !doorSeen {
				doorSeen = true
				door, _ = url.QueryUnescape(value)
			}
		}
	}
	return from && (door == "props" || (door == navigationDoor && navigates))
}

// cacheKeyWith is cacheKey with the query given, which is keyQuery's
func cacheKeyWith(r *http.Request, anyHost bool, query string) string {
	// the scheme too: a page that builds its public url from it rendered once
	// for http and was served to https visitors (found by hunt 3)
	scheme := requestScheme(r)
	// the path as written, in its one spelling: decoded, an escaped "?" would
	// read as the start of the query and share a key with it
	key := scheme + "://" + cacheHost(r.Host, scheme) + keyHostSep + canonicalPath(r.URL.EscapedPath())
	if t := tenant.From(r.Context()); t != nil {
		// before anyHost: a page that is the same under every name is still
		// not the same for every customer
		key = tenantKeyHost(t, anyHost) + keyHostSep + canonicalPath(r.URL.EscapedPath())
	} else if anyHost {
		key = keyHostSep + canonicalPath(r.URL.EscapedPath())
	} else if id := Site(r); id != "" {
		// sites.ts: the site, not the name it was asked under - every name of
		// a site shares one copy, rendered under the site's origin (shared,
		// isr_front.go), so nothing of the Host that asked first is in it
		key = siteTagPrefix + id + keyHostSep + canonicalPath(r.URL.EscapedPath())
	}
	if query != "" {
		key += "?" + query
	}
	return key
}

// cacheHost is one spelling per host: case folded (dns is), the scheme's
// own default port dropped (a browser omits it, a proxy may not - and only
// that one: :80 on https is another origin, found by hunt 3), and the
// separator and path characters removed rather than trusted - a Host is a
// client's string, and an absolute-form request target can put anything in
// it.
func cacheHost(host, scheme string) string {
	host = strings.ToLower(host)
	if scheme == "https" {
		host = strings.TrimSuffix(host, ":443")
	} else {
		host = strings.TrimSuffix(host, ":80")
	}
	return strings.Map(func(r rune) rune {
		// every control byte, the two separators of a key among them
		if r < 0x20 || r == 0x7f || r == '/' || r == '?' || r == '#' {
			return -1
		}
		return r
	}, host)
}

// keyPath is the path half of a key: what Revalidate names, and what a log
// line should show.
func keyPath(key string) string {
	if _, p, ok := strings.Cut(key, keyHostSep); ok {
		return p
	}
	return key
}

// keyLabel renders a key for a human, and for a log: "https://app.example/news".
// Never its query - a token in one is not something to keep in a log, and a
// query is as long as a client likes - and its path as logText leaves it.
func keyLabel(key string) string {
	if host, p, ok := strings.Cut(key, keyHostSep); ok {
		p, _, _ = strings.Cut(p, "?")
		p = logText(p, logPathMax)
		// cut on the separators first: they are control characters, and
		// logText would write them over
		host, theme, _ := strings.Cut(host, keyThemeSep)
		host, language, _ := strings.Cut(host, keyLangSep)
		host, theme, language = logText(host, 300), logText(theme, 200), logText(language, 64)
		var said []string
		for _, s := range []string{language, theme} {
			if s != "" {
				said = append(said, s)
			}
		}
		if len(said) > 0 {
			return host + p + " [" + strings.Join(said, ", ") + "]"
		}
		return host + p
	}
	return key
}

// noteScope is what a note of the cache is said once per: the route, and the
// host or site half of the key with its language and theme. Not the key: the
// key carries the path and the query, and a note per key was a line per
// address a client could spell - 80 kB each on the sites that found it.
func noteScope(key string, policy *isrPolicy) string {
	host, p, _ := strings.Cut(key, keyHostSep)
	if policy != nil && policy.pattern != "" {
		return host + keyHostSep + policy.pattern
	}
	p, _, _ = strings.Cut(p, "?")
	return host + keyHostSep + p
}

// noteLabel names the route a note is about, and the address that caused it
// this time when the route has parameters: "https://app.example/posts/:slug
// (asked as /posts/hello)".
func noteLabel(key string, policy *isrPolicy) string {
	label := keyLabel(key)
	if policy == nil || policy.pattern == "" {
		return label
	}
	host, p, _ := strings.Cut(key, keyHostSep)
	p, _, _ = strings.Cut(p, "?")
	if p == policy.pattern {
		return label
	}
	return keyLabel(host+keyHostSep+policy.pattern) + " (asked as " + logText(p, logPathMax) + ")"
}

// revalidatePath is a Revalidate argument in the spelling keys are stored
// in: "/news/" and "/x/../news" dropped nothing, while the copy they named
// kept serving (found by hunt 3). A trailing * or /* is the call's own
// grammar and stays
func revalidatePath(p string) string {
	switch {
	case strings.HasSuffix(p, "/*"):
		base := canonicalPath(strings.TrimSuffix(p, "/*"))
		if base == "/" {
			return "/*"
		}
		return base + "/*"
	case strings.HasSuffix(p, "*"):
		return canonicalPath(strings.TrimSuffix(p, "*")) + "*"
	}
	return canonicalPath(p)
}

// pathMatchesKey answers whether a Revalidate path names this key. The host
// is not part of the question: the operator is saying the data changed, and
// the data is not one vhost's.
func pathMatchesKey(path, key string) bool { return pathMatcher(path)(key) }

// pathMatcher is pathMatchesKey for many keys: an invalidation asks it of
// every copy, under the lock, and the path is read once
func pathMatcher(path string) func(key string) bool {
	matches := func(p string) func(k string) bool {
		if base, ok := strings.CutSuffix(p, "/*"); ok {
			under := base + "/"
			if base == "" {
				base = "/"
			}
			return func(k string) bool { return strings.HasPrefix(k, under) || isPathOf(base, k) }
		}
		if prefix, ok := strings.CutSuffix(p, "*"); ok {
			return func(k string) bool { return strings.HasPrefix(k, prefix) }
		}
		return func(k string) bool { return isPathOf(p, k) }
	}
	decoded := func(s string) string {
		if !strings.Contains(s, "%") {
			return s
		}
		if d, err := url.PathUnescape(s); err == nil {
			return d
		}
		return s
	}
	asWritten, asDecoded := matches(path), matches(decoded(path))
	return func(key string) bool {
		key = keyPath(key)
		return asWritten(key) || asDecoded(decoded(key))
	}
}

// pathMatcherOf is pathMatcher among the keys that start with scope
func pathMatcherOf(scope, path string) func(key string) bool {
	matches := pathMatcher(path)
	if scope == "" {
		return matches
	}
	return func(key string) bool { return strings.HasPrefix(key, scope) && matches(key) }
}

// tagsOfTenants is a tag as every tenant that has a copy, a refusal or a
// render under way with it has it
func (i *isr) tagsOfTenants(tag string) []string {
	i.mu.Lock()
	defer i.mu.Unlock()
	found := map[string]bool{}
	see := func(t string) {
		if _, own := tenant.Split(t); own == tag && own != t {
			found[t] = true
		}
	}
	for t := range i.cache.byTag {
		see(t)
	}
	for _, ref := range i.refused {
		for _, t := range ref.tags {
			see(t)
		}
	}
	for _, meta := range i.inflight {
		for _, t := range meta.tags {
			see(t)
		}
	}
	out := make([]string, 0, len(found))
	for t := range found {
		out = append(out, t)
	}
	return out
}

// isPathOf: k is the path p, or a query of it
func isPathOf(p, k string) bool {
	rest, ok := strings.CutPrefix(k, p)
	return ok && (rest == "" || rest[0] == '?')
}

// --- the orchestrator -------------------------------------------------------

type isrPersist struct {
	dir     string
	buildID string
	// how a saved file is read at boot; nil is os.ReadFile. A test stands in
	// a disk that answers an error which is not "absent"
	readFile func(string) ([]byte, error)
}

// what a boot does with one saved pair
type savedVerdict int

const (
	savedLoad savedVerdict = iota
	// another build's, malformed, torn, or missing a half: never servable
	savedSweep
	// could not be read at this moment - a file held open by another process,
	// a scanner opening what was just renamed: left for the next boot
	savedUnreadable
)

type flightMeta struct {
	doomed bool
	tags   []string
	done   chan struct{}
	result *cachedPage
	err    error
	// who it is made for, by ByClient, until it has its place in the share of
	// one of them; and how many requests wait for it now
	clients map[string]bool
	placed  bool
	waiting int
}

type isrRefusal struct {
	at   time.Time
	tags []string
	// set when the refusal is about the render service rather than about the
	// page: a transport failure or a deadline, which says nothing about
	// whether the page is shareable. It expires on its own clock, short, and
	// it expires even under "manual" - a page is not condemned forever
	// because the render service was restarting
	cool time.Duration
}

// renderFailureCool is how long a page is left alone after its shared
// render failed to arrive at all. Long enough that a restarting render
// service is not re-asked by every request, short enough that the page is
// cacheable again a moment after it comes back.
const renderFailureCool = 5 * time.Second

// sharedPageCap is the largest document the cache keeps: 8 MiB of html is
// already a page nobody meant to write, and the cache holds every copy whole
const sharedPageCap = 8 << 20

// trimRefused keeps the refusal memory bounded like the cache, dropping the
// OLDEST rather than whatever range hands over first - map order could evict
// the refusal recorded one line earlier, and the page would then be
// re-rendered and re-refused on the next request instead of bypassing (found
// by the verifier of this phase). Called with the lock held.
func (i *isr) trimRefused() {
	for len(i.refused) > maxCachedPages {
		oldest, at := "", time.Time{}
		for k, ref := range i.refused {
			if at.IsZero() || ref.at.Before(at) {
				oldest, at = k, ref.at
			}
		}
		delete(i.refused, oldest)
	}
}

// sharedRenderer asks the render service for the copy it may share: the
// request already anonymised, the response fully read.
type sharedRenderer func(r *http.Request) (status int, header http.Header, html string, err error)

type isr struct {
	mu    sync.Mutex
	cache *pageCache
	// bumped under the lock by every store and every drop of a key: a save
	// still in flight when its key moved on writes to temp files and finds
	// the generation gone before the rename, so an invalidated copy cannot
	// come back on the next restart and two saves cannot interleave
	saveGen map[string]uint64
	// what is still to be written, the newest of each page alone, and how
	// many are writing (saver)
	toSave map[string]func()
	savers int
	// the keys whose generation above has its files on disk, and the lock
	// under which files take or leave their final names: taken before mu,
	// never while holding it. A removal queued by a drop is of the files of
	// that moment, and leaves alone those of a copy that landed since
	landed map[string]bool
	diskMu sync.Mutex
	// one counter for every key, never repeating: a dropped key may leave the
	// map and a save in flight can still never see its own generation again
	lastGen  uint64
	inflight map[string]*flightMeta
	noted    map[string]bool
	notedAge []string
	refused  map[string]isrRefusal
	// the paths purged for a new table of pages a moment ago (purgeInTurn)
	tablePurges map[string]*tablePurge
	purgeAfter  func(time.Duration, func()) // time.AfterFunc, or a test's
	// queued under the lock, done after it: file removals and log lines.
	// Both used to happen inline, where a slow disk or a stalled stderr
	// held the mutex every page request takes
	sweep   []string
	pending []string
	log     func(string)
	now     func() time.Time
	persist *isrPersist
	// another build is being served: nothing more is written, or removed
	retired bool
	mint    func() string
	render  sharedRenderer
	// asks the render service for the live parts of a kept page, as any page
	// is asked for, and how long they may take: set by newFrontHandler
	parts     func(w http.ResponseWriter, r *http.Request)
	partsWait time.Duration
	// one client's share of the render places, which a page's own render is
	// counted against too: set by newFrontHandler. Nil without one
	share *clientCap
}

func newIsr(render sharedRenderer, persist *isrPersist, logf func(string)) *isr {
	i := &isr{
		saveGen:  map[string]uint64{},
		toSave:   map[string]func(){},
		landed:   map[string]bool{},
		inflight: map[string]*flightMeta{},
		noted:    map[string]bool{},
		refused:  map[string]isrRefusal{},
		log:      logf,
		now:      time.Now,
		persist:  persist,
		mint:     mintNonce,
		render:   render,
	}
	i.cache = newPageCache(i.forgetSaved)
	if persist != nil {
		i.loadSaved()
	}
	return i
}

func mintNonce() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// note says a thing once per key, bounded like the cache and against the
// same attacker: the key carries the query string. Called with i.mu held, so
// it only QUEUES the line - writing it here meant that a stderr which
// stopped draining (a blocking container log driver, a supervisor that piped
// and stopped reading) held the mutex every page request takes, and the
// whole page surface stopped with it (found by the verifier of this phase).
// drain() writes it after the unlock.
func (i *isr) note(key, line string) {
	if i.noted[key] {
		return
	}
	if len(i.notedAge) >= maxCachedPages {
		delete(i.noted, i.notedAge[0])
		i.notedAge = i.notedAge[1:]
	}
	i.noted[key] = true
	i.notedAge = append(i.notedAge, key)
	i.pending = append(i.pending, line)
}

// forget drops a key's memo from both halves of the record: the map AND the
// ring. Leaving the key in the ring let the ring fill with entries the map
// no longer had, which shrinks the real dedup window and can evict a
// different live key's memo early, re-saying a line meant to be said once
// (found by the verifier of this phase). Called with the lock held.
func (i *isr) forget(key string) {
	if !i.noted[key] {
		return
	}
	delete(i.noted, key)
	for at, k := range i.notedAge {
		if k == key {
			i.notedAge = append(i.notedAge[:at], i.notedAge[at+1:]...)
			break
		}
	}
}

type isrOutcome int

const (
	isrNotMine isrOutcome = iota
	isrServed
	isrBypass
)

// handle answers from the cache when it can. isrBypass means the page opted
// in but its shared render cannot be shared (a cookie, a csrf field, a
// guard's redirect): the caller forwards the REAL request, tokens minted and
// guards honoured, marked bypass so curl can see why it is never cached.
func (i *isr) handle(w http.ResponseWriter, r *http.Request, policy *isrPolicy) isrOutcome {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return isrNotMine
	}
	// a navigation shown over the page it comes from: what is answered depends
	// on where the visitor was, so it is neither read from the page's copy nor
	// kept as it - and it is the render service's to answer, whole
	if interceptedQuery(r.URL.RawQuery, asksNavigation(r)) {
		return isrBypass
	}
	// the props of a page whose guards are asked first pass them where they are
	// drawn: only the document is kept, and the answer to a navigation
	if policy.guarded && !asksNavigation(r) && r.URL.Query().Has("__borgo") {
		return isrBypass
	}
	// the guard reads the address as it was sent, and the copy was made with
	// the names the page declares out of it: one that the two could read apart
	// is this visitor's render, and neither finds a copy nor leaves one
	if policy.guarded && (!plainQuery(r.URL.RawQuery) || r.URL.EscapedPath() != canonicalPath(r.URL.EscapedPath())) {
		return isrBypass
	}
	// the host, then the cleaned path: the spelling the policy was looked up
	// under and the one the render service normalises to, so an alias with dot
	// segments cannot hold a copy of its own that Revalidate never names.
	//
	// The host is in the key because it is in the answer. The render service
	// receives the host the browser stated - it builds absolute urls from it,
	// and a loader may put it in a canonical link, an og:url or a mail link -
	// so a copy stored without it is a copy of somebody else's site. One
	// request carrying Host: evil.example stored the render that every later
	// visitor of the real host was then served (found by the verifier of this
	// phase; the bun cache this replaced keyed on the host and the port of
	// that property was what dropped it).
	// a page kept in more than one language: the copy is chosen by what the
	// browser asks for, among the languages the page declared and no others
	language := copyLanguage(r, policy.languages)
	// and in the look the visitor chose, of those theme.ts has: the copy is
	// painted from its first byte, so each is a copy of its own. The two
	// compose: at most maxLooks copies per language of the page
	theme := pageTheme(r, policy)
	keyed, query := r, pageQuery(r, policy)
	if policy.notFound {
		// one copy for every address no page answers: the address asked is
		// not in its key, and not in what it is rendered from
		keyed, query = atPath(r, notFoundSharedPath), ""
	}
	// an answer to a navigation under a name no document can have, whatever
	// else the query says: one with a "#" is refused before (front.go)
	if asksNavigation(r) {
		query += "#" + navigationDoor
	}
	key := themeKey(languageKey(cacheKeyWith(keyed, policy.anyHost, query), language), theme)
	// a mirror keys its own copy of the page: it is told which names of the
	// query the page reads, since it has no other way to know. Not of a page
	// with a guard, which reads all of it: what a mirror leaves out is not asked
	if policy.queryDeclared && !policy.guarded && fromMirror(r) != nil {
		names := "-"
		if len(policy.query) > 0 {
			names = strings.Join(policy.query, ",")
		}
		w.Header().Set(mirrorQueryHeader, names)
	}
	sayLanguage(w.Header(), language, languageVariesOnCookie(r))
	if policy.theme != "" {
		// every copy of a themed page, the default's too: which one a cache
		// further out may hand on depends on the cookie it was asked with
		addVary(w.Header(), "Cookie")
	}
	now := i.now()

	i.mu.Lock()
	if ref, ok := i.refused[key]; ok {
		held := policy.manual || now.Sub(ref.at) < time.Duration(policy.seconds*float64(time.Second))
		if ref.cool > 0 {
			// the render service's failure, not the page's: its own short
			// clock, and it runs out under "manual" too
			held = now.Sub(ref.at) < ref.cool
		}
		if held {
			// a regeneration that failed a moment ago: the copy it was to
			// replace serves until the next try
			if ref.cool > 0 {
				if entry := i.cache.get(key); entry != nil {
					i.mu.Unlock()
					return i.answer(w, r, key, policy, entry, "stale")
				}
			}
			i.mu.Unlock()
			return isrBypass
		}
		delete(i.refused, key)
	}
	// nothing under this lock writes a file or a line: the eviction that
	// does happens in regenerate's goroutine, which drains itself
	entry := i.cache.get(key)
	if entry != nil && fresh(entry, policy, now) {
		i.mu.Unlock()
		return i.answer(w, r, key, policy, entry, "hit")
	}
	if entry != nil {
		// stale is still a page: served now, replaced in the background,
		// one regeneration however wide the burst
		i.regenerate(key, r, policy, true)
		i.mu.Unlock()
		return i.answer(w, r, key, policy, entry, "stale")
	}
	flight := i.regenerate(key, r, policy, false)
	flight.waiting++
	i.mu.Unlock()
	select {
	case <-flight.done:
	case <-r.Context().Done():
		// the visitor left: the render goes on for the next one, and nobody
		// is here to wait for it
		i.mu.Lock()
		flight.waiting--
		i.mu.Unlock()
		w.WriteHeader(statusClientClosed)
		return isrServed
	}
	if errors.Is(flight.err, errRendersBusy) {
		// no room for the one render everybody waited for, so none for a
		// render each
		rendersBusy(w)
		return isrServed
	}
	if flight.err != nil || flight.result == nil {
		return isrBypass
	}
	// an invalidation arrived while this render ran: its purge has left
	// already, so a cdn or a mirror that kept this answer would keep the page
	// from before it for the whole window. It is this visitor's alone. Read
	// under the lock the invalidation marks it under
	i.mu.Lock()
	doomed := flight.doomed
	i.mu.Unlock()
	if doomed {
		r = r.WithContext(context.WithValue(r.Context(), edgeKey{}, (*edgeShare)(nil)))
	}
	return i.answer(w, r, key, policy, flight.result, "miss")
}

// answer replays a copy, with its live parts where it has any
func (i *isr) answer(w http.ResponseWriter, r *http.Request, key string, policy *isrPolicy, entry *cachedPage, state string) isrOutcome {
	// made when the page had no guard, wherever it was kept since: nobody
	// would be asked, or it holds what was not made to be shown so
	if policy.guarded && (entry.live == nil || !entry.live.Guarded) {
		i.dropCopy(key, entry, 0)
		return isrBypass
	}
	if entry.live != nil && !i.respondLive(w, r, key, policy, entry, state) {
		return isrBypass
	} else if entry.live == nil {
		i.respond(w, r, entry, state)
	}
	return isrServed
}

// joined says that r's client is one the flight's copy is made for, until the
// flight has its place. Called with the lock held
func (i *isr) joined(meta *flightMeta, r *http.Request) {
	if i.share == nil || meta.placed {
		return
	}
	if meta.clients == nil {
		meta.clients = map[string]bool{}
	}
	meta.clients[ByClient(r)] = true
}

// how long a copy waits for its client's share of the renders, and how often it looks
const (
	shareWait = time.Second
	shareLook = 20 * time.Millisecond
)

// renderFor draws the copy within the share of a client it is for. The render
// outlives the request that began it - the copy is for whoever comes next - so
// its place is counted for as long as it runs, and not until the client hangs
// up: one that asked for many addresses and left at once held every place there
// is. Any client that waits for the copy will do: many may, and the first of
// them being at its share is no reason to refuse the others. With nobody left
// waiting there is nothing to wait for, but in the background, where the copy
// that is there serves meanwhile
func (i *isr) renderFor(key string, meta *flightMeta, background bool, anon *http.Request) (int, http.Header, string, error) {
	if i.share == nil {
		return i.render(anon)
	}
	// a turn in the queue of every client that waits, those that join meanwhile
	// too; the first to come is used, and the others are given up
	asked := map[string]*placeAsk{}
	wake := make(chan struct{}, 1)
	defer func() {
		for _, a := range asked {
			a.drop()
		}
	}()
	take := func(late bool) (placed, over bool) {
		i.mu.Lock()
		defer i.mu.Unlock()
		for client := range meta.clients {
			if asked[client] == nil {
				asked[client] = i.share.ask(client, wake)
			}
			if asked[client].has() {
				meta.placed, meta.clients = true, nil
				for other, a := range asked {
					if other != client {
						a.drop()
						delete(asked, other)
					}
				}
				return true, false
			}
		}
		if !late && (background || meta.waiting > 0) {
			return false, false
		}
		// given up, and from this moment nobody joins it: whoever asks next has
		// room of their own, or not, and is not told of the lack of it of these
		if i.inflight[key] == meta {
			delete(i.inflight, key)
		}
		return false, true
	}
	for began := time.Now(); ; {
		placed, over := take(time.Since(began) >= shareWait)
		if placed {
			return i.render(anon) // its place goes back with asked, above
		}
		if over {
			return 0, nil, "", errRendersBusy
		}
		// (woken by the place itself: it is taken from then on, and stands idle until the copy is drawn)
		select {
		case <-wake:
		case <-time.After(shareLook):
		}
	}
}

// regenerate is single-flight per key; called with the lock held. In the
// background (stale) nobody waits for the result; a regeneration that fails
// leaves the last good copy serving, said once.
func (i *isr) regenerate(key string, r *http.Request, policy *isrPolicy, background bool) *flightMeta {
	// joined only while it may still answer for the data as it is now. A
	// doomed flight read the data BEFORE the invalidation that doomed it, so
	// a request arriving after Revalidate returned must not be handed it:
	// that request would be answered from data the operator already said was
	// gone, with the invalidation reporting success (found by the verifier of
	// this phase). The flight's own waiters are a different case and keep it -
	// their request was already in flight when the drop landed.
	if running := i.inflight[key]; running != nil && !running.doomed {
		i.joined(running, r)
		return running
	}
	// registered before the render starts: an invalidation arriving while
	// the render is in flight dooms it, or the copy it read from the old
	// data would be stored after the drop and rise again
	of := tenant.From(r.Context())
	meta := &flightMeta{tags: policy.tags, done: make(chan struct{}), doomed: staleTenant(of)}
	i.inflight[key] = meta
	i.joined(meta, r)
	anon := anonymised(r)
	// rendered with the query the copy is keyed on, and no other: a parameter
	// that is not in the key must not be able to change what everybody gets
	if policy.queryDeclared {
		u := *anon.URL
		u.RawQuery = pageQuery(r, policy)
		anon.URL = &u
	}
	if policy.notFound {
		anon = atPath(anon, notFoundSharedPath)
	} else if asksNavigation(r) {
		anon = asNavigation(anon)
	}
	// the render is part of the trace of the request that asked for it: a
	// trace of its own to carry, since the render may outlive that request
	// and the hop it would write belongs to one goroutine
	if t := traceOf(r); t != nil {
		anon = anon.WithContext(withTrace(anon.Context(), &traceContext{trace: t.trace, span: t.span, sampled: t.sampled, state: t.state}, nil))
	}
	// the site of sites.ts the copy is for, as the front says it to every
	// render: the host is in the key, and the site follows from the host
	if id := Site(r); id != "" {
		anon.Header.Set(siteHeader, id)
	}
	// and the tenant, which is in the key as well: decided for the request
	// that asked, and not again for a render that outlives it
	if of != nil {
		anon = anon.WithContext(tenant.With(anon.Context(), of))
	}
	if language := keyLanguage(key); language != "" {
		// the one thing the render is told about who asked: which of the
		// page's own languages this copy is in. One of the page's strings,
		// never the visitor's header
		anon.Header.Set("Accept-Language", language)
		// and, where i18n.ts chooses the language per request, said as the
		// front says it to every render, so the api calls of its loaders carry it
		if Language(r) != "" {
			anon.Header.Set(languageHeader, language)
		}
	}
	if theme := keyTheme(key); theme != "" {
		// and which look: the only cookies the render is handed, written
		// here from theme.ts's words, never the visitor's own header
		anon.Header.Set("Cookie", lookCookies(theme))
	}
	go func() {
		// registered first so it runs LAST: after the unlock, and after the
		// defer below closes done. It writes files and log lines, and doing
		// that under the mutex stopped every page request; doing it before
		// done closes would hold this flight's waiters behind a stalled
		// stderr instead, which is the same stall one layer in
		defer i.drain()
		defer func() {
			i.mu.Lock()
			// only if this flight is still the registered one: a doomed
			// flight is replaced by a fresh one while it runs, and deleting
			// the key blindly would unregister its successor and let a
			// third request start a second concurrent render of it
			if i.inflight[key] == meta {
				delete(i.inflight, key)
			}
			i.mu.Unlock()
			close(meta.done)
		}()
		// net/http gives every request goroutine a recover; this one does
		// work on behalf of a request and had opted out of that, so a panic
		// in a render - or in anything it calls - took the whole front down,
		// api included, with every request in flight and the api the 503
		// page promises is still up (found by the verifier of this phase).
		// The flight fails instead and its waiters bypass to their own
		// render. Registered after the cleanup above, so it runs before it:
		// the error has to be written while done is still open, or a waiter
		// reads a field this is writing
		defer func() {
			if p := recover(); p != nil {
				i.mu.Lock()
				meta.err = fmt.Errorf("the render panicked: %v", p)
				i.mu.Unlock()
				i.log(keyLabel(key) + ": the render panicked and was contained (" + fmt.Sprint(p) + ")")
			}
		}()
		began := purges.stated()
		status, header, html, err := i.renderFor(key, meta, background, anon)
		// the copy is judged, compressed and put together before the lock,
		// which every hit of every page takes: a page of 200 kB held them all
		// for as long as its gzip took
		var entry *cachedPage
		var parts keptParts
		reason, settled := "", false
		// a page that answered 5xx did not say it is unshareable: something
		// under it broke, and that is a render that failed. The last good copy
		// goes on serving, and the page is asked again after the short clock -
		// under "manual" too, where one bad moment of a cold page used to turn
		// its cache off until somebody invalidated it
		if err == nil && status >= 500 {
			err = fmt.Errorf("the page answered %d", status)
			if !background {
				i.mu.Lock()
				i.note("cold:"+noteScope(key, policy), noteLabel(key, policy)+": the shared render answered "+strconv.Itoa(status)+" - served fresh, tried again in "+renderFailureCool.String())
				i.mu.Unlock()
			}
		}
		if err == nil {
			// the 404 page that asked to be kept answers 404, and is kept as one
			storedAs := status
			if policy.notFound && status == http.StatusNotFound {
				storedAs = http.StatusOK
			}
			live, page, broken := cutLive(header, html)
			if reason = cmp.Or(notTheAnswer(anon, header), unstorable(storedAs, header, page)); reason == "" && broken != nil {
				reason = broken.Error()
			}
			// a copy nobody would be asked about, of a page with a guard. Of a
			// render that went well it is true of the page, and not of this moment:
			// held as any refusal is, and not tried again at every short clock
			if settled = policy.guarded && broken == nil && live == nil && storedAs == http.StatusOK && header.Get(noLiveHeader) != ""; settled {
				reason = "a guard decides who sees it, and it has no live component to be asked with: without one every visit is a render of its own, and revalidate does nothing"
			} else if reason == "" && policy.guarded && (live == nil || !live.Guarded) {
				reason = "a guard decides who sees it, and no live part of it is asked for"
			}
			if reason == "" {
				entry = newCachedPage(status, header, page, policy, i.now(), live)
				parts = keptIn(header, of)
				parts.join(entry)
				// the version of the messages is a client's word, not one of the
				// queries the page declared: among the few a page keeps
				if strings.Contains(anon.URL.RawQuery, heldMessagesParam+"=") || asksNavigation(anon) {
					entry.declaredQuery = false
				}
			}
		}
		i.mu.Lock()
		defer i.mu.Unlock()
		// rendered with a configuration that was forgotten meanwhile
		// or of a component that was purged: the page's own tags did not say it
		if staleTenant(of) || parts.purgedSince(began) {
			meta.doomed = true
		}
		if err != nil {
			meta.err = err
			// (no room for it now is no failure of the page's: the next visitor
			// asks for it again, and a line that is written once is kept for one)
			if background && !errors.Is(err, errRendersBusy) {
				i.note("regen:"+noteScope(key, policy), noteLabel(key, policy)+": regeneration failed, serving the last good copy ("+logText(err.Error(), 300)+")")
			}
			// a cold page whose shared render failed: without a memory of it
			// every single request paid for a shared render that failed the
			// same way and then for its own render through the bypass, twice
			// the work per visitor for as long as the failure lasted (found
			// by the verifier of this phase, measuring a render that stalled
			// past the deadline). Short, and not the policy's window: this
			// says the render service is unwell, not that the page is
			// unshareable, so it must clear itself
			// The render limit is not a failure and leaves no memory: the
			// next visitor asks for the shared render again, one between all
			if !meta.doomed && !errors.Is(err, errRendersBusy) {
				i.refused[key] = isrRefusal{at: i.now(), tags: policy.tags, cool: renderFailureCool}
				i.trimRefused()
			}
			return
		}
		if reason != "" {
			i.note("store:"+noteScope(key, policy), noteLabel(key, policy)+": declares revalidate but "+reason+" - served fresh, never cached")
			meta.err = errUnstorable
			// a doomed refusal marks nothing: the data changed under it
			if meta.doomed {
				return
			}
			refusal := isrRefusal{at: i.now(), tags: policy.tags}
			if header.Get(unkeptHeader) != "" && !settled {
				// it may be of one moment, and "manual" would hold it for good
				refusal.cool = renderFailureCool
			}
			i.refused[key] = refusal
			i.trimRefused()
			i.cache.remove(key, true)
			return
		}
		meta.result = entry
		// doomed: served once to this flight's waiters, never stored
		if !meta.doomed {
			i.cache.store(key, entry)
			// the disk holds what the cache holds: a copy the budget refused, or
			// one evicted by its own store, was written all the same and
			// nothing ever removed it - a file per address a client could spell
			if i.cache.holds(key, entry) {
				i.saveEntry(key, entry)
			} else {
				i.forgetSaved(key)
			}
		}
		i.forget("regen:" + noteScope(key, policy))
		i.forget("cold:" + noteScope(key, policy))
	}()
	return meta
}

// newCachedPage is the copy an answer is kept as
func newCachedPage(status int, header http.Header, html string, policy *isrPolicy, now time.Time, live *livePage) *cachedPage {
	body := []byte(html)
	entry := &cachedPage{
		body:          body,
		nonce:         remintableNonce(header, html),
		status:        status,
		storedAt:      now,
		tags:          policy.tags,
		declaredQuery: policy.queryDeclared,
		live:          live,
	}
	entry.compress(header.Get("Content-Type"))
	for name, values := range header {
		// the stamp is the proxy's business and never reaches the public;
		// the date and the length belong to each replay, not to the copy
		if transientHeader[name] {
			continue
		}
		for _, v := range values {
			entry.headers = append(entry.headers, [2]string{http.CanonicalHeaderKey(name), v})
		}
	}
	sort.SliceStable(entry.headers, func(a, b int) bool { return entry.headers[a][0] < entry.headers[b][0] })
	return entry
}

// anonymised: the copy is rendered as nobody - no cookies, no
// authorization, no session fact, plain GET, identity coding, and none of
// the negotiation a render could personalise on - so the shared property
// holds by construction instead of by trust in every loader.
const anonHeaderLimit = 1024

// what a shared render is told of its browser: a constant, and no visitor's
const (
	sharedAccept    = "text/html,application/xhtml+xml,*/*;q=0.8"
	sharedUserAgent = "Mozilla/5.0 (borgo; the copy for everybody)"
)

func anonymised(r *http.Request) *http.Request {
	anon := r.Clone(context.Background())
	// the scheme a mirror stated is in the copy's key, and nothing else of
	// what it stated is anybody's business here: without it the copy keyed
	// as https was rendered as http - the mirror's word was left with the
	// context - and every https visitor after was given it
	if m := fromMirror(r); m != nil && m.proto != "" {
		anon = anon.WithContext(context.WithValue(anon.Context(), mirrorFactsKey{}, &mirrorFacts{proto: m.proto}))
	}
	anon.Method = http.MethodGet
	anon.Body = http.NoBody
	anon.ContentLength = 0
	// what reaches a shared render is chosen, not what is left after a
	// list of exclusions: every header a client sent rode along, so one of
	// 16 kB made the render service answer 431, recorded as the page's own
	// refusal - one request turned the cache off (found by hunt 3) - and
	// any header a loader read was baked into everybody's copy. Gone with
	// the rest: cookies, authorization, the session and locals the front
	// states about somebody, the peer and every proxy's spelling of the
	// visitor's address, and the negotiation a render could personalise on.
	// Accept and User-Agent are there, since a render may expect them, and
	// say the same whoever asked: a page that greeted a browser by its name
	// greeted everybody with the first one's. What stays of the request is the
	// scheme a trusted proxy states (forwardFacts), which is in the key
	anon.Header = http.Header{"Accept": {sharedAccept}, "User-Agent": {sharedUserAgent}}
	if v := r.Header.Values("X-Forwarded-Proto"); len(v) > 0 && len(strings.Join(v, ", ")) <= anonHeaderLimit {
		anon.Header["X-Forwarded-Proto"] = append([]string(nil), v...)
	}
	return anon
}

// what is compressed for one replay is at BestSpeed, so its writers are not
// gzip.go's, which are at the default level and make the copies that are
// kept: a pool holds one kind. The discipline is the
// same - a writer belongs to one goroutine between Get and Put, and is reset
// to io.Discard before it is parked, so the pool does not keep a buffer alive
// and a late write cannot land in someone else's copy.
var (
	isrGzipWriters sync.Pool
	isrGzipBuffers sync.Pool
)

// a buffer that grew past this is dropped instead of parked: one large page
// must not pin its size in the pool
const isrGzipBufferKeep = 256 << 10

// gzipReplaced writes into buf the gzip of body with every occurrence of old
// replaced by fresh; an empty old replaces nothing. The body is written in
// pieces around each occurrence - the same occurrences, left to right and
// never overlapping, that strings.ReplaceAll finds - so no substituted copy
// of the page is built to be compressed.
func gzipReplaced(buf *bytes.Buffer, body []byte, old, fresh string) {
	zw, ok := isrGzipWriters.Get().(*gzip.Writer)
	if ok {
		zw.Reset(buf)
	} else {
		zw, _ = gzip.NewWriterLevel(buf, gzip.BestSpeed)
	}
	rest := body
	if old != "" {
		key := []byte(old)
		for {
			at := bytes.Index(rest, key)
			if at < 0 {
				break
			}
			zw.Write(rest[:at])
			io.WriteString(zw, fresh)
			rest = rest[at+len(key):]
		}
	}
	zw.Write(rest)
	zw.Close()
	zw.Reset(io.Discard)
	isrGzipWriters.Put(zw)
}

func isrGzipBuffer() *bytes.Buffer {
	if buf, ok := isrGzipBuffers.Get().(*bytes.Buffer); ok {
		buf.Reset()
		return buf
	}
	return new(bytes.Buffer)
}

func parkIsrGzipBuffer(buf *bytes.Buffer) {
	if buf.Cap() <= isrGzipBufferKeep {
		isrGzipBuffers.Put(buf)
	}
}

// the first of a stored copy's values of a header
func (e *cachedPage) header(name string) string {
	for _, kv := range e.headers {
		if kv[0] == name {
			return kv[1]
		}
	}
	return ""
}

// compress makes the gzip a copy is stored with, once for all its replays
func (e *cachedPage) compress(contentType string) {
	if e.live != nil {
		e.live.cut(e.body, e.nonce)
		return
	}
	if strings.HasPrefix(contentType, "image/") && !strings.HasPrefix(contentType, "image/svg") {
		return
	}
	e.gz, e.bodyAt, e.gzAt = gzipWithSlots(e.body, e.nonce)
}

// what a deflate block that holds its bytes as they are begins with: not the
// last one, stored, then the length and its complement
func storedBlock(n int) []byte {
	return []byte{0, byte(n), byte(n >> 8), ^byte(n), ^byte(n >> 8)}
}

// gzipWithSlots compresses body so that every occurrence of nonce is in a
// block of its own, uncompressed, and says where each is, in body and in the
// result: another nonce as long is written there, with the checksum at the
// end, and nothing is compressed again.
//
// Deflate refers back to bytes already written, so text after a nonce could
// repeat a piece of it, and would then repeat the new one. The compressor is
// therefore given a byte the page does not have in the nonce's place: nothing
// after can match it. nil when the page has a nonce and no such byte is left.
func gzipWithSlots(body []byte, nonce string) (gz []byte, bodyAt, gzAt []int) {
	var filler []byte
	if nonce != "" {
		at := 0
		for ; at < 256 && bytes.IndexByte(body, byte(at)) >= 0; at++ {
		}
		if at == 256 || len(nonce) > 0xffff {
			return nil, nil, nil
		}
		filler = bytes.Repeat([]byte{byte(at)}, len(nonce))
	}
	buf := isrGzipBuffer()
	defer parkIsrGzipBuffer(buf)
	zw, ok := gzipWriters.Get().(*gzip.Writer)
	if ok {
		zw.Reset(buf)
	} else {
		zw = gzip.NewWriter(buf)
	}
	rest, seen := body, 0
	for nonce != "" {
		at := bytes.Index(rest, []byte(nonce))
		if at < 0 {
			break
		}
		zw.Write(rest[:at])
		// a flush ends on a whole byte, where a stored block can begin
		zw.Flush()
		mark := buf.Len()
		zw.Write(filler)
		zw.Flush()
		buf.Truncate(mark)
		buf.Write(storedBlock(len(nonce)))
		gzAt = append(gzAt, buf.Len())
		buf.WriteString(nonce)
		bodyAt = append(bodyAt, seen+at)
		seen += at + len(nonce)
		rest = rest[at+len(nonce):]
	}
	zw.Write(rest)
	zw.Close()
	zw.Reset(io.Discard)
	gzipWriters.Put(zw)
	gz = bytes.Clone(buf.Bytes())
	if len(gzAt) > 0 {
		// the writer's checksum counted the filler
		binary.LittleEndian.PutUint32(gz[len(gz)-8:], crc32.ChecksumIEEE(body))
	}
	return gz, bodyAt, gzAt
}

// gzipWithNonce appends to buf the stored gzip with fresh in every slot
func (e *cachedPage) gzipWithNonce(buf *bytes.Buffer, fresh string) {
	buf.Write(e.gz)
	out := buf.Bytes()
	name := []byte(fresh)
	sum, from := uint32(0), 0
	for n, at := range e.bodyAt {
		copy(out[e.gzAt[n]:], name)
		sum = crc32.Update(sum, crc32.IEEETable, e.body[from:at])
		sum = crc32.Update(sum, crc32.IEEETable, name)
		from = at + len(name)
	}
	sum = crc32.Update(sum, crc32.IEEETable, e.body[from:])
	binary.LittleEndian.PutUint32(out[len(out)-8:], sum)
}

var gzipAlone = []string{"gzip"}

// respond replays the stored copy: the identity is stored, the coding is
// negotiated per replay, and a nonced page gets a fresh nonce everywhere the
// render put the old one - body and csp header agree.
func (i *isr) respond(w http.ResponseWriter, r *http.Request, entry *cachedPage, state string) {
	h := w.Header()
	// the values in one slice cut in pieces, which an append copies: a header
	// at a time was an allocation each, on every hit. The names are stored in
	// the form the map is indexed by
	values := make([]string, 0, len(entry.headers)+3)
	for _, kv := range entry.headers {
		if set := h[kv[0]]; len(set) > 0 {
			h[kv[0]] = append(set, kv[1])
			continue
		}
		values = append(values, kv[1])
		h[kv[0]] = values[len(values)-1 : len(values) : len(values)]
	}
	set := func(name, value string) {
		values = append(values, value)
		h[name] = values[len(values)-1 : len(values) : len(values)]
	}
	set(cacheStateHeader, state)
	keepTheme(h, r)
	wantsGzip := pickEncoding(r.Header.Get("Accept-Encoding"), gzipAlone) == "gzip"
	var body []byte
	fresh := ""
	if entry.nonce != "" {
		fresh = i.mint()
		if csp := h.Get("Content-Security-Policy"); csp != "" {
			h.Set("Content-Security-Policy", strings.ReplaceAll(csp, entry.nonce, fresh))
		}
		if wantsGzip {
			// the buffer is this replay's until the body is written, below
			buf := isrGzipBuffer()
			defer parkIsrGzipBuffer(buf)
			if entry.gz != nil && len(fresh) == len(entry.nonce) {
				entry.gzipWithNonce(buf, fresh)
			} else {
				gzipReplaced(buf, entry.body, entry.nonce, fresh)
			}
			body = buf.Bytes()
		} else {
			body = bytes.ReplaceAll(entry.body, []byte(entry.nonce), []byte(fresh))
		}
	} else if entry.gz != nil && wantsGzip {
		body = entry.gz
	} else {
		body = entry.body
	}
	if wantsGzip && (entry.nonce != "" || entry.gz != nil) {
		set("Content-Encoding", "gzip")
	}
	// this writer negotiates, so it says so itself. A replay with a gzip
	// representation carried only whatever Vary the render had stored, and
	// survived only because the render service puts one on every page and
	// unstorable forbids any other: any page path that answered without it
	// shipped a gzip body a shared cache would hand to a client that cannot
	// read it (found by the verifier of phase 1). The same guard gzip.go and
	// static.go apply, for the same reason. Set whether or not THIS client
	// took the gzip, because the response varies by what it asked
	if entry.nonce != "" || entry.gz != nil {
		varyAcceptEncoding(h)
	}
	// a cache further out may keep this answer: the front said so, and
	// shareAtEdge still refuses what would cost the page its csp
	// A stale answer is one visitor's while the next copy renders: kept by
	// nobody further out
	if e := edgeFrom(r); e != nil && state != "stale" {
		if e = e.aged(i.now().Sub(entry.storedAt)).withParts(entry, i.now()); e != nil {
			shareAtEdge(h, entry, e, fresh)
		}
	}
	set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(entry.status)
	if r.Method != http.MethodHead {
		w.Write(body)
	}
}

func (i *isr) invalidatePath(path string) int { return i.invalidatePathOf("", path) }

// invalidatePathOf is invalidatePath among the copies of one tenant, whose
// scope its keys start with; "" is every copy
func (i *isr) invalidatePathOf(scope, path string) int {
	path = revalidatePath(path)
	i.mu.Lock()
	defer i.drain()
	defer i.mu.Unlock()
	dropped := i.cache.invalidatePath(scope, path)
	// a refusal is state about the data too: the operator saying "this
	// changed" is what lets a page turned personal be tried again
	matches := pathMatcherOf(scope, path)
	for key := range i.refused {
		if matches(key) {
			delete(i.refused, key)
		}
	}
	for key, meta := range i.inflight {
		if matches(key) {
			meta.doomed = true
		}
	}
	i.pending = append(i.pending, "revalidate "+path+": "+strconv.Itoa(dropped)+" cached "+plural(dropped, "copy", "copies")+" dropped")
	return dropped
}

func (i *isr) invalidateTag(rawTag string) int {
	tag := normalizeTag(rawTag)
	i.mu.Lock()
	defer i.drain()
	defer i.mu.Unlock()
	dropped := i.cache.invalidateTag(tag)
	for key, ref := range i.refused {
		if contains(ref.tags, tag) {
			delete(i.refused, key)
		}
	}
	for _, meta := range i.inflight {
		if contains(meta.tags, tag) {
			meta.doomed = true
		}
	}
	i.pending = append(i.pending, "revalidate tag "+tag+": "+strconv.Itoa(dropped)+" cached "+plural(dropped, "copy", "copies")+" dropped")
	return dropped
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// --- persistence ------------------------------------------------------------

type savedMeta struct {
	Key      string      `json:"key"`
	Status   int         `json:"status"`
	Headers  [][2]string `json:"headers"`
	StoredAt int64       `json:"storedAt"`
	Tags     []string    `json:"tags"`
	Nonce    string      `json:"nonce,omitempty"`
	BuildID  string      `json:"buildId"`
	// the meta vouches for the body's length: a crash mid-write leaves a
	// valid json beside a truncated html, undetectable by parsing
	Bytes int `json:"bytes"`
	// and for its content. The pair is written as two renames, so a crash
	// between them leaves one file from this save beside one from the last;
	// equal lengths pass the check above and load a body with the wrong
	// meta - wrong headers, wrong storedAt and, worst, the wrong Nonce, so
	// every replay substitutes a nonce that is not in the body and the
	// browser refuses every script on the page until the entry ages out
	// (found by the verifier of this phase). A digit that changed, or a
	// timestamp of equal width, is enough to reach it
	Sum string `json:"sum"`
	// a page that names the parameters it reads keeps a copy of each, and
	// without this they came back from a restart as copies of any query,
	// a few per page: the rest were evicted at boot and their files removed
	DeclaredQuery bool `json:"declaredQuery,omitempty"`
	// when the first component kept in it is old, in ms
	Until int64 `json:"until,omitempty"`
	// the frame of its live parts, as the render service said it
	Live string `json:"live,omitempty"`
}

// bodySum is what the meta vouches with: a short content hash, not a
// cryptographic commitment - the attacker it defends against is a crash
func bodySum(body []byte, live string) string {
	h := sha256.New()
	h.Write(body)
	io.WriteString(h, live)
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func (i *isr) fileFor(key string) string {
	sum := sha256.Sum256([]byte(key))
	return filepath.Join(i.persist.dir, hex.EncodeToString(sum[:])[:32])
}

// saveEntry is fire and forget: a disk that stopped taking writes must not
// slow a response down, and the cache keeps working from memory - said once.
// What waits for a slow disk is one write for each page of the cache.
func (i *isr) saveEntry(key string, entry *cachedPage) {
	if i.persist == nil || i.retired {
		return
	}
	// called under the lock by regenerate
	i.lastGen++
	gen := i.lastGen
	i.saveGen[key] = gen
	delete(i.landed, key)
	base := i.fileFor(key)
	meta := savedMeta{Key: key, Status: entry.status, Headers: append([][2]string{}, entry.headers...), StoredAt: entry.storedAt.UnixMilli(), Tags: append([]string{}, entry.tags...), Nonce: entry.nonce, BuildID: i.persist.buildID, Bytes: len(entry.body), DeclaredQuery: entry.declaredQuery}
	if !entry.until.IsZero() {
		meta.Until = entry.until.UnixMilli()
	}
	if entry.live != nil {
		meta.Live = string(entry.live.raw)
	}
	body := entry.body
	i.toSave[key] = func() {
		meta.Sum = bodySum(body, meta.Live)
		// unique temp names per save: two saves of one key ms apart must not
		// share a scratch file either
		// the generation makes it unique inside this process; the random suffix
		// makes it unique across processes. Two boots over one BORGO_CACHE_DIR -
		// a blue/green deploy on a shared volume, two replicas on one mount, a
		// restart overlapping the old process - both wrote <key>.1.tmp for their
		// first save of a page, so one could interleave its body with the
		// other's meta (found by the verifier of this phase, who read it and
		// could not reproduce it; narrow is not the same as closed)
		tmp := fmt.Sprintf("%s.%d.%s.tmp", base, gen, mintNonce()[:8])
		raw, err := json.Marshal(meta)
		if err == nil {
			// the owner's alone, as the mirror's, the images' and the
			// uploads' are: a copy is everybody's page, but its saved
			// headers and a page cached by mistake are nobody else's on
			// the machine to read
			err = os.MkdirAll(i.persist.dir, 0o700)
		}
		if err == nil {
			err = os.WriteFile(tmp+".html", body, 0o600)
		}
		if err == nil {
			err = os.WriteFile(tmp+".json", raw, 0o600)
		}
		if err == nil {
			// the pair lands only if the key is still on this generation: an
			// invalidation or a newer store in between wins, and the temp
			// files go instead of the pair
			// A drop that comes during the renames queues a removal, which
			// waits for diskMu: the renames need not hold up a page
			i.diskMu.Lock()
			i.mu.Lock()
			current := i.saveGen[key] == gen
			if current {
				i.landed[key] = true
			}
			i.mu.Unlock()
			if current {
				err = os.Rename(tmp+".html", base+".html")
				if err == nil {
					err = os.Rename(tmp+".json", base+".json")
				}
				if err != nil {
					// an older copy's files may stand there, and a removal
					// of them may have been skipped for these
					os.Remove(base + ".html")
					os.Remove(base + ".json")
				}
			}
			i.diskMu.Unlock()
			if !current {
				os.Remove(tmp + ".html")
				os.Remove(tmp + ".json")
				return
			}
		}
		if err != nil {
			os.Remove(tmp + ".html")
			os.Remove(tmp + ".json")
			i.mu.Lock()
			i.note("persist", "isr cache not persisted ("+err.Error()+") - serving from memory only")
			i.mu.Unlock()
			// this goroutine is the last one holding that line: nobody else
			// will unlock after it
			i.drain()
		}
	}
	if i.savers < diskSavers {
		i.savers++
		go i.saver()
	}
}

// diskSavers is how many copies are written at once. A goroutine of its own
// for each save was a thread of the system's for each while the disk was slow,
// and at 10,000 of them the runtime ends the process.
const diskSavers = 8

// saver writes what waits until nothing does.
func (i *isr) saver() {
	for {
		i.mu.Lock()
		var save func()
		for key, next := range i.toSave {
			save = next
			delete(i.toSave, key)
			break
		}
		if save == nil {
			i.savers--
			i.mu.Unlock()
			return
		}
		i.mu.Unlock()
		save()
	}
}

// forgetSaved is the cache's eviction hook, and it does no io: it is called
// with i.mu held, from a page request's own eviction and from
// Revalidate/RevalidateTag, and two file removals per dropped key meant that
// RevalidateTag on a tag held by 400 pages performed 800 synchronous
// deletions while every page request blocked on the same mutex (found by the
// verifier of this phase). The keys are queued and swept after the unlock.
func (i *isr) forgetSaved(key string) {
	if i.persist == nil || i.retired {
		return
	}
	delete(i.saveGen, key)
	delete(i.toSave, key)
	delete(i.landed, key)
	i.sweep = append(i.sweep, key)
}

// drain does the work that was queued while the lock was held: the file
// removals and the log lines. Called after every unlock that may have
// queued something, never with the lock held.
func (i *isr) drain() {
	i.mu.Lock()
	sweep, lines := i.sweep, i.pending
	i.sweep, i.pending = nil, nil
	i.mu.Unlock()
	for _, key := range sweep {
		i.diskMu.Lock()
		i.mu.Lock()
		newer := i.landed[key] || i.retired
		i.mu.Unlock()
		if !newer {
			base := i.fileFor(key)
			os.Remove(base + ".html")
			os.Remove(base + ".json")
		}
		i.diskMu.Unlock()
	}
	for _, line := range lines {
		i.log(line)
	}
}

// loadSaved restores what the last run of this build wrote: wrong build,
// malformed shape or torn html sweeps the pair; an html without its json
// twin is swept too; entries return oldest first so the lru order matches.
func (i *isr) loadSaved() {
	names, err := os.ReadDir(i.persist.dir)
	if err != nil {
		return
	}
	// a directory an earlier release made open to others is closed, and
	// so are the copies in it that this build keeps
	if runtime.GOOS != "windows" {
		if info, err := os.Stat(i.persist.dir); err == nil && info.Mode().Perm()&0o077 != 0 {
			if os.Chmod(i.persist.dir, 0o700) == nil {
				i.log(fmt.Sprintf("borgo: cache: %s was open to others (%v), now 0700", i.persist.dir, info.Mode().Perm()))
			}
		}
		for _, n := range names {
			if info, err := n.Info(); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o077 != 0 {
				os.Chmod(filepath.Join(i.persist.dir, n.Name()), 0o600)
			}
		}
	}
	type loaded struct {
		key   string
		entry *cachedPage
	}
	var found []loaded
	unreadable := 0
	jsonBases := map[string]bool{}
	var bases []string
	for _, d := range names {
		name := d.Name()
		if strings.HasSuffix(name, ".tmp.json") || strings.HasSuffix(name, ".tmp.html") {
			// a save that never landed: swept with the orphans below
			os.Remove(filepath.Join(i.persist.dir, name))
			continue
		}
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		jsonBases[strings.TrimSuffix(name, ".json")] = true
		bases = append(bases, filepath.Join(i.persist.dir, strings.TrimSuffix(name, ".json")))
	}
	// read, checked and compressed several at a time: one after the other,
	// the opens alone kept a server from answering
	type read struct {
		entry   *cachedPage
		key     string
		verdict savedVerdict
	}
	reads := make([]read, len(bases))
	atOnce(len(bases), func(n int) {
		reads[n].entry, reads[n].key, reads[n].verdict = i.readSaved(bases[n])
	})
	for n, base := range bases {
		entry, key := reads[n].entry, reads[n].key
		switch reads[n].verdict {
		case savedSweep:
			os.Remove(base + ".json")
			os.Remove(base + ".html")
			continue
		case savedUnreadable:
			unreadable++
			continue
		}
		found = append(found, loaded{key, entry})
	}
	// said, because a boot that serves cold for no visible reason is the thing
	// an operator would otherwise chase
	if unreadable > 0 {
		i.log(fmt.Sprintf("cache: %d saved %s could not be read at boot and %s left on disk; served fresh until a boot reads them",
			unreadable, plural(unreadable, "page", "pages"), plural(unreadable, "was", "were")))
	}
	for _, d := range names {
		name := d.Name()
		if strings.HasSuffix(name, ".html") && !jsonBases[strings.TrimSuffix(name, ".html")] {
			os.Remove(filepath.Join(i.persist.dir, name))
		}
	}
	sort.Slice(found, func(a, b int) bool { return found[a].entry.storedAt.Before(found[b].entry.storedAt) })
	for _, f := range found {
		i.cache.store(f.key, f.entry)
	}
}

// readSaved told a read error apart from nothing: every one swept the pair, so
// a file another process held open at the moment of a boot threw a warm copy
// away as if it were torn
func (i *isr) readSaved(base string) (*cachedPage, string, savedVerdict) {
	read := i.persist.readFile
	if read == nil {
		read = readOnceFree
	}
	raw, err := read(base + ".json")
	if err != nil {
		return nil, "", readVerdict(err)
	}
	var meta savedMeta
	if json.Unmarshal(raw, &meta) != nil || meta.BuildID != i.persist.buildID || meta.Key == "" || meta.Tags == nil || meta.Headers == nil || meta.Status == 0 {
		return nil, "", savedSweep
	}
	body, err := read(base + ".html")
	if err != nil {
		return nil, "", readVerdict(err)
	}
	if len(body) != meta.Bytes || meta.Sum == "" || bodySum(body, meta.Live) != meta.Sum {
		return nil, "", savedSweep
	}
	entry := &cachedPage{body: body, nonce: meta.Nonce, status: meta.Status, headers: meta.Headers, storedAt: time.UnixMilli(meta.StoredAt), tags: meta.Tags, declaredQuery: meta.DeclaredQuery}
	if meta.Until != 0 {
		entry.until = time.UnixMilli(meta.Until)
	}
	if len(meta.Live) > 0 {
		live, err := readLive([]byte(meta.Live), len(body))
		if err != nil {
			return nil, "", savedSweep
		}
		entry.live = live
	}
	entry.compress(entry.header("Content-Type"))
	return entry, meta.Key, savedLoad
}

// readOnceFree waits a moment for a file another process holds, as a virus
// scanner on Windows does with one just written: left for the next boot, a
// page it was reading stayed out of the cache for this whole process
func readOnceFree(name string) ([]byte, error) {
	// ERROR_SHARING_VIOLATION; on the others 32 is EPIPE, which no file gives
	const held = syscall.Errno(32)
	for tries := 0; ; tries++ {
		b, err := os.ReadFile(name)
		if err == nil || tries == 10 || !errors.Is(err, held) {
			return b, err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// a half that is gone makes a pair that will never be whole again; any other
// read error says something about this moment, not about the pair
func readVerdict(err error) savedVerdict {
	if os.IsNotExist(err) {
		return savedSweep
	}
	return savedUnreadable
}

// buildIDFromInventory keys the persisted copies to the build that rendered
// them: every borgo build records its own id, and every copy an older one
// rendered is swept at boot. The hashed names alone were the key, and a
// build that changed only a loader - stripped from every client chunk -
// kept serving the old build's pages (found by hunt 3).
func buildIDFromInventory(outputs buildOutputs) string {
	names := make([]string, 0, len(outputs.sizes))
	for name := range outputs.sizes {
		names = append(names, name)
	}
	sort.Strings(names)
	h := sha256.New()
	io.WriteString(h, outputs.build)
	io.WriteString(h, ";")
	for _, name := range names {
		io.WriteString(h, name)
		io.WriteString(h, "=")
		io.WriteString(h, strconv.FormatInt(outputs.sizes[name], 10))
		io.WriteString(h, ";")
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// --- the process-wide instance, for Revalidate and RevalidateTag ------------

var (
	frontIsrMu sync.RWMutex
	frontIsr   *isr
)

func setFrontIsr(i *isr) {
	frontIsrMu.Lock()
	frontIsr = i
	frontIsrMu.Unlock()
}

func localIsr() *isr {
	frontIsrMu.RLock()
	defer frontIsrMu.RUnlock()
	return frontIsr
}
