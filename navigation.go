package borgo

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// The front's part of a navigation by data (docs/design/navigation-format.md,
// section 4): `?__borgo=nav` with the header X-Borgo-Nav is the fourth thing a
// page's address can be asked for, beside the document, its props and the note
// of a view. The render service answers it; what is decided here is who may
// ask, under which name a shared answer is kept, and what a moved address says.
//
// Everything in this file is asked only while the render service says that it
// answers navigations: without that, the name means nothing to either process
// and the request is for the document, as it always was. Which of the two it
// is belongs to a build and not to the process: beside the one that is served
// stand the one that is being made ready and the one that ends (reload.go),
// and each reads it in the table of its own pages.

const (
	navigationDoor   = "nav"
	navigationHeader = "X-Borgo-Nav"
	navigationWho    = "X-Borgo-Who"
	// on a shared render, which only the page cache asks for: why this answer
	// is not to be kept
	navigationPrivateHeader = "X-Borgo-Nav-Private"
	navigationType          = "application/x-borgo-nav; charset=utf-8"
	navigationBuildParam    = "__borgo_build"
	// the format's number: NAVIGATION_FORMAT in navigation-build.ts
	navigationFormat = 1
)

func parseNavigation(raw []byte) bool {
	var said struct {
		Navigation bool `json:"navigation"`
	}
	return json.Unmarshal(raw, &said) == nil && said.Navigation
}

// queryName is the first value of a name in a query as the render service
// reads it (URLSearchParams): names and values decoded, a pair that does not
// decode taken as written, and ";" no separator, which net/url drops the pair for.
func queryName(raw, name string) string {
	if raw == "" || (!strings.Contains(raw, "__borgo") && !strings.Contains(raw, "%")) {
		return ""
	}
	for _, pair := range strings.Split(raw, "&") {
		key, value, _ := strings.Cut(pair, "=")
		if decoded, err := url.QueryUnescape(key); err == nil {
			key = decoded
		}
		if key != name {
			continue
		}
		if decoded, err := url.QueryUnescape(value); err == nil {
			value = decoded
		}
		return value
	}
	return ""
}

type navigationAskedKey struct{}

// asksNavigation: the request is for the answer to a navigation, of a build
// that gives them. Decided at the door (navigates), and true to the end of the
// request whatever is served meanwhile
func asksNavigation(r *http.Request) bool {
	on, _ := r.Context().Value(navigationAskedKey{}).(bool)
	return on
}

func withNavigation(r *http.Request, on bool) *http.Request {
	if on == asksNavigation(r) {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), navigationAskedKey{}, on))
}

// navigates marks a request that asks for an answer, where the table of this
// front's pages says that its render service gives them. The first request may
// be one: the table is read for it
func (f *front) navigates(r *http.Request) *http.Request {
	on := false
	if f.policies != nil && queryName(r.URL.RawQuery, "__borgo") == navigationDoor {
		t, ok := f.policies.routes()
		on = ok && t.navigation
	}
	return withNavigation(r, on)
}

// navigationServed: the build that is served answers navigations
func navigationServed() bool {
	p := frontPolicies.Load()
	if p == nil {
		return false
	}
	t := p.current.Load()
	return t != nil && t.navigation
}

// documentReasons is every word a tab has for loading a document where it had
// asked for data, or would have (section 6 of the format): of the router, of
// the server's load line, of the reader's refusals. Any other word
// is refused: a header is anybody's to write, and a label is kept as long as
// the process.
var documentReasons = strings.Fields("cold address network answer elsewhere over " +
	"build hydrate entry element raw limit error " +
	"utf8 json frame order version token truncated count node template holes value key name attribute url html number slot component csp csrf props moved")

type documentCounter struct {
	mu   sync.Mutex
	seen map[string]int64
}

var navigationDocuments documentCounter

func (c *documentCounter) count(why string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.seen == nil {
		c.seen = map[string]int64{}
	}
	c.seen[why]++
}

func (c *documentCounter) write(b *strings.Builder) {
	c.mu.Lock()
	defer c.mu.Unlock()
	// (a counter that has counted stays: a build without them may be served next)
	if len(c.seen) == 0 && !navigationServed() {
		return
	}
	b.WriteString("# HELP borgo_navigation_documents_total navigations of a tab that loaded a document where data could have done, by why\n# TYPE borgo_navigation_documents_total counter\n")
	for _, why := range slices.Sorted(maps.Keys(c.seen)) {
		fmt.Fprintf(b, "borgo_navigation_documents_total{reason=%q} %d\n", why, c.seen[why])
	}
}

// refuseNavigation answers who may not ask: before a cache is read or a page
// drawn. A browser that opens the address, a link to it, an image, a script
// and a cache that fetches it send no header; a page of another site that
// writes one is asked for first by its browser (a preflight nothing here
// grants), and is refused by the browser's own word where the app grants it.
func refuseNavigation(w http.ResponseWriter, r *http.Request) bool {
	h := w.Header()
	status, said := 0, ""
	// a tab that loads a document instead says why, and is told nothing
	site := r.Header.Get("Sec-Fetch-Site")
	if why := r.Header.Get(navigationHeader); slices.Contains(documentReasons, why) && (site == "" || site == "same-origin") && r.Method == http.MethodGet {
		navigationDocuments.count(why)
		if l := labelOf(r); l != nil {
			l.kind = kindOther
		}
		answersAlone(h)
		h.Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		status, said = http.StatusMethodNotAllowed, "a navigation is asked for with GET\n"
		h.Set("Allow", "GET, HEAD")
	} else if r.Header.Get(navigationHeader) != "1" || (site != "" && site != "same-origin") {
		status, said = http.StatusBadRequest, "this address is asked for by borgo's own navigation, and is no page\n"
	}
	if status == 0 {
		return false
	}
	answersAlone(h)
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		fmt.Fprint(w, said)
	}
	return true
}

// sayWho names the visitor an answer is for, so that the tab changes the page
// on screen into it only where that page was the same visitor's, and draws it
// anew otherwise: after a sign-in, a sign-out, another account. A name nobody
// can read anything from, and the same whether the answer is drawn for them or
// kept for everybody: it is said here, of the request, and is in no copy.
//
// It is the session as it is written: a renewal keeps the name, and a session
// that holds something else has another one. CheckSession is not asked, which
// may read a store: what it refuses is refused by the page itself. Who the
// app's middleware says the request is, by WithSession, comes before a cookie.
// An app with sessions of its own that says nothing has one name for all.
func sayWho(h http.Header, r *http.Request) {
	h.Del(navigationWho)
	data, as := sessionAs(r)
	if !as {
		envelope, _ := verifiedEnvelope(r)
		data = envelope.Data
	}
	t := tenant.From(r.Context())
	if len(data) == 0 && t == nil {
		return
	}
	name := hmac.New(sha256.New, []byte("navigation "+os.Getenv("SESSION_SECRET")))
	if t != nil {
		name.Write([]byte(t.ID))
	}
	name.Write([]byte{0})
	name.Write(data)
	h.Set(navigationWho, hex.EncodeToString(name.Sum(nil)[:9]))
}

// answersAlone takes off what the app's middleware had said of caches for the
// page: an answer has a word of its own on them, and beside another one a
// cache would choose.
func answersAlone(h http.Header) {
	for _, name := range []string{"Cache-Control", "Cdn-Cache-Control", "Cloudflare-Cdn-Cache-Control", "Surrogate-Control", "Expires", "Etag", "Last-Modified", "Content-Type"} {
		h.Del(name)
	}
}

// navigationKey is what a request for an answer says beside the page's own
// query, in one spelling, as propsQuery says it of props: the build it is
// drawn for, and the version of the messages the tab holds.
func navigationKey(raw string) []string {
	key := []string{"__borgo=" + navigationDoor, navigationBuildParam + "=" + url.QueryEscape(queryName(raw, navigationBuildParam))}
	if held := queryName(raw, heldMessagesParam); held != "" {
		key = append(key, heldMessagesParam+"="+url.QueryEscape(held))
	}
	return key
}

// asNavigation marks a shared render as one: the copy is rendered for nobody
// and no header of a visitor's is on it, but it is an answer that is asked for
func asNavigation(anon *http.Request) *http.Request {
	anon.Header.Set(navigationHeader, "1")
	return withNavigation(anon, true)
}

// notTheAnswer is why a shared render is not kept under the name it was asked
// for: an answer kept as a document, or a document as an answer, would be
// given to every visitor who asks for the other. Or the render service said so.
func notTheAnswer(anon *http.Request, h http.Header) string {
	if why := h.Get(navigationPrivateHeader); why != "" {
		return "the answer to a navigation is not shared: " + logText(why, 200)
	}
	if (h.Get("Content-Type") == navigationType) != asksNavigation(anon) {
		return "the render is not what was asked for: a navigation's answer and a document are two things"
	}
	return ""
}

var buildID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// goNavigation sends the visitor of an address that moved elsewhere, in the
// lines of the format. The build is the one the tab says it has: where it is
// sent is so whatever page it shows, and no page is named.
func goNavigation(w http.ResponseWriter, r *http.Request, location string) {
	const letters = "0123456789abcdefghijklmnopqrstuvwxyz"
	var token [8]byte
	rand.Read(token[:])
	for i, b := range token {
		token[i] = letters[int(b)%len(letters)]
	}
	build := queryName(r.URL.RawQuery, navigationBuildParam)
	if !buildID.MatchString(build) {
		build = ""
	}
	kind, what := "go", location
	if !sentTo(location) {
		kind, what = "load", "error"
	}
	h := w.Header()
	answersAlone(h)
	h.Set("Content-Type", navigationType)
	h.Set("Cache-Control", "private, no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("X-Borgo", navigationDoor)
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	lines := json.NewEncoder(w)
	lines.Encode([]any{"borgo", navigationFormat, string(token[:]), build, "", map[string]any{}})
	lines.Encode([]any{kind, string(token[:]), what})
}

// sentTo is where an answer may send a visitor: an address of this site, or an
// http one (goAnswer in navigation-writer.ts). Anything else is for the
// document's own redirect.
func sentTo(location string) bool {
	if strings.IndexFunc(location, func(c rune) bool { return c <= 0x20 || c == '\\' }) >= 0 {
		return false
	}
	if strings.HasPrefix(location, "/") {
		return !strings.HasPrefix(location, "//")
	}
	head := strings.ToLower(location[:min(len(location), 8)])
	return strings.HasPrefix(head, "http://") || head == "https://"
}

// withoutNavigation is the query of the page itself
func withoutNavigation(query string) string {
	var kept []string
	for _, pair := range strings.Split(query, "&") {
		name, _, _ := strings.Cut(pair, "=")
		if decoded, err := url.QueryUnescape(name); err == nil {
			name = decoded
		}
		switch name {
		case "", "__borgo", navigationBuildParam, heldMessagesParam, interceptedFromParam:
			continue
		}
		kept = append(kept, pair)
	}
	return strings.Join(kept, "&")
}
