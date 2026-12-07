package borgo

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

// a page that says which language it was asked to be in: what the render
// service's loader would read from the request
func languagePage(r *http.Request) (int, http.Header, string) {
	h := http.Header{}
	h.Set("Content-Type", "text/html; charset=utf-8")
	return 200, h, "<html>asked: [" + r.Header.Get("Accept-Language") + "]</html>"
}

func TestNegotiateLanguagePicksAmongThePagesOwn(t *testing.T) {
	have := []string{"en", "it", "pt-br", "zh"}
	cases := []struct{ accept, want string }{
		{"", "en"},                                // says nothing: the page's first
		{"it", "it"},                              // the tag itself
		{"IT", "it"},                              // case is not a difference
		{"it-IT,it;q=0.9,en;q=0.8", "it"},         // a region the page has not: the language
		{"pt", "pt-br"},                           // the only Portuguese the page has
		{"pt-PT", "pt-br"},                        // another region of it
		{"de,fr", "en"},                           // nothing asked for is there
		{"de, it;q=0.5, zh;q=0.9", "zh"},          // by preference, not by position
		{"en;q=0.1, it;q=0.2", "it"},              // the lower one loses
		{"it;q=0, en", "en"},                      // q=0 is "not this one"
		{"*", "en"},                               // anything: the page's first
		{"it;q=abc, zh", "zh"},                    // a weight that is no number is not a preference
		{"it;q=7", "en"},                          // nor one out of range
		{"it;q=NaN, zh;q=0.1", "zh"},              // nor NaN, which is neither below 0 nor above 1
		{"zh;q=0.2, it;q=nan", "zh"},              // wherever it stands
		{"it;x=y;q=0.1, zh;q=0.5", "zh"},          // the weight is found among other parameters
		{"it;q=0.5;x=y, zh;q=0.1", "it"},          // and before them
		{"<script>,\x00, zh-Hant-TW", "zh"},       // what is no tag matches nothing
		{strings.Repeat("xx,", 400) + "it", "en"}, // past what is read, nothing is negotiated
	}
	for _, c := range cases {
		if got := negotiateLanguage(c.accept, have); got != c.want {
			t.Errorf("Accept-Language %q: %q, want %q", c.accept, got, c.want)
		}
	}
	if got := negotiateLanguage("it", nil); got != "" {
		t.Errorf("a page that declares none has no language: %q", got)
	}
	// an exact tag wins over an earlier entry of the same language
	if got := negotiateLanguage("pt-pt", []string{"pt-br", "pt-pt"}); got != "pt-pt" {
		t.Errorf("exact before primary: %q", got)
	}
}

func TestPolicyLanguagesKeepsTagsOnly(t *testing.T) {
	got := policyLanguages([]string{" IT ", "en", "it", "pt-BR", "", "en_US", "a b", "x\x01y", "-en", "en-", "zh-Hant-TW", "1x", "toolongsubtag", strings.Repeat("ab-", 12) + "ab"})
	want := []string{"it", "en", "pt-br", "zh-hant-tw"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("kept %q, want %q", got, want)
	}
	var many []string
	for a := 'a'; a <= 'z'; a++ {
		for b := 'a'; b <= 'z'; b++ {
			many = append(many, string(a)+string(b))
		}
	}
	if got := policyLanguages(many); len(got) != maxPolicyLanguages {
		t.Errorf("kept %d of %d, want the first %d", len(got), len(many), maxPolicyLanguages)
	}
}

func TestIsrKeepsOneCopyPerLanguage(t *testing.T) {
	render, n := countingRenderer(languagePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, languages: []string{"en", "it", "ja"}}

	w, out := serve(t, i, policy, "/about", "Accept-Language", "it-IT,it;q=0.9,en;q=0.8")
	if out != isrServed || w.Header().Get(cacheStateHeader) != "miss" || w.Body.String() != "<html>asked: [it]</html>" {
		t.Fatalf("an Italian browser: %v %q %q", out, w.Header().Get(cacheStateHeader), w.Body.String())
	}
	if w.Header().Get("Content-Language") != "it" || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Accept-Language") {
		t.Errorf("the answer does not say it varies: %v", w.Header())
	}
	// another Italian browser, spelled otherwise: the same copy
	w, _ = serve(t, i, policy, "/about", "Accept-Language", "it")
	if w.Header().Get(cacheStateHeader) != "hit" || w.Body.String() != "<html>asked: [it]</html>" {
		t.Errorf("a second Italian browser: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	// an English one is not served the Italian copy
	w, _ = serve(t, i, policy, "/about", "Accept-Language", "en-GB")
	if w.Header().Get(cacheStateHeader) != "miss" || w.Body.String() != "<html>asked: [en]</html>" {
		t.Errorf("an English browser: %q %q", w.Header().Get(cacheStateHeader), w.Body.String())
	}
	// a language the page is not written in, and no header at all: the first
	for _, accept := range []string{"de-DE,de", ""} {
		w, _ = serve(t, i, policy, "/about", "Accept-Language", accept)
		if w.Header().Get(cacheStateHeader) != "hit" || w.Body.String() != "<html>asked: [en]</html>" {
			t.Errorf("Accept-Language %q: %q %q", accept, w.Header().Get(cacheStateHeader), w.Body.String())
		}
	}
	if got := atomic.LoadInt32(n); got != 2 {
		t.Errorf("rendered %d times for two languages", got)
	}
}

// what a visitor sends chooses among the page's languages and goes no
// further: not into the render, not into a key of its own
func TestIsrNeverHandsTheVisitorsHeaderToTheRender(t *testing.T) {
	render, n := countingRenderer(languagePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, languages: []string{"en", "it"}}
	for _, accept := range []string{
		"it;q=0.9, <script>alert(1)</script>",
		"it-x-" + strings.Repeat("a", 300),
		"xx-" + strings.Repeat("y", 8) + ", it",
		"IT",
	} {
		w, _ := serve(t, i, policy, "/about", "Accept-Language", accept)
		if w.Body.String() != "<html>asked: [it]</html>" {
			t.Errorf("Accept-Language %q reached the render as %q", accept, w.Body.String())
		}
	}
	// a thousand spellings are one copy: the key is the page's string
	for k := 0; k < 50; k++ {
		serve(t, i, policy, "/about", "Accept-Language", "it;q=0."+strings.Repeat("9", k%3+1)+", zz-"+strings.Repeat("q", k%8+1))
	}
	if got := atomic.LoadInt32(n); got != 1 {
		t.Errorf("rendered %d times: a visitor's spelling made copies", got)
	}
}

func TestIsrAPageInOneLanguageIsToldNothing(t *testing.T) {
	render, n := countingRenderer(languagePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true}
	w, _ := serve(t, i, policy, "/about", "Accept-Language", "it")
	if w.Body.String() != "<html>asked: []</html>" || w.Header().Get("Content-Language") != "" || strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Accept-Language") {
		t.Errorf("a page that declares no language: %q %v", w.Body.String(), w.Header())
	}
	w, _ = serve(t, i, policy, "/about", "Accept-Language", "ja")
	if w.Header().Get(cacheStateHeader) != "hit" || atomic.LoadInt32(n) != 1 {
		t.Errorf("one copy for everybody: %q after %d renders", w.Header().Get(cacheStateHeader), *n)
	}
}

// an invalidation names a page, not one of its copies
func TestIsrInvalidationDropsEveryLanguage(t *testing.T) {
	render, _ := countingRenderer(languagePage)
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true, tags: []string{"stats"}, languages: []string{"en", "it", "ja"}}
	fill := func() {
		for _, accept := range []string{"en", "it", "ja"} {
			serve(t, i, policy, "/about", "Accept-Language", accept)
			serve(t, i, policy, "/about?tab=2", "Accept-Language", accept)
		}
	}
	fill()
	if got := i.invalidatePath("/about"); got != 6 {
		t.Errorf("by path: dropped %d of 6 copies", got)
	}
	fill()
	if got := i.invalidateTag("stats"); got != 6 {
		t.Errorf("by tag: dropped %d of 6 copies", got)
	}
	fill()
	if got := i.invalidatePath("/*"); got != 6 {
		t.Errorf("by prefix: dropped %d of 6 copies", got)
	}
	w, _ := serve(t, i, policy, "/about", "Accept-Language", "it")
	if w.Header().Get(cacheStateHeader) != "miss" {
		t.Errorf("after the drop: %q", w.Header().Get(cacheStateHeader))
	}
}

// the language is negotiated once, in front of every way the page is
// answered: a render for one visitor is asked in the same one tag
func TestInPageLanguageTellsEveryRenderOneTag(t *testing.T) {
	policy := &isrPolicy{manual: true, languages: []string{"en", "it"}}
	r := httptest.NewRequest("GET", "/about", nil)
	r.Header.Set("Accept-Language", "de-DE,de;q=0.9,it;q=0.8")
	w := httptest.NewRecorder()
	told := inPageLanguage(w, r, policy)
	if got := told.Header.Get("Accept-Language"); got != "it" {
		t.Errorf("the render is told %q, want the one tag negotiated", got)
	}
	if r.Header.Get("Accept-Language") != "de-DE,de;q=0.9,it;q=0.8" {
		t.Error("the visitor's own request was rewritten in place")
	}
	if w.Header().Get("Content-Language") != "it" || len(w.Header().Values("Vary")) != 1 {
		t.Errorf("the answer: %v", w.Header())
	}
	// passed on to the cache, which says it again: still said once
	render, _ := countingRenderer(languagePage)
	i := newIsr(render, nil, func(string) {})
	i.handle(w, told, policy)
	if got := w.Header().Values("Vary"); strings.Count(strings.Join(got, ","), "Accept-Language") != 1 || w.Header().Get("Content-Language") != "it" || w.Body.String() != "<html>asked: [it]</html>" {
		t.Errorf("after the cache: Vary %q, %v, %q", got, w.Header().Get("Content-Language"), w.Body.String())
	}
	// a page in one language: the request as it came, and nothing said
	plain := httptest.NewRecorder()
	if same := inPageLanguage(plain, r, &isrPolicy{manual: true}); same != r || len(plain.Header()) != 0 {
		t.Errorf("a page without languages was touched: %v", plain.Header())
	}
}

func TestCacheHostDropsEveryControlByte(t *testing.T) {
	if got := cacheHost("app.test\x01it\x00/x\x7f\x1f", "http"); got != "app.testitx" {
		t.Errorf("cacheHost kept a control byte: %q", got)
	}
	// so no host can spell the language of a copy
	r := httptest.NewRequest("GET", "/about", nil)
	r.Host = "app.test\x01it"
	if got := keyLanguage(cacheKey(r, false)); got != "" {
		t.Errorf("a host chose a language: %q", got)
	}
}

func TestLanguageKeyKeepsThePathWhereItIsRead(t *testing.T) {
	r, _ := http.NewRequest("GET", "http://app.test/docs/intro?x=1", nil)
	plain := cacheKey(r, false)
	in := languageKey(plain, "it")
	if in == plain || keyLanguage(in) != "it" || keyLanguage(plain) != "" {
		t.Fatalf("keys: %q %q", plain, in)
	}
	if keyPath(in) != keyPath(plain) {
		t.Errorf("the path of a language's copy reads %q, want %q", keyPath(in), keyPath(plain))
	}
	if !pathMatchesKey("/docs/intro", in) || !pathMatchesKey("/docs/*", in) || pathMatchesKey("/docs", in) {
		t.Errorf("an invalidation by path does not read the key of a language's copy")
	}
	if label := keyLabel(in); !strings.Contains(label, "app.test/docs/intro") || !strings.Contains(label, "[it]") || strings.ContainsAny(label, "\x00\x01") {
		t.Errorf("label %q", label)
	}
	// two hosts and two languages are four copies
	other, _ := http.NewRequest("GET", "http://other.test/docs/intro?x=1", nil)
	seen := map[string]bool{in: true, languageKey(plain, "en"): true, languageKey(cacheKey(other, false), "it"): true, plain: true}
	if len(seen) != 4 {
		t.Errorf("keys collide: %d distinct of 4", len(seen))
	}
}

func TestIsrPolicyTableReadsLanguages(t *testing.T) {
	_, entries, err := parsePolicyTable([]byte(`{"boot":1,"routes":[
		{"pattern":"/about","seconds":300,"tags":[],"languages":["en","IT","it","no tag","pt-BR"]},
		{"pattern":"/news","seconds":300,"tags":[]},
		{"pattern":"/off","seconds":null,"tags":[],"languages":["en"]}]}`))
	if err != nil || len(entries) != 3 {
		t.Fatalf("parse: %v %d", err, len(entries))
	}
	if p, _ := matchPolicy(entries, "/about"); p == nil || !reflect.DeepEqual(p.languages, []string{"en", "it", "pt-br"}) {
		t.Errorf("/about: %+v", p)
	}
	if p, _ := matchPolicy(entries, "/news"); p == nil || len(p.languages) != 0 {
		t.Errorf("/news: %+v", p)
	}
	if p, _ := matchPolicy(entries, "/off"); p != nil {
		t.Errorf("a page that is not cached has no policy: %+v", p)
	}
}
