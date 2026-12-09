package borgo

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// as its pages are, and a 308 keeps the post
func TestVitalsOnANameTheHostsMoveIsRedirectedLikeItsPages(t *testing.T) {
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "https://example.com")
	t.Setenv("BORGO_SITE", "")
	site, err := siteFromBuild(writeSite(t, map[string]any{"hosts": map[string]any{"canonical": map[string]any{"status": 308}}}))
	if err != nil {
		t.Fatal(err)
	}
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	book := newVitalsBook()
	front := frontWith(t, renderer, frontOptions{trusted: trustAll, site: site, vitals: book})
	r := httptest.NewRequest("POST", vitalsPath, strings.NewReader(`{"p":"/","LCP":1200}`))
	r.Host = "www.example.com"
	w := httptest.NewRecorder()
	front.ServeHTTP(w, r)
	if w.Code != http.StatusPermanentRedirect || w.Header().Get("Location") != "https://example.com/_vitals" {
		t.Errorf("POST /_vitals on a name hosts moves: %d Location=%q", w.Code, w.Header().Get("Location"))
	}
}

// Sec-Fetch-Site alone: the same cross-site post is counted.
func TestVitalsRefusesAPostAnotherOriginMade(t *testing.T) {
	rig := newVitalsRig()
	r := httptest.NewRequest(http.MethodPost, vitalsPath, strings.NewReader(`{"p":"/","LCP":119000}`))
	r.Host = "www.example.com"
	// a browser without fetch metadata (Safari before 16.4): a cross-site
	// fetch("https://www.example.com/_vitals", {method: "POST", mode: "no-cors"})
	r.Header.Set("Origin", "https://evil.example")
	r.Header.Set("Content-Type", "text/plain;charset=UTF-8")
	w := httptest.NewRecorder()
	rig.handler.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("a report posted from https://evil.example was answered %d and counted: %v", w.Code, strings.Contains(rig.book.render(), "borgo_web_vitals_reports_total 1\n"))
	}
}
