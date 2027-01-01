package borgo

import (
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCountryCodeKeepsCountriesOnly(t *testing.T) {
	for in, want := range map[string]string{
		"IT": "IT", "it": "IT", " us ": "US", "xK": "XK", "Gb": "GB",
		"": "", "X": "", "ITA": "", "I1": "", "T1": "", "XX": "", "xx": "", "ZZ": "", "AA": "",
		"EU": "", "AP": "", "QM": "", "QZ": "", "QL": "QL", "XA": "", "XZ": "",
		"I\x00": "", "{}": "", "@A": "", "`a": "", "\xc3\xa9": "", "1T": "",
	} {
		if got := countryCode(in); got != want {
			t.Errorf("countryCode(%q) = %q, want %q", in, got, want)
		}
	}
}

func mustCIDR(t *testing.T, s string) *net.IPNet {
	t.Helper()
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func fixtureGeo(t *testing.T) *geoDB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "country.mmdb")
	writeFixture(t, path, fixtureNets(), 0, time.Now())
	g, err := openGeoDB(path)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func countryOf(conf *countryConfig, peer string, headers map[string][]string) string {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = peer
	for name, values := range headers {
		r.Header[http.CanonicalHeaderKey(name)] = values
	}
	return conf.resolve(r)
}

// the header is the proxy's word, and a client that reaches the port itself
// is not a proxy
func TestTheHeaderIsBelievedFromATrustedProxyAlone(t *testing.T) {
	proxy := []*net.IPNet{mustCIDR(t, "10.0.0.0/8")}
	headerOnly := &countryConfig{header: "Cf-Ipcountry", trusted: proxy}
	both := &countryConfig{header: "Cf-Ipcountry", trusted: proxy, geo: fixtureGeo(t)}
	geoFirst := &countryConfig{header: "Cf-Ipcountry", trusted: proxy, geo: both.geo, geoFirst: true}
	for _, tc := range []struct {
		name    string
		conf    *countryConfig
		peer    string
		headers map[string][]string
		want    string
	}{
		{"from the proxy", headerOnly, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"it"}}, "IT"},
		{"spoofed by a client", headerOnly, "203.0.113.9:1", map[string][]string{"CF-IPCountry": {"US"}}, ""},
		{"spoofed, the database answers", both, "203.0.113.9:1", map[string][]string{"CF-IPCountry": {"US"}}, "IT"},
		{"spoofed with a forwarded chain", both, "203.0.113.9:1", map[string][]string{"CF-IPCountry": {"US"}, "X-Forwarded-For": {"198.51.100.7"}}, "IT"},
		{"twice", headerOnly, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"IT", "FR"}}, ""},
		{"empty", headerOnly, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {""}}, ""},
		{"absent", headerOnly, "10.0.0.1:1", nil, ""},
		{"another header", headerOnly, "10.0.0.1:1", map[string][]string{"X-Vercel-IP-Country": {"IT"}}, ""},
		{"unknown, the database answers", both, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"XX"}, "X-Forwarded-For": {"198.51.100.7"}}, "US"},
		{"tor, the database answers", both, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"T1"}, "X-Forwarded-For": {"198.51.100.7"}}, "US"},
		{"header first", both, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"DE"}, "X-Forwarded-For": {"198.51.100.7"}}, "DE"},
		{"database first", geoFirst, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"DE"}, "X-Forwarded-For": {"198.51.100.7"}}, "US"},
		{"database first, it does not know", geoFirst, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"DE"}, "X-Forwarded-For": {"100.64.0.1"}}, "DE"},
		{"a non-country from the database", both, "192.0.2.4:1", nil, ""},
		{"an address the database lacks", both, "100.64.0.1:1", nil, ""},
		{"nothing configured", &countryConfig{trusted: proxy}, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"IT"}}, ""},
		{"no config at all", nil, "10.0.0.1:1", map[string][]string{"CF-IPCountry": {"IT"}}, ""},
	} {
		if got := countryOf(tc.conf, tc.peer, tc.headers); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestCountrySettingsGrammar(t *testing.T) {
	path := filepath.Join(t.TempDir(), "country.mmdb")
	writeFixture(t, path, fixtureNets(), 0, time.Now())
	broken := filepath.Join(t.TempDir(), "broken.mmdb")
	os.WriteFile(broken, []byte("not a database"), 0o644)
	for _, tc := range []struct {
		header, order, db string
		ok                bool
	}{
		{"", "", "", true},
		{"CF-IPCountry", "", "", true},
		{"cloudfront-viewer-country", "geoip,header", path, true},
		{"", "GeoIP, Header", path, true},
		{"CF IPCountry", "", "", false},
		{"CF-IPCountry:", "", "", false},
		{"X-Borgo-Country", "", "", false},
		{"x-borgo-session", "", "", false},
		{"", "geoip", "", false},
		{"", "header,geoip,header", "", false},
		{"", "", filepath.Join(t.TempDir(), "missing.mmdb"), false},
		{"", "", broken, false},
		{"   ", "", "", false},
		{"Host", "", "", false},
		{"connection", "", "", false},
		{"Proxy-Authorization", "", "", false},
		{"Cookie", "", "", false},
		{"X-Forwarded-For", "", "", false},
		{"X_Borgo_Country", "", "", false},
		{"Forwarded", "", "", false},
		{"", "  ", "", false},
		{"", "h e a d e r , g e o i p", "", false},
		{"", " geoip , header ", "", true},
		{"", "", t.TempDir(), false},
	} {
		t.Setenv("BORGO_COUNTRY_HEADER", tc.header)
		t.Setenv("BORGO_COUNTRY_ORDER", tc.order)
		t.Setenv("BORGO_GEOIP_DB", tc.db)
		conf, err := countryFromEnv(nil)
		if (err == nil) != tc.ok {
			t.Errorf("%q %q %q: error %v", tc.header, tc.order, tc.db, err)
		}
		if err == nil && tc.header != "" && conf.header != http.CanonicalHeaderKey(tc.header) {
			t.Errorf("%q kept as %q", tc.header, conf.header)
		}
		if err == nil && tc.db != "" && conf.geo == nil {
			t.Errorf("%q: no database", tc.db)
		}
	}
	// CheckEnv refuses what Serve would, a file that is not a database included
	t.Setenv("BORGO_COUNTRY_HEADER", "")
	t.Setenv("BORGO_COUNTRY_ORDER", "")
	t.Setenv("BORGO_GEOIP_DB", filepath.Join(t.TempDir(), "missing.mmdb"))
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_GEOIP_DB") {
		t.Errorf("CheckEnv with a missing database: %v", err)
	}
	t.Setenv("BORGO_GEOIP_DB", broken)
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_GEOIP_DB") {
		t.Errorf("CheckEnv with a file that is not a database: %v", err)
	}
	t.Setenv("BORGO_GEOIP_DB", "")
	t.Setenv("BORGO_COUNTRY_ORDER", "header")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_COUNTRY_ORDER") {
		t.Errorf("CheckEnv with a bad order: %v", err)
	}
}

// what the front decided reaches the render service under its own name, and
// what a client wrote under that name reaches nothing
func TestTheFrontStatesTheCountryToTheRenderServiceAndTheAPI(t *testing.T) {
	conf := &countryConfig{header: "Cf-Ipcountry", trusted: []*net.IPNet{mustCIDR(t, "10.0.0.0/8")}, geo: fixtureGeo(t)}
	var apiSaw, apiHeader string
	api := http.NewServeMux()
	api.HandleFunc("GET /api/where", func(w http.ResponseWriter, r *http.Request) {
		apiSaw, apiHeader = Country(r), r.Header.Get(countryHeader)
		w.WriteHeader(204)
	})
	var rendered http.Header
	renderer := fakeRenderer(t, &rendered)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(Middleware(api), frontOptions{trusted: conf.trusted, country: conf}, u, testInternalKey, testRenderWait)

	for _, tc := range []struct {
		peer, cf, forged, want string
	}{
		{"10.0.0.1:1", "it", "FR", "IT"},
		{"203.0.113.9:1", "US", "FR", "IT"},
		{"100.64.0.1:1", "US", "FR", ""},
	} {
		page := httptest.NewRequest(http.MethodGet, "/about", nil)
		page.RemoteAddr = tc.peer
		page.Header.Set("CF-IPCountry", tc.cf)
		page.Header.Set(countryHeader, tc.forged)
		rendered = nil
		front.ServeHTTP(httptest.NewRecorder(), page)
		if got := rendered.Get(countryHeader); got != tc.want || len(rendered.Values(countryHeader)) > 1 {
			t.Errorf("peer %s: the render service was told %q, want %q", tc.peer, rendered.Values(countryHeader), tc.want)
		}

		call := httptest.NewRequest(http.MethodGet, "/api/where", nil)
		call.RemoteAddr = tc.peer
		call.Header.Set("CF-IPCountry", tc.cf)
		call.Header.Set(countryHeader, tc.forged)
		apiSaw, apiHeader = "unread", "unread"
		front.ServeHTTP(httptest.NewRecorder(), call)
		if apiSaw != tc.want || apiHeader != "" {
			t.Errorf("peer %s: the api read %q with the header %q left, want %q", tc.peer, apiSaw, apiHeader, tc.want)
		}
	}
}

// a loader's call is the render service's, on loopback: the country is the
// one it restates past the key, never decided again from that connection
func TestTheInternalListenerBelievesTheStatedCountryPastTheKey(t *testing.T) {
	var saw, left string
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		saw, left = Country(r), r.Header.Get(countryHeader)
		w.WriteHeader(204)
	})
	guarded := requireInternalKey(testInternalKey, inner)
	for _, tc := range []struct {
		key, stated, want string
		code              int
	}{
		{testInternalKey, "IT", "IT", 204},
		{testInternalKey, "it", "IT", 204},
		{testInternalKey, "XX", "", 204},
		{testInternalKey, "", "", 204},
		{"wrong", "IT", "unread", 403},
	} {
		saw, left = "unread", ""
		r := httptest.NewRequest(http.MethodGet, "/api/where", nil)
		r.RemoteAddr = "127.0.0.1:9"
		r.Header.Set(internalKeyHeader, tc.key)
		r.Header.Set("CF-IPCountry", "DE")
		if tc.stated != "" {
			r.Header.Set(countryHeader, tc.stated)
		}
		w := httptest.NewRecorder()
		guarded.ServeHTTP(w, r)
		if w.Code != tc.code || saw != tc.want || left != "" {
			t.Errorf("key %q stated %q: %d, country %q, header left %q", tc.key, tc.stated, w.Code, saw, left)
		}
	}
}

func TestAnApiAloneDecidesTheCountryAndDropsAForgedOne(t *testing.T) {
	conf := &countryConfig{header: "Cf-Ipcountry", trusted: []*net.IPNet{mustCIDR(t, "10.0.0.0/8")}}
	var saw, left string
	api := http.NewServeMux()
	api.HandleFunc("GET /api/where", func(w http.ResponseWriter, r *http.Request) {
		saw, left = Country(r), r.Header.Get(countryHeader)
		w.WriteHeader(204)
	})
	h := observeRequests(nil, false, observation{country: conf}, apiOnlyHandler(nil, 1<<20, nil, api, nil))
	for peer, want := range map[string]string{"10.0.0.1:1": "IT", "203.0.113.9:1": ""} {
		r := httptest.NewRequest(http.MethodGet, "/api/where", nil)
		r.RemoteAddr = peer
		r.Header.Set("CF-IPCountry", "IT")
		r.Header.Set(countryHeader, "FR")
		h.ServeHTTP(httptest.NewRecorder(), r)
		if saw != want || left != "" {
			t.Errorf("peer %s: %q with %q left, want %q", peer, saw, left, want)
		}
	}
}

// a shared copy is rendered for nobody: no country rides along, whoever
// triggered the render
func TestASharedRenderCarriesNoCountry(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/news", nil)
	r.Header.Set(countryHeader, "IT")
	r.Header.Set("CF-IPCountry", "IT")
	anon := anonymised(r)
	if anon.Header.Get(countryHeader) != "" || anon.Header.Get("CF-IPCountry") != "" {
		t.Errorf("anonymised kept a country: %v", anon.Header)
	}
}

// the access log counts visits by country when a source is configured; the
// country is decided once however many readers ask
func TestTheAccessLogCarriesTheCountry(t *testing.T) {
	buf := captured(t)
	conf := &countryConfig{header: "Cf-Ipcountry", trusted: []*net.IPNet{mustCIDR(t, "10.0.0.0/8")}}
	var inHandler string
	h := func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("CF-IPCountry", "FR")
		inHandler = Country(r)
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "10.0.0.1:1"
	r.Header.Set("CF-IPCountry", "IT")
	observeRequests(nil, false, observation{accessLog: true, country: conf}, http.HandlerFunc(h)).ServeHTTP(httptest.NewRecorder(), r)
	recs := records(t, buf)
	if len(recs) != 1 || recs[0]["country"] != "IT" || inHandler != "IT" {
		t.Errorf("handler %q, records %v", inHandler, recs)
	}

	buf.Reset()
	observeRequests(nil, false, observation{accessLog: true}, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).ServeHTTP(httptest.NewRecorder(), r)
	if recs := records(t, buf); len(recs) != 1 {
		t.Fatalf("records %v", recs)
	} else if _, has := recs[0]["country"]; has {
		t.Errorf("without a source the record still names a country: %v", recs[0])
	}
}

// the name is between the two halves: an answer of the render service that
// carries it does not hand it to the browser
func TestTheCountryIsNeverOnAResponse(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(countryHeader, r.Header.Get(countryHeader))
		w.WriteHeader(200)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	conf := &countryConfig{header: "Cf-Ipcountry", trusted: trustAll}
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, country: conf}, u, testInternalKey, testRenderWait)
	r := httptest.NewRequest(http.MethodGet, "/about", nil)
	r.Header.Set("CF-IPCountry", "IT")
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if got := w.Header().Values(countryHeader); w.Code != 200 || len(got) != 0 {
		t.Errorf("%d, the browser was handed %q", w.Code, got)
	}
}
