package borgo

import (
	"context"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// the verdicts of the /api guard; the action half is csrf.test.ts in bun
func TestApiCsrfRejectsMirrorsTheFrontServer(t *testing.T) {
	cases := []struct {
		method, cookie, header string
		want                   bool
		contentType            string
	}{
		{"GET", "borgo_csrf=t", "", false, ""},
		{"HEAD", "borgo_csrf=t", "", false, ""},
		{"OPTIONS", "borgo_csrf=t", "", false, ""},
		{"POST", "", "", false, ""}, // no cookie: not a browser this page armed
		// a session with no csrf cookie - a browser restarted, its session
		// cookie outliving the csrf one - is armed for what a plain form can
		// post cross-site, and only that: JSON and the other methods need a
		// preflight no foreign page gets
		{"POST", "borgo_session=s", "", true, "multipart/form-data; boundary=x"},
		{"POST", "borgo_session=s", "", true, "application/x-www-form-urlencoded"},
		{"POST", "borgo_session=s", "", true, "text/plain"},
		{"POST", "borgo_session=s", "", true, ""},
		{"POST", "borgo_session=s", "", false, "application/json"},
		{"PUT", "borgo_session=s", "", false, "multipart/form-data; boundary=x"},
		{"DELETE", "borgo_session=s", "", false, ""},
		{"POST", "borgo_csrf=t", "", true, ""},   // armed, no echo
		{"POST", "borgo_csrf=t", "x", true, ""},  // wrong echo
		{"POST", "borgo_csrf=t", "t", false, ""}, // the echo
		{"PUT", "borgo_csrf=t", "t", false, ""},
		{"DELETE", "borgo_csrf=t", "", true, ""},
		{"POST", "borgo_csrf=t; borgo_csrf=u", "t", true, ""}, // a tossed duplicate is no token
		{"POST", "borgo_csrf=t; borgo_csrf=u", "u", true, ""}, // whichever of the two is echoed
		{"POST", "borgo_csrf=t; borgo_csrf=t", "t", false, ""},
		{"POST", "borgo_csrf=t; borgo_csrf=a b", "t", true, ""}, // a duplicate net/http would drop still disagrees, as it does in bun
		{"POST", "borgo_csrf=", "", true, ""},                   // present and empty: armed, unreadable
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, "/api/x", nil)
		if c.cookie != "" {
			r.Header.Set("Cookie", c.cookie)
		}
		if c.header != "" {
			r.Header.Set(csrfHeader, c.header)
		}
		if c.contentType != "" {
			r.Header.Set("Content-Type", c.contentType)
		}
		if got := apiCsrfRejects(r); got != c.want {
			t.Errorf("%s cookie=%q header=%q type=%q: rejects=%v, want %v", c.method, c.cookie, c.header, c.contentType, got, c.want)
		}
	}
}

// under the token: what the browser says of who made the request. The
// verdicts of foreignOrigin in csrf-rejects.test.ts, on the same cases
func TestForeignOriginReadsTheBrowsersWord(t *testing.T) {
	cases := []struct {
		name, site, origin, host string
		want                     bool
	}{
		{"no word at all", "", "", "app.test", false},
		{"same origin by Sec-Fetch-Site", "same-origin", "", "app.test", false},
		{"typed into the address bar", "none", "", "app.test", false},
		{"another site", "cross-site", "", "app.test", true},
		{"a sibling subdomain", "same-site", "", "app.test", true},
		{"a value not known yet", "next-thing", "", "app.test", true},
		{"Sec-Fetch-Site decides before Origin", "same-origin", "https://evil.test", "app.test", false},
		{"same origin by Origin", "", "http://app.test", "app.test", false},
		{"the default port written out", "", "http://app.test:80", "app.test", false},
		{"the default port on the host's side", "", "http://app.test", "app.test:80", false},
		{"the default port of https", "", "https://app.test", "app.test:443", false},
		{"case is not a difference", "", "http://APP.test", "app.TEST", false},
		{"another host", "", "http://evil.test", "app.test", true},
		{"another port", "", "http://app.test:8080", "app.test", true},
		{"a sibling subdomain by Origin", "", "http://blog.app.test", "app.test", true},
		{"a host this one is a prefix of", "", "http://app.test.evil.example", "app.test", true},
		{"null", "", "null", "app.test", true},
		{"not an address", "", "garbage", "app.test", true},
	}
	for _, c := range cases {
		r := httptest.NewRequest("POST", "/api/x", nil)
		r.Host = c.host
		if c.site != "" {
			r.Header.Set("Sec-Fetch-Site", c.site)
		}
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if got := foreignOrigin(r); got != c.want {
			t.Errorf("%s: foreignOrigin=%v, want %v", c.name, got, c.want)
		}
	}
}

// a visitor who was never issued a token is still covered: what a form on
// another origin can post is refused by the browser's word alone, and what
// it cannot post without a preflight is left to the preflight
func TestApiCsrfRejectsAFormAnotherOriginPosted(t *testing.T) {
	cases := []struct {
		name, method, site, cookie, header, contentType string
		want                                            bool
	}{
		{"a form from another site, no cookie", "POST", "cross-site", "", "", "application/x-www-form-urlencoded", true},
		{"a form from a sibling subdomain, no cookie", "POST", "same-site", "", "", "multipart/form-data; boundary=x", true},
		{"text/plain from another site", "POST", "cross-site", "", "", "text/plain", true},
		{"no type from another site", "POST", "cross-site", "", "", "", true},
		{"with a token it tossed and echoes: a form cannot set the header, and this is refused first", "POST", "same-site", "borgo_csrf=t", "t", "application/x-www-form-urlencoded", true},
		{"json from another site is the preflight's to refuse", "POST", "cross-site", "", "", "application/json", false},
		{"the page's own form, no cookie yet", "POST", "same-origin", "", "", "application/x-www-form-urlencoded", false},
		{"a safe method from anywhere", "GET", "cross-site", "", "", "", false},
		{"no word from the browser: a client that is none", "POST", "", "", "", "application/x-www-form-urlencoded", false},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, "/api/x", nil)
		if c.site != "" {
			r.Header.Set("Sec-Fetch-Site", c.site)
		}
		if c.cookie != "" {
			r.Header.Set("Cookie", c.cookie)
		}
		if c.header != "" {
			r.Header.Set(csrfHeader, c.header)
		}
		if c.contentType != "" {
			r.Header.Set("Content-Type", c.contentType)
		}
		if got := apiCsrfRejects(r); got != c.want {
			t.Errorf("%s: rejects=%v, want %v", c.name, got, c.want)
		}
	}
}

// the same host over plain http is another origin: whoever is on the
// network writes that page. Only that direction is concluded
func TestForeignOriginRefusesTheSameHostWithoutTls(t *testing.T) {
	over := func(scheme, origin string) bool {
		r := httptest.NewRequest("POST", "/api/x", nil)
		r.Host = "app.test"
		r.Header.Set("Origin", origin)
		return foreignOrigin(r.WithContext(context.WithValue(r.Context(), schemeKey{}, scheme)))
	}
	if !over("https", "http://app.test") {
		t.Error("an http page posting to the https site was read as the site's own")
	}
	if over("https", "https://app.test") {
		t.Error("the https site's own form was refused")
	}
	// a proxy that ends tls without saying so: this side believes http of
	// a page that was https, and it is the app's own form
	if over("http", "https://app.test") {
		t.Error("behind a proxy that ends tls the app's own form was refused")
	}
	if over("http", "http://app.test") {
		t.Error("the http site's own form was refused")
	}
}

func TestCsrfEnforcedFollowsTheFrontServersRule(t *testing.T) {
	for _, c := range []struct {
		csrf, dev string
		want      bool
	}{
		{"", "", true},   // production by default
		{"", "1", true},  // and under borgo dev, since 2.0
		{"", "0", true},  // explicitly not dev
		{"1", "1", true}, // BORGO_CSRF decides either way
		{"0", "", false},
		{"true", "1", true},
	} {
		t.Setenv("BORGO_CSRF", c.csrf)
		t.Setenv("BORGO_DEV", c.dev)
		got, err := csrfEnforced()
		if err != nil || got != c.want {
			t.Errorf("BORGO_CSRF=%q BORGO_DEV=%q: %v %v, want %v", c.csrf, c.dev, got, err, c.want)
		}
	}
	t.Setenv("BORGO_CSRF", "yes")
	if _, err := csrfEnforced(); err == nil {
		t.Error("BORGO_CSRF=yes was read as something")
	} else if !strings.Contains(err.Error(), "unset means on") || strings.Contains(err.Error(), "off in dev") {
		t.Errorf("the refusal still describes the default of 1.x: %v", err)
	}
	t.Setenv("BORGO_CSRF", "")
	t.Setenv("BORGO_DEV", "maybe")
	if _, err := csrfEnforced(); err == nil {
		t.Error("BORGO_DEV=maybe was read as something")
	}
}

// under borgo dev the refusal says which of the two mistakes it is, since
// that is where the check is first met (2.0); production says what it said
func TestCsrfRefusalNamesItsCauseUnderDevOnly(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	form := func() *http.Request {
		r := httptest.NewRequest("POST", "/api/tasks", strings.NewReader("title=a"))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Cookie", "borgo_csrf=tok")
		return r
	}
	fetchNoHeader := func() *http.Request {
		r := httptest.NewRequest("POST", "/api/tasks", strings.NewReader(`{"title":"a"}`))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Cookie", "borgo_csrf=tok")
		return r
	}
	stale := func() *http.Request {
		r := fetchNoHeader()
		r.Header.Set("X-CSRF-Token", "other")
		return r
	}
	foreign := func() *http.Request {
		r := form()
		r.Header.Set("Sec-Fetch-Site", "cross-site")
		return r
	}
	sessionOnly := func() *http.Request {
		r := form()
		r.Header.Set("Cookie", "borgo_session=x")
		return r
	}
	for _, c := range []struct {
		name string
		req  func() *http.Request
		want []string
	}{
		{"a form posted to /api", form, []string{"<form>", "<CsrfField />", "apiFetch", "POST /api/tasks"}},
		{"a fetch without the header", fetchNoHeader, []string{"X-CSRF-Token", "apiFetch", "POST /api/tasks"}},
		{"a token that is not the cookie's", stale, []string{"does not match", "borgo_csrf"}},
		{"another origin", foreign, []string{"another origin", "Sec-Fetch-Site: cross-site"}},
		{"a session and no token", sessionOnly, []string{"borgo_csrf", "<form>"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			csrfMiddleware(ok, true).ServeHTTP(w, c.req())
			body := w.Body.String()
			if w.Code != http.StatusForbidden || !strings.HasPrefix(body, "invalid csrf token") {
				t.Fatalf("%d %q", w.Code, body)
			}
			for _, want := range c.want {
				if !strings.Contains(body, want) {
					t.Errorf("under dev the refusal does not say %q:\n%s", want, body)
				}
			}
			if !strings.Contains(body, "borgo dev") {
				t.Errorf("the refusal does not say the detail is borgo dev's:\n%s", body)
			}
			w = httptest.NewRecorder()
			csrfMiddleware(ok, false).ServeHTTP(w, c.req())
			if w.Code != http.StatusForbidden || w.Body.String() != "invalid csrf token" {
				t.Errorf("production: %d %q", w.Code, w.Body.String())
			}
		})
	}
}

// BREACH (attack round of 1.5.0): a page carries the token masked, "m" +
// hex(pad) + hex(pad XOR token), a different string in every response. The
// header takes it as the action half does, beside the token as it is. The
// vectors are written by hand, so the two halves are held to one format:
// "t" is 0x74, and with the pad 0x01 it is 0x75
func TestApiCsrfAcceptsTheMaskedToken(t *testing.T) {
	cases := []struct {
		header string
		want   bool
	}{
		{"t", false},
		{"m0175", false},
		{"mff8b", false},      // the same token under another pad
		{"m0174", true},       // a mask of another token
		{"m01", true},         // half a mask
		{"m", true},           // the prefix alone
		{"mzz75", true},       // not hex
		{"m017500", true},     // odd: not a pad and its half
		{"m0000747400", true}, // a mask of "tt" with a byte too many
		{"m00007474", true},   // a mask of "tt", not the token
		{"M0175", true},       // the prefix is lower case
	}
	for _, c := range cases {
		r := httptest.NewRequest("POST", "/api/x", nil)
		r.Header.Set("Cookie", "borgo_csrf=t")
		r.Header.Set(csrfHeader, c.header)
		if got := apiCsrfRejects(r); got != c.want {
			t.Errorf("header=%q: rejects=%v, want %v", c.header, got, c.want)
		}
	}
	// a real token, masked twice: two strings, one token
	token := "deadbeefcafe4444aaaa000011112222"
	mask := func(pad byte) string {
		raw := []byte(token)
		pads := make([]byte, len(raw))
		out := make([]byte, len(raw))
		for i := range raw {
			pads[i] = pad + byte(i)
			out[i] = raw[i] ^ pads[i]
		}
		return "m" + hex.EncodeToString(pads) + hex.EncodeToString(out)
	}
	for _, pad := range []byte{7, 200} {
		got, ok := unmaskCsrfToken(mask(pad))
		if !ok || got != token {
			t.Errorf("pad %d: unmasked %q, %v", pad, got, ok)
		}
	}
}
