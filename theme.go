package borgo

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
)

// The look of a page, in an app with theme.ts: its theme, and one value of
// each axis the app adds. What the visitor chose is kept in cookies -
// borgo_theme, and borgo_theme_density for an axis named density - which the
// render paints <html> from and the page cache picks a copy by; SetTheme puts
// the app's own choice in their place.

// themeRules is what the render service declares of theme.ts with the route
// table: the words a cookie or SetTheme may say. Nil in an app without the file.
type themeRules struct {
	def    string
	themes []string
	axes   []themeAxis
}

// themeAxis is one axis of theme.ts, its default the first value
type themeAxis struct {
	Name   string   `json:"name"`
	Values []string `json:"values"`
}

// maxLooks is theme.ts's bound on the looks of one page, MAX_LOOKS there: the
// build refuses more, and a table that says more is not believed
const maxLooks = 32

// builtinThemes is the set of a table that names a page's theme and no rules
var builtinThemes = &themeRules{themes: []string{"light", "dark", "system"}}

// themeWord is the grammar of every name in theme.ts: each ends in a cookie,
// an attribute and a key of the cache, so none may hold a separator of either
func themeWord(s string) bool {
	if s == "" || len(s) > 32 || s[0] < 'a' || s[0] > 'z' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return false
		}
	}
	return true
}

// parseThemeRules reads the "theme" member of what ROUTES_PATH answers, whole
// or not at all, as parseLanguageRules does.
func parseThemeRules(raw []byte) *themeRules {
	var parsed struct {
		Theme *struct {
			Default string      `json:"default"`
			Themes  []string    `json:"themes"`
			Axes    []themeAxis `json:"axes"`
		} `json:"theme"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.Theme == nil {
		return nil
	}
	rules := &themeRules{def: parsed.Theme.Default, themes: parsed.Theme.Themes, axes: parsed.Theme.Axes}
	looks := len(rules.themes)
	if !slices.Contains(rules.themes, rules.def) || slices.ContainsFunc(rules.themes, func(s string) bool { return !themeWord(s) }) {
		return nil
	}
	for _, axis := range rules.axes {
		looks *= len(axis.Values)
		if looks == 0 || looks > maxLooks || !themeWord(axis.Name) || slices.ContainsFunc(axis.Values, func(s string) bool { return !themeWord(s) }) {
			return nil
		}
	}
	return rules
}

// themePart is the theme, or one axis: its cookie and the words it takes
type themePart struct {
	axis, cookie, def string
	words             []string
}

func (rules *themeRules) parts(def string) []themePart {
	parts := make([]themePart, 1, 1+len(rules.axes))
	parts[0] = themePart{cookie: themeCookie, def: def, words: rules.themes}
	for _, axis := range rules.axes {
		parts = append(parts, themePart{axis: axis.Name, cookie: themeCookie + "_" + axis.Name, def: axis.Values[0], words: axis.Values})
	}
	return parts
}

// asked is the word of this part a request is painted in: its cookie's, or
// the default for no cookie and for a word theme.ts does not have
// (themeFromCookie in theme.ts reads it the same)
func (p themePart) asked(r *http.Request) string {
	if c, err := r.Cookie(p.cookie); err == nil && slices.Contains(p.words, c.Value) {
		return c.Value
	}
	return p.def
}

// pageTheme is which copy of a themed page this visitor is served: the words
// of their cookies that are not the default - "dark", "density=compact",
// "dark density=compact" - and "" for the default's copy. Words of theme.ts,
// never the visitor's string.
func pageTheme(r *http.Request, policy *isrPolicy) string {
	if policy.theme == "" {
		return ""
	}
	rules := policy.themes
	if rules == nil {
		rules = builtinThemes
	}
	// what nearly every request of a plain theme.ts is: nothing to allocate
	if len(rules.axes) == 0 {
		if word := (themePart{cookie: themeCookie, def: policy.theme, words: rules.themes}).asked(r); word != policy.theme {
			return word
		}
		return ""
	}
	var said []string
	for _, p := range rules.parts(policy.theme) {
		word := p.asked(r)
		switch {
		case word == p.def:
		case p.axis == "":
			said = append(said, word)
		default:
			said = append(said, p.axis+"="+word)
		}
	}
	return strings.Join(said, " ")
}

// lookCookies is the Cookie header a copy is rendered with, from what
// pageTheme named it
func lookCookies(look string) string {
	said := strings.Split(look, " ")
	for i, word := range said {
		if strings.Contains(word, "=") {
			said[i] = themeCookie + "_" + word
		} else {
			said[i] = themeCookie + "=" + word
		}
	}
	return strings.Join(said, "; ")
}

type requestThemeKey struct{}

// what SetTheme said for a request, in order: "dark", "density=compact"
type themeChoice struct {
	said []string
	// the Set-Cookie lines that make the browser keep it, once the front has
	// read it: on the answer only where the answer is that visitor's alone
	keep []string
}

func themeChoiceOf(r *http.Request) *themeChoice {
	c, _ := r.Context().Value(requestThemeKey{}).(*themeChoice)
	return c
}

// SetTheme is the app's choice of theme for the page this request asks for -
// the one a signed-in user picked in their settings, read from the session by
// api/middleware.go - and comes before the visitor's cookie, which it
// replaces: the page is painted in it from the first byte, cached or not, and
// the browser keeps it for the pages after. It is one of the themes of
// theme.ts, its own included; axes are its axes, "density=compact" each.
// What theme.ts does not have is ignored, "" too, and the cookie decides.
// New in 1.6: it means something for a page of an app with theme.ts, and
// nothing elsewhere.
//
//	if s, ok := borgo.GetSession[Session](r); ok {
//		r = borgo.SetTheme(r, s.Theme, "density="+s.Density)
//	}
func SetTheme(r *http.Request, theme string, axes ...string) *http.Request {
	c := &themeChoice{}
	if prev := themeChoiceOf(r); prev != nil {
		c.said = slices.Clone(prev.said)
	}
	c.said = append(append(c.said, theme), axes...)
	return r.WithContext(context.WithValue(r.Context(), requestThemeKey{}, c))
}

// of is the last word said for a part that theme.ts has, "" for none
func (c *themeChoice) of(p themePart) string {
	chosen := ""
	for _, said := range c.said {
		axis, word, isAxis := strings.Cut(said, "=")
		if !isAxis {
			axis, word = "", said
		}
		if axis == p.axis && isAxis == (p.axis != "") && slices.Contains(p.words, word) {
			chosen = word
		}
	}
	return chosen
}

// inChosenTheme is the request as SetTheme left it to be painted: its Cookie
// header says the app's choice in place of the visitor's, so the cache, the
// render and its loaders all read the one, and the Set-Cookie lines that keep
// it are left with the request, for keepTheme to write. The request is
// untouched when nothing was said or the cookies already say it.
func inChosenTheme(r *http.Request, rules *themeRules) *http.Request {
	c := themeChoiceOf(r)
	if c == nil || rules == nil {
		return r
	}
	var replaced, cookies, keep []string
	for _, p := range rules.parts(rules.def) {
		word := c.of(p)
		if word == "" || word == p.asked(r) {
			continue
		}
		replaced = append(replaced, p.cookie)
		cookies = append(cookies, p.cookie+"="+word)
		secure, _ := sessionSecure()
		keep = append(keep, (&http.Cookie{Name: p.cookie, Value: word, Path: "/", MaxAge: themeMaxAge, SameSite: http.SameSiteLaxMode, Secure: secure}).String())
	}
	if len(replaced) == 0 {
		return r
	}
	var kept []string
	for _, line := range r.Header.Values("Cookie") {
		for _, part := range strings.Split(line, ";") {
			name, _, _ := strings.Cut(part, "=")
			if part = strings.TrimSpace(part); part != "" && !slices.Contains(replaced, strings.TrimSpace(name)) {
				kept = append(kept, part)
			}
		}
	}
	painted := r.WithContext(context.WithValue(r.Context(), requestThemeKey{}, &themeChoice{said: c.said, keep: keep}))
	painted.Header = r.Header.Clone()
	painted.Header.Set("Cookie", strings.Join(append(kept, cookies...), "; "))
	return painted
}

// a year, THEME_MAX_AGE in theme.ts
const themeMaxAge = 31_536_000

// keepTheme writes what inChosenTheme left on the answer, unless a cache
// further out may keep that answer: one person's theme would go with it
func keepTheme(h http.Header, r *http.Request) {
	c := themeChoiceOf(r)
	if c == nil || len(c.keep) == 0 {
		return
	}
	cache := strings.ToLower(strings.Join(h.Values("Cache-Control"), ","))
	if !strings.Contains(cache, "no-store") && !strings.Contains(cache, "private") {
		return
	}
	for _, line := range c.keep {
		h.Add("Set-Cookie", line)
	}
}
