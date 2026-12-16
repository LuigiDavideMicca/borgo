package borgo

import (
	"math"
	"net/http"
	"strings"
	"testing"
)

// The three things below are read from what any visitor sends, and until the
// attack round of 1.4.2 they were held by unit tests alone. Each target says
// what must stay true whatever the bytes are.

// FuzzVitalsReport: a report /_vitals takes is a path of its own site and
// numbers within reason, or it is refused. Whatever the body, nothing
// accepted is a query, a fragment, another host or a number out of range.
func FuzzVitalsReport(f *testing.F) {
	f.Add([]byte(`{"p":"/docs/getting-started","LCP":1200,"TTFB":90,"d":"mobile"}`))
	f.Add([]byte(`{"p":"/","CLS":0.1}`))
	f.Add([]byte(`{"p":"//evil.example/","LCP":1}`))
	f.Add([]byte(`{"p":"/a?b","LCP":1}`))
	f.Add([]byte(`{"p":"/","LCP":-1}`))
	f.Add([]byte(`{"p":"/","LCP":1e308}`))
	f.Add([]byte(`{"p":"/","LCP":null,"INP":"5"}`))
	f.Add([]byte(`{"p":"/","d":"<svg>"}`))
	f.Add([]byte(`{"p":"/","p":"//x"}`))
	f.Add([]byte(`[]`))
	f.Add([]byte(``))
	f.Fuzz(func(t *testing.T, body []byte) {
		path, device, values, err := readVitalsReport(body)
		if err != nil {
			return
		}
		if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || len(path) > vitalsMaxPath || strings.ContainsAny(path, "?#\x00") {
			t.Fatalf("a report was taken with the path %q", path)
		}
		if !vitalsDevices[device] {
			t.Fatalf("a report was taken with the device %q", device)
		}
		for i, v := range values {
			if i < 0 || i >= len(vitalMetrics) {
				t.Fatalf("a value was filed under metric %d, of %d", i, len(vitalMetrics))
			}
			m := vitalMetrics[i]
			if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > m.limit*m.scale {
				t.Fatalf("%s was taken as %v, past its limit %v", m.field, v, m.limit*m.scale)
			}
		}
	})
}

// FuzzNegotiateLanguage: a visitor's Accept-Language chooses among the
// languages a page declared and never adds one. The answer is always one of
// the page's own strings, and "" only for a page with no language.
func FuzzNegotiateLanguage(f *testing.F) {
	f.Add("it-IT,it;q=0.9,en;q=0.8", "en,it,es")
	f.Add("pt-br", "pt")
	f.Add("*;q=1,xx", "en")
	f.Add("en;q=NaN,it;q=2,fr;q=-1", "fr,it")
	f.Add(strings.Repeat("en-us,", 200), "en-us")
	f.Add("", "")
	f.Add("de;q=0.5;q=1", "en,de")
	f.Fuzz(func(t *testing.T, accept, declared string) {
		languages := policyLanguages(strings.Split(declared, ","))
		got := negotiateLanguage(accept, languages)
		if len(languages) == 0 {
			if got != "" {
				t.Fatalf("a page with no language was given %q", got)
			}
			return
		}
		for _, l := range languages {
			if got == l {
				return
			}
		}
		t.Fatalf("Accept-Language %q chose %q, which is none of %q", accept, got, languages)
	})
}

// FuzzPageTheme: the theme cookie chooses one of three copies, never a
// copy of the visitor's own, and the theme written into a cache key is read
// back as itself beside the language - so no cookie can name a key.
func FuzzPageTheme(f *testing.F) {
	f.Add("borgo_theme=dark", "light", "it")
	f.Add("borgo_theme=<script>", "light", "")
	f.Add("borgo_theme=dark\x00x; borgo_theme=light", "dark", "en")
	f.Add("borgo_theme=system;borgo_theme=dark", "system", "pt-br")
	f.Add("", "", "")
	f.Fuzz(func(t *testing.T, cookie, def, language string) {
		policy := &isrPolicy{}
		if isTheme(def) {
			policy.theme = def
		}
		r, err := http.NewRequest(http.MethodGet, "http://example.test/", nil)
		if err != nil {
			t.Skip()
		}
		r.Header.Set("Cookie", cookie)
		theme := pageTheme(r, policy)
		if theme != "" && (!isTheme(theme) || theme == policy.theme || policy.theme == "") {
			t.Fatalf("cookie %q chose the copy %q with the default %q", cookie, theme, policy.theme)
		}
		if !languageTag(language) {
			language = ""
		}
		// composed as the cache composes it (isr.go, the key of a copy)
		key := themeKey(languageKey("example.test"+keyHostSep+"/page", language), theme)
		if keyTheme(key) != theme || keyLanguage(key) != language {
			t.Fatalf("the key %q reads back theme %q and language %q, not %q and %q", key, keyTheme(key), keyLanguage(key), theme, language)
		}
	})
}
