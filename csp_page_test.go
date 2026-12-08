package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// A page's own additions to the policy are written by the render service
// into that page's header, and the front keeps them: on the response it
// proxies, on the copy it caches and on every replay of it, each with a nonce
// of its own. The page beside it gets the policy without them.
func TestAPagesOwnPolicyIsItsDocumentsAlone(t *testing.T) {
	t.Setenv("BORGO_CSP", "")
	t.Setenv("BORGO_SECURITY_HEADERS", "")
	const rendered = "0123456789abcdef0123456789abcdef"
	const frame = "frame-src 'self' https://app.cal.com"
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/contact", "seconds": 60, "tags": []string{}},
				{"pattern": "/about"},
			}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Path == "/contact" {
			w.Header().Set("Content-Security-Policy", cspDefault+" 'nonce-"+rendered+"'; "+frame)
			io.WriteString(w, `<html><body><iframe src="https://app.cal.com/x"></iframe><script nonce="`+rendered+`">window.__PROPS__={}</script></body></html>`)
			return
		}
		io.WriteString(w, `<html><body>about</body></html>`)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	front := newFrontHandler(apiUnderTest(), frontOptions{security: cfg, trusted: trustAll, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, time.Second)
	seen := map[string]bool{}
	for i, want := range []string{"miss", "hit", "hit"} {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.example/contact", nil))
		if got := w.Header().Get(cacheStateHeader); got != want {
			t.Fatalf("response %d: %q, want %q", i, got, want)
		}
		csp := w.Header().Values("Content-Security-Policy")
		if len(csp) != 1 || !strings.HasSuffix(csp[0], "; "+frame) {
			t.Fatalf("response %d: %q does not carry the page's own frame-src", i, csp)
		}
		m := cspNonceRe.FindStringSubmatch(csp[0])
		if m == nil || m[1] == rendered || seen[m[1]] {
			t.Fatalf("response %d: %q names no nonce of its own", i, csp[0])
		}
		seen[m[1]] = true
		if !strings.Contains(w.Body.String(), `nonce="`+m[1]+`"`) {
			t.Errorf("response %d: the body does not carry the header's nonce", i)
		}
	}
	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.example/about", nil))
	if got := w.Header().Get("Content-Security-Policy"); got != cspDefault {
		t.Errorf("the page beside it: %q, want the default alone", got)
	}
}
