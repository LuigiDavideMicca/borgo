package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseLanguageRulesTakesAWholeSetOrNone(t *testing.T) {
	ok := parseLanguageRules([]byte(`{"routes":[],"i18n":{"languages":["en","it","pt-br"],"defaultLanguage":"it","cookie":"borgo_lang"}}`))
	if ok == nil || strings.Join(ok.languages, ",") != "en,it,pt-br" || ok.def != "it" || ok.cookie != "borgo_lang" {
		t.Fatalf("read %+v", ok)
	}
	if none := parseLanguageRules([]byte(`{"routes":[]}`)); none != nil {
		t.Errorf("a table without i18n has rules: %+v", none)
	}
	for _, raw := range []string{
		`{"i18n":{"languages":[],"defaultLanguage":"en"}}`,
		`{"i18n":{"languages":["en","<x>"],"defaultLanguage":"en"}}`,
		`{"i18n":{"languages":["en","it"],"defaultLanguage":"fr"}}`,
		`{"i18n":{"languages":["en"],"defaultLanguage":"en","cookie":"a b"}}`,
		`{"i18n":{"languages":["en"],"defaultLanguage":"en","cookie":"a\r\nSet-Cookie: x"}}`,
		`{"i18n":"en"}`,
	} {
		if got := parseLanguageRules([]byte(raw)); got != nil {
			t.Errorf("%s: read %+v, want none", raw, got)
		}
	}
}

func TestLanguageIsDecidedInTheOrderTheDocsSay(t *testing.T) {
	rules := &languageRules{languages: []string{"en", "it", "pt-br"}, def: "it", cookie: "borgo_lang"}
	cases := []struct{ explicit, cookie, accept, want string }{
		{"", "", "", "it"},                      // nothing said: the default, not the first
		{"", "", "en-GB,en;q=0.9", "en"},        // the browser
		{"", "", "de,fr", "it"},                 // the browser asks for none of them
		{"", "en", "it", "en"},                  // the cookie before the browser
		{"pt", "en", "it", "pt-br"},             // the app's word before both, another region matched
		{"de", "en", "it", "en"},                // the app's word for a language there is not: the next source
		{"", "<script>", "pt-PT", "pt-br"},      // a cookie that is no tag is nothing
		{"", "EN", "", "en"},                    // case is not a difference
		{"", strings.Repeat("e", 40), "", "it"}, // nor is a tag too long to be one
	}
	for _, c := range cases {
		if got := rules.decide(c.explicit, c.cookie, c.accept); got != c.want {
			t.Errorf("explicit %q cookie %q accept %q: %q, want %q", c.explicit, c.cookie, c.accept, got, c.want)
		}
	}
}

// a front over a render service that declares the rules and echoes what it
// was told: the language header, and the Accept-Language a shared copy has
func languageFront(t *testing.T, app *appMiddleware, routes []map[string]any, cookie string) (http.Handler, func() []http.Header) {
	t.Helper()
	var mu sync.Mutex
	var seen []http.Header
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": routes, "i18n": map[string]any{"languages": []string{"en", "it"}, "defaultLanguage": "en", "cookie": cookie}})
			return
		}
		mu.Lock()
		seen = append(seen, r.Header.Clone())
		mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte("<html>in [" + r.Header.Get(languageHeader) + "] asked [" + r.Header.Get("Accept-Language") + "]</html>"))
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: newIsr(nil, nil, func(string) {}), app: app}, u, testInternalKey, 5*time.Second)
	return front, func() []http.Header {
		mu.Lock()
		defer mu.Unlock()
		return append([]http.Header(nil), seen...)
	}
}

func getPage(front http.Handler, path string, headers ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "http://app.example"+path, nil)
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	front.ServeHTTP(w, req)
	return w
}

func TestTheFrontStatesTheLanguageItDecided(t *testing.T) {
	var inMiddleware []string
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// the app's word: a signed-in user's setting, here a header the test sends
			if chosen := r.Header.Get("X-Test-Setting"); chosen != "" {
				r = SetLanguage(r, chosen)
			}
			inMiddleware = append(inMiddleware, Language(r))
			next.ServeHTTP(w, r)
		})
	}}
	front, seen := languageFront(t, app, []map[string]any{{"pattern": "/inbox", "seconds": nil, "tags": []string{}}}, "borgo_lang")

	cases := []struct {
		headers []string
		want    string
	}{
		{nil, "en"},
		{[]string{"Accept-Language", "it-IT,it;q=0.9"}, "it"},
		{[]string{"Accept-Language", "it", "Cookie", "borgo_lang=en"}, "en"},
		{[]string{"Accept-Language", "en", "Cookie", "other=1; borgo_lang=it", "X-Test-Setting", "en"}, "en"},
		{[]string{"Cookie", "borgo_lang=en", "X-Test-Setting", "it"}, "it"},
		// a client stating the front's header is not believed
		{[]string{languageHeader, "it"}, "en"},
	}
	for n, c := range cases {
		w := getPage(front, "/inbox", c.headers...)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "in ["+c.want+"]") {
			t.Errorf("case %d %q: %d %q, want in [%s]", n, c.headers, w.Code, w.Body.String(), c.want)
		}
		if inMiddleware[n] != c.want {
			t.Errorf("case %d: borgo.Language in the middleware said %q, want %q", n, inMiddleware[n], c.want)
		}
		if w.Header().Get(languageHeader) != "" {
			t.Errorf("case %d: the front's header reached the browser", n)
		}
	}
	if got := len(seen()); got != len(cases) {
		t.Errorf("rendered %d times for %d requests", got, len(cases))
	}
}

func TestACachedPageKeepsACopyPerLanguageChosenByTheCookieToo(t *testing.T) {
	front, seen := languageFront(t, nil, []map[string]any{{"pattern": "/news", "seconds": 60, "tags": []string{}, "languages": []string{"en", "it"}}}, "borgo_lang")

	// an English browser whose visitor chose Italian: the Italian copy, rendered as nobody
	w := getPage(front, "/news", "Accept-Language", "en", "Cookie", "borgo_lang=it; session=secret")
	if w.Code != 200 || w.Body.String() != "<html>in [it] asked [it]</html>" || w.Header().Get(cacheStateHeader) != "miss" {
		t.Fatalf("first Italian visitor: %d %q %q", w.Code, w.Header().Get(cacheStateHeader), w.Body.String())
	}
	vary := strings.Join(w.Header().Values("Vary"), ",")
	if w.Header().Get("Content-Language") != "it" || !strings.Contains(vary, "Accept-Language") || !strings.Contains(vary, "Cookie") {
		t.Errorf("the answer does not say what it varies on: %v", w.Header())
	}
	// the shared render saw no cookie, only the copy's language
	for _, h := range seen() {
		if h.Get("Cookie") != "" {
			t.Errorf("the shared render was handed the visitor's cookie: %q", h.Get("Cookie"))
		}
	}
	// an Italian browser with no cookie: the same copy, a hit
	w = getPage(front, "/news", "Accept-Language", "it")
	if w.Header().Get(cacheStateHeader) != "hit" || w.Body.String() != "<html>in [it] asked [it]</html>" {
		t.Errorf("an Italian browser: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	// an Italian browser that chose English: the English copy
	w = getPage(front, "/news", "Accept-Language", "it", "Cookie", "borgo_lang=en")
	if w.Header().Get(cacheStateHeader) != "miss" || w.Body.String() != "<html>in [en] asked [en]</html>" {
		t.Errorf("a visitor who chose English: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	if got := len(seen()); got != 2 {
		t.Errorf("rendered %d times for two languages", got)
	}
}

func TestWithoutRulesTheLanguageIsNothing(t *testing.T) {
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Accept-Language", "it")
	if got := Language(req); got != "" {
		t.Errorf("a request the front never saw: %q", got)
	}
	r := withLanguage(req, func() *languageRules { return nil })
	if got := Language(SetLanguage(r, "it")); got != "" {
		t.Errorf("an app without per-request languages: %q", got)
	}
}

func TestTheInternalListenerBelievesTheRenderServiceOnly(t *testing.T) {
	prev := processLanguageRules.Load()
	processLanguageRules.Store(&languageRules{languages: []string{"en", "it"}, def: "en"})
	t.Cleanup(func() { processLanguageRules.Store(prev) })
	var got string
	h := requireInternalKey(testInternalKey, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = Language(r)
		if r.Header.Get(languageHeader) != "" {
			t.Error("the header reached the handler")
		}
	}))
	req := httptest.NewRequest("GET", "/api/x", nil)
	req.Header.Set(internalKeyHeader, testInternalKey)
	req.Header.Set(languageHeader, "IT")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if got != "it" {
		t.Errorf("a loader's api call: %q, want the page's language", got)
	}
	req.Header.Set(internalKeyHeader, testInternalKey) // taken off as it was read
	req.Header.Set(languageHeader, "it\r\nx")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if got != "" {
		t.Errorf("a statement that is no tag: %q", got)
	}
	// and the app cannot overrule the page's language there
	r := withStatedLanguage(httptest.NewRequest("GET", "/api/x", nil))
	if Language(SetLanguage(r, "en")) != "" {
		t.Error("SetLanguage replaced a stated language")
	}
}

// an app whose addresses carry their language declares no rules: the front
// decides nothing, states nothing, and a client's own header goes no further
func TestATableWithoutRulesDecidesNothing(t *testing.T) {
	var said []string
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			said = append(said, Language(SetLanguage(r, "it")))
			next.ServeHTTP(w, r)
		})
	}}
	var stated []string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{{"pattern": "/en/about", "seconds": nil, "tags": []string{}}}})
			return
		}
		stated = append(stated, r.Header.Get(languageHeader))
		w.Write([]byte("<html></html>"))
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, app: app}, u, testInternalKey, 5*time.Second)
	for range 2 {
		getPage(front, "/en/about", "Accept-Language", "it", "Cookie", "borgo_lang=it", languageHeader, "it")
	}
	if strings.Join(said, ",") != "," || strings.Join(stated, ",") != "," {
		t.Errorf("Language said %q, the render was told %q: want nothing at all", said, stated)
	}
}

// a page that is not cached is one language of several too: the answer says
// which, and what it varies on, so a cache further out cannot mix them
func TestEveryPageSaysItsLanguageAndWhatItVariesOn(t *testing.T) {
	front, _ := languageFront(t, nil, []map[string]any{{"pattern": "/inbox", "seconds": nil, "tags": []string{}}}, "borgo_lang")
	w := getPage(front, "/inbox", "Accept-Language", "it")
	vary := strings.Join(w.Header().Values("Vary"), ",")
	if w.Header().Get("Content-Language") != "it" || !strings.Contains(vary, "Accept-Language") || !strings.Contains(vary, "Cookie") {
		t.Errorf("an uncached page in Italian: Content-Language %q, Vary %q", w.Header().Get("Content-Language"), vary)
	}
	// and once each, however many hands the header passed through
	if strings.Count(vary, "Cookie") != 1 || strings.Count(vary, "Accept-Language") != 1 {
		t.Errorf("Vary repeats itself: %q", vary)
	}
	// without a cookie in the rules, only the browser's header shapes the answer
	front, _ = languageFront(t, nil, []map[string]any{{"pattern": "/inbox", "seconds": nil, "tags": []string{}}}, "")
	w = getPage(front, "/inbox")
	if vary := strings.Join(w.Header().Values("Vary"), ","); !strings.Contains(vary, "Accept-Language") || strings.Contains(vary, "Cookie") {
		t.Errorf("rules without a cookie: Vary %q", vary)
	}
}

// Language promises one of i18n.ts's languages: a stated tag that is none of
// them is nothing, and with no rules at all nothing is believed
func TestTheInternalListenerBelievesOnlyALanguageOfTheRules(t *testing.T) {
	prev := processLanguageRules.Load()
	t.Cleanup(func() { processLanguageRules.Store(prev) })
	stated := func(tag string) string {
		req := httptest.NewRequest("GET", "/api/x", nil)
		req.Header.Set(languageHeader, tag)
		return Language(withStatedLanguage(req))
	}
	processLanguageRules.Store(&languageRules{languages: []string{"en", "it"}, def: "en"})
	if got := stated("de"); got != "" {
		t.Errorf("a language the app does not have: %q", got)
	}
	if got := stated("it"); got != "it" {
		t.Errorf("one of the app's: %q", got)
	}
	processLanguageRules.Store(nil)
	if got := stated("it"); got != "" {
		t.Errorf("an app without the rules: %q", got)
	}
}

// borgo export runs a plain api for its loaders, with no front to decide the
// language: under localePrefix "never" the export names the rules, and the
// api believes the language its render service states, or the default. A
// handler a loader calls read "" there, on a page written in Italian
func TestTheExportsApiKnowsThePagesLanguage(t *testing.T) {
	prev := exportLanguageRules.Load()
	t.Cleanup(func() { exportLanguageRules.Store(prev) })
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/lang", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, Language(r)) })
	h := apiOnlyHandler(&securityConfig{}, 0, nil, mux, nil)
	ask := func(tag string) string {
		req := httptest.NewRequest("GET", "/api/lang", nil)
		if tag != "" {
			req.Header.Set(languageHeader, tag)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Body.String()
	}
	if got := ask("it"); got != "" {
		t.Errorf("an api that is no export's believed %q", got)
	}
	exportLanguageRules.Store(parseLanguageRules([]byte(`{"i18n":{"languages":["en","it"],"defaultLanguage":"en"}}`)))
	if got := ask("it"); got != "it" {
		t.Errorf("stated it: %q", got)
	}
	if got := ask("de"); got != "en" {
		t.Errorf("a language the app does not have: %q, want the default", got)
	}
	if got := ask(""); got != "en" {
		t.Errorf("nothing stated: %q, want the default", got)
	}
}
