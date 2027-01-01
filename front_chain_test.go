package borgo

import (
	"maps"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"
)

// applyByGetAndSet is apply as it was written before its headers shared an
// allocation: Get and Set, which fold the key on every call
func (c *securityConfig) applyByGetAndSet(h http.Header) {
	if c == nil || !c.enabled {
		return
	}
	for _, kv := range staticSecurity {
		if h.Get(kv[0]) == "" {
			h.Set(kv[0], kv[1])
		}
	}
	if c.hsts && h.Get("Strict-Transport-Security") == "" {
		h.Set("Strict-Transport-Security", c.hstsValue)
	}
	if c.permissions != "" && h.Get("Permissions-Policy") == "" {
		h.Set("Permissions-Policy", c.permissions)
	}
	if c.csp == "" || h.Get("Content-Security-Policy") != "" {
		return
	}
	ct := strings.ToLower(h.Get("Content-Type"))
	if strings.HasPrefix(ct, "text/html") || strings.HasPrefix(ct, "image/svg+xml") {
		h.Set("Content-Security-Policy", c.csp)
	}
}

// every key apply writes by indexing the map is in the form the map is
// indexed by: a key that was not would add a second header beside a
// handler's own
func TestSecurityHeaderKeysAreCanonical(t *testing.T) {
	keys := []string{"Strict-Transport-Security", "Permissions-Policy", "Content-Security-Policy"}
	for _, kv := range staticSecurity {
		keys = append(keys, kv[0])
	}
	for _, k := range keys {
		if http.CanonicalHeaderKey(k) != k {
			t.Errorf("%q is not canonical: %q", k, http.CanonicalHeaderKey(k))
		}
	}
	if securityHeadersMax != len(keys) {
		t.Errorf("room for %d headers, and %d can be added", securityHeadersMax, len(keys))
	}
}

func TestSecurityApplyAddsWhatGetAndSetAdded(t *testing.T) {
	configs := map[string]*securityConfig{
		"nil":           nil,
		"off":           {enabled: false, csp: cspDefault},
		"default":       {enabled: true, csp: cspDefault, hstsValue: hstsValue},
		"no csp":        {enabled: true, hstsValue: hstsValue},
		"hsts":          {enabled: true, csp: cspDefault, hsts: true, hstsValue: "max-age=63072000; includeSubDomains; preload"},
		"everything on": {enabled: true, csp: "default-src 'none'", hsts: true, hstsValue: hstsValue, permissions: "camera=(), geolocation=()"},
	}
	responses := map[string]http.Header{
		"nothing set":        {},
		"json":               {"Content-Type": {"application/json"}},
		"html":               {"Content-Type": {"text/html; charset=utf-8"}},
		"html, shouted":      {"Content-Type": {"TEXT/HTML"}},
		"svg":                {"Content-Type": {"image/svg+xml"}},
		"a handler's own":    {"Content-Type": {"text/html"}, "X-Frame-Options": {"SAMEORIGIN"}, "Content-Security-Policy": {"default-src 'none'"}, "Referrer-Policy": {"no-referrer"}},
		"own hsts and perms": {"Strict-Transport-Security": {"max-age=1"}, "Permissions-Policy": {"camera=(self)"}, "Cross-Origin-Opener-Policy": {"same-origin"}},
		// present and empty is absent to Get: the first value is what it reads
		"empty values":       {"Content-Type": {"text/html"}, "X-Frame-Options": {""}, "X-Content-Type-Options": {}, "Content-Security-Policy": {""}, "Strict-Transport-Security": {"", "max-age=1"}},
		"two values":         {"Content-Type": {"text/html", "text/plain"}, "X-Frame-Options": {"SAMEORIGIN", "DENY"}, "Content-Security-Policy": {"a", "b"}},
		"empty then set":     {"Referrer-Policy": {"", "no-referrer"}, "Permissions-Policy": {"", "camera=()"}},
		"another spelling":   {"content-type": {"text/html"}, "x-frame-options": {"SAMEORIGIN"}, "content-security-policy": {"default-src 'none'"}},
		"content type last":  {"Content-Type": {"application/json", "text/html"}},
		"a nil content type": {"Content-Type": nil},
	}
	for configName, cfg := range configs {
		for responseName, response := range responses {
			want, got := response.Clone(), response.Clone()
			if want == nil {
				want, got = http.Header{}, http.Header{}
			}
			// Clone drops a key with no values: put those back as they were
			for k, v := range response {
				if len(v) == 0 {
					want[k], got[k] = v, v
				}
			}
			cfg.applyByGetAndSet(want)
			cfg.apply(got)
			if !reflect.DeepEqual(map[string][]string(got), map[string][]string(want)) {
				t.Errorf("%s on %s:\n got %v\nwant %v", configName, responseName, got, want)
			}
		}
	}
}

// the values apply adds share one backing array: whoever adds to one of
// them afterwards must not write into the next
func TestSecurityHeadersAddedTogetherStayApart(t *testing.T) {
	cfg := &securityConfig{enabled: true, csp: cspDefault, hsts: true, hstsValue: hstsValue, permissions: "camera=()"}
	h := http.Header{"Content-Type": {"text/html"}}
	cfg.apply(h)
	before := maps.Clone(h)
	snapshot := map[string]string{}
	for k, v := range h {
		if len(v) != 1 || cap(v) != 1 {
			t.Errorf("%s: %d values in room for %d", k, len(v), cap(v))
		}
		snapshot[k] = v[0]
	}
	keys := make([]string, 0, len(h))
	for k := range h {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		h.Add(k, "added by a handler")
	}
	for k, first := range snapshot {
		if got := h[k]; len(got) != 2 || got[0] != first || got[1] != "added by a handler" {
			t.Errorf("%s after an Add to every header: %q", k, got)
		}
		// and the slice the header held before the Add still reads its own value
		if before[k][0] != first {
			t.Errorf("%s: its first slice now reads %q", k, before[k][0])
		}
	}
	// two responses share nothing
	a, b := http.Header{}, http.Header{}
	cfg.apply(a)
	cfg.apply(b)
	a["X-Frame-Options"][0] = "changed in one response"
	if b.Get("X-Frame-Options") != "DENY" {
		t.Errorf("another response's header reads %q", b.Get("X-Frame-Options"))
	}
}

// the public port copies the request once for its id, its label and its
// collector of upload files, and a handler behind it finds all three where
// it always found them
func TestThePublicPortHandsAHandlerItsIDItsLabelAndItsCollector(t *testing.T) {
	type seen struct {
		id        string
		header    string
		label     *routeLabel
		collector *formCleanup
		pattern   string
	}
	var got seen
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/seen/{n}", func(w http.ResponseWriter, r *http.Request) {
		c, _ := r.Context().Value(formCleanupKey{}).(*formCleanup)
		got = seen{id: RequestID(r), header: r.Header.Get(requestIDHeader), label: labelOf(r), collector: c, pattern: r.Pattern}
		w.WriteHeader(204)
	})
	u, _ := url.Parse("http://127.0.0.1:1")
	m := newMetrics(time.Now())
	front := newFrontHandler(Middleware(mux), frontOptions{metrics: m}, u, testInternalKey, testRenderWait)
	for range 2 {
		got = seen{}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", "/api/seen/7", nil))
		if w.Code != 204 {
			t.Fatalf("%d", w.Code)
		}
		if got.id == "" || got.id != got.header || got.id != w.Header().Get(requestIDHeader) {
			t.Errorf("id %q, on the request %q, on the response %q", got.id, got.header, w.Header().Get(requestIDHeader))
		}
		if got.label == nil || got.collector == nil {
			t.Errorf("label %v, collector %v", got.label, got.collector)
		}
		// the layers inside copied nothing: the mux wrote its pattern on the
		// request the front reads its label from
		if got.pattern != "GET /api/seen/{n}" || got.label.pattern != "GET /api/seen/{n}" {
			t.Errorf("pattern %q, counted as %q", got.pattern, got.label.pattern)
		}
	}
	if text := m.render(time.Now()); !strings.Contains(text, `borgo_http_requests_total{route="GET /api/seen/{n}",status="204"} 2`) {
		t.Errorf("the two requests were not counted under their pattern:\n%s", text)
	}
	// a port that is not the outermost collects nothing of its own
	inner := observeRequests(nil, false, observation{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, _ := r.Context().Value(formCleanupKey{}).(*formCleanup)
		got.collector = c
	}))
	var outer *formCleanup
	withFormCleanup(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		outer, _ = r.Context().Value(formCleanupKey{}).(*formCleanup)
		inner.ServeHTTP(w, r)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
	if outer == nil || got.collector != outer {
		t.Errorf("the collector inside is %p, the outer layer's is %p", got.collector, outer)
	}
}

func benchFront(b *testing.B, target, acceptEncoding string) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/hello", func(w http.ResponseWriter, r *http.Request) {
		JSON(w, 200, struct {
			Message string `json:"message"`
		}{"hello, world"})
	})
	mux.HandleFunc("GET /api/items", func(w http.ResponseWriter, r *http.Request) {
		JSON(w, 200, benchItems(100))
	})
	u, _ := url.Parse("http://127.0.0.1:9")
	trusted, _ := trustedProxies()
	front := newFrontHandler(Middleware(mux), frontOptions{
		security: &securityConfig{enabled: true, csp: cspDefault, hstsValue: hstsValue},
		trusted:  trusted,
		csrf:     true,
		maxBody:  defaultMaxBody,
	}, u, strings.Repeat("k", 32), time.Second)
	r := httptest.NewRequest("GET", target, nil)
	r.RemoteAddr = "127.0.0.1:50000"
	b.ReportAllocs()
	for b.Loop() {
		// the chain writes on the request's header: a fresh one each time
		r.Header = http.Header{"Accept": {"*/*"}, "User-Agent": {"oha/1.15.0"}}
		if acceptEncoding != "" {
			r.Header["Accept-Encoding"] = []string{acceptEncoding}
		}
		front.ServeHTTP(&discardResponse{header: http.Header{}}, r)
	}
}

// the whole public chain around the benchmark's two api handlers, with no
// socket: what borgo adds to a request in cpu and allocations
func BenchmarkFrontHello(b *testing.B)   { benchFront(b, "/api/hello", "") }
func BenchmarkFrontList9kB(b *testing.B) { benchFront(b, "/api/items", "") }

// and as a browser asks, which is with a list of codings to read
func BenchmarkFrontHelloFromABrowser(b *testing.B) {
	benchFront(b, "/api/hello", "gzip, deflate, br, zstd")
}

// acceptsGzipBySplitting is acceptsGzip as it was written before it walked
// the header in place: each list split into a slice first
func acceptsGzipBySplitting(acceptEncoding string) bool {
	refuses := func(params []string) bool {
		for _, param := range params {
			name, value, ok := strings.Cut(param, "=")
			if !strings.EqualFold(strings.TrimSpace(name), "q") {
				continue
			}
			if !ok || !positiveQuality(value) {
				return true
			}
		}
		return false
	}
	var gzipYes, gzipNo, starYes, starNo bool
	for _, part := range strings.Split(acceptEncoding, ",") {
		params := strings.Split(part, ";")
		name := strings.TrimSpace(params[0])
		refused := refuses(params[1:])
		switch {
		case strings.EqualFold(name, "gzip"):
			gzipYes, gzipNo = gzipYes || !refused, gzipNo || refused
		case name == "*":
			starYes, starNo = starYes || !refused, starNo || refused
		}
	}
	switch {
	case gzipNo:
		return false
	case gzipYes:
		return true
	case starNo:
		return false
	}
	return starYes
}

// the decision is the one the splitting reader made, on every header that
// can be put together from the pieces such headers are made of
func TestAcceptsGzipWalkedInPlaceDecidesAsBefore(t *testing.T) {
	names := []string{"", "gzip", "GZIP", " gzip ", "*", "br", "identity", "x-gzip", "deflate", "g zip"}
	params := []string{"", ";", ";q", ";q=", ";q=0", ";q=1", ";Q=0.5", "; q = 0", ";q=0.000", ";q=1.000", ";q=2", ";x=1", ";x=1;q=0", ";q=1;q=0", ";q=0;q=1", ";;q=0", ";q=1;", ";=", ";q=abc;x"}
	seps := []string{",", ", ", " , ", ",,"}
	rng := rand.New(rand.NewSource(6))
	compared := 0
	check := func(header string) {
		compared++
		if got, want := acceptsGzip(header), acceptsGzipBySplitting(header); got != want {
			t.Fatalf("%q: %v, and by splitting %v", header, got, want)
		}
	}
	for _, n := range names {
		for _, p := range params {
			check(n + p)
			for _, m := range names {
				for _, sep := range seps {
					check(n + p + sep + m)
					check(m + sep + n + p)
				}
			}
		}
	}
	for range 20000 {
		var b strings.Builder
		for i, parts := 0, rng.Intn(5); i <= parts; i++ {
			if i > 0 {
				b.WriteString(seps[rng.Intn(len(seps))])
			}
			b.WriteString(names[rng.Intn(len(names))])
			b.WriteString(params[rng.Intn(len(params))])
		}
		check(b.String())
	}
	if compared < 20000 {
		t.Fatalf("compared %d headers", compared)
	}
}
