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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{metrics: newMetrics(time.Now())}, renderer.url, testInternalKey, time.Second)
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
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{metrics: newMetrics(time.Now())}, renderer.url, testInternalKey, time.Second)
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
