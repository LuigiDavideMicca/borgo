package borgo

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestVitalsEnvironment(t *testing.T) {
	for _, c := range []struct {
		vitals, sample, metrics string
		on                      bool
		refused                 string
	}{
		{"", "", "", false, ""},
		{"0", "", "", false, ""},
		{"1", "", "1", true, ""},
		{"true", "0.25", "1", true, ""},
		{"1", "", "", false, "needs BORGO_METRICS=1"},
		{"1", "", "0", false, "needs BORGO_METRICS=1"},
		{"yes", "", "1", false, "BORGO_VITALS: invalid value"},
		{"1", "0", "1", false, "BORGO_VITALS_SAMPLE: invalid value"},
		{"1", "1.5", "1", false, "BORGO_VITALS_SAMPLE: invalid value"},
		{"1", "-0.1", "1", false, "BORGO_VITALS_SAMPLE: invalid value"},
		{"1", "NaN", "1", false, "BORGO_VITALS_SAMPLE: invalid value"},
		{"1", "half", "1", false, "BORGO_VITALS_SAMPLE: invalid value"},
		// a sample that cannot be used is refused whether vitals are on or not:
		// it was set for a reason, and that reason is not being served
		{"", "2", "", false, "BORGO_VITALS_SAMPLE: invalid value"},
	} {
		t.Run(c.vitals+"/"+c.sample+"/"+c.metrics, func(t *testing.T) {
			t.Setenv(vitalsEnv, c.vitals)
			t.Setenv(vitalsSampleEnv, c.sample)
			t.Setenv("BORGO_METRICS", c.metrics)
			on, err := vitalsEnabled()
			if c.refused != "" {
				if err == nil || !strings.Contains(err.Error(), c.refused) {
					t.Fatalf("want a refusal naming %q, got %v", c.refused, err)
				}
				if CheckEnv() == nil {
					t.Error("CheckEnv let it through")
				}
				return
			}
			if err != nil || on != c.on {
				t.Fatalf("on %v err %v, want %v", on, err, c.on)
			}
		})
	}
}

type vitalsRig struct {
	book    *vitalsBook
	handler http.Handler
	routes  map[string]string
}

func newVitalsRig() *vitalsRig {
	rig := &vitalsRig{book: newVitalsBook(), routes: map[string]string{"/blog/hello": "/blog/:slug", "/": "/"}}
	rig.handler = vitalsHandler(rig.book, trustAll, func(r *http.Request, p string) (string, string) {
		if pattern, ok := rig.routes[p]; ok {
			return pattern, Site(r)
		}
		return "other", Site(r)
	})
	return rig
}

func (rig *vitalsRig) post(body string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, vitalsPath, strings.NewReader(body))
	r.RemoteAddr = "203.0.113.7:4000"
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	rig.handler.ServeHTTP(w, r)
	return w
}

func TestVitalsAReportIsFiledUnderItsRoutePatternInSeconds(t *testing.T) {
	rig := newVitalsRig()
	w := rig.post(`{"p":"/blog/hello","d":"mobile","LCP":2400,"INP":180,"CLS":0.05,"FCP":1200,"TTFB":300}`, "Sec-Fetch-Site", "same-origin")
	if w.Code != http.StatusNoContent || w.Header().Get("Set-Cookie") != "" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%d %q %q", w.Code, w.Header().Get("Set-Cookie"), w.Header().Get("Cache-Control"))
	}
	out := rig.book.render()
	for _, want := range []string{
		`borgo_web_vitals_lcp_seconds_bucket{route="/blog/:slug",device="mobile",le="2"} 0`,
		`borgo_web_vitals_lcp_seconds_bucket{route="/blog/:slug",device="mobile",le="2.5"} 1`,
		`borgo_web_vitals_lcp_seconds_bucket{route="/blog/:slug",device="mobile",le="+Inf"} 1`,
		`borgo_web_vitals_lcp_seconds_sum{route="/blog/:slug",device="mobile"} 2.4`,
		`borgo_web_vitals_lcp_seconds_count{route="/blog/:slug",device="mobile"} 1`,
		`borgo_web_vitals_inp_seconds_bucket{route="/blog/:slug",device="mobile",le="0.2"} 1`,
		`borgo_web_vitals_inp_seconds_bucket{route="/blog/:slug",device="mobile",le="0.15"} 0`,
		`borgo_web_vitals_cls_bucket{route="/blog/:slug",device="mobile",le="0.05"} 1`,
		`borgo_web_vitals_fcp_seconds_sum{route="/blog/:slug",device="mobile"} 1.2`,
		`borgo_web_vitals_ttfb_seconds_bucket{route="/blog/:slug",device="mobile",le="0.4"} 1`,
		`borgo_web_vitals_reports_total 1`,
	} {
		if !strings.Contains(out, want+"\n") {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
	// the path itself is nowhere: only its pattern
	if strings.Contains(out, "hello") {
		t.Error("the path reached /metrics")
	}
}

// the two thresholds web.dev rates each metric by are bucket bounds, so the
// share of good page views is one bucket over the count, exactly
func TestVitalsBucketsHoldTheThresholds(t *testing.T) {
	thresholds := map[string][2]float64{"LCP": {2.5, 4}, "INP": {0.2, 0.5}, "CLS": {0.1, 0.25}, "FCP": {1.8, 3}, "TTFB": {0.8, 1.8}}
	for _, m := range vitalMetrics {
		want := thresholds[m.field]
		for _, bound := range want {
			found := false
			for _, b := range m.bounds {
				found = found || b == bound
			}
			if !found {
				t.Errorf("%s: no bucket at %v", m.name, bound)
			}
		}
		for i := 1; i < len(m.bounds); i++ {
			if m.bounds[i] <= m.bounds[i-1] {
				t.Errorf("%s: bounds out of order at %d", m.name, i)
			}
		}
	}
}

func TestVitalsWhatAReportLeftOutIsNotObserved(t *testing.T) {
	rig := newVitalsRig()
	// a page hidden before its largest paint and with no interaction
	if w := rig.post(`{"p":"/","TTFB":120,"FCP":400,"CLS":0,"INP":null}`); w.Code != http.StatusNoContent {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	out := rig.book.render()
	if strings.Contains(out, `borgo_web_vitals_lcp_seconds_count{`) || strings.Contains(out, `borgo_web_vitals_inp_seconds_count{`) {
		t.Errorf("a metric the report did not carry was observed:\n%s", out)
	}
	// no device said is desktop
	if !strings.Contains(out, `borgo_web_vitals_cls_count{route="/",device="desktop"} 1`) {
		t.Errorf("the report was not filed under desktop:\n%s", out)
	}
	// a report of nothing is answered and files nothing
	if w := rig.post(`{"p":"/"}`); w.Code != http.StatusNoContent {
		t.Fatalf("an empty report: %d", w.Code)
	}
	if !strings.Contains(rig.book.render(), "borgo_web_vitals_reports_total 1\n") {
		t.Error("an empty report was counted")
	}
}

func TestVitalsAnAddressNoPageAnswersIsOther(t *testing.T) {
	rig := newVitalsRig()
	rig.post(`{"p":"/wp-admin/x","LCP":100}`)
	rig.post(`{"p":"/blog/hello/../hello","LCP":100}`)
	out := rig.book.render()
	if !strings.Contains(out, `borgo_web_vitals_lcp_seconds_count{route="other",device="desktop"} 1`) {
		t.Errorf("an unrouted path was not other:\n%s", out)
	}
	// cleaned before it is named, as the front names a request
	if !strings.Contains(out, `borgo_web_vitals_lcp_seconds_count{route="/blog/:slug",device="desktop"} 1`) {
		t.Errorf("a path with a dot segment was not cleaned:\n%s", out)
	}
	if strings.Contains(out, "wp-admin") {
		t.Error("an unrouted path reached /metrics")
	}
}

func TestVitalsRoutesPastTheCapFoldIntoOther(t *testing.T) {
	book := newVitalsBook()
	for i := 0; i < maxMetricRoutes+20; i++ {
		book.record(fmt.Sprintf("/r%d", i), "", "desktop", map[int]float64{0: 1})
	}
	out := book.render()
	if n := strings.Count(out, "borgo_web_vitals_lcp_seconds_count{"); n > maxMetricRoutes+1 {
		t.Errorf("%d series, want at most %d", n, maxMetricRoutes+1)
	}
	if !strings.Contains(out, `route="other"`) {
		t.Error("the routes past the cap were not folded into other")
	}
}

func TestVitalsRefusals(t *testing.T) {
	for _, c := range []struct {
		name    string
		method  string
		body    string
		headers []string
		status  int
		reason  string
	}{
		{"a get", http.MethodGet, "", nil, http.StatusMethodNotAllowed, "method"},
		{"another site's page", http.MethodPost, `{"p":"/","LCP":1}`, []string{"Sec-Fetch-Site", "cross-site"}, http.StatusForbidden, "cross_site"},
		{"a sibling site's page", http.MethodPost, `{"p":"/","LCP":1}`, []string{"Sec-Fetch-Site", "same-site"}, http.StatusForbidden, "cross_site"},
		{"too large", http.MethodPost, `{"p":"/` + strings.Repeat("a", 2000) + `"}`, nil, http.StatusRequestEntityTooLarge, "too_large"},
		{"not json", http.MethodPost, `LCP=1`, nil, http.StatusBadRequest, "malformed"},
		{"an array", http.MethodPost, `[1]`, nil, http.StatusBadRequest, "malformed"},
		{"no path", http.MethodPost, `{"LCP":1}`, nil, http.StatusBadRequest, "malformed"},
		{"a url", http.MethodPost, `{"p":"https://x.test/","LCP":1}`, nil, http.StatusBadRequest, "malformed"},
		{"a protocol-relative path", http.MethodPost, `{"p":"//x.test/","LCP":1}`, nil, http.StatusBadRequest, "malformed"},
		{"a query", http.MethodPost, `{"p":"/?token=1","LCP":1}`, nil, http.StatusBadRequest, "malformed"},
		{"a device of its own", http.MethodPost, `{"p":"/","d":"iPhone 16 Pro","LCP":1}`, nil, http.StatusBadRequest, "malformed"},
		{"a negative time", http.MethodPost, `{"p":"/","LCP":-1}`, nil, http.StatusBadRequest, "malformed"},
		{"an hour", http.MethodPost, `{"p":"/","TTFB":3600000}`, nil, http.StatusBadRequest, "malformed"},
		{"a string", http.MethodPost, `{"p":"/","CLS":"0.1"}`, nil, http.StatusBadRequest, "malformed"},
		{"a cls past reason", http.MethodPost, `{"p":"/","CLS":1000}`, nil, http.StatusBadRequest, "malformed"},
	} {
		t.Run(c.name, func(t *testing.T) {
			rig := newVitalsRig()
			r := httptest.NewRequest(c.method, vitalsPath, strings.NewReader(c.body))
			for i := 0; i+1 < len(c.headers); i += 2 {
				r.Header.Set(c.headers[i], c.headers[i+1])
			}
			w := httptest.NewRecorder()
			rig.handler.ServeHTTP(w, r)
			if w.Code != c.status {
				t.Fatalf("%d, want %d: %s", w.Code, c.status, w.Body)
			}
			out := rig.book.render()
			if !strings.Contains(out, fmt.Sprintf(`borgo_web_vitals_refused_total{reason="%s"} 1`, c.reason)) {
				t.Errorf("not counted as %s:\n%s", c.reason, out)
			}
			if !strings.Contains(out, "borgo_web_vitals_reports_total 0\n") {
				t.Error("a refused report was counted as taken")
			}
		})
	}
}

// a body that says nothing of its length is read to the cap and no further
func TestVitalsAChunkedBodyIsBoundedToo(t *testing.T) {
	rig := newVitalsRig()
	r := httptest.NewRequest(http.MethodPost, vitalsPath, io.MultiReader(strings.NewReader(`{"p":"/","x":"`), strings.NewReader(strings.Repeat("a", 1<<20))))
	r.ContentLength = -1
	w := httptest.NewRecorder()
	rig.handler.ServeHTTP(w, r)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("%d", w.Code)
	}
}

func TestVitalsOneClientIsLimited(t *testing.T) {
	rig := newVitalsRig()
	for i := 0; i < vitalsPerClient; i++ {
		if w := rig.post(`{"p":"/","LCP":10}`); w.Code != http.StatusNoContent {
			t.Fatalf("report %d: %d", i, w.Code)
		}
	}
	w := rig.post(`{"p":"/","LCP":10}`)
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("past the limit: %d %q", w.Code, w.Header().Get("Retry-After"))
	}
	// another client is not
	r := httptest.NewRequest(http.MethodPost, vitalsPath, strings.NewReader(`{"p":"/","LCP":10}`))
	r.RemoteAddr = "198.51.100.9:4000"
	w = httptest.NewRecorder()
	rig.handler.ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("another client: %d", w.Code)
	}
	if !strings.Contains(rig.book.render(), `borgo_web_vitals_refused_total{reason="rate_limited"} 1`) {
		t.Error("the refusal was not counted")
	}
}

// the book of the rate limit holds no address: a hash of it under a key of
// the boot's, which another boot - another key - does not reproduce
func TestVitalsTheLimitKeepsNoAddress(t *testing.T) {
	limit := newVitalsLimit(trustAll)
	handler := vitalsHandlerLimited(newVitalsBook(), limit, func(*http.Request, string) (string, string) { return "/", "" })
	for _, addr := range []string{"203.0.113.7:4000", "[2001:db8::1]:4000"} {
		r := httptest.NewRequest(http.MethodPost, vitalsPath, strings.NewReader(`{"p":"/","LCP":10}`))
		r.RemoteAddr = addr
		handler.ServeHTTP(httptest.NewRecorder(), r)
	}
	if len(limit.book.book) != 2 {
		t.Fatalf("%d keys in the book", len(limit.book.book))
	}
	for key := range limit.book.book {
		if strings.Contains(key, "203.0.113") || strings.Contains(key, "2001:db8") || strings.Contains(key, ".") || strings.Contains(key, ":") || len(key) != 32 {
			t.Errorf("the book holds %q", key)
		}
	}
	r := httptest.NewRequest(http.MethodPost, vitalsPath, nil)
	r.RemoteAddr = "203.0.113.7:4000"
	if limit.key(r) == newVitalsLimit(trustAll).key(r) {
		t.Error("two boots count one address under one key")
	}
	// one /64 is one client, as borgo.Limit counts it
	r2 := httptest.NewRequest(http.MethodPost, vitalsPath, nil)
	a, b := *r2, *r2
	a.RemoteAddr, b.RemoteAddr = "[2001:db8::1]:1", "[2001:db8::ffff]:2"
	if limit.key(&a) != limit.key(&b) {
		t.Error("two addresses of one /64 are counted apart")
	}
}

// through the front: the address is the front's own while BORGO_VITALS is
// on, the report is filed under the pattern of the route table, /metrics
// writes it, and nothing of it reaches the render service
func TestVitalsThroughTheFront(t *testing.T) {
	var rendered []string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"boot":"b1","routes":[{"pattern":"/"},{"pattern":"/posts/:slug"}]}`)
			return
		}
		rendered = append(rendered, r.Method+" "+r.URL.Path)
		w.Header().Set(bootHeader, "b1")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<html>%s</html>", r.URL.Path)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	m := newMetrics(time.Now())
	m.vitals = newVitalsBook()
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, metrics: m, vitals: m.vitals}, u, testInternalKey, testRenderWait)

	r := httptest.NewRequest(http.MethodPost, "/_vitals", strings.NewReader(`{"p":"/posts/hello","d":"desktop","LCP":1800}`))
	r.RemoteAddr = "127.0.0.1:5000"
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("POST /_vitals: %d %s", w.Code, w.Body)
	}
	w = httptest.NewRecorder()
	mr := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	mr.RemoteAddr = "127.0.0.1:5000"
	front.ServeHTTP(w, mr)
	if !strings.Contains(w.Body.String(), `borgo_web_vitals_lcp_seconds_count{route="/posts/:slug",device="desktop"} 1`) {
		t.Errorf("/metrics lacks the report:\n%s", w.Body)
	}
	// the report is no request of a page: it is not counted as one
	if strings.Contains(w.Body.String(), `borgo_http_requests_total{route="/_vitals"`) {
		t.Error("the report was counted as a page request")
	}
	if len(rendered) != 0 {
		t.Errorf("the render service was asked %v", rendered)
	}

	// off, the address is the pages' as it always was
	off := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, metrics: newMetrics(time.Now())}, u, testInternalKey, testRenderWait)
	w = httptest.NewRecorder()
	off.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/_vitals", nil))
	if w.Code != 200 || len(rendered) != 1 || rendered[0] != "GET /_vitals" {
		t.Fatalf("with vitals off /_vitals was not the pages': %d %v", w.Code, rendered)
	}
}

// the copies the cache keeps on disk carry the script, or not, and its sample
func TestVitalsArePartOfThePersistedCopiesKey(t *testing.T) {
	t.Setenv("BORGO_CSP", "")
	t.Setenv("BORGO_SECURITY_HEADERS", "")
	t.Setenv("BORGO_ASSET_ORIGIN", "")
	t.Setenv(vitalsEnv, "")
	t.Setenv(vitalsSampleEnv, "")
	none := headersKey()
	if none != "" {
		t.Fatalf("with nothing set the key changed: %q", none)
	}
	t.Setenv(vitalsEnv, "1")
	on := headersKey()
	t.Setenv(vitalsSampleEnv, "0.5")
	sampled := headersKey()
	if on == "" || sampled == "" || on == sampled {
		t.Errorf("keys: off %q, on %q, sampled %q", none, on, sampled)
	}
}

// with sites.ts a report is filed under the site its request was decided to
// be for as well; without, the series keep the labels they had
func TestVitalsASiteIsALabelOnlyWhereThereAreSites(t *testing.T) {
	book := newVitalsBook()
	book.record("/docs/:slug", "react", "mobile", map[int]float64{0: 1.2})
	book.record("/docs/:slug", "vue", "mobile", map[int]float64{0: 3})
	book.record("/", "", "desktop", map[int]float64{0: 1})
	out := book.render()
	for _, want := range []string{
		`borgo_web_vitals_lcp_seconds_count{route="/docs/:slug",site="react",device="mobile"} 1`,
		`borgo_web_vitals_lcp_seconds_count{route="/docs/:slug",site="vue",device="mobile"} 1`,
		`borgo_web_vitals_lcp_seconds_count{route="/",device="desktop"} 1`,
	} {
		if !strings.Contains(out, want+"\n") {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
	rig := newVitalsRig()
	r := httptest.NewRequest(http.MethodPost, vitalsPath, strings.NewReader(`{"p":"/","LCP":10}`))
	rig.handler.ServeHTTP(httptest.NewRecorder(), withSiteID(r, "react"))
	if !strings.Contains(rig.book.render(), `borgo_web_vitals_lcp_seconds_count{route="/",site="react",device="desktop"} 1`) {
		t.Errorf("the request's site is not the label:\n%s", rig.book.render())
	}
}
