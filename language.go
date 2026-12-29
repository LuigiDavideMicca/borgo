package borgo

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
)

// The language of a request, for an app whose i18n.ts chooses it per request
// instead of by the address (localePrefix: "never"): what the app's own
// middleware said with SetLanguage - the language of a signed-in user's
// settings, say - else the cookie i18n.ts names, else Accept-Language, else
// the default language. Decided here, once, and stated to the render service
// in one header, so a loader, a cached page's copy and a Go handler a loader
// calls read the same language.
const languageHeader = "X-Borgo-Language"

// languageRules is what the render service declares of i18n.ts with the
// route table, when the language is chosen per request: nil otherwise, and
// then Language is "" and the front states nothing.
type languageRules struct {
	languages []string
	def       string
	cookie    string
}

// parseLanguageRules reads the "i18n" member of what ROUTES_PATH answers.
// Anything malformed is no rules at all, never a partial set: a language the
// front chose from half a list would be a language the render service refuses.
func parseLanguageRules(raw []byte) *languageRules {
	var parsed struct {
		I18n *struct {
			Languages       []string `json:"languages"`
			DefaultLanguage string   `json:"defaultLanguage"`
			Cookie          string   `json:"cookie"`
		} `json:"i18n"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.I18n == nil {
		return nil
	}
	languages := policyLanguages(parsed.I18n.Languages)
	if len(languages) == 0 || len(languages) != len(parsed.I18n.Languages) {
		return nil
	}
	def := strings.ToLower(parsed.I18n.DefaultLanguage)
	if matchLanguage(def, languages) != def {
		return nil
	}
	cookie := parsed.I18n.Cookie
	if cookie != "" && !headerToken(cookie) {
		return nil
	}
	return &languageRules{languages: languages, def: def, cookie: cookie}
}

// acceptedLanguage is the first language of the rules a header asks for, or
// "" when it asks for none of them: negotiateLanguage without its fallback,
// since here the default is the rules', not the first of the list.
func acceptedLanguage(accept string, languages []string) string {
	if accept == "" {
		return ""
	}
	// a tag no language of the list can match, appended last: negotiateLanguage
	// answers languages[0] only when nothing matched, and this tells the two apart
	const none = "zz-none"
	got := negotiateLanguage(accept, append([]string{none}, languages...))
	if got == none {
		return ""
	}
	return got
}

// decide is the order the docs promise: the app's word, the cookie, the
// browser, the default. Each candidate is matched against the rules' list
// and only a string of that list is ever returned.
func (rules *languageRules) decide(explicit, cookie, accept string) string {
	for _, tag := range []string{explicit, cookie} {
		if tag = strings.ToLower(strings.TrimSpace(tag)); tag != "" && languageTag(tag) {
			if match := matchLanguage(tag, rules.languages); match != "" {
				return match
			}
		}
	}
	if match := acceptedLanguage(accept, rules.languages); match != "" {
		return match
	}
	return rules.def
}

type requestLanguageKey struct{}

// languageMemo is the request's language, decided the first time it is
// asked for, from the request as it reached the door
type languageMemo struct {
	once     sync.Once
	rules    func() *languageRules
	explicit string
	// the Cookie lines as they came: the one i18n.ts names is read from them
	// when the rules are, since its name is theirs
	cookies []string
	accept  string
	// stated: what the render service restated on the internal listener, or
	// a cached page's copy; final, not decided again
	stated bool
	value  string
	// whether the rules were there to decide with: a cookie then shapes the answer
	ruled bool
}

func (m *languageMemo) get() string {
	m.once.Do(func() {
		if m.stated {
			return
		}
		var rules *languageRules
		if m.rules != nil {
			rules = m.rules()
		}
		if rules == nil {
			return
		}
		m.ruled = rules.cookie != ""
		cookie := ""
		if rules.cookie != "" && len(m.cookies) > 0 {
			jar := &http.Request{Header: http.Header{"Cookie": m.cookies}}
			if c, err := jar.Cookie(rules.cookie); err == nil {
				cookie = c.Value
			}
		}
		m.value = rules.decide(m.explicit, cookie, m.accept)
	})
	return m.value
}

func languageMemoOf(r *http.Request) *languageMemo {
	m, _ := r.Context().Value(requestLanguageKey{}).(*languageMemo)
	return m
}

// withLanguage is the door's: what the decision will read, taken from the
// request as it came, before a middleware or the cache rewrites a header
func withLanguage(r *http.Request, rules func() *languageRules) *http.Request {
	m := &languageMemo{rules: rules, accept: r.Header.Get("Accept-Language"), cookies: append([]string(nil), r.Header.Values("Cookie")...)}
	if len(m.accept) > acceptLanguageLimit {
		m.accept = m.accept[:acceptLanguageLimit]
	}
	return r.WithContext(context.WithValue(r.Context(), requestLanguageKey{}, m))
}

// withStatedLanguage is the internal listener's: the render service restates
// the language of the page whose loader calls the api, and nothing is
// decided again here
func withStatedLanguage(r *http.Request) *http.Request {
	stated := strings.ToLower(r.Header.Get(languageHeader))
	r.Header.Del(languageHeader)
	// one of the rules' languages, or nothing: Language promises one of them,
	// and an app without the rules has no language to state
	if rules := languageRulesFor(r); rules == nil || !slices.Contains(rules.languages, stated) {
		stated = ""
	}
	return r.WithContext(context.WithValue(r.Context(), requestLanguageKey{}, &languageMemo{stated: true, value: stated}))
}

// withChosenLanguage fixes the request's language: the copy of a cached page
// a visitor is served is in one of that page's languages, and the render
// that answers them must be told that one
func withChosenLanguage(r *http.Request, language string) *http.Request {
	m := &languageMemo{stated: true, value: language}
	if prev := languageMemoOf(r); prev != nil {
		prev.get()
		m.ruled = prev.ruled
	}
	return r.WithContext(context.WithValue(r.Context(), requestLanguageKey{}, m))
}

// SetLanguage is the app's choice of language for this request - the one
// a signed-in user picked in their settings, read from the session by
// api/middleware.go - and comes before the cookie and Accept-Language. It is
// one of i18n.ts's languages, or the same language of another region; any
// other is ignored and the next source decides. New in 1.4:
// it means something in an app whose i18n.ts has localePrefix: "never", and
// nothing elsewhere, where the address says the language.
//
//	if s, ok := borgo.GetSession[Session](r); ok && s.Lang != "" {
//		r = borgo.SetLanguage(r, s.Lang)
//	}
func SetLanguage(r *http.Request, tag string) *http.Request {
	m := &languageMemo{explicit: tag}
	if prev := languageMemoOf(r); prev != nil {
		if prev.stated {
			// the internal listener's statement is the page's, and final
			return r
		}
		m.rules, m.cookies, m.accept = prev.rules, prev.cookies, prev.accept
	}
	return r.WithContext(context.WithValue(r.Context(), requestLanguageKey{}, m))
}

// Language is the language a page is rendered in, for an app whose i18n.ts
// chooses it per request (localePrefix: "never"): what SetLanguage said,
// else the cookie i18n.ts names, else the first of the browser's
// Accept-Language the app has, else i18n.ts's default. A handler a loader
// calls reads the language of the loader's page. "" in an app without such
// an i18n.ts, and before the front has read the route table. New in 1.4.
func Language(r *http.Request) string {
	noteRead(r.Context(), "language")
	if m := languageMemoOf(r); m != nil {
		return m.get()
	}
	return ""
}

// copyLanguage is the copy of a page kept in several languages a request is
// served: the language decided for it when the page has that one, else what
// the browser asks for among the page's own, as it was before 1.4
func copyLanguage(r *http.Request, languages []string) string {
	if len(languages) == 0 {
		return ""
	}
	if decided := Language(r); decided != "" {
		if match := matchLanguage(decided, languages); match != "" {
			return match
		}
	}
	return negotiateLanguage(r.Header.Get("Accept-Language"), languages)
}

// languageVariesOnCookie says whether a page's language may depend on the
// cookie i18n.ts names: a cache further out must not hand one visitor's
// language to another who chose differently. Such a page is never kept by a
// cdn: it has more than one language, which keeps it out of any edge share
// (a cdn keys on neither Cookie nor Accept-Language, whatever Vary says), and
// one that keeps a single copy for all of them is never cached at all
// (isrPolicyTable). Whatever decides edge sharing must keep both true
func languageVariesOnCookie(r *http.Request) bool {
	m := languageMemoOf(r)
	if m == nil {
		return false
	}
	m.get()
	return m.ruled
}

// liveLanguageRules is what the front holds of the rules: the latest route
// table's, swapped whole when the render service restarts with another
type liveLanguageRules struct {
	p atomic.Pointer[languageRules]
	// a build that is not the one being served tells the process nothing
	aside atomic.Bool
}

func (l *liveLanguageRules) store(raw []byte) {
	rules := parseLanguageRules(raw)
	l.p.Store(rules)
	// not while one build takes the place of another (reload.go)
	frontIsrMu.RLock()
	defer frontIsrMu.RUnlock()
	if !l.aside.Load() {
		processLanguageRules.Store(rules)
	}
}

// the rules of the latest route table, for the internal listener, which
// believes a stated language only when it is one of them
var processLanguageRules atomic.Pointer[languageRules]

// the rules borgo export names in BORGO_EXPORT_I18N for the plain api it runs
// on loopback for its loaders, under localePrefix "never": no front decides a
// language there, so the api believes the one the export's render service
// states - the language every page of the run is written in - or the default.
// nil everywhere else, where the header is dropped as before
var exportLanguageRules atomic.Pointer[languageRules]

// withExportLanguage fixes the language of a request to the export's api
func withExportLanguage(r *http.Request, rules *languageRules) *http.Request {
	stated := strings.ToLower(r.Header.Get(languageHeader))
	if !slices.Contains(rules.languages, stated) {
		stated = rules.def
	}
	return r.WithContext(context.WithValue(r.Context(), requestLanguageKey{}, &languageMemo{stated: true, value: stated}))
}

func (l *liveLanguageRules) load() *languageRules {
	if l == nil {
		return nil
	}
	return l.p.Load()
}
