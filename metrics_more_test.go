package borgo

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func scrape(t *testing.T, trusted []*net.IPNet, remote string, header http.Header) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	r.RemoteAddr = remote
	for k, v := range header {
		r.Header[k] = v
	}
	w := httptest.NewRecorder()
	metricsHandler(newMetrics(time.Now()), trusted).ServeHTTP(w, r)
	return w
}

// /metrics lists every route and what each is doing: the operator's to
// read. A scraper that reaches the port reads it; a request a proxy
// forwarded came from outside and finds no such page.
func TestMetricsAreNotReadThroughTheProxy(t *testing.T) {
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	trusted := []*net.IPNet{loopback}
	if w := scrape(t, trusted, "127.0.0.1:5000", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "borgo_process_uptime_seconds") {
		t.Fatalf("a scraper on the machine: %d", w.Code)
	}
	if w := scrape(t, trusted, "10.2.3.4:5000", nil); w.Code != 200 {
		t.Fatalf("a scraper on the network, reaching the port itself: %d", w.Code)
	}
	for _, forwarded := range []http.Header{{"X-Forwarded-For": {"198.51.100.7"}}, {"Forwarded": {"for=198.51.100.7"}}} {
		if w := scrape(t, trusted, "127.0.0.1:5000", forwarded); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "borgo_") {
			t.Fatalf("forwarded by the proxy (%v): %d", forwarded, w.Code)
		}
	}
	// the header from a peer that is not a proxy is that peer's own word
	if w := scrape(t, trusted, "203.0.113.9:5000", http.Header{"X-Forwarded-For": {"1.2.3.4"}}); w.Code != 200 {
		t.Fatalf("a direct request that merely carries the header: %d", w.Code)
	}

	// with a token, the token decides, wherever the request came from
	t.Setenv("BORGO_METRICS_TOKEN", "scrape-me-if-you-can")
	if w := scrape(t, trusted, "127.0.0.1:5000", nil); w.Code != http.StatusNotFound {
		t.Fatalf("no token: %d", w.Code)
	}
	if w := scrape(t, trusted, "127.0.0.1:5000", http.Header{"Authorization": {"Bearer wrong"}}); w.Code != http.StatusNotFound {
		t.Fatalf("a wrong token: %d", w.Code)
	}
	if w := scrape(t, trusted, "127.0.0.1:5000", http.Header{"Authorization": {"Bearer scrape-me-if-you-can"}, "X-Forwarded-For": {"198.51.100.7"}}); w.Code != 200 {
		t.Fatalf("the right token, through the proxy: %d", w.Code)
	}
}

func TestMetricsSayHowCloseTheProcessIsToItsLimits(t *testing.T) {
	sold := NewCounter("test_orders_total", "orders in a test")
	sold.Inc()
	sold.Add(4)
	sold.Add(-10)
	before := panicsTotal.Load()
	h := Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { panic("x") }))
	captureLog(t, func() { h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil)) })
	if panicsTotal.Load() != before+1 {
		t.Errorf("a panic was not counted")
	}

	// in flight: counted while the handler runs, and given back
	var during int64
	observeRequests(nil, false, observation{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		during = inFlight.Load()
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	if during < 1 || inFlight.Load() != during-1 {
		t.Errorf("in flight: %d during, %d after", during, inFlight.Load())
	}

	out := renderGauges()
	for _, want := range []string{
		"# TYPE borgo_http_requests_in_flight gauge",
		"borgo_websocket_connections_max ",
		"borgo_event_streams ",
		"# TYPE borgo_panics_total counter",
		"borgo_login_refusals_total ",
		"borgo_go_goroutines ",
		"# HELP test_orders_total orders in a test\n# TYPE test_orders_total counter\ntest_orders_total 5\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("/metrics lacks %q", want)
		}
	}
	for name, bad := range map[string]func(){
		"twice":         func() { NewCounter("test_orders_total", "") },
		"borgo's own":   func() { NewCounter("borgo_mine", "") },
		"not a name":    func() { NewCounter("Orders-Placed", "") },
		"an empty name": func() { NewCounter("", "") },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: accepted", name)
				}
			}()
			bad()
		}()
	}
}
