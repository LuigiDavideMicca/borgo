package borgo

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// docs/design/security-tests.md, group 4a: POST /_vitals is a door any page
// of the site may use and nobody else, and what comes through it is a few
// numbers within reason - it fills the histograms of /metrics.
func vitalsDoor(trusted []*net.IPNet) (http.Handler, *vitalsBook) {
	book := newVitalsBook()
	return vitalsHandler(book, trusted, func(r *http.Request, p string) (string, string) {
		if p == "/" || p == "/blog/hello" {
			return p, ""
		}
		return "other", ""
	}), book
}

const vitalsReport = `{"p":"/","d":"mobile","LCP":1200}`

func reportVitals(h http.Handler, remote, body string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "https://app.example"+vitalsPath, strings.NewReader(body))
	r.Host = "app.example"
	r.RemoteAddr = remote
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestVitalsAreReportedByThisSitesPagesAndNobodyElse(t *testing.T) {
	door, _ := vitalsDoor(nil)
	ok := reportVitals(door, "203.0.113.1:1", vitalsReport, "Sec-Fetch-Site", "same-origin")
	if ok.Code != http.StatusNoContent {
		t.Fatalf("the report itself is not one this door takes (%d %q): the cases below prove nothing", ok.Code, ok.Body.String())
	}
	n := 0
	from := func() string { n++; return fmt.Sprintf("198.51.100.%d:1", n) }
	for _, refused := range [][]string{
		{"Sec-Fetch-Site", "cross-site"},
		{"Sec-Fetch-Site", "same-site"},
		{"Sec-Fetch-Site", "none"},
		{"Sec-Fetch-Site", "cross-site", "Origin", "https://app.example"},
		// a browser that says nothing of the kind names the page's origin on a post
		{"Origin", "https://evil.example"},
		{"Origin", "null"},
		{"Origin", "https://app.example.evil.example"},
		{"Origin", "https://evil.example", "Referer", "https://app.example/"},
	} {
		if w := reportVitals(door, from(), vitalsReport, refused...); w.Code != http.StatusForbidden {
			t.Errorf("%v: %d, want 403", refused, w.Code)
		}
	}
	for _, taken := range [][]string{{"Sec-Fetch-Site", "same-origin"}, {"Origin", "https://app.example"}, {"Sec-Fetch-Site", "same-origin", "Origin", "https://evil.example"}} {
		if w := reportVitals(door, from(), vitalsReport, taken...); w.Code != http.StatusNoContent {
			t.Errorf("%v: %d, want 204", taken, w.Code)
		}
	}
}

func TestAReportOfVitalsIsAFewNumbersWithinReason(t *testing.T) {
	door, book := vitalsDoor(nil)
	n := 0
	send := func(body string) int {
		n++
		return reportVitals(door, fmt.Sprintf("198.51.100.%d:1", n), body, "Sec-Fetch-Site", "same-origin").Code
	}
	report := func(metrics string) string { return `{"p":"/","d":"mobile",` + metrics + `}` }
	for _, bad := range []string{
		report(`"LCP":1e400`), report(`"LCP":-1`), report(`"LCP":"1200"`), report(`"LCP":true`), report(`"LCP":{}`), report(`"LCP":[1200]`),
		report(`"LCP":99999999`), report(`"CLS":1000`), report(`"LCP":NaN`), report(`"LCP":Infinity`), report(`"LCP":0x10`),
		`{"p":"https://evil.example/","d":"mobile","LCP":1}`, `{"p":"//evil.example","d":"mobile","LCP":1}`,
		`{"p":"/?q=secret","d":"mobile","LCP":1}`, `{"p":"relative","d":"mobile","LCP":1}`,
		`{"p":"/","d":"toaster","LCP":1}`, `{"p":"/","d":"<script>","LCP":1}`,
		`[]`, `null`, `"x"`, `{`, ``, strings.Repeat(" ", 2000), `{"p":"/","d":"mobile","LCP":1,"pad":"` + strings.Repeat("x", 1100) + `"}`,
	} {
		if code := send(bad); code == http.StatusNoContent {
			t.Errorf("%.60q was taken", bad)
		}
	}
	// a body that says it is small and is not, and one that says it is large: both by what arrives
	r := httptest.NewRequest("POST", vitalsPath, strings.NewReader(strings.Repeat("x", 5000)))
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.RemoteAddr = "198.51.100.200:1"
	r.ContentLength = -1
	w := httptest.NewRecorder()
	door.ServeHTTP(w, r)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("a chunked body of 5000 bytes: %d", w.Code)
	}
	// nothing refused is in the histograms, and an address nobody wrote a page for is one label
	out := book.render()
	for _, leak := range []string{"evil.example", "secret", "toaster", "<script>", "relative"} {
		if strings.Contains(out, leak) {
			t.Errorf("the metrics hold %q from a refused report", leak)
		}
	}
	for i := range 300 {
		reportVitals(door, fmt.Sprintf("192.0.2.%d:1", i%250), fmt.Sprintf(`{"p":"/made-up-%d","d":"mobile","LCP":10}`, i), "Sec-Fetch-Site", "same-origin")
	}
	out = book.render()
	if strings.Contains(out, "made-up-") {
		t.Errorf("an address a client made up is a label of /metrics")
	}
	if got := strings.Count(out, `route="`); got > 400 {
		t.Errorf("%d series after 300 made-up addresses", got)
	}
}

// the limit counts the client: the peer, or the address a trusted proxy
// names - not an address a client writes into a header itself
func TestTheVitalsLimitCountsTheClientAProxyNamesAndNoOther(t *testing.T) {
	// no trusted proxy: every report from one peer is that peer's, whatever it claims
	door, _ := vitalsDoor(nil)
	limited := false
	for i := range 2 * vitalsPerClient {
		w := reportVitals(door, "203.0.113.7:4000", vitalsReport, "Sec-Fetch-Site", "same-origin", "X-Forwarded-For", fmt.Sprintf("6.6.6.%d", i), "X-Real-IP", fmt.Sprintf("7.7.7.%d", i))
		if w.Code == http.StatusTooManyRequests {
			limited = true
			if w.Header().Get("Retry-After") == "" {
				t.Error("a 429 without Retry-After")
			}
		}
	}
	if !limited {
		t.Errorf("%d reports from one peer under %d claimed addresses were all taken", 2*vitalsPerClient, 2*vitalsPerClient)
	}
	// behind the proxy the app trusts, each visitor is counted for itself: the proxy's address is not everybody
	_, proxy, _ := net.ParseCIDR("10.0.0.0/8")
	door, _ = vitalsDoor([]*net.IPNet{proxy})
	for i := range 2 * vitalsPerClient {
		w := reportVitals(door, "10.0.0.2:4000", vitalsReport, "Sec-Fetch-Site", "same-origin", "X-Forwarded-For", fmt.Sprintf("198.51.100.%d", i))
		if w.Code != http.StatusNoContent {
			t.Fatalf("visitor %d behind the proxy: %d - the proxy's address was counted for all of them", i, w.Code)
		}
	}
	// and one visitor behind it is limited as one
	limited = false
	for range 2 * vitalsPerClient {
		if w := reportVitals(door, "10.0.0.2:4000", vitalsReport, "Sec-Fetch-Site", "same-origin", "X-Forwarded-For", "198.51.100.250"); w.Code == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Error("one visitor behind the proxy was never limited")
	}
}
