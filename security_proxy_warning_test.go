package borgo

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A site behind a proxy it never named in BORGO_TRUSTED_PROXIES counts every
// visitor as the proxy: one login limit, one borgo.Limit, one
// BORGO_MAX_CONNECTIONS_PER_CLIENT for all of them together. Nothing said so.
// A public peer that forwards for several clients is a proxy: said once, in
// the log, and counted on /metrics.
func TestAProxyTheAppDoesNotTrustIsSaidOnce(t *testing.T) {
	_, private, _ := net.ParseCIDR("10.0.0.0/8")
	trusted := []*net.IPNet{private}
	var lines []string
	watch := newForwardedWatch(func(line string) { lines = append(lines, line) })
	from := func(remote, forwarded, header string) {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		if forwarded != "" {
			r.Header.Set(header, forwarded)
		}
		watch.see(r, trusted)
	}
	// visitors who come by themselves say nothing
	for i := range 50 {
		from(fmt.Sprintf("198.51.100.%d:4000", i), "", "X-Forwarded-For")
	}
	// one client that writes the header itself is a client forging it, not a proxy: one address claimed, or the same again
	for range 50 {
		from("203.0.113.50:4000", "6.6.6.6", "X-Forwarded-For")
	}
	// a proxy the app trusts, and one on this machine or this network, are not what this is about
	for i := range 50 {
		from("10.0.0.2:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
		from("127.0.0.1:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
		from("192.168.1.9:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
		from("[::1]:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
	}
	if len(lines) != 0 {
		t.Fatalf("said of what is no untrusted proxy: %q", lines)
	}
	if got := watch.total.Load(); got != 50 {
		t.Errorf("counted %d forwarded requests from peers that are not trusted, want the 50 of the one client", got)
	}
	// a public address forwarding for many clients: a CDN's edge, a load balancer nobody named
	for i := range 40 {
		from("203.0.113.9:4000", fmt.Sprintf("198.51.100.%d, 203.0.113.200", i), "X-Forwarded-For")
	}
	if len(lines) != 1 {
		t.Fatalf("%d lines for a proxy the app does not trust, want one: %q", len(lines), lines)
	}
	for _, must := range []string{"203.0.113.9", "BORGO_TRUSTED_PROXIES", "BORGO_MAX_CONNECTIONS_PER_CLIENT"} {
		if !strings.Contains(lines[0], must) {
			t.Errorf("the line does not name %s: %q", must, lines[0])
		}
	}
	if strings.Contains(lines[0], "198.51.100.") {
		t.Errorf("the line names a visitor's address: %q", lines[0])
	}
	// once for the process: another edge of the same CDN, and Forwarded in place of X-Forwarded-For, add to the count alone
	for i := range 40 {
		from("203.0.113.10:4000", fmt.Sprintf("for=198.51.100.%d;proto=https", i), "Forwarded")
	}
	if len(lines) != 1 {
		t.Errorf("said %d times", len(lines))
	}
	if got := watch.total.Load(); got != 130 {
		t.Errorf("counted %d, want 130", got)
	}
	// what it remembers is bounded, whoever sends what
	for i := range 5000 {
		from(fmt.Sprintf("203.%d.%d.1:1", i/250, i%250), fmt.Sprintf("1.1.%d.%d", i/250, i%250), "X-Forwarded-For")
	}
	watch.mu.Lock()
	kept := len(watch.peers)
	watch.mu.Unlock()
	if kept > forwardedWatchPeers {
		t.Errorf("%d peers remembered", kept)
	}
}

func TestTheCountOfUntrustedForwardedRequestsIsOnMetrics(t *testing.T) {
	if !strings.Contains(renderGauges(), "borgo_untrusted_forwarded_requests_total") {
		t.Error("/metrics does not carry the count")
	}
}

// through the door: a front counts what comes in
func TestTheFrontWatchesForAProxyItDoesNotTrust(t *testing.T) {
	before := untrustedForwarded.total.Load()
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{}, renderer.url, testInternalKey, 0)
	r := httptest.NewRequest("GET", "/healthz", nil)
	r.RemoteAddr = "203.0.113.77:4000"
	r.Header.Set("X-Forwarded-For", "198.51.100.1")
	front.ServeHTTP(httptest.NewRecorder(), r)
	if untrustedForwarded.total.Load() != before+1 {
		t.Error("a forwarded request from an untrusted public peer was not counted at the door")
	}
}
