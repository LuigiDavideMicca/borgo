package borgo

import (
	"crypto/sha256"
	"encoding/base64"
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

// A page that adds sources stays a page a cdn may keep: its copy trades the
// nonce for the hashes of its inline scripts like any other, the sources it
// added kept beside them and the asset origin with them. Its nonced scripts
// are held to the same rule - one fetched from the origin the page added is
// not one the hashes can vouch for, and the page is kept here alone.
func TestAPageWithItsOwnSourcesIsSharedAtTheEdgeOnlyWhereTheSwapIsExact(t *testing.T) {
	const nonce = "rendernonce0123456789"
	const script = `window.__PROPS__={"n":1}`
	const asset = "https://cdn.example.com"
	added := "; frame-src 'self' https://app.cal.com; script-src-attr 'none'"
	policy := strings.Replace(cspWithAssetOrigin(cspDefault, asset)+" 'nonce-"+nonce+"'", "connect-src 'self'", "connect-src 'self' https://api.cal.com", 1) + added
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(bootHeader, "1")
		if r.URL.Path == routesPath {
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/booking", "seconds": 60, "tags": []string{}},
				{"pattern": "/embedded", "seconds": 60, "tags": []string{}},
			}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", policy)
		body := `<html><iframe src="https://app.cal.com/x"></iframe><script nonce="` + nonce + `">` + script + `</script><script nonce="` + nonce + `" type="module" src="` + asset + `/assets/client-abc.js"></script>`
		if r.URL.Path == "/embedded" {
			body += `<script nonce="` + nonce + `" src="https://app.cal.com/embed.js"></script>`
		}
		io.WriteString(w, body+"</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, cdn: true, ownCSP: true, assetOrigin: asset, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, time.Second)
	sum := sha256.Sum256([]byte(script))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	for _, state := range []string{"miss", "hit"} {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.example/booking", nil))
		csp := w.Header().Get("Content-Security-Policy")
		if !strings.Contains(w.Header().Get("Cache-Control"), "s-maxage") {
			t.Fatalf("%s: not shared: %q %q", state, w.Header().Get("Cache-Control"), csp)
		}
		if strings.Contains(csp, "'nonce-") || !strings.Contains(csp, hash) || !strings.Contains(csp, "https://api.cal.com") ||
			!strings.HasSuffix(csp, added) || !strings.Contains(csp, "script-src 'self' "+asset) {
			t.Errorf("%s: %q", state, csp)
		}
	}
	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "http://app.example/embedded", nil))
	if strings.Contains(w.Header().Get("Cache-Control"), "s-maxage") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "'nonce-") {
		t.Errorf("a nonced script of the added origin was shared: %q %q", w.Header().Get("Cache-Control"), w.Header().Get("Content-Security-Policy"))
	}
}
