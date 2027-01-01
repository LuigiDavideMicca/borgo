package borgo

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// docs/design/security-tests.md: the monitors have one address each. They
// were matched on the cleaned path, so /metrics/ and /metrics%2F were
// /metrics - past a proxy told to keep "/metrics" off the internet, which
// compares the address it was sent.
func TestTheMonitorsAnswerOnTheirExactAddressAlone(t *testing.T) {
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{metrics: newMetrics(time.Now())}, renderer.url, testInternalKey, testRenderWait)
	ask := func(target string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		r.RemoteAddr = "203.0.113.7:4000"
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w
	}
	if w := ask("/metrics"); w.Code != 200 || !strings.Contains(w.Body.String(), "borgo_") {
		t.Fatalf("/metrics itself: %d %.80q", w.Code, w.Body.String())
	}
	for _, target := range []string{"/healthz", "/readyz", "/metrics?x=1"} {
		if w := ask(target); strings.Contains(w.Body.String(), "<html") {
			t.Errorf("%s was handed to the render service: %.80q", target, w.Body.String())
		}
	}
	for _, target := range []string{
		"/metrics/", "/metrics%2F", "/metrics%2f", "//metrics", "/./metrics", "/x/../metrics", "/metrics/.", "/metrics//", "/%6Detrics", "/Metrics", "/metrics%20", "/metrics;x",
		"/healthz/", "/healthz%2F", "/x/../healthz", "/readyz/", "/readyz%2F", "//readyz",
	} {
		w := ask(target)
		body := w.Body.String()
		if strings.Contains(body, "borgo_http_requests_total") || strings.Contains(body, "# HELP") {
			t.Errorf("%s was answered with the metrics: %d", target, w.Code)
		}
		if w.Code == 200 && !strings.Contains(body, "<html") {
			t.Errorf("%s was answered by a monitor: %d %.80q", target, w.Code, body)
		}
	}
}

// with a token: the address is one, and the token is asked of it and of no other
func TestNoOtherSpellingOfMetricsSkipsItsToken(t *testing.T) {
	t.Setenv("BORGO_METRICS_TOKEN", "a-token-of-thirty-two-characters!!")
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{metrics: newMetrics(time.Now())}, renderer.url, testInternalKey, testRenderWait)
	for _, target := range []string{"/metrics", "/metrics/", "/metrics%2F", "//metrics", "/x/../metrics"} {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "app.example"
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if strings.Contains(w.Body.String(), "borgo_http_requests_total") {
			t.Errorf("%s gave the metrics without the token", target)
		}
	}
}

// /metrics with a token: a wrong one is answered as a site without metrics
// is, and an address that keeps guessing stops being listened to - the right
// token from it too, until the window is over. Asking with no token at all is
// no guess, and counts for nothing.
func TestAnAddressThatGuessesTheMetricsTokenIsNoLongerListenedTo(t *testing.T) {
	const token = "a-token-of-thirty-two-characters!!"
	t.Setenv("BORGO_METRICS_TOKEN", token)
	h := metricsHandlerLimited(newMetrics(time.Now()), nil, newMetricsGuesses())
	ask := func(remote, authorization string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/metrics", nil)
		r.RemoteAddr = remote
		if authorization != "" {
			r.Header.Set("Authorization", authorization)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	// what is no token: nothing of it is the metrics
	for _, wrong := range []string{"", "Bearer", "Bearer ", "bearer " + token, "Bearer " + token + "x", "Bearer " + token[:len(token)-1], "Basic " + token, "Bearer  " + token, token} {
		if w := ask("198.51.100.1:1", wrong); w.Code == 200 || strings.Contains(w.Body.String(), "borgo_") {
			t.Errorf("Authorization %q read the metrics: %d", wrong, w.Code)
		}
	}
	// not in the address either
	r := httptest.NewRequest("GET", "/metrics?token="+token+"&access_token="+token, nil)
	r.RemoteAddr = "198.51.100.2:1"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code == 200 {
		t.Error("a token in the query read the metrics")
	}
	if w := ask("198.51.100.3:1", "Bearer "+token); w.Code != 200 || !strings.Contains(w.Body.String(), "borgo_") {
		t.Fatalf("the token itself: %d", w.Code)
	}
	// asking without a token is not guessing: a hundred of them lock nobody out
	for range 100 {
		ask("203.0.113.7:4000", "")
	}
	if w := ask("203.0.113.7:4001", "Bearer "+token); w.Code != 200 {
		t.Errorf("after a hundred requests with no token, the right one: %d", w.Code)
	}
	// guessing is: after a few wrong tokens the address is refused, the right token included
	refusedAt := 0
	for i := range 40 {
		w := ask("203.0.113.9:4000", "Bearer guess-"+strings.Repeat("x", i))
		if w.Code == http.StatusTooManyRequests {
			if w.Header().Get("Retry-After") == "" {
				t.Error("a 429 without Retry-After")
			}
			refusedAt = i + 1
			break
		}
		if w.Code == 200 {
			t.Fatal("a guess read the metrics")
		}
	}
	if refusedAt == 0 || refusedAt > metricsGuessesPerWindow+1 {
		t.Fatalf("forty wrong tokens from one address, refused at %d", refusedAt)
	}
	if w := ask("203.0.113.9:4002", "Bearer "+token); w.Code != http.StatusTooManyRequests {
		t.Errorf("the right token from the address that guessed: %d", w.Code)
	}
	// another address is not the one that guessed, and a forged one is no other address
	if w := ask("198.51.100.3:9", "Bearer "+token); w.Code != 200 {
		t.Errorf("the scraper, while another address is refused: %d", w.Code)
	}
	forged := httptest.NewRequest("GET", "/metrics", nil)
	forged.RemoteAddr = "203.0.113.9:4003"
	forged.Header.Set("X-Forwarded-For", "198.51.100.77")
	forged.Header.Set("Authorization", "Bearer another-guess")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, forged)
	if w.Code != http.StatusTooManyRequests {
		t.Errorf("a guess under a forged address was listened to: %d", w.Code)
	}
}
