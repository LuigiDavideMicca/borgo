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
	// a list the operator wrote: the case of a private peer with the
	// variable unset is TestAPrivatePeerForwardingWithTheDefaultIsSaidOnce
	t.Setenv("BORGO_TRUSTED_PROXIES", "10.0.0.0/8")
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
	// a proxy the app trusts, and one on this machine, are not what this is about
	for i := range 50 {
		from("10.0.0.2:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
		from("127.0.0.1:4000", fmt.Sprintf("198.51.100.%d", i), "X-Forwarded-For")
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

// I5 of the attack round of 1.5.0: unset, a private peer is no longer
// believed. A proxy in the next container then counts every visitor as
// itself, and a port forwarder (Docker Desktop, Podman) hands over a header
// each visitor wrote: either way the operator is told, once, at the first
// such request, and the request is counted
func TestAPrivatePeerForwardingWithTheDefaultIsSaidOnce(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "")
	trusted, err := trustedProxies()
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	watch := newForwardedWatch(func(line string) { lines = append(lines, line) })
	from := func(remote, forwarded string) {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		if forwarded != "" {
			r.Header.Set("X-Forwarded-For", forwarded)
		}
		watch.see(r, trusted)
	}
	// loopback is believed, and a private peer that forwards nothing is a visitor
	from("127.0.0.1:4000", "198.51.100.1")
	from("[::1]:4000", "198.51.100.1")
	from("172.17.0.1:4000", "")
	if len(lines) != 0 || watch.total.Load() != 0 {
		t.Fatalf("said of what is no forwarding: %q", lines)
	}
	for i := range 20 {
		from("172.17.0.1:4000", fmt.Sprintf("198.51.100.%d", i))
	}
	if len(lines) != 1 {
		t.Fatalf("%d lines, want one: %q", len(lines), lines)
	}
	for _, must := range []string{"172.17.0.1", "BORGO_TRUSTED_PROXIES", `"private"`, "1.5.0", "port forwarder"} {
		if !strings.Contains(lines[0], must) {
			t.Errorf("the line does not say %s: %q", must, lines[0])
		}
	}
	if got := watch.total.Load(); got != 20 {
		t.Errorf("counted %d, want 20", got)
	}
	// named, the operator has decided: nothing more is said or counted for it
	t.Setenv("BORGO_TRUSTED_PROXIES", "172.16.0.0/12")
	named, _ := trustedProxies()
	quiet := newForwardedWatch(func(line string) { lines = append(lines, line) })
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "172.17.0.1:4000"
	r.Header.Set("X-Forwarded-For", "198.51.100.1")
	quiet.see(r, named)
	if len(lines) != 1 || quiet.total.Load() != 0 {
		t.Errorf("a named proxy was said or counted: %q, %d", lines, quiet.total.Load())
	}
}

// what the banner says at boot while the default is the one 1.5.0 changed
func TestTheBannerSaysTheTrustDefaultChanged(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "")
	if n := trustNotice(false); !strings.Contains(n, "BORGO_TRUSTED_PROXIES") || !strings.Contains(n, "loopback") || !strings.Contains(n, "private") {
		t.Errorf("unset, production: %q", n)
	}
	if n := trustNotice(true); n != "" {
		t.Errorf("under dev: %q", n)
	}
	t.Setenv("BORGO_TRUSTED_PROXIES", "none")
	if n := trustNotice(false); n != "" {
		t.Errorf("named: %q", n)
	}
}

// the forged header of the report, end to end through ClientIP's rule: from
// the gateway of a docker bridge, with the variable unset, the address is the
// peer's and not the header's
func TestAForgedForwardedForFromAPrivatePeerIsNotTheClient(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "")
	trusted, _ := trustedProxies()
	r := httptest.NewRequest("POST", "/api/login", nil)
	r.RemoteAddr = "172.17.0.1:51234"
	r.Header.Set("X-Forwarded-For", "8.8.8.8")
	if got := clientAddress(r, trusted); got != "172.17.0.1" {
		t.Errorf("the client is %q, want the peer", got)
	}
	t.Setenv("BORGO_TRUSTED_PROXIES", "private")
	old, _ := trustedProxies()
	if got := clientAddress(r, old); got != "8.8.8.8" {
		t.Errorf(`with "private" the proxy's header is believed as before: %q`, got)
	}
}

// the variable is set and names the wrong network - the proxy's container
// came back on another one: every visitor is the proxy, and nothing said so
func TestAPrivatePeerTheListDoesNotNameIsSaidOnce(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "10.0.0.0/8")
	trusted, err := trustedProxies()
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	watch := newForwardedWatch(func(line string) { lines = append(lines, line) })
	from := func(remote, forwarded string) {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		if forwarded != "" {
			r.Header.Set("X-Forwarded-For", forwarded)
		}
		watch.see(r, trusted)
	}
	// the proxy that is named, a neighbour that forwards nothing, and a
	// stranger on a public address writing the header: nothing is said
	from("10.0.0.2:4000", "198.51.100.1")
	from("172.18.0.3:4000", "")
	for range 100 {
		from("203.0.113.50:4000", "6.6.6.6")
	}
	if len(lines) != 0 {
		t.Fatalf("said of what is no proxy: %q", lines)
	}
	for i := range 20 {
		from(fmt.Sprintf("172.18.0.%d:4000", 3+i%4), fmt.Sprintf("198.51.100.%d", i))
	}
	if len(lines) != 1 {
		t.Fatalf("%d lines, want one: %q", len(lines), lines)
	}
	for _, must := range []string{"172.18.0.3", "BORGO_TRUSTED_PROXIES", "does not name"} {
		if !strings.Contains(lines[0], must) {
			t.Errorf("the line does not say %s: %q", must, lines[0])
		}
	}
	if strings.Contains(lines[0], "is unset") || strings.Contains(lines[0], "198.51.100.") {
		t.Errorf("the line says the variable is unset, or names a visitor: %q", lines[0])
	}
	if got := watch.total.Load(); got != 120 {
		t.Errorf("counted %d, want the stranger's 100 and the proxy's 20", got)
	}
	// strangers who do their worst, each claiming many clients, have one line between them for the life of the process
	for i := range 5000 {
		from(fmt.Sprintf("203.%d.%d.1:1", i/2500, i/10%250), fmt.Sprintf("1.1.%d.%d", i/250, i%250))
	}
	if len(lines) != 2 {
		t.Errorf("%d lines, want the proxy's and one more", len(lines))
	}
}

// "none" is an answer, not a mistake: the operator behind a port forwarder
// believes nobody, and is not told to name one
func TestNoneIsNotToldToNameAProxy(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "none")
	watch := newForwardedWatch(func(line string) { t.Errorf("said %q", line) })
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "172.17.0.1:4000"
	r.Header.Set("X-Forwarded-For", "198.51.100.1")
	watch.see(r, nil)
}
