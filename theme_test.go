package borgo

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const lookRules = `{"default":"hour","themes":["light","dark","system","hour"],"axes":[{"name":"density","values":["comfortable","compact"]},{"name":"contrast","values":["system","more"]}]}`

func TestParseThemeRulesTakesAWholeSetOrNone(t *testing.T) {
	rules := parseThemeRules([]byte(`{"routes":[],"theme":` + lookRules + `}`))
	if rules == nil || rules.def != "hour" || len(rules.themes) != 4 || len(rules.axes) != 2 || rules.axes[1].Name != "contrast" {
		t.Fatalf("read %+v", rules)
	}
	seven := `["a","b","c","d","e","f","g"]`
	for _, raw := range []string{
		`{"routes":[]}`,
		`{"theme":"dark"}`,
		`{"theme":{"default":"sepia","themes":["light","dark","system"]}}`,
		`{"theme":{"default":"dark","themes":["dark","a b"]}}`,
		`{"theme":{"default":"dark","themes":["dark","a\u0002b"]}}`,
		`{"theme":{"default":"dark","themes":["dark"],"axes":[{"name":"a=b","values":["x","y"]}]}}`,
		`{"theme":{"default":"dark","themes":["dark"],"axes":[{"name":"a","values":[]}]}}`,
		`{"theme":{"default":"dark","themes":["dark"],"axes":[{"name":"a","values":["x;y","z"]}]}}`,
		// more looks of one page than the cache should hold
		`{"theme":{"default":"dark","themes":["dark"],"axes":[{"name":"a","values":` + seven + `},{"name":"b","values":` + seven + `}]}}`,
	} {
		if got := parseThemeRules([]byte(raw)); got != nil {
			t.Errorf("%s: read %+v, want none", raw, got)
		}
	}
}

// themedFront is a front over a render service that says which cookies each
// render was handed, with an app middleware that calls SetTheme with what the
// test asks for: the setting of whoever is signed in
func themedFront(t *testing.T, rules string, answer func(http.ResponseWriter, *http.Request)) (http.Handler, *int32) {
	t.Helper()
	var renders int32
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			table := map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/news", "seconds": 60, "tags": []string{}, "theme": "hour"},
				{"pattern": "/inbox", "seconds": nil, "tags": []string{}},
				{"pattern": "/shared", "seconds": nil, "tags": []string{}},
			}}
			if rules != "" {
				table["theme"] = json.RawMessage(rules)
			}
			json.NewEncoder(w).Encode(table)
			return
		}
		atomic.AddInt32(&renders, 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		if answer != nil {
			answer(w, r)
		}
		w.Write([]byte("[" + r.Header.Get("Cookie") + "]"))
	}))
	t.Cleanup(renderer.Close)
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if said := r.Header.Values("X-Test-Look"); len(said) > 0 {
				r = SetTheme(r, said[0], said[1:]...)
			}
			next.ServeHTTP(w, r)
		})
	}}
	u, _ := url.Parse(renderer.URL)
	return newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: newIsr(nil, nil, func(string) {}), app: app}, u, testInternalKey, 5*time.Second), &renders
}

func setCookies(w *httptest.ResponseRecorder) string {
	return strings.Join(w.Header().Values("Set-Cookie"), " | ")
}

func TestSetThemeComesBeforeTheCookieAndIsKeptInIt(t *testing.T) {
	front, _ := themedFront(t, lookRules, nil)
	const kept = "; Path=/; Max-Age=31536000; SameSite=Lax"
	cases := []struct {
		name, cookie string
		look         []string
		body, set    string
	}{
		{"nothing said", "borgo_theme=light", nil, "[borgo_theme=light]", ""},
		{"a browser that never chose", "", []string{"dark"}, "[borgo_theme=dark]", "borgo_theme=dark" + kept},
		{"a browser that chose otherwise, its other cookies left alone", "a=1; borgo_theme=light; b=2", []string{"dark"}, "[a=1; b=2; borgo_theme=dark]", "borgo_theme=dark" + kept},
		{"one that says it already", "borgo_theme=dark", []string{"dark"}, "[borgo_theme=dark]", ""},
		{"back to the default", "borgo_theme=dark", []string{"hour"}, "[borgo_theme=hour]", "borgo_theme=hour" + kept},
		{"the default, for a browser with nothing", "", []string{"hour"}, "[]", ""},
		{"a theme there is not", "borgo_theme=light", []string{"sepia"}, "[borgo_theme=light]", ""},
		{"a word that would split a header", "borgo_theme=light", []string{"dark; Domain=evil.example"}, "[borgo_theme=light]", ""},
		{"nothing for the theme, an axis", "borgo_theme=light", []string{"", "density=compact"}, "[borgo_theme=light; borgo_theme_density=compact]", "borgo_theme_density=compact" + kept},
		{"an axis there is not, a value there is not, a theme's name for one", "", []string{"", "colour=red", "density=huge", "theme=dark", "=dark"}, "[]", ""},
		{"all of them", "borgo_theme_density=nonsense", []string{"dark", "density=compact", "contrast=more"}, "[borgo_theme=dark; borgo_theme_density=compact; borgo_theme_contrast=more]", "borgo_theme=dark" + kept + " | borgo_theme_density=compact" + kept + " | borgo_theme_contrast=more" + kept},
	}
	for _, c := range cases {
		var headers []string
		if c.cookie != "" {
			headers = append(headers, "Cookie", c.cookie)
		}
		for _, l := range c.look {
			headers = append(headers, "X-Test-Look", l)
		}
		w := getPage(front, "/inbox", headers...)
		if w.Body.String() != c.body || setCookies(w) != c.set {
			t.Errorf("%s: rendered with %q and kept %q, want %q and %q", c.name, w.Body.String(), setCookies(w), c.body, c.set)
		}
	}
}

// the copy is everybody's, the Set-Cookie is one person's: on a miss and on a
// hit, and never on the answer of the next visitor
func TestSetThemePicksTheCachedCopyAndLeaksNothing(t *testing.T) {
	front, renders := themedFront(t, lookRules, nil)
	ask := func(want, state, set string, headers ...string) {
		t.Helper()
		w := getPage(front, "/news", headers...)
		if w.Body.String() != want || w.Header().Get(cacheStateHeader) != state || (setCookies(w) != "") != (set != "") || !strings.HasPrefix(setCookies(w), set) {
			t.Errorf("%q: %q %q, kept %q; want %q %q, kept %q", headers, w.Body.String(), w.Header().Get(cacheStateHeader), setCookies(w), want, state, set)
		}
		if set != "" && strings.Contains(w.Header().Get("Cache-Control"), "public") {
			t.Errorf("a cookie on an answer a cache may keep: %v", w.Header())
		}
	}
	ask("[borgo_theme=dark]", "miss", "borgo_theme=dark", "X-Test-Look", "dark", "Cookie", "borgo_session=secret")
	ask("[borgo_theme=dark]", "hit", "borgo_theme=dark", "X-Test-Look", "dark")
	ask("[borgo_theme=dark]", "hit", "", "Cookie", "borgo_theme=dark")
	ask("[]", "miss", "")
	// chosen on the account over a browser that says dark: the default's copy
	ask("[]", "hit", "borgo_theme=hour", "X-Test-Look", "hour", "Cookie", "borgo_theme=dark")
	ask("[borgo_theme=dark; borgo_theme_density=compact]", "miss", "borgo_theme=dark", "X-Test-Look", "dark", "X-Test-Look", "density=compact")
	ask("[borgo_theme=dark; borgo_theme_density=compact]", "hit", "", "Cookie", "borgo_theme_density=compact; borgo_theme=dark; borgo_theme_contrast=system")
	if got := atomic.LoadInt32(renders); got != 3 {
		t.Errorf("%d renders for three looks", got)
	}
}

func TestSetThemeIsKeptOnlyWhereNobodyElseReadsTheAnswer(t *testing.T) {
	// a loader's answer of its own, that a cache may keep
	front, _ := themedFront(t, lookRules, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/shared" {
			w.Header().Set("Cache-Control", "public, max-age=60")
		}
	})
	if w := getPage(front, "/shared", "X-Test-Look", "dark"); setCookies(w) != "" {
		t.Errorf("one person's theme on a public answer: %q", setCookies(w))
	}
	// neither a file, nor the post of the toggle, nor the api
	for _, path := range []string{"/robots.txt", themePath, "/api/ping"} {
		if w := getPage(front, path, "X-Test-Look", "dark"); setCookies(w) != "" || strings.Contains(w.Body.String(), "borgo_theme") {
			t.Errorf("%s was painted: %q %q", path, setCookies(w), w.Body.String())
		}
	}
}

func TestSetThemeWithoutThemeFileDoesNothing(t *testing.T) {
	front, _ := themedFront(t, "", nil)
	w := getPage(front, "/inbox", "X-Test-Look", "dark", "Cookie", "borgo_theme=light")
	if w.Body.String() != "[borgo_theme=light]" || setCookies(w) != "" {
		t.Errorf("an app without theme.ts: %q %q", w.Body.String(), setCookies(w))
	}
}

func TestSetThemeIsSecureWhereTheSessionIs(t *testing.T) {
	t.Setenv("SESSION_SECURE", "1")
	front, _ := themedFront(t, lookRules, nil)
	if got := setCookies(getPage(front, "/inbox", "X-Test-Look", "dark")); !strings.HasSuffix(got, "; Secure; SameSite=Lax") && !strings.Contains(got, "Secure") {
		t.Errorf("no Secure: %q", got)
	}
}

func TestSetThemeSaidTwiceIsTheLastWordForEachPart(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r = SetTheme(SetTheme(r, "light", "density=compact"), "dark")
	r = SetTheme(r, "")
	got := inChosenTheme(r, parseThemeRules([]byte(`{"theme":`+lookRules+`}`)))
	if c := got.Header.Get("Cookie"); c != "borgo_theme=dark; borgo_theme_density=compact" {
		t.Errorf("painted with %q", c)
	}
	if r.Header.Get("Cookie") != "" {
		t.Error("the request the middleware holds was changed")
	}
}

// however many spellings visitors send, the copies are the looks theme.ts makes
func TestIsrLooksAreBounded(t *testing.T) {
	render, n := countingRenderer(themePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, theme: "hour", themes: parseThemeRules([]byte(`{"theme":` + lookRules + `}`))}
	for _, theme := range []string{"", "light", "dark", "system", "hour", "sepia", "DARK"} {
		for _, density := range []string{"", "comfortable", "compact", "huge"} {
			for _, contrast := range []string{"", "system", "more", "<x>"} {
				serve(t, i, policy, "/about", "Cookie", "borgo_theme="+theme+"; borgo_theme_density="+density+"; borgo_theme_contrast="+contrast+"; borgo_theme_other=1")
			}
		}
	}
	if got := atomic.LoadInt32(n); got != 16 {
		t.Errorf("%d copies for four themes, two densities and two contrasts", got)
	}
	if got := i.invalidatePath("/about"); got != 16 {
		t.Errorf("an invalidation dropped %d of 16", got)
	}
}
