package borgo

import (
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// a page that says which theme its render was handed: what theme.ts's
// render reads off the cookie
func themePage(r *http.Request) (int, http.Header, string) {
	h := http.Header{}
	h.Set("Content-Type", "text/html; charset=utf-8")
	return 200, h, "<html>cookie: [" + r.Header.Get("Cookie") + "]</html>"
}

func TestIsrKeepsOneCopyPerTheme(t *testing.T) {
	render, n := countingRenderer(themePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, theme: "system"}

	// nobody chose: the default's copy, rendered with no cookie at all
	w, _ := serve(t, i, policy, "/about")
	if w.Header().Get(cacheStateHeader) != "miss" || w.Body.String() != "<html>cookie: []</html>" {
		t.Fatalf("no cookie: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	if !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Cookie") {
		t.Errorf("the default's copy does not say it varies by the cookie: %v", w.Header())
	}
	// a visitor who chose dark is served the dark copy, and the session
	// and every other cookie they carry never reach the render
	w, _ = serve(t, i, policy, "/about", "Cookie", "borgo_session=secret; borgo_theme=dark; other=1")
	if w.Header().Get(cacheStateHeader) != "miss" || w.Body.String() != "<html>cookie: [borgo_theme=dark]</html>" {
		t.Fatalf("dark: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	w, _ = serve(t, i, policy, "/about", "Cookie", "borgo_theme=dark")
	if w.Header().Get(cacheStateHeader) != "hit" || w.Body.String() != "<html>cookie: [borgo_theme=dark]</html>" {
		t.Errorf("a second dark visitor: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	// light is a copy of its own; the default named outright is the default's
	w, _ = serve(t, i, policy, "/about", "Cookie", "borgo_theme=light")
	if w.Body.String() != "<html>cookie: [borgo_theme=light]</html>" {
		t.Errorf("light: %q", w.Body.String())
	}
	w, _ = serve(t, i, policy, "/about", "Cookie", "borgo_theme=system")
	if w.Header().Get(cacheStateHeader) != "hit" || w.Body.String() != "<html>cookie: []</html>" {
		t.Errorf("system named: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	if got := atomic.LoadInt32(n); got != 3 {
		t.Errorf("rendered %d times for three themes", got)
	}
}

// what a visitor writes in the cookie picks among three copies and goes no
// further: never a fourth copy, never into the render as they wrote it
func TestIsrThemeCookieIsOneOfThreeWords(t *testing.T) {
	render, n := countingRenderer(themePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, theme: "dark"}
	for _, cookie := range []string{
		"borgo_theme=sepia",
		"borgo_theme=dark%0d%0aX-Evil: 1",
		"borgo_theme=" + strings.Repeat("d", 4000),
		"borgo_theme=DARK",
		"borgo_theme=",
		"borgo_theme=dark", // the default itself
		"theme=light",
	} {
		w, _ := serve(t, i, policy, "/about", "Cookie", cookie)
		if w.Body.String() != "<html>cookie: []</html>" {
			t.Errorf("Cookie %q reached the render as %q", cookie, w.Body.String())
		}
	}
	if got := atomic.LoadInt32(n); got != 1 {
		t.Errorf("rendered %d times: a visitor's spelling made copies", got)
	}
	// the first borgo_theme is the one, as theme.ts reads it
	w, _ := serve(t, i, policy, "/about", "Cookie", "borgo_theme=light; borgo_theme=system")
	if w.Body.String() != "<html>cookie: [borgo_theme=light]</html>" {
		t.Errorf("two cookies: %q", w.Body.String())
	}
}

// a page of an app without theme.ts, or a site file, is one copy whatever
// the cookie says, and says nothing about cookies
func TestIsrAPageWithoutThemeIsToldNothing(t *testing.T) {
	render, n := countingRenderer(themePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true}
	for _, cookie := range []string{"", "borgo_theme=dark", "borgo_theme=light"} {
		w, _ := serve(t, i, policy, "/about", "Cookie", cookie)
		if w.Body.String() != "<html>cookie: []</html>" || strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Cookie") {
			t.Errorf("Cookie %q: %q %v", cookie, w.Body.String(), w.Header())
		}
	}
	if got := atomic.LoadInt32(n); got != 1 {
		t.Errorf("rendered %d times for a page without themes", got)
	}
}

// an invalidation names a page, not one of its copies: every theme and
// every language of it goes
func TestIsrInvalidationDropsEveryTheme(t *testing.T) {
	render, _ := countingRenderer(themePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, tags: []string{"posts"}, theme: "system", languages: []string{"en", "it"}}
	fill := func() {
		for _, accept := range []string{"en", "it"} {
			for _, cookie := range []string{"", "borgo_theme=dark", "borgo_theme=light"} {
				serve(t, i, policy, "/about", "Accept-Language", accept, "Cookie", cookie)
			}
		}
	}
	fill()
	if got := i.invalidatePath("/about"); got != 6 {
		t.Errorf("by path: dropped %d of 6 copies", got)
	}
	fill()
	if got := i.invalidateTag("posts"); got != 6 {
		t.Errorf("by tag: dropped %d of 6 copies", got)
	}
}

func TestThemeKeyKeepsThePathAndTheLanguage(t *testing.T) {
	r, _ := http.NewRequest("GET", "http://app.test/docs/intro?x=1", nil)
	plain := cacheKey(r, false)
	both := themeKey(languageKey(plain, "it"), "dark")
	if keyTheme(both) != "dark" || keyLanguage(both) != "it" || keyTheme(plain) != "" || keyTheme(languageKey(plain, "it")) != "" {
		t.Fatalf("keys: %q", both)
	}
	if keyPath(both) != keyPath(plain) || !pathMatchesKey("/docs/intro", both) || !pathMatchesKey("/docs/*", both) {
		t.Errorf("an invalidation by path does not read the key of a theme's copy")
	}
	if label := keyLabel(both); !strings.Contains(label, "app.test/docs/intro") || !strings.Contains(label, "[it, dark]") || strings.ContainsAny(label, "\x00\x01\x02") {
		t.Errorf("label %q", label)
	}
	if label := keyLabel(themeKey(plain, "light")); !strings.Contains(label, "[light]") {
		t.Errorf("label %q", label)
	}
	// a copy for any host is one too
	anyHost := themeKey(cacheKey(r, true), "dark")
	if keyTheme(anyHost) != "dark" || keyPath(anyHost) != keyPath(plain) {
		t.Errorf("any host: %q", anyHost)
	}
	// no host can spell a theme
	r.Host = "app.test\x02dark"
	if got := keyTheme(cacheKey(r, false)); got != "" {
		t.Errorf("a host chose a theme: %q", got)
	}
}

func TestIsrPolicyTableReadsTheTheme(t *testing.T) {
	_, entries, err := parsePolicyTable([]byte(`{"boot":1,"routes":[
		{"pattern":"/about","seconds":300,"tags":[],"theme":"system"},
		{"pattern":"/news","seconds":300,"tags":[],"theme":"sepia"},
		{"pattern":"/plain","seconds":300,"tags":[]}]}`))
	if err != nil || len(entries) != 3 {
		t.Fatalf("parse: %v %d", err, len(entries))
	}
	if p, _ := matchPolicy(entries, "/about"); p == nil || p.theme != "system" {
		t.Errorf("/about: %+v", p)
	}
	if p, _ := matchPolicy(entries, "/news"); p == nil || p.theme != "" {
		t.Errorf("a theme that is none of the three is no theme: %+v", p)
	}
	if p, _ := matchPolicy(entries, "/plain"); p == nil || p.theme != "" {
		t.Errorf("/plain: %+v", p)
	}
}

// theme and language compose: a copy per language and per theme, rendered
// with both told, and no more than three themes of each language however
// many spellings visitors send
func TestIsrThemeTimesLanguageIsBounded(t *testing.T) {
	render, n := countingRenderer(func(r *http.Request) (int, http.Header, string) {
		h := http.Header{}
		h.Set("Content-Type", "text/html; charset=utf-8")
		return 200, h, "<html>" + r.Header.Get("Accept-Language") + "|" + r.Header.Get("Cookie") + "</html>"
	})
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, theme: "system", languages: []string{"en", "it"}}
	for _, accept := range []string{"en", "it", "it-IT", "de"} {
		for _, cookie := range []string{"", "borgo_theme=dark", "borgo_theme=light", "borgo_theme=system", "borgo_theme=sepia", "borgo_theme=dark; x=1"} {
			w, _ := serve(t, i, policy, "/about", "Accept-Language", accept, "Cookie", cookie)
			lang := map[string]string{"en": "en", "it": "it", "it-IT": "it", "de": "en"}[accept]
			theme := map[string]string{"borgo_theme=dark": "borgo_theme=dark", "borgo_theme=light": "borgo_theme=light", "borgo_theme=dark; x=1": "borgo_theme=dark"}[cookie]
			if want := "<html>" + lang + "|" + theme + "</html>"; w.Body.String() != want {
				t.Errorf("%q %q: %q, want %q", accept, cookie, w.Body.String(), want)
			}
		}
	}
	if got := atomic.LoadInt32(n); got != 6 {
		t.Errorf("rendered %d copies for two languages and three themes", got)
	}
}

// the three words alone, for what is held to an app with a plain theme.ts
func isTheme(s string) bool { return slices.Contains(builtinThemes.themes, s) }
