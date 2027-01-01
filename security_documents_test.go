package borgo

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// docs/design/security-tests.md, group 6: what docs/security.md says of
// "every response" is asked of every kind of response the front gives, by
// what leaves the port and not by who wrote it.
func TestEveryKindOfAnswerLeavesWithTheSecurityHeaders(t *testing.T) {
	renderer := newSecurityRenderer(t)
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "assets"), 0o755)
	for name, body := range map[string]string{"logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "assets/app-1a2b3c4d.js": "console.log(1)", "notes.txt": "notes"} {
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	security := &securityConfig{enabled: true, csp: cspDefault, hsts: true, hstsValue: "max-age=31536000", permissions: "camera=()"}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/missing" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
	})
	site := bootSites(t, nil)
	front := newFrontHandler(api, frontOptions{
		security: security, site: site, isr: newIsr(nil, nil, func(string) {}), assets: newAssetIndex(root, buildOutputs{}, false),
		metrics: newMetrics(time.Now()), maxRenders: 64,
	}, renderer.url, testInternalKey, testRenderWait)
	hostGet(t, front, "GET", "react.example", "/news")
	answers := []struct {
		what, method, host, target string
		status                     int
		html                       bool
	}{
		{"a page", "GET", "react.example", "/", 200, true},
		{"a cached page, from the cache", "GET", "react.example", "/news", 200, true},
		{"a page that is not there", "GET", "react.example", "/no-such-page", 200, true},
		{"an action's answer", "POST", "react.example", "/form", 200, true},
		{"an api answer", "GET", "react.example", "/api/hello", 200, false},
		{"an api 404", "GET", "react.example", "/api/missing", 404, false},
		{"a file of the build", "GET", "react.example", "/assets/app-1a2b3c4d.js", 200, false},
		{"a file of public/", "GET", "react.example", "/notes.txt", 200, false},
		{"an svg, which runs its own scripts when opened", "GET", "react.example", "/logo.svg", 200, true},
		{"a file of the build that is not there", "GET", "react.example", "/assets/gone.js", 404, false},
		{"the redirect to an address's one spelling", "GET", "react.example", "/news/", 308, false},
		{"a name of the two processes", "GET", "react.example", "/__borgo/routes", 404, false},
		{"a name no site answers under", "GET", "evil.example", "/", 421, false},
		{"an address past the limit", "GET", "react.example", "/?" + strings.Repeat("x", defaultMaxURL), 414, false},
		{"an encoded step up the path", "GET", "react.example", "/api/x%2F..%2Fy", 400, false},
		{"/healthz", "GET", "react.example", "/healthz", 200, false},
		{"/metrics", "GET", "react.example", "/metrics", 200, false},
	}
	for _, a := range answers {
		r := httptest.NewRequest(a.method, a.target, strings.NewReader("a=1"))
		r.Host = a.host
		r.RemoteAddr = "203.0.113.7:4000"
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if w.Code != a.status {
			t.Errorf("%s (%s %s): %d, want %d", a.what, a.method, a.target, w.Code, a.status)
			continue
		}
		h := w.Header()
		for name, want := range map[string]string{
			"X-Content-Type-Options":     "nosniff",
			"X-Frame-Options":            "DENY",
			"Referrer-Policy":            "strict-origin-when-cross-origin",
			"Cross-Origin-Opener-Policy": "same-origin-allow-popups",
			"Strict-Transport-Security":  "max-age=31536000",
			"Permissions-Policy":         "camera=()",
		} {
			if got := h.Get(name); got != want {
				t.Errorf("%s: %s is %q, want %q", a.what, name, got, want)
			}
		}
		csp := h.Get("Content-Security-Policy")
		if a.html {
			if csp == "" {
				t.Errorf("%s: a document with no Content-Security-Policy", a.what)
			}
			scripts := regexp.MustCompile(`script-src[^;]*`).FindString(csp)
			if strings.Contains(scripts, "unsafe-inline") || strings.Contains(scripts, "unsafe-eval") || strings.Contains(scripts, "*") || strings.Contains(scripts, "data:") || strings.Contains(scripts, "http:") {
				t.Errorf("%s: script-src is %q", a.what, scripts)
			}
			for _, must := range []string{"default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"} {
				if !strings.Contains(csp, must) {
					t.Errorf("%s: the policy lacks %q: %q", a.what, must, csp)
				}
			}
		}
		if strings.Contains(h.Get("Server"), "Go") || h.Get("X-Powered-By") != "" {
			t.Errorf("%s: the answer names its software: %q %q", a.what, h.Get("Server"), h.Get("X-Powered-By"))
		}
	}
}

// 6b. A copy kept for everybody is given to each visitor with a nonce of its
// own - in the header and on every script of the document - and never the
// one it was rendered with.
func TestACopyForEverybodyCarriesANonceForEachVisitor(t *testing.T) {
	const rendered = "0123456789abcdef0123456789abcdef"
	page := `<html><head><script nonce="` + rendered + `">window.a=1</script></head><body><script nonce="` + rendered + `" type="module" src="/assets/client.js"></script></body></html>`
	render := func(anon *http.Request) (int, http.Header, string, error) {
		h := http.Header{}
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'nonce-"+rendered+"'")
		return 200, h, page, nil
	}
	pages := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{seconds: 600, pattern: "/news"}
	seen := map[string]bool{}
	nonceIn := regexp.MustCompile(`'nonce-([^']+)'`)
	for i := range 12 {
		headers := []string{}
		if i%2 == 1 {
			headers = []string{"Accept-Encoding", "gzip"}
		}
		w, _ := serve(t, pages, policy, "/news", headers...)
		m := nonceIn.FindStringSubmatch(w.Header().Get("Content-Security-Policy"))
		if m == nil {
			t.Fatalf("answer %d: no nonce in %q", i, w.Header().Get("Content-Security-Policy"))
		}
		nonce := m[1]
		if nonce == rendered {
			t.Fatalf("answer %d: the nonce of the render was sent to a visitor", i)
		}
		if seen[nonce] {
			t.Fatalf("answer %d: a nonce was given to two visitors", i)
		}
		seen[nonce] = true
		if len(nonce) < 22 {
			t.Errorf("answer %d: a nonce of %d characters", i, len(nonce))
		}
		if w.Header().Get("Content-Encoding") == "" {
			body := w.Body.String()
			if strings.Contains(body, rendered) || strings.Count(body, `nonce="`+nonce+`"`) != 2 {
				t.Errorf("answer %d: the document's scripts do not carry the answer's nonce: %q", i, body)
			}
		}
	}
}
