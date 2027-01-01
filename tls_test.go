package borgo

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// --- what the tests of the https port share ---------------------------------

// a certificate for 127.0.0.1, made here and never kept: its own authority,
// so a client that trusts the returned pool trusts it and nothing else
type testPair struct {
	certPEM, keyPEM []byte
	leaf            *x509.Certificate
}

func newTestPair(t testing.TB, name string, notBefore, notAfter time.Time) testPair {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: name},
		NotBefore:             notBefore,
		NotAfter:              notAfter,
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  true,
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:              []string{"app.test"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return testPair{
		certPEM: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		keyPEM:  pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}),
		leaf:    leaf,
	}
}

func goodPair(t testing.TB, name string) testPair {
	return newTestPair(t, name, time.Now().Add(-time.Hour), time.Now().Add(90*24*time.Hour))
}

// every write moves the modification time forward by a second of its own, so
// a change is one whatever the clock of the filesystem resolves
var testFileClock atomic.Int64

func writeTestFile(t testing.TB, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(time.Duration(testFileClock.Add(1)) * time.Second)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// writes the pair into a folder of its own and points the two variables at it
func tlsEnv(t *testing.T, pair testPair) (certFile, keyFile string) {
	t.Helper()
	dir := t.TempDir()
	certFile, keyFile = filepath.Join(dir, "fullchain.pem"), filepath.Join(dir, "privkey.pem")
	writeTestFile(t, certFile, pair.certPEM)
	writeTestFile(t, keyFile, pair.keyPEM)
	t.Setenv("BORGO_TLS_CERT", certFile)
	t.Setenv("BORGO_TLS_KEY", keyFile)
	t.Setenv("SESSION_SECURE", "")
	t.Setenv("BORGO_TLS_EXPIRY_READY", "")
	return certFile, keyFile
}

func poolOf(pairs ...testPair) *x509.CertPool {
	pool := x509.NewCertPool()
	for _, p := range pairs {
		pool.AddCert(p.leaf)
	}
	return pool
}

// a client that speaks one protocol and trusts one pool
func tlsClient(pool *x509.CertPool, h2 bool) *http.Client {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(!h2)
	protocols.SetHTTP2(h2)
	return &http.Client{
		Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}, Protocols: protocols},
		Timeout:   30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// a server of handler over https as the public port is one: the certificate
// of the environment, apply, ServeTLS
func serveHTTPS(t *testing.T, handler http.Handler, configure func(*http.Server)) (base string, cert *frontTLS) {
	t.Helper()
	cert, err := tlsFromEnv()
	if err != nil || cert == nil {
		t.Fatalf("tlsFromEnv: %v, %v", cert, err)
	}
	srv, err := newServer("0", handler)
	if err != nil {
		t.Fatal(err)
	}
	publicTimeouts(srv)
	if configure != nil {
		configure(srv)
	}
	cert.apply(srv)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	stop := armStreamShutdown(srv)
	go servePublic(srv, ln, cert)
	t.Cleanup(func() {
		stop()
		srv.Close()
	})
	return "https://" + ln.Addr().String(), cert
}

func quietLog(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	log.SetOutput(buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return buf
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// --- the refusals -----------------------------------------------------------

func TestTLSIsOffUnlessBothVariablesAreSet(t *testing.T) {
	t.Setenv("BORGO_TLS_CERT", "")
	t.Setenv("BORGO_TLS_KEY", "")
	if cert, err := tlsFromEnv(); cert != nil || err != nil {
		t.Fatalf("with neither variable: %v, %v", cert, err)
	}
	srv, err := newServer("0", http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	// the server 1.x built: nothing of this feature on it
	stop := serveTLSOn(srv, nil)
	defer stop()
	if srv.TLSConfig != nil || srv.Protocols != nil || srv.HTTP2 != nil || srv.ErrorLog != nil {
		t.Errorf("a plain port carries TLS settings: %+v", srv)
	}
	if liveTLS.Load() != nil {
		t.Error("a plain port left a certificate for /metrics")
	}
}

func TestTLSRefusesAnythingButACertificateAndItsKey(t *testing.T) {
	quietLog(t)
	pair, other := goodPair(t, "one"), goodPair(t, "two")
	dir := t.TempDir()
	file := func(name string, data []byte) string {
		path := filepath.Join(dir, name)
		writeTestFile(t, path, data)
		return path
	}
	cert, key := file("cert.pem", pair.certPEM), file("key.pem", pair.keyPEM)
	cases := []struct {
		name, cert, key, secure, want string
	}{
		{"the certificate alone", cert, "", "", "BORGO_E3110"},
		{"the key alone", "", key, "", "BORGO_E3110"},
		{"a certificate that is not there", filepath.Join(dir, "missing.pem"), key, "", "BORGO_E3111"},
		{"a key that is not there", cert, filepath.Join(dir, "missing.pem"), "", "BORGO_E3111"},
		{"a certificate that is not PEM", file("junk.pem", []byte("not a certificate")), key, "", "BORGO_E3111"},
		{"a key that is not PEM", cert, file("junk.key", []byte("not a key")), "", "BORGO_E3111"},
		{"a key of another certificate", cert, file("other.key", other.keyPEM), "", "BORGO_E3111"},
		{"the two files swapped", key, cert, "", "BORGO_E3111"},
		{"a key that is a directory", cert, dir, "", "BORGO_E3111"},
		{"cookies said not to be Secure", cert, key, "0", "BORGO_E3113"},
		{"cookies said not to be Secure, in a word", cert, key, "false", "BORGO_E3113"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("BORGO_TLS_CERT", c.cert)
			t.Setenv("BORGO_TLS_KEY", c.key)
			t.Setenv("SESSION_SECURE", c.secure)
			t.Setenv("BORGO_TLS_EXPIRY_READY", "")
			got, err := tlsFromEnv()
			if got != nil || err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("tlsFromEnv: %v, %v; want a refusal with %s", got, err, c.want)
			}
			// a refusal never prints the key
			if strings.Contains(err.Error(), "PRIVATE KEY") || strings.Contains(err.Error(), string(pair.keyPEM[40:80])) {
				t.Errorf("the refusal quotes the key file: %v", err)
			}
			// the whole run refuses, with the registry left usable
			restoreRegistry(t)
			t.Setenv("API_PORT", freePort(t))
			t.Setenv("BORGO_RENDER_URL", "")
			refusal(t, c.want)
			assertRegistryUsable(t)
		})
	}
	// what needs no file is CheckEnv's to refuse too, for an embedder
	t.Setenv("BORGO_TLS_CERT", cert)
	t.Setenv("BORGO_TLS_KEY", "")
	t.Setenv("SESSION_SECURE", "")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_E3110") {
		t.Errorf("CheckEnv with the certificate alone: %v", err)
	}
	t.Setenv("BORGO_TLS_KEY", key)
	t.Setenv("SESSION_SECURE", "0")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_E3113") {
		t.Errorf("CheckEnv with SESSION_SECURE=0: %v", err)
	}
	t.Setenv("SESSION_SECURE", "1")
	t.Setenv("BORGO_TLS_EXPIRY_READY", "soon")
	if _, err := tlsFromEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_TLS_EXPIRY_READY") {
		t.Errorf("BORGO_TLS_EXPIRY_READY=soon: %v", err)
	}
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_TLS_EXPIRY_READY") {
		t.Errorf("CheckEnv with BORGO_TLS_EXPIRY_READY=soon: %v", err)
	}
}

// --- cookies, HSTS and the scheme -------------------------------------------

func TestCookiesAreSecureAndHSTSIsSentWhenTheFrontServesTLS(t *testing.T) {
	quietLog(t)
	tlsEnv(t, goodPair(t, "one"))
	t.Setenv("BORGO_ORIGIN", "")
	t.Setenv("BORGO_HSTS", "")
	for _, dev := range []string{"", "1"} {
		t.Setenv("BORGO_DEV", dev)
		if secure, err := sessionSecure(); err != nil || !secure {
			t.Errorf("BORGO_DEV=%q: sessionSecure = %v, %v", dev, secure, err)
		}
		cookie, err := newSessionCookie()
		if err != nil || !cookie.Secure {
			t.Errorf("BORGO_DEV=%q: the session cookie is not Secure (%v)", dev, err)
		}
	}
	t.Setenv("BORGO_DEV", "")
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	h := http.Header{}
	cfg.apply(h)
	if got := h.Get("Strict-Transport-Security"); got != hstsValue {
		t.Errorf("Strict-Transport-Security = %q", got)
	}
	// the operator may still say the header is another layer's
	t.Setenv("BORGO_HSTS", "0")
	cfg, _ = securityFromEnv()
	h = http.Header{}
	cfg.apply(h)
	if got := h.Get("Strict-Transport-Security"); got != "" {
		t.Errorf("BORGO_HSTS=0 still sent %q", got)
	}
	// and with the two variables unset the rule is the one of 1.x
	t.Setenv("BORGO_TLS_CERT", "")
	t.Setenv("BORGO_TLS_KEY", "")
	if secure, _ := sessionSecure(); secure {
		t.Error("a plain port with nothing said issues Secure cookies")
	}
}

// the whole run: ServeContext as a front, the render service a recorder
func TestTheFrontAnswersHTTPSItselfInBothProtocols(t *testing.T) {
	restoreRegistry(t)
	logs := quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	var seen http.Header
	var seenMu sync.Mutex
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/page" {
			seenMu.Lock()
			seen = r.Header.Clone()
			seenMu.Unlock()
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>rendered</html>")
	}))
	defer renderer.Close()
	port := freePort(t)
	t.Setenv("PORT", port)
	t.Setenv("API_PORT", freePort(t))
	t.Setenv("BORGO_RENDER_URL", renderer.URL)
	t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
	t.Setenv("BORGO_METRICS", "1")
	t.Setenv("BORGO_METRICS_TOKEN", "a-token-for-the-test")
	t.Setenv("BORGO_HSTS", "")
	t.Setenv("BORGO_DEV", "")
	// nobody is believed: the client below is on loopback, where a proxy
	// would be, and states a scheme of its own
	t.Setenv("BORGO_TRUSTED_PROXIES", "none")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Errorf("ServeContext: %v", err)
		}
		if liveTLS.Load() != nil {
			t.Error("the run ended and its certificate is still the live one")
		}
	}()
	waitListening(t, port)
	base := "https://127.0.0.1:" + port
	pool := poolOf(pair)

	for _, c := range []struct {
		h2    bool
		proto string
	}{{true, "HTTP/2.0"}, {false, "HTTP/1.1"}} {
		req, _ := http.NewRequest("GET", base+"/page", nil)
		// a client's own word for the scheme and for the three names only
		// the front may state
		req.Header.Set("X-Forwarded-Proto", "http")
		req.Header.Set("x-borgo-internal", "forged")
		req.Header.Set("X-BORGO-SESSION", "forged")
		req.Header.Set("x-borgo-peer", "203.0.113.9:1")
		res, err := tlsClient(pool, c.h2).Do(req)
		if err != nil {
			t.Fatalf("%s: %v", c.proto, err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.Proto != c.proto || res.StatusCode != 200 || !strings.Contains(string(body), "rendered") {
			t.Fatalf("want %s 200, got %s %d %q", c.proto, res.Proto, res.StatusCode, body)
		}
		if res.TLS == nil || res.TLS.Version < tls.VersionTLS12 {
			t.Errorf("%s: the connection state is %+v", c.proto, res.TLS)
		}
		if got := res.Header.Get("Strict-Transport-Security"); got != hstsValue {
			t.Errorf("%s: Strict-Transport-Security = %q", c.proto, got)
		}
		seenMu.Lock()
		got := seen.Clone()
		seenMu.Unlock()
		if proto := got.Get("X-Forwarded-Proto"); proto != "https" {
			t.Errorf("%s: the render service was told the scheme is %q", c.proto, proto)
		}
		if key := got.Get(internalKeyHeader); key != testInternalKey {
			t.Errorf("%s: the render service was handed the key %q", c.proto, key)
		}
		if s := got.Get(sessionHeader); s != "" {
			t.Errorf("%s: a client's X-Borgo-Session reached the render service: %q", c.proto, s)
		}
		if peer := got.Get(peerHeader); !strings.HasPrefix(peer, "127.0.0.1:") {
			t.Errorf("%s: the render service was told the peer is %q", c.proto, peer)
		}
	}

	// nothing older than TLS 1.2
	old := &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS11}
	if conn, err := tls.Dial("tcp", "127.0.0.1:"+port, old); err == nil {
		conn.Close()
		t.Error("a TLS 1.1 handshake completed")
	}
	// and nothing in the clear: plain http on the port is answered 400 by
	// net/http, never served
	plain, err := net.Dial("tcp", "127.0.0.1:"+port)
	if err != nil {
		t.Fatal(err)
	}
	plain.Write([]byte("GET /page HTTP/1.1\r\nHost: app.test\r\n\r\n"))
	plain.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer, _ := io.ReadAll(plain)
	plain.Close()
	if !strings.HasPrefix(string(answer), "HTTP/1.0 400") || strings.Contains(string(answer), "rendered") {
		t.Errorf("plain http on the https port was answered %q", answer)
	}

	// a websocket handshake cannot ride an HTTP/2 stream: refused plainly,
	// with a status, by the relay's own rule
	res, err := tlsClient(pool, true).Get(base + "/ws?topics=a")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUpgradeRequired {
		t.Errorf("/ws over HTTP/2 answered %d", res.StatusCode)
	}

	// the counters: the handshakes, why some failed, the certificate's end
	req, _ := http.NewRequest("GET", base+"/metrics", nil)
	req.Header.Set("Authorization", "Bearer a-token-for-the-test")
	res, err = tlsClient(pool, false).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	text, _ := io.ReadAll(res.Body)
	res.Body.Close()
	for _, want := range []string{
		`borgo_tls_handshake_errors_total{reason="version"} 1`,
		`borgo_tls_handshake_errors_total{reason="plain_http"} 1`,
		"borgo_tls_cert_not_after_seconds " + strconv.FormatInt(pair.leaf.NotAfter.Unix(), 10),
		"borgo_tls_cert_reloads_total 0",
	} {
		if !strings.Contains(string(text), want) {
			t.Errorf("/metrics lacks %q", want)
		}
	}
	if strings.Contains(string(text), "borgo_tls_handshakes_total 0\n") || !strings.Contains(string(text), "borgo_tls_handshakes_total ") {
		t.Errorf("/metrics counted no handshake:\n%s", text)
	}
	if !strings.Contains(logs.String(), "the public port answers https itself") {
		t.Errorf("the boot did not say the port is https: %q", logs.String())
	}
}

func TestRequestsAreCountedByProtocolOnlyWhenTheFrontServesTLS(t *testing.T) {
	m := newMetrics(time.Now())
	m.observeProto("/page", 200, 0.01, "2")
	if got := m.render(time.Now()); !strings.Contains(got, `borgo_http_requests_total{route="/page",status="200"} 1`) {
		t.Errorf("a plain port's series changed:\n%s", got)
	}
	m = newMetrics(time.Now())
	m.proto = true
	m.observeProto("/page", 200, 0.01, "2")
	m.observeProto("/page", 200, 0.01, "1.1")
	m.observeProto("/page", 200, 0.01, "1.1")
	got := m.render(time.Now())
	for _, want := range []string{
		`borgo_http_requests_total{route="/page",status="200",proto="1.1"} 2`,
		`borgo_http_requests_total{route="/page",status="200",proto="2"} 1`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("the counters lack %q:\n%s", want, got)
		}
	}
	plain := httptest.NewRequest("GET", "/", nil)
	if protoLabel(plain) != "1.1" {
		t.Errorf("an HTTP/1.1 request is labelled %q", protoLabel(plain))
	}
	plain.ProtoMajor, plain.ProtoMinor = 2, 0
	if protoLabel(plain) != "2" {
		t.Errorf("an HTTP/2 request is labelled %q", protoLabel(plain))
	}
}

// --- the certificate on disk ------------------------------------------------

// the common name the port presents now
func presented(t *testing.T, base string, pool *x509.CertPool) string {
	t.Helper()
	conn, err := tls.Dial("tcp", strings.TrimPrefix(base, "https://"), &tls.Config{RootCAs: pool})
	if err != nil {
		t.Fatalf("handshake: %v", err)
	}
	defer conn.Close()
	return conn.ConnectionState().PeerCertificates[0].Subject.CommonName
}

func TestARenewedCertificateIsServedAndABrokenOneIsNot(t *testing.T) {
	logs := quietLog(t)
	first, second, third := goodPair(t, "first"), goodPair(t, "second"), goodPair(t, "third")
	ended := newTestPair(t, "ended", time.Now().Add(-48*time.Hour), time.Now().Add(-24*time.Hour))
	certFile, keyFile := tlsEnv(t, first)
	// the files are looked at once a second: the test's clock runs ahead.
	// Set before the port serves, and never past the certificates' end
	var skew atomic.Int64
	base, cert := serveHTTPS(t, http.NotFoundHandler(), nil)
	cert.mu.Lock()
	cert.now = func() time.Time { return time.Now().Add(time.Duration(skew.Add(int64(2 * time.Second)))) }
	cert.mu.Unlock()
	pool := poolOf(first, second, third, ended)

	if got := presented(t, base, pool); got != "first" {
		t.Fatalf("presented %q", got)
	}
	// a renewal: both files replaced
	writeTestFile(t, certFile, second.certPEM)
	writeTestFile(t, keyFile, second.keyPEM)
	if got := presented(t, base, pool); got != "second" {
		t.Fatalf("after the renewal the port presents %q", got)
	}
	if cert.reloads.Load() != 1 || cert.notAfter.Load() != second.leaf.NotAfter.Unix() {
		t.Errorf("reloads = %d, notAfter = %d", cert.reloads.Load(), cert.notAfter.Load())
	}
	if !strings.Contains(logs.String(), "was read again") {
		t.Errorf("the reload was not said: %q", logs.String())
	}

	// half a renewal: the certificate is the new one, the key still the old
	writeTestFile(t, certFile, third.certPEM)
	if got := presented(t, base, pool); got != "second" {
		t.Fatalf("with a certificate and another's key the port presents %q", got)
	}
	if !strings.Contains(logs.String(), "BORGO_E3114") || !strings.Contains(logs.String(), "is kept and still served") {
		t.Errorf("the refused reload was not said: %q", logs.String())
	}
	// and said once a minute, not once a handshake
	before := strings.Count(logs.String(), "BORGO_E3114")
	for range 5 {
		presented(t, base, pool)
	}
	if after := strings.Count(logs.String(), "BORGO_E3114"); after != before {
		t.Errorf("a pair that does not load was said %d more times within a minute", after-before)
	}
	// the other half arrives: the pair loads at the next look
	writeTestFile(t, keyFile, third.keyPEM)
	if got := presented(t, base, pool); got != "third" {
		t.Fatalf("with the renewal completed the port presents %q", got)
	}

	// a file that is not a certificate, an empty one, a missing one: the
	// pair in memory goes on
	breaks := []struct {
		name string
		do   func()
	}{
		{"junk", func() {
			writeTestFile(t, certFile, []byte("-----BEGIN CERTIFICATE-----\nbm90IG9uZQ==\n-----END CERTIFICATE-----\n"))
		}},
		{"empty", func() { writeTestFile(t, keyFile, nil) }},
		{"missing", func() { os.Remove(certFile) }},
	}
	for _, b := range breaks {
		b.do()
		if got := presented(t, base, pool); got != "third" {
			t.Fatalf("%s: the port presents %q", b.name, got)
		}
	}
	// a pair that loads and ended yesterday is not one to change to while
	// the one in memory is good
	writeTestFile(t, certFile, ended.certPEM)
	writeTestFile(t, keyFile, ended.keyPEM)
	if got := presented(t, base, pool); got != "third" {
		t.Fatalf("an ended certificate replaced a good one: %q", got)
	}
	if cert.reloads.Load() != 2 {
		t.Errorf("reloads = %d, want the two that loaded", cert.reloads.Load())
	}
	// repaired
	writeTestFile(t, certFile, first.certPEM)
	writeTestFile(t, keyFile, first.keyPEM)
	if got := presented(t, base, pool); got != "first" {
		t.Fatalf("after the repair the port presents %q", got)
	}
}

// handshakes and renewals at once: every handshake is handed a whole pair,
// the old or the new, never none and never half of each
func TestHandshakesDuringARenewalAlwaysGetAWholePair(t *testing.T) {
	quietLog(t)
	a, b := goodPair(t, "a"), goodPair(t, "b")
	certFile, keyFile := tlsEnv(t, a)
	cert, err := tlsFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	var skew atomic.Int64
	cert.now = func() time.Time { return time.Now().Add(time.Duration(skew.Add(int64(2 * time.Second)))) }
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Go(func() {
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			next := a
			if i%2 == 0 {
				next = b
			}
			// not atomic on purpose: the reader may see one file of each
			os.WriteFile(certFile, next.certPEM, 0o600)
			os.WriteFile(keyFile, next.keyPEM, 0o600)
		}
	})
	var bad atomic.Int64
	for range 4 {
		wg.Go(func() {
			for range 200 {
				got, err := cert.certificate(nil)
				if err != nil || got == nil || got.Leaf == nil || len(got.Certificate) == 0 {
					bad.Add(1)
					continue
				}
				// the key is this certificate's
				pub, ok := got.Leaf.PublicKey.(*ecdsa.PublicKey)
				key, ok2 := got.PrivateKey.(*ecdsa.PrivateKey)
				if !ok || !ok2 || !pub.Equal(&key.PublicKey) {
					bad.Add(1)
				}
			}
		})
	}
	time.Sleep(50 * time.Millisecond)
	close(stop)
	wg.Wait()
	if bad.Load() != 0 {
		t.Fatalf("%d handshakes were handed something that is not a certificate and its key", bad.Load())
	}
}

func TestReadyzTurnsBeforeTheCertificateEndsOnlyWhenAsked(t *testing.T) {
	quietLog(t)
	draining.Store(false)
	soon := newTestPair(t, "soon", time.Now().Add(-time.Hour), time.Now().Add(10*24*time.Hour))
	tlsEnv(t, soon)
	ask := func() (int, string) {
		rec := httptest.NewRecorder()
		readyz(nil).ServeHTTP(rec, httptest.NewRequest("GET", "/readyz", nil))
		return rec.Code, rec.Body.String()
	}
	for _, c := range []struct {
		env  string
		code int
	}{{"", 200}, {"0", 200}, {"1", 503}} {
		t.Setenv("BORGO_TLS_EXPIRY_READY", c.env)
		cert, err := tlsFromEnv()
		if err != nil {
			t.Fatal(err)
		}
		liveTLS.Store(cert)
		code, body := ask()
		liveTLS.Store(nil)
		if code != c.code || (c.code == 503) != strings.Contains(body, "tls-certificate") {
			t.Errorf("BORGO_TLS_EXPIRY_READY=%q: /readyz answered %d %s", c.env, code, body)
		}
	}
	// with months left it is ready, asked or not
	tlsEnv(t, goodPair(t, "later"))
	t.Setenv("BORGO_TLS_EXPIRY_READY", "1")
	cert, err := tlsFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	liveTLS.Store(cert)
	defer liveTLS.Store(nil)
	if code, body := ask(); code != 200 {
		t.Errorf("a certificate with months left: /readyz answered %d %s", code, body)
	}
	// the daily line names the days left inside the last month, and nothing
	// before it
	logs := quietLog(t)
	cert.sayExpiry()
	if logs.String() != "" {
		t.Errorf("a certificate with months left was spoken of: %q", logs.String())
	}
	cert.notAfter.Store(time.Now().Add(9*24*time.Hour + time.Hour).Unix())
	cert.sayExpiry()
	if !strings.Contains(logs.String(), "ends in 9 days") {
		t.Errorf("the daily line: %q", logs.String())
	}
}

func TestHandshakeFailuresAreCountedByReasonAndSaidSparsely(t *testing.T) {
	for line, want := range map[string]string{
		"http: TLS handshake error from 1.2.3.4:5: EOF":                                                          "eof",
		"http: TLS handshake error from 1.2.3.4:5: read tcp 1.2.3.4:5->6.7.8.9:443: i/o timeout":                 "timeout",
		"http: TLS handshake error from 1.2.3.4:5: client sent an HTTP request to an HTTPS server":               "plain_http",
		"http: TLS handshake error from 1.2.3.4:5: tls: client offered only unsupported versions: [302 301]":     "version",
		"http: TLS handshake error from 1.2.3.4:5: tls: no cipher suite supported by both client and server":     "cipher",
		"http: TLS handshake error from 1.2.3.4:5: remote error: tls: unknown certificate authority":             "certificate",
		"http: TLS handshake error from 1.2.3.4:5: read tcp 1.2.3.4:5->6.7.8.9:443: read: connection reset by p": "reset",
		"http: TLS handshake error from 1.2.3.4:5: tls: first record does not look like a TLS handshake":         "other",
	} {
		if got := tlsFailureReasons[tlsFailureReason(line)]; got != want {
			t.Errorf("%q is counted as %q, want %q", line, got, want)
		}
	}
	logs := quietLog(t)
	cert := &frontTLS{now: time.Now}
	cert.failedLog.every = time.Hour
	out := log.New(&tlsErrorLog{t: cert}, "", 0)
	for range 50 {
		out.Print("http: TLS handshake error from 1.2.3.4:5: EOF")
	}
	out.Print("http: panic serving 1.2.3.4:5: boom")
	if cert.failures[0].Load() != 50 {
		t.Errorf("counted %d of 50", cert.failures[0].Load())
	}
	if n := strings.Count(logs.String(), "TLS handshake error"); n != 1 {
		t.Errorf("fifty failed handshakes wrote %d lines", n)
	}
	if !strings.Contains(logs.String(), "panic serving") {
		t.Errorf("a line that is not a handshake's was kept from the log: %q", logs.String())
	}
}

// --- HTTP/2: what borgo's own limits do on a stream ---------------------------

func TestTheLimitsOfThePublicPortHoldPerStream(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	release := make(chan struct{})
	var entered atomic.Int64
	var tookErr, bodyErr, writeErr atomic.Value
	bodyDone, writeDone := make(chan struct{}), make(chan struct{})
	api := http.NewServeMux()
	api.HandleFunc("GET /api/slow", func(w http.ResponseWriter, r *http.Request) {
		entered.Add(1)
		<-release
		w.Write([]byte("done"))
	})
	api.HandleFunc("GET /api/take", func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		tookErr.Store(errors.Join(errors.New("took"), err))
		if err == nil {
			conn.Write([]byte("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"))
			conn.Close()
			return
		}
		// refused, and the response is still the handler's to answer
		w.WriteHeader(http.StatusTeapot)
	})
	api.HandleFunc("POST /api/upload", func(w http.ResponseWriter, r *http.Request) {
		defer close(bodyDone)
		_, err := io.Copy(io.Discard, r.Body)
		bodyErr.Store(errors.Join(errors.New("read"), err))
	})
	api.HandleFunc("POST /api/echo", func(w http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
		w.Write([]byte(strconv.FormatInt(n, 10)))
	})
	api.HandleFunc("GET /api/flood", func(w http.ResponseWriter, r *http.Request) {
		defer close(writeDone)
		// bytes no compression shortens: the gzip writer is on this path
		chunk := make([]byte, 64<<10)
		rand.Read(chunk)
		for range 2048 { // 128 MiB, far past any window
			if _, err := w.Write(chunk); err != nil {
				writeErr.Store(err)
				return
			}
		}
	})
	api.HandleFunc("GET /api/events", func(w http.ResponseWriter, r *http.Request) {
		stream, err := SSE(w, r)
		if err != nil {
			return
		}
		for i := range 4 {
			time.Sleep(250 * time.Millisecond)
			if stream.Send("tick", i) != nil {
				return
			}
		}
	})
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	prev := apiGuard.Load()
	apiGuard.Store(&guardConfig{max: 3})
	defer apiGuard.Store(prev)
	front := newFrontHandler(Middleware(api), frontOptions{maxBody: 64 << 10}, u, testInternalKey, testRenderWait)
	base, _ := serveHTTPS(t, front, func(srv *http.Server) {
		// short, so a stalled stream is cut within the test
		srv.ReadTimeout, srv.WriteTimeout = 400*time.Millisecond, 400*time.Millisecond
	})
	client := tlsClient(poolOf(pair), true)

	t.Run("BORGO_MAX_INFLIGHT counts streams, not connections", func(t *testing.T) {
		// eight streams of one connection, three places
		var wg sync.WaitGroup
		var refused, served atomic.Int64
		for range 8 {
			wg.Go(func() {
				res, err := client.Get(base + "/api/slow")
				if err != nil {
					t.Errorf("GET /api/slow: %v", err)
					return
				}
				defer res.Body.Close()
				if res.Proto != "HTTP/2.0" {
					t.Errorf("the request went over %s", res.Proto)
				}
				switch res.StatusCode {
				case http.StatusServiceUnavailable:
					refused.Add(1)
				case http.StatusOK:
					served.Add(1)
				}
			})
		}
		deadline := time.Now().Add(10 * time.Second)
		for refused.Load() < 5 && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		close(release)
		wg.Wait()
		if refused.Load() != 5 || served.Load() != 3 || entered.Load() != 3 {
			t.Errorf("of 8 streams past a limit of 3: %d refused, %d served, %d reached the handler", refused.Load(), served.Load(), entered.Load())
		}
	})

	t.Run("a stream cannot be taken, and says so", func(t *testing.T) {
		res, err := client.Get(base + "/api/take")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		err, _ = tookErr.Load().(error)
		if err == nil || !errors.Is(err, http.ErrNotSupported) {
			t.Errorf("Hijack on an HTTP/2 stream returned %v, want one that is http.ErrNotSupported", err)
		}
		if res.StatusCode != http.StatusTeapot {
			t.Errorf("after the refusal the handler's answer was %d", res.StatusCode)
		}
		// and the same handler over HTTP/1.1 on the same port takes it
		h1, err := tlsClient(poolOf(pair), false).Get(base + "/api/take")
		if err != nil {
			t.Fatalf("over HTTP/1.1: %v", err)
		}
		h1.Body.Close()
		if got, _ := tookErr.Load().(error); got == nil || strings.Contains(got.Error(), "\n") || h1.StatusCode != http.StatusNoContent {
			t.Errorf("over HTTP/1.1 on the https port Hijack returned %v and the answer was %d", got, h1.StatusCode)
		}
	})

	t.Run("BORGO_MAX_BODY", func(t *testing.T) {
		res, err := client.Post(base+"/api/echo", "application/octet-stream", bytes.NewReader(make([]byte, 256<<10)))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusRequestEntityTooLarge {
			t.Errorf("a body four times the cap was answered %d", res.StatusCode)
		}
		res, err = client.Post(base+"/api/echo", "application/octet-stream", bytes.NewReader(make([]byte, 1024)))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || string(body) != "1024" {
			t.Errorf("a body under the cap was answered %d %q", res.StatusCode, body)
		}
	})

	t.Run("a body that stops arriving is cut on its stream", func(t *testing.T) {
		pr, pw := io.Pipe()
		defer pw.Close()
		req, _ := http.NewRequest("POST", base+"/api/upload", pr)
		go func() {
			res, err := client.Do(req)
			if err == nil {
				res.Body.Close()
			}
		}()
		go pw.Write([]byte("the first bytes, and then nothing"))
		select {
		case <-bodyDone:
		case <-time.After(10 * time.Second):
			t.Fatal("the handler was still reading a silent body after 10 s under a 400 ms read timeout")
		}
		if err, _ := bodyErr.Load().(error); err == nil || !strings.Contains(err.Error(), "\n") {
			t.Errorf("the read ended without an error: %v", err)
		}
	})

	t.Run("a response nobody reads is cut on its stream", func(t *testing.T) {
		res, err := client.Get(base + "/api/flood")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		// not a byte of the body is read: the stream's window fills
		select {
		case <-writeDone:
		case <-time.After(15 * time.Second):
			t.Fatal("the handler was still writing to a reader that reads nothing after 15 s under a 400 ms write timeout")
		}
		if err, _ := writeErr.Load().(error); err == nil {
			t.Error("128 MiB were written to a client that read none of them")
		}
		// the connection is still good for the next stream
		again, err := client.Post(base+"/api/echo", "text/plain", strings.NewReader("x"))
		if err != nil {
			t.Fatalf("after a stream was cut the connection answered: %v", err)
		}
		again.Body.Close()
	})

	t.Run("an event stream outlives the write timeout", func(t *testing.T) {
		res, err := client.Get(base + "/api/events")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.Proto != "HTTP/2.0" {
			t.Fatalf("the stream went over %s", res.Proto)
		}
		events := 0
		scanner := bufio.NewScanner(res.Body)
		for scanner.Scan() {
			if strings.HasPrefix(scanner.Text(), "event: tick") {
				events++
			}
		}
		if events != 4 {
			t.Errorf("%d of 4 events arrived over a second, past a 400 ms write timeout", events)
		}
	})
}

// --- HTTP/2 on the wire -------------------------------------------------------

// the least of an HTTP/2 client: frames written and read by hand, so a test
// can send what no well-behaved client does
type h2Wire struct {
	t    *testing.T
	conn *tls.Conn
	r    *bufio.Reader
	wmu  sync.Mutex
}

const (
	h2FrameHeaders   = 0x1
	h2FrameRSTStream = 0x3
	h2FrameSettings  = 0x4
	h2FrameGoAway    = 0x7
)

type h2Frame struct {
	kind, flags byte
	stream      uint32
	payload     []byte
}

func dialH2(t *testing.T, base string, pool *x509.CertPool) *h2Wire {
	t.Helper()
	conn, err := tls.Dial("tcp", strings.TrimPrefix(base, "https://"), &tls.Config{RootCAs: pool, NextProtos: []string{"h2"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	if got := conn.ConnectionState().NegotiatedProtocol; got != "h2" {
		t.Fatalf("ALPN chose %q", got)
	}
	w := &h2Wire{t: t, conn: conn, r: bufio.NewReader(conn)}
	conn.Write([]byte("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"))
	w.write(h2FrameSettings, 0, 0, nil)
	return w
}

func (w *h2Wire) write(kind, flags byte, stream uint32, payload []byte) error {
	head := make([]byte, 9, 9+len(payload))
	head[0], head[1], head[2] = byte(len(payload)>>16), byte(len(payload)>>8), byte(len(payload))
	head[3], head[4] = kind, flags
	binary.BigEndian.PutUint32(head[5:], stream)
	w.wmu.Lock()
	defer w.wmu.Unlock()
	w.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_, err := w.conn.Write(append(head, payload...))
	return err
}

func (w *h2Wire) read() (h2Frame, error) {
	w.conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	head := make([]byte, 9)
	if _, err := io.ReadFull(w.r, head); err != nil {
		return h2Frame{}, err
	}
	f := h2Frame{kind: head[3], flags: head[4], stream: binary.BigEndian.Uint32(head[5:]) & 0x7fffffff}
	f.payload = make([]byte, int(head[0])<<16|int(head[1])<<8|int(head[2]))
	_, err := io.ReadFull(w.r, f.payload)
	return f, err
}

// until reads frames until one satisfies want, or the connection ends
func (w *h2Wire) until(want func(h2Frame) bool) (h2Frame, bool) {
	for {
		f, err := w.read()
		if err != nil {
			return h2Frame{}, false
		}
		// the server's SETTINGS are acknowledged, as a client must
		if f.kind == h2FrameSettings && f.flags&0x1 == 0 {
			w.write(h2FrameSettings, 0x1, 0, nil)
		}
		if want(f) {
			return f, true
		}
	}
}

// a header block of literal fields, never indexed, no huffman: HPACK's
// plainest spelling (RFC 7541 section 6.2.3)
func hpackLiteral(fields ...string) []byte {
	var b []byte
	number := func(n int) {
		if n < 127 {
			b = append(b, byte(n))
			return
		}
		b = append(b, 127)
		for n -= 127; ; n >>= 7 {
			if n < 128 {
				b = append(b, byte(n))
				return
			}
			b = append(b, byte(n&0x7f)|0x80)
		}
	}
	for i := 0; i+1 < len(fields); i += 2 {
		b = append(b, 0x10)
		number(len(fields[i]))
		b = append(b, fields[i]...)
		number(len(fields[i+1]))
		b = append(b, fields[i+1]...)
	}
	return b
}

func h2Get(path string, more ...string) []byte {
	return hpackLiteral(append([]string{":method", "GET", ":scheme", "https", ":authority", "app.test", ":path", path}, more...)...)
}

func TestTheHTTP2SettingsAreTheOnesWrittenDown(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	base, _ := serveHTTPS(t, http.NotFoundHandler(), nil)
	w := dialH2(t, base, poolOf(pair))
	f, ok := w.until(func(f h2Frame) bool { return f.kind == h2FrameSettings && f.flags&0x1 == 0 })
	if !ok {
		t.Fatal("no SETTINGS frame")
	}
	got := map[uint16]uint32{}
	for i := 0; i+6 <= len(f.payload); i += 6 {
		got[binary.BigEndian.Uint16(f.payload[i:])] = binary.BigEndian.Uint32(f.payload[i+2:])
	}
	const (
		headerTable = 0x1
		maxStreams  = 0x3
		maxFrame    = 0x5
		headerList  = 0x6
		connect     = 0x8
	)
	if got[maxStreams] != h2MaxStreams || h2MaxStreams != 100 {
		t.Errorf("SETTINGS_MAX_CONCURRENT_STREAMS = %d", got[maxStreams])
	}
	if got[maxFrame] != 16<<10 {
		t.Errorf("SETTINGS_MAX_FRAME_SIZE = %d", got[maxFrame])
	}
	if v, said := got[headerTable]; said && v != 4096 {
		t.Errorf("SETTINGS_HEADER_TABLE_SIZE = %d", v)
	}
	// N10: the header list a request may carry on the TLS port is 64 KiB
	// and net/http's allowance, not its default of 1 MiB: a hundred streams
	// a connection each hold theirs for as long as they live
	if h2HeaderList != 64<<10 || got[headerList] < h2HeaderList || got[headerList] > h2HeaderList+1024 {
		t.Errorf("SETTINGS_MAX_HEADER_LIST_SIZE = %d", got[headerList])
	}
	// no websocket over HTTP/2: extended CONNECT is not offered
	if got[connect] != 0 {
		t.Errorf("SETTINGS_ENABLE_CONNECT_PROTOCOL = %d", got[connect])
	}
}

func TestAnHTTP2RequestCannotCarryWhatHTTP1MeansByAConnection(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	var reached atomic.Int64
	base, _ := serveHTTPS(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
	}), nil)
	cases := []struct {
		name  string
		block []byte
	}{
		{"upgrade", h2Get("/a", "upgrade", "websocket")},
		{"connection", h2Get("/b", "connection", "upgrade")},
		{"transfer-encoding", h2Get("/c", "transfer-encoding", "chunked")},
		{"keep-alive", h2Get("/d", "keep-alive", "timeout=5")},
		{"an upper-case name", h2Get("/e", "X-Borgo-Internal", "forged")},
		{"two :path", h2Get("/f", ":path", "/g")},
		{"no :path", hpackLiteral(":method", "GET", ":scheme", "https", ":authority", "app.test")},
		{"a pseudo-header after a header", hpackLiteral(":method", "GET", ":scheme", "https", "x-a", "b", ":authority", "app.test", ":path", "/h")},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w := dialH2(t, base, poolOf(pair))
			// END_STREAM | END_HEADERS
			if err := w.write(h2FrameHeaders, 0x5, 1, c.block); err != nil {
				t.Fatal(err)
			}
			f, ok := w.until(func(f h2Frame) bool {
				return (f.stream == 1 && (f.kind == h2FrameRSTStream || f.kind == h2FrameHeaders)) || f.kind == h2FrameGoAway
			})
			if !ok {
				// the connection closed on it: refused all the same
				return
			}
			// a reset, a GOAWAY, or 400 (":status 400" is entry 12 of
			// HPACK's static table): never the handler
			if f.kind == h2FrameHeaders && (len(f.payload) == 0 || f.payload[0] != 0x8c) {
				t.Errorf("answered with a header block starting %#x, want :status 400", f.payload[:min(len(f.payload), 4)])
			}
		})
	}
	if reached.Load() != 0 {
		t.Errorf("%d of the requests reached the handler", reached.Load())
	}
}

// rapid reset (CVE-2023-44487): streams opened and cancelled in a loop. The
// handlers of a connection never number more than the streams it may have,
// and a client that goes on is told to go away.
func TestStreamsResetInALoopEndTheConnection(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	var running, most atomic.Int64
	release := make(chan struct{})
	base, _ := serveHTTPS(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := running.Add(1)
		for {
			m := most.Load()
			if n <= m || most.CompareAndSwap(m, n) {
				break
			}
		}
		// a handler that does not watch its context: the worst case
		<-release
		running.Add(-1)
	}), nil)
	defer close(release)
	w := dialH2(t, base, poolOf(pair))
	gone := make(chan uint32, 1)
	go func() {
		f, ok := w.until(func(f h2Frame) bool { return f.kind == h2FrameGoAway })
		if !ok || len(f.payload) < 8 {
			gone <- 0xffff
			return
		}
		gone <- binary.BigEndian.Uint32(f.payload[4:8])
	}()
	block := h2Get("/")
	sent := 0
	for stream := uint32(1); sent < 2000; stream += 2 {
		if w.write(h2FrameHeaders, 0x5, stream, block) != nil {
			break
		}
		// CANCEL
		if w.write(h2FrameRSTStream, 0, stream, []byte{0, 0, 0, 8}) != nil {
			break
		}
		sent++
	}
	select {
	case code := <-gone:
		const enhanceYourCalm = 0xb
		if code != enhanceYourCalm {
			t.Errorf("after %d streams the connection ended with code %#x, want ENHANCE_YOUR_CALM", sent, code)
		}
	case <-time.After(20 * time.Second):
		t.Fatalf("%d streams were opened and reset and the connection was kept", sent)
	}
	if most.Load() > h2MaxStreams {
		t.Errorf("%d handlers ran at once on one connection, past the %d streams it may have", most.Load(), h2MaxStreams)
	}
}

// --- the plain port stays HTTP/1.1 ---------------------------------------------

func TestThePlainPortSpeaksNoHTTP2(t *testing.T) {
	t.Setenv("BORGO_TLS_CERT", "")
	t.Setenv("BORGO_TLS_KEY", "")
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	srv, err := newServer("0", frontUnderTest(t, renderer, false))
	if err != nil {
		t.Fatal(err)
	}
	defer serveTLSOn(srv, nil)()
	base := serveOn(t, srv)
	defer srv.Close()
	addr := strings.TrimPrefix(base, "http://")
	// prior knowledge: the HTTP/2 preface in the clear, and a SETTINGS frame.
	// net/http reads the first line as a request of HTTP/1 with the method
	// PRI, as it did in 1.x, and what follows as garbage: one HTTP/1.1
	// answer, the connection closed, and no frame of HTTP/2 ever sent
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.Write([]byte("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\x00\x00\x00\x04\x00\x00\x00\x00\x00"))
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer, _ := io.ReadAll(conn)
	if !strings.HasPrefix(string(answer), "HTTP/1.1 ") || !strings.Contains(string(answer), "Connection: close") || strings.Contains(string(answer), "\x00\x00\x04") {
		t.Errorf("the HTTP/2 preface on the plain port was answered %q", answer)
	}
	// the upgrade: asked for, and not given
	req, _ := http.NewRequest("GET", base+"/api/hello", nil)
	req.Header.Set("Connection", "Upgrade, HTTP2-Settings")
	req.Header.Set("Upgrade", "h2c")
	req.Header.Set("HTTP2-Settings", "AAMAAABkAAQCAAAAAAIAAAAA")
	res, err := http.DefaultTransport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || res.Proto != "HTTP/1.1" || !strings.Contains(string(body), "hello") {
		t.Errorf("an h2c upgrade was answered %s %d %q", res.Proto, res.StatusCode, body)
	}
}

// the relay on the https port: a browser opens wss:// over HTTP/1.1 on a
// connection of its own, where the socket is taken as on a plain port - with
// the origin compared as https, and behind a middleware that staged a cookie
func TestTheRelayOpensOverTLSOnHTTP1(t *testing.T) {
	quietLog(t)
	resetHijacks(t)
	resetTopicChecks(t)
	CanSubscribe(admitAll)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	relay := newWSRelay(wsRelayOptions{})
	withProcessRelay(t, relay)
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{app: cookieSettingApp(), ws: relay}, u, testInternalKey, testRenderWait)
	base, _ := serveHTTPS(t, front, nil)
	handshake := func(origin string) (*http.Response, *bufio.Reader) {
		conn, err := tls.Dial("tcp", strings.TrimPrefix(base, "https://"), &tls.Config{RootCAs: poolOf(pair), NextProtos: []string{"http/1.1"}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		io.WriteString(conn, "GET /ws?topics=a HTTP/1.1\r\nHost: app.test\r\nOrigin: "+origin+"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"+
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		br := bufio.NewReader(conn)
		res, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatal(err)
		}
		return res, br
	}
	res, open := handshake("https://app.test")
	if res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("wss on the https port was answered %d", res.StatusCode)
	}
	held := func() bool { return relay.holds("a") == 1 }
	for deadline := time.Now().Add(30 * time.Second); !held() && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	if !held() {
		t.Errorf("%d sockets hold the topic after an https page opened one", relay.holds("a"))
	}
	_ = open
	if got := res.Header.Values("Set-Cookie"); len(got) != 1 || !strings.HasPrefix(got[0], "visitor=v1") {
		t.Errorf("the 101 carries the cookies %q", got)
	}
	// the page that opens it is an https page: the same name over http is
	// another origin
	// another origin. The relay completes such a handshake and closes it
	// with 4403, the one refusal a page can read
	res, br := handshake("http://app.test")
	frame := make([]byte, 4)
	if _, err := io.ReadFull(br, frame); res.StatusCode != http.StatusSwitchingProtocols || err != nil ||
		frame[0] != 0x88 || int(frame[2])<<8|int(frame[3]) != 4403 {
		t.Errorf("an http origin on the https port was answered %d and the frame % x (%v), want a close with 4403", res.StatusCode, frame, err)
	}
	if hijackedConns.held.Load() != 0 {
		t.Error("the relay's socket over TLS was counted as a handler's")
	}
}

// N1: an HTTP/2 request always has a body object - net/http never hands the
// handler http.NoBody there - so "has a body" is asked of its length too. A
// GET is not one of the client's BORGO_MAX_BODIES_PER_CLIENT; an upload with
// no Content-Length still is.
func TestAnHTTP2RequestWithoutABodyTakesNoPlaceAmongTheBodies(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	entered := make(chan struct{}, 128)
	release := make(chan struct{})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		<-release
		io.WriteString(w, "<html>rendered</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{maxRenders: 400}, u, testInternalKey, 10*time.Second) // one client's share of the renders: 108
	// the chain the public port has: the bodies are counted in progressDeadlines
	base, _ := serveHTTPS(t, progressDeadlines(front), nil)
	client := tlsClient(poolOf(pair), true)
	const streams = 70
	statuses := make(chan int, streams)
	for i := range streams {
		go func() {
			res, err := client.Get(base + "/page-" + strconv.Itoa(i))
			if err != nil {
				statuses <- -1
				return
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if res.ProtoMajor != 2 {
				statuses <- -2
				return
			}
			statuses <- res.StatusCode
		}()
	}
	held := 0
	for deadline := time.After(10 * time.Second); held < streams; {
		select {
		case <-entered:
			held++
		case <-deadline:
			close(release)
			t.Fatalf("%d of %d GETs of one address reached the render service: the rest were refused as bodies", held, streams)
		}
	}
	close(release)
	for range streams {
		if got := <-statuses; got != 200 {
			t.Errorf("a GET over HTTP/2 was answered %d", got)
		}
	}

	// what the rule reads, of real requests
	seen := make(chan bool, 4)
	probe, _ := serveHTTPS(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- hasBody(r)
		io.Copy(io.Discard, r.Body)
	}), nil)
	for _, c := range []struct {
		name string
		body io.Reader
		want bool
	}{
		{"a GET", nil, false},
		{"an upload with no Content-Length", io.MultiReader(strings.NewReader("streamed")), true},
		{"an upload with one", strings.NewReader("sized"), true},
	} {
		method := "POST"
		if c.body == nil {
			method = "GET"
		}
		req, _ := http.NewRequest(method, probe+"/", c.body)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got := <-seen; got != c.want || res.ProtoMajor != 2 {
			t.Errorf("%s over HTTP/%d: hasBody is %v, want %v", c.name, res.ProtoMajor, got, c.want)
		}
	}
}

// N2: a client that keeps its HTTP/2 flow-control windows at zero holds each
// handler in its write. One address holds a quarter of the render places and
// of BORGO_MAX_INFLIGHT that way, never all of them: another address is
// answered meanwhile.
func TestOneClientHoldingItsWindowsShutDoesNotTakeEveryPlace(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	before := apiGuard.Load()
	apiGuard.Store(&guardConfig{max: 40}) // one client's share: 18
	t.Cleanup(func() { apiGuard.Store(before) })
	big := strings.Repeat("x", 8<<10)
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>"+big+"</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	api := http.NewServeMux()
	api.HandleFunc("GET /api/big", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, big) })
	front := newFrontHandler(api, frontOptions{maxRenders: 40, renderWait: 300 * time.Millisecond}, u, testInternalKey, 10*time.Second)
	base, _ := serveHTTPS(t, progressDeadlines(front), func(srv *http.Server) { srv.WriteTimeout = 30 * time.Second })
	pool := poolOf(pair)

	for _, c := range []struct{ name, path string }{{"the render places", "/page"}, {"BORGO_MAX_INFLIGHT", "/api/big"}} {
		w := dialH2(t, base, pool)
		// SETTINGS_INITIAL_WINDOW_SIZE = 0: no stream may be sent a byte of body
		w.write(h2FrameSettings, 0, 0, []byte{0, 4, 0, 0, 0, 0})
		go w.until(func(h2Frame) bool { return false })
		for i := range 40 {
			// END_STREAM | END_HEADERS
			w.write(h2FrameHeaders, 0x5, uint32(2*i+1), h2Get(c.path+"?n="+strconv.Itoa(i), "x-forwarded-for", "203.0.113.9"))
		}
		// every handler that will block has: the answers are 8 KiB, the buffer 4
		time.Sleep(500 * time.Millisecond)
		req, _ := http.NewRequest("GET", base+c.path+"?visitor", nil)
		req.Header.Set("X-Forwarded-For", "198.51.100.7")
		client := tlsClient(pool, true)
		client.Timeout = 5 * time.Second
		res, err := client.Do(req)
		if err != nil {
			t.Errorf("%s: another address was not answered while one held its windows shut: %v", c.name, err)
		} else {
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if res.StatusCode != 200 {
				t.Errorf("%s: another address was answered %d while one held its windows shut", c.name, res.StatusCode)
			}
		}
		w.conn.Close()
		// the places come back when the connection ends
		time.Sleep(200 * time.Millisecond)
	}
}

// N4: the front serves TLS itself and nobody named a proxy. The public port
// believes no forwarding header then, loopback included - whatever forwards
// from this machine is a tunnel nobody named - and a header never turns the
// scheme of a TLS connection into http. The internal listener goes on
// believing loopback: the render service restates the visitor there.
func TestWithTLSAndNoProxyNamedThePublicPortBelievesNobody(t *testing.T) {
	// the rule itself: a believed peer included
	tlsReq := httptest.NewRequest("GET", "https://app.test/", nil)
	tlsReq.TLS = &tls.ConnectionState{}
	tlsReq.Header.Set("X-Forwarded-Proto", "http")
	if got := schemeOf(tlsReq, true); got != "https" {
		t.Errorf("a believed peer's X-Forwarded-Proto: http on a TLS connection made the scheme %q", got)
	}
	plainReq := httptest.NewRequest("GET", "http://app.test/", nil)
	plainReq.Header.Set("X-Forwarded-Proto", "https")
	if schemeOf(plainReq, true) != "https" || schemeOf(plainReq, false) != "http" {
		t.Error("on a plain connection a believed proxy states the scheme, and nobody else does: that changed")
	}

	restoreRegistry(t)
	logs := quietLog(t)
	clientTrustOnce = sync.Once{}
	t.Cleanup(func() { clientTrustOnce = sync.Once{} })
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	var seen http.Header
	var seenMu sync.Mutex
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/page" {
			seenMu.Lock()
			seen = r.Header.Clone()
			seenMu.Unlock()
		}
		io.WriteString(w, "<html>rendered</html>")
	}))
	defer renderer.Close()
	Handle("GET /api/who", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, ClientIP(r)) })
	port, apiPort := freePort(t), freePort(t)
	t.Setenv("PORT", port)
	t.Setenv("API_PORT", apiPort)
	t.Setenv("BORGO_RENDER_URL", renderer.URL)
	t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
	t.Setenv("BORGO_DEV", "")
	t.Setenv("BORGO_TRUSTED_PROXIES", "") // nobody named one
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	defer func() {
		cancel()
		<-done
	}()
	waitListening(t, port)
	client := tlsClient(poolOf(pair), true)
	get := func(target string) string {
		req, _ := http.NewRequest("GET", target, nil)
		req.Header.Set("X-Forwarded-Proto", "http")
		req.Header.Set("X-Forwarded-For", "203.0.113.9")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		return string(body)
	}
	get("https://127.0.0.1:" + port + "/page")
	seenMu.Lock()
	got := seen.Clone()
	seenMu.Unlock()
	if proto := got.Get("X-Forwarded-Proto"); proto != "https" {
		t.Errorf("a client on loopback told the render service the scheme is %q", proto)
	}
	if chain := got.Get("X-Forwarded-For"); chain != "127.0.0.1" {
		t.Errorf("a client on loopback wrote the chain %q", chain)
	}
	if who := get("https://127.0.0.1:" + port + "/api/who"); who != "127.0.0.1" {
		t.Errorf("a client on loopback is counted as %q on the public port", who)
	}
	// the internal listener, past the key: the render service's word for the
	// visitor is believed as it always was
	req, _ := http.NewRequest("GET", "http://127.0.0.1:"+apiPort+"/api/who", nil)
	req.Header.Set(internalKeyHeader, testInternalKey)
	req.Header.Set("X-Forwarded-For", "198.51.100.7")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	who, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(who) != "198.51.100.7" {
		t.Errorf("on the internal listener the visitor the render service states is counted as %q", who)
	}
	if said := logs.String(); !strings.Contains(said, "believes no forwarding header") {
		t.Errorf("the boot does not say that nobody is believed:\n%s", said)
	}
}

// N8: two containers. The render half has no BORGO_TLS_CERT in its
// environment, so the front says on every request of the link that it
// serves TLS itself, and a client cannot say it in its place.
func TestTheFrontTellsTheRenderServiceThatItServesTLS(t *testing.T) {
	for _, c := range []struct {
		name      string
		servesTLS bool
		want      string
	}{
		{"a front that serves tls", true, "1"},
		{"a front that does not, and a client that says it does", false, ""},
	} {
		var seen atomic.Value
		renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seen.Store(r.Header.Get(frontTLSHeader))
			io.WriteString(w, "<html>rendered</html>")
		}))
		u, _ := url.Parse(renderer.URL)
		front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, servesTLS: c.servesTLS}, u, testInternalKey, testRenderWait))
		req, _ := http.NewRequest("GET", front.URL+"/page", nil)
		req.Header.Set(frontTLSHeader, "1")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got, _ := seen.Load().(string); got != c.want {
			t.Errorf("%s: the render service read %s: %q, want %q", c.name, frontTLSHeader, got, c.want)
		}
		front.Close()
		renderer.Close()
	}
}

// A request with no page behind it: PRI * (the HTTP/2 preface sent to a port
// that speaks HTTP/1.1), GET * and CONNECT. The plain port passed them to the
// render service as the path "*"; they are answered 400 here and go nowhere.
func TestRequestsForNoPathAreRefusedAtTheFront(t *testing.T) {
	quietLog(t)
	var reached atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/__borgo/routes" {
			reached.Add(1)
		}
		io.WriteString(w, "<html>rendered</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	handler := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, testRenderWait)

	// the plain port, as bytes
	plain := httptest.NewServer(handler)
	defer plain.Close()
	for _, first := range []string{
		"PRI * HTTP/1.1",
		"GET * HTTP/1.1",
		"POST * HTTP/1.1",
		"CONNECT app.test:443 HTTP/1.1",
		"CONNECT 127.0.0.1:22 HTTP/1.1",
	} {
		conn, err := net.Dial("tcp", strings.TrimPrefix(plain.URL, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, first+"\r\nHost: app.test\r\nConnection: close\r\n\r\n")
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		answer, _ := io.ReadAll(conn)
		conn.Close()
		if !strings.HasPrefix(string(answer), "HTTP/1.1 400") {
			t.Errorf("%s: answered %q", first, strings.SplitN(string(answer), "\r\n", 2)[0])
		}
	}
	// the preface itself, as a client that believes the port speaks HTTP/2 sends it
	conn, err := net.Dial("tcp", strings.TrimPrefix(plain.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	io.WriteString(conn, "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer, _ := io.ReadAll(conn)
	conn.Close()
	if !strings.HasPrefix(string(answer), "HTTP/1.1 400") && !strings.HasPrefix(string(answer), "HTTP/1.0 400") {
		t.Errorf("the HTTP/2 preface on the plain port: answered %q", strings.SplitN(string(answer), "\r\n", 2)[0])
	}

	// and over HTTP/2: :path * and CONNECT
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	base, _ := serveHTTPS(t, handler, nil)
	w := dialH2(t, base, poolOf(pair))
	w.write(h2FrameSettings, 0, 0, nil)
	blocks := [][]byte{
		hpackLiteral(":method", "GET", ":scheme", "https", ":authority", "app.test", ":path", "*"),
		hpackLiteral(":method", "CONNECT", ":authority", "app.test:443"),
	}
	for i, block := range blocks {
		stream := uint32(1 + 2*i)
		w.write(h2FrameHeaders, 0x4|0x1, stream, block)
		f, ok := w.until(func(f h2Frame) bool { return (f.kind == h2FrameHeaders || f.kind == 0x3) && f.stream == stream })
		// :status 400 is entry 12 of HPACK's static table: one byte, 0x8c
		if !ok || f.kind != h2FrameHeaders || len(f.payload) == 0 || f.payload[0] != 0x8c {
			t.Errorf("h2 request %d: answered with frame %+v, want HEADERS with :status 400", i, f)
		}
	}
	if reached.Load() != 0 {
		t.Errorf("%d of these requests reached the render service", reached.Load())
	}
	// OPTIONS * is the server's own to answer, and still is
	conn, _ = net.Dial("tcp", strings.TrimPrefix(plain.URL, "http://"))
	io.WriteString(conn, "OPTIONS * HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n")
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer, _ = io.ReadAll(conn)
	conn.Close()
	if !strings.HasPrefix(string(answer), "HTTP/1.1 200") {
		t.Errorf("OPTIONS *: answered %q", strings.SplitN(string(answer), "\r\n", 2)[0])
	}
}

// N10, by its effect: a request with 100 KiB of headers is refused on the
// TLS port over either protocol, and one with 32 KiB is served
func TestTheHeadersOfARequestOnTheTLSPortAreBounded(t *testing.T) {
	quietLog(t)
	pair := goodPair(t, "one")
	tlsEnv(t, pair)
	var reached atomic.Int64
	base, _ := serveHTTPS(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
		io.WriteString(w, "served")
	}), nil)
	for _, h2 := range []bool{true, false} {
		client := tlsClient(poolOf(pair), h2)
		ask := func(bytes int) int {
			req, _ := http.NewRequest("GET", base+"/page", nil)
			for i := 0; i < bytes/1024; i++ {
				req.Header.Set("X-Fill-"+strconv.Itoa(i), strings.Repeat("a", 1000))
			}
			res, err := client.Do(req)
			if err != nil {
				return 0
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			return res.StatusCode
		}
		before := reached.Load()
		if got := ask(100 << 10); got == http.StatusOK || reached.Load() != before {
			t.Errorf("h2=%v: 100 KiB of headers answered %d and reached the handler", h2, got)
		}
		if got := ask(32 << 10); got != http.StatusOK {
			t.Errorf("h2=%v: 32 KiB of headers answered %d", h2, got)
		}
	}
}
