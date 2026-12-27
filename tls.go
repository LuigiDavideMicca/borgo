package borgo

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// TLS and HTTP/2 on the public port, for a deployment with no proxy in front.
//
// Off unless BORGO_TLS_CERT and BORGO_TLS_KEY are both set: with neither, the
// server is built by the lines that built it in 1.x and no request takes a
// branch of this file. With both, the public listener answers https only,
// HTTP/1.1 and HTTP/2 on the one port, chosen by ALPN.
//
// What is borgo's own here is small on purpose. The TLS stack is crypto/tls
// with its defaults and a floor of TLS 1.2: no cipher list of borgo's to get
// wrong, so the suites are the ones the Go release in go.mod ships - TLS 1.3's
// three, and for TLS 1.2 the ECDHE suites with an AEAD. The HTTP/2 server is
// net/http's, with the limits below written down instead of left to a default
// that a later Go may move.
//
// The certificate is a pair of files somebody else renews (certbot, acme.sh,
// a secret mounted by an orchestrator). They are read again when either
// changes on disk, looked at no more than once a second, and a pair that does
// not load keeps the one in memory: a renewal caught half written - the
// certificate replaced, the key not yet - is the ordinary case of that, and
// settles at the next look.

const (
	// the floor: TLS 1.0 and 1.1 are refused at the handshake
	tlsFloor = tls.VersionTLS12
	// what a client is told it may have open at once on one HTTP/2
	// connection; the handlers of one connection are bounded by the same
	// number, and a client resetting streams faster than their handlers
	// start is cut at four times it (net/http, "too_many_early_resets")
	h2MaxStreams = 100
	// a connection with streams open and nothing received for this long is
	// pinged, and closed when the ping is not answered within h2PingTimeout:
	// a peer that went away without a FIN holds its streams no longer
	h2PingAfter   = 30 * time.Second
	h2PingTimeout = 15 * time.Second
	// frames larger than the protocol's own default are not read: the
	// server's default is 1 MiB of buffer a connection
	h2MaxFrame = 16 << 10
	// the header compression table a client may make this side keep, the
	// protocol's default
	h2HeaderTable = 4096
	// the headers of one request on the TLS port, both protocols: 64 KiB,
	// where net/http's default is 1 MiB. A browser sends a few KiB; the
	// proxies in common use refuse past 8 to 32. With 100 streams a
	// connection this is 6.4 MiB of headers one connection can make the
	// front hold, not 100
	h2HeaderList = 64 << 10
	// how often the files are looked at, and how often a pair that does not
	// load is said
	tlsLookEvery   = time.Second
	tlsSayBadEvery = time.Minute
	// BORGO_TLS_EXPIRY_READY: /readyz turns this long before the end
	tlsExpiryWindow = 14 * 24 * time.Hour
)

// frontTLS is the certificate the public port presents, and what was counted
// of its handshakes
type frontTLS struct {
	certFile, keyFile string
	expiryReady       bool
	now               func() time.Time

	cert atomic.Pointer[tls.Certificate]
	// unix seconds of the leaf's NotAfter
	notAfter atomic.Int64

	mu sync.Mutex
	// what the two files were when the pair in memory was read
	seen [2]fileStamp
	// when they were last looked at
	looked time.Time
	bad    sparseLog

	handshakes atomic.Int64
	reloads    atomic.Int64
	// by reason, the names of tlsFailureReasons
	failures  [len(tlsFailureReasons)]atomic.Int64
	failedLog sparseLog
}

// fileStamp is what says a file changed: a renewal writes a new file, or
// points a symlink at one, and either moves at least one of these
type fileStamp struct {
	mod  time.Time
	size int64
}

func stampOf(path string) (fileStamp, error) {
	// Stat, not Lstat: certbot's live/ directory is symlinks into archive/,
	// and it is the file they reach that is read
	info, err := os.Stat(path)
	if err != nil {
		return fileStamp{}, err
	}
	return fileStamp{mod: info.ModTime(), size: info.Size()}, nil
}

// liveTLS is the certificate of the run that is serving, for /metrics and
// /readyz; nil without one
var liveTLS atomic.Pointer[frontTLS]

// tlsRequested says the public port answers https itself: either variable
// set, since one alone is a refusal and not a plain port
func tlsRequested() bool {
	return os.Getenv("BORGO_TLS_CERT") != "" || os.Getenv("BORGO_TLS_KEY") != ""
}

// tlsEnvRefusal is what can be refused without opening a file: called by
// CheckEnv, and by tlsFromEnv before it reads anything
func tlsEnvRefusal() error {
	cert, key := os.Getenv("BORGO_TLS_CERT"), os.Getenv("BORGO_TLS_KEY")
	if v := os.Getenv("BORGO_TLS_EXPIRY_READY"); v != "" {
		if _, err := strconv.ParseBool(v); err != nil {
			return fmt.Errorf(`borgo: BORGO_TLS_EXPIRY_READY: invalid value %q (want "1"/"true" or "0"/"false"; unset means the end of the certificate is a metric and a log line, never /readyz)`, v)
		}
	}
	if cert == "" && key == "" {
		return nil
	}
	if cert == "" || key == "" {
		return errors.New("borgo: BORGO_TLS_CERT and BORGO_TLS_KEY are set together or not at all: one names the certificate chain, the other its private key, and with one alone the port would be served in the clear by a deployment that asked for https [BORGO_E3110]")
	}
	// the port answers https and nothing else: a session cookie without
	// Secure is one the browser also sends to http://the-same-name, where
	// whoever answers port 80 reads it
	if v := os.Getenv("SESSION_SECURE"); v != "" {
		if secure, err := strconv.ParseBool(v); err == nil && !secure {
			return fmt.Errorf("borgo: SESSION_SECURE=%s with BORGO_TLS_CERT set: the public port answers https only, and a session cookie without Secure would still be sent over plain http to whatever answers the same name. Unset SESSION_SECURE (it is on when the front serves TLS) [BORGO_E3113]", v)
		}
	}
	return nil
}

// tlsFromEnv reads BORGO_TLS_CERT and BORGO_TLS_KEY: nil with neither set, a
// loaded certificate with both, a refusal for anything else
func tlsFromEnv() (*frontTLS, error) {
	if err := tlsEnvRefusal(); err != nil {
		return nil, err
	}
	if !tlsRequested() {
		return nil, nil
	}
	t := &frontTLS{certFile: os.Getenv("BORGO_TLS_CERT"), keyFile: os.Getenv("BORGO_TLS_KEY"), now: time.Now}
	t.expiryReady, _ = strconv.ParseBool(os.Getenv("BORGO_TLS_EXPIRY_READY"))
	t.bad.every = tlsSayBadEvery
	t.failedLog.every = time.Second
	cert, seen, err := t.read()
	if err != nil {
		return nil, err
	}
	t.keep(cert, seen)
	if left := time.Until(cert.Leaf.NotAfter); left <= 0 {
		// served all the same: refusing would turn a site browsers warn
		// about into one that is down for the api clients too
		log.Printf("borgo: the certificate of BORGO_TLS_CERT ended on %s: browsers refuse it", cert.Leaf.NotAfter.UTC().Format(time.RFC3339))
	}
	return t, nil
}

// read loads the pair from the two files, with what the files were just
// before: a file replaced during the read then differs from its stamp at the
// next look, and is read again
func (t *frontTLS) read() (*tls.Certificate, [2]fileStamp, error) {
	var seen [2]fileStamp
	for i, path := range [2]string{t.certFile, t.keyFile} {
		stamp, err := stampOf(path)
		if err != nil {
			return nil, seen, fmt.Errorf("borgo: %s: %v [BORGO_E3111]", tlsFileName(i), err)
		}
		seen[i] = stamp
	}
	if err := keyFileRefusal(t.keyFile); err != nil {
		return nil, seen, err
	}
	certPEM, err := os.ReadFile(t.certFile)
	if err != nil {
		return nil, seen, fmt.Errorf("borgo: BORGO_TLS_CERT: %v [BORGO_E3111]", err)
	}
	keyPEM, err := os.ReadFile(t.keyFile)
	if err != nil {
		return nil, seen, fmt.Errorf("borgo: BORGO_TLS_KEY: %v [BORGO_E3111]", err)
	}
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	// the key is not kept in a second copy for longer than the parse
	clear(keyPEM)
	if err != nil {
		// crypto/tls names what is wrong - no PEM block, a key that is not
		// this certificate's - and never prints the key
		return nil, seen, fmt.Errorf("borgo: BORGO_TLS_CERT and BORGO_TLS_KEY are not a certificate and its private key: %v [BORGO_E3111]", err)
	}
	if cert.Leaf == nil {
		if cert.Leaf, err = x509.ParseCertificate(cert.Certificate[0]); err != nil {
			return nil, seen, fmt.Errorf("borgo: BORGO_TLS_CERT: %v [BORGO_E3111]", err)
		}
	}
	return &cert, seen, nil
}

func tlsFileName(i int) string {
	if i == 0 {
		return "BORGO_TLS_CERT"
	}
	return "BORGO_TLS_KEY"
}

func (t *frontTLS) keep(cert *tls.Certificate, seen [2]fileStamp) {
	t.cert.Store(cert)
	t.notAfter.Store(cert.Leaf.NotAfter.Unix())
	t.seen = seen
}

// look reads the pair again when a file changed since the one in memory was
// read. Under the lock: two handshakes arriving together read the files once.
func (t *frontTLS) look() {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	if now.Sub(t.looked) < tlsLookEvery {
		return
	}
	t.looked = now
	changed := false
	for i, path := range [2]string{t.certFile, t.keyFile} {
		// a file that is missing for a moment is a renewal in progress, and
		// one that stays missing is said by the read below
		if stamp, err := stampOf(path); err != nil || stamp != t.seen[i] {
			changed = true
		}
	}
	if !changed {
		return
	}
	cert, seen, err := t.read()
	if err == nil {
		// a pair that loads and has ended, or has not begun, when the one in
		// memory is still good: a clock or a renewal gone wrong, not a
		// certificate to change to
		held := t.cert.Load()
		if (now.After(cert.Leaf.NotAfter) || now.Before(cert.Leaf.NotBefore)) && now.Before(held.Leaf.NotAfter) {
			err = fmt.Errorf("borgo: the certificate now in BORGO_TLS_CERT is valid from %s to %s, which is not now [BORGO_E3114]", cert.Leaf.NotBefore.UTC().Format(time.RFC3339), cert.Leaf.NotAfter.UTC().Format(time.RFC3339))
		}
	}
	if err != nil {
		// t.seen is left as it was: the files are read again at the next
		// look, and the pair in memory goes on being served until they load
		t.bad.say(strings.Replace(err.Error(), "BORGO_E3111", "BORGO_E3114", 1), func(line string) {
			log.Printf("%s - the certificate in memory is kept and still served (it ends %s); the files are read again when they change, and this is said once a minute", line, t.cert.Load().Leaf.NotAfter.UTC().Format(time.RFC3339))
		})
		return
	}
	t.keep(cert, seen)
	t.reloads.Add(1)
	log.Printf("borgo: the certificate of BORGO_TLS_CERT was read again: it ends %s", cert.Leaf.NotAfter.UTC().Format(time.RFC3339))
}

// certificate is tls.Config.GetCertificate: the pair in memory, after a look
// at the files. One certificate for every name: a deployment with several
// names puts them all in the one certificate, as certbot does.
func (t *frontTLS) certificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	t.look()
	return t.cert.Load(), nil
}

// config is the tls.Config of the public port
func (t *frontTLS) config() *tls.Config {
	return &tls.Config{
		MinVersion:     tlsFloor,
		GetCertificate: t.certificate,
		// CipherSuites and CurvePreferences are left nil on purpose: the
		// defaults of crypto/tls are maintained with the Go release, and a
		// list written here would be one nobody revisits
		//
		// called when a handshake completed, a resumed one included
		VerifyConnection: func(tls.ConnectionState) error {
			t.handshakes.Add(1)
			return nil
		},
	}
}

// h2WriteByteTimeout is how long one byte of an HTTP/2 frame may wait for
// the peer: the ping interval, or the write timeout where that is shorter. A
// client that opens every flow-control window and then stops reading at TCP
// is cut by this alone - no stream's deadline sees a frame the connection
// is still writing
func h2WriteByteTimeout(write time.Duration) time.Duration {
	if write > 0 && write < h2PingAfter {
		return write
	}
	return h2PingAfter
}

// apply makes srv a server of https: both protocols, the HTTP/2 limits, and
// the handshake failures counted instead of written one line each
func (t *frontTLS) apply(srv *http.Server) {
	srv.TLSConfig = t.config()
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	protocols.SetHTTP2(true)
	// not SetUnencryptedHTTP2: h2c is a second parser on a clear-text port
	// for no browser's benefit
	srv.Protocols = protocols
	// the headers of one request, for HTTP/2's header list and for HTTP/1.1
	// on this port alike: net/http has one number for both
	srv.MaxHeaderBytes = h2HeaderList
	srv.HTTP2 = &http.HTTP2Config{
		MaxConcurrentStreams:      h2MaxStreams,
		MaxDecoderHeaderTableSize: h2HeaderTable,
		MaxEncoderHeaderTableSize: h2HeaderTable,
		MaxReadFrameSize:          h2MaxFrame,
		SendPingTimeout:           h2PingAfter,
		PingTimeout:               h2PingTimeout,
		// a connection whose peer takes no byte at all: the write deadlines
		// of front_deadlines.go bound each stream, this bounds the frames
		// that belong to none (SETTINGS and PING acknowledgements, resets)
		// and never longer than a write of a response may wait
		WriteByteTimeout: h2WriteByteTimeout(srv.WriteTimeout),
		CountError:       func(string) { h2Errors.Add(1) },
	}
	srv.ErrorLog = log.New(&tlsErrorLog{t: t}, "", 0)
}

// h2Errors counts what net/http's HTTP/2 server reported of its connections
var h2Errors atomic.Int64

var tlsFailureReasons = [...]string{"eof", "timeout", "plain_http", "version", "cipher", "certificate", "reset", "other"}

// tlsFailureReason reads net/http's line for a handshake that failed. The
// words are crypto/tls's and may change with a Go release: what is not
// recognised is "other", which is still counted.
func tlsFailureReason(line string) int {
	reason := func(name string) int {
		for i, r := range tlsFailureReasons {
			if r == name {
				return i
			}
		}
		return len(tlsFailureReasons) - 1
	}
	switch {
	case strings.Contains(line, "client sent an HTTP request to an HTTPS server"):
		return reason("plain_http")
	case strings.Contains(line, "protocol version") || strings.Contains(line, "unsupported versions") || strings.Contains(line, "unsupported SSLv2"):
		return reason("version")
	case strings.Contains(line, "cipher suite"):
		return reason("cipher")
	case strings.Contains(line, "certificate"):
		return reason("certificate")
	case strings.Contains(line, "i/o timeout") || strings.Contains(line, "deadline exceeded"):
		return reason("timeout")
	case strings.Contains(line, "connection reset") || strings.Contains(line, "forcibly closed") || strings.Contains(line, "broken pipe"):
		return reason("reset")
	case strings.HasSuffix(strings.TrimSpace(line), "EOF"):
		return reason("eof")
	}
	return reason("other")
}

// tlsErrorLog is the server's ErrorLog. A port on the internet fails a
// handshake for every scanner that passes: net/http writes a line for each,
// which is a log a stranger fills. They are counted by reason, and one a
// second is written with the tally of the rest; every other line of the
// server's goes to the log as it did.
type tlsErrorLog struct{ t *frontTLS }

func (l *tlsErrorLog) Write(p []byte) (int, error) {
	line := strings.TrimRight(string(p), "\r\n")
	if !strings.HasPrefix(line, "http: TLS handshake error") {
		log.Print(line)
		return len(p), nil
	}
	l.t.failures[tlsFailureReason(line)].Add(1)
	l.t.failedLog.say("borgo: "+line, func(line string) { log.Print(line) })
	return len(p), nil
}

// expiring says the certificate is within BORGO_TLS_EXPIRY_READY's window of
// its end, or past it
func (t *frontTLS) expiring() bool {
	return t.now().Add(tlsExpiryWindow).Unix() >= t.notAfter.Load()
}

// watch looks at the files and says how long the certificate has, once a day:
// a server nobody connects to still learns of a renewal, and one whose
// renewal stopped says so every day of its last month. The func ends it.
func (t *frontTLS) watch(every time.Duration) func() {
	stop := make(chan struct{})
	go func() {
		tick := time.NewTicker(every)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				t.look()
				t.sayExpiry()
			}
		}
	}()
	return sync.OnceFunc(func() { close(stop) })
}

func (t *frontTLS) sayExpiry() {
	end := time.Unix(t.notAfter.Load(), 0)
	left := end.Sub(t.now())
	switch {
	case left <= 0:
		log.Printf("borgo: the certificate of BORGO_TLS_CERT ended on %s: browsers refuse it", end.UTC().Format(time.RFC3339))
	case left <= 30*24*time.Hour:
		log.Printf("borgo: the certificate of BORGO_TLS_CERT ends in %d days, on %s: nothing has renewed it yet", int(left/(24*time.Hour)), end.UTC().Format(time.RFC3339))
	}
}

// render is the certificate's part of /metrics
func (t *frontTLS) render() string {
	var b strings.Builder
	fmt.Fprintf(&b, "# HELP borgo_tls_handshakes_total TLS handshakes the public port completed, resumed ones included\n# TYPE borgo_tls_handshakes_total counter\nborgo_tls_handshakes_total %d\n", t.handshakes.Load())
	b.WriteString("# HELP borgo_tls_handshake_errors_total TLS handshakes that failed, by reason\n# TYPE borgo_tls_handshake_errors_total counter\n")
	for i, reason := range tlsFailureReasons {
		fmt.Fprintf(&b, "borgo_tls_handshake_errors_total{reason=%q} %d\n", reason, t.failures[i].Load())
	}
	fmt.Fprintf(&b, "# HELP borgo_tls_cert_not_after_seconds when the certificate being served ends, in unix seconds\n# TYPE borgo_tls_cert_not_after_seconds gauge\nborgo_tls_cert_not_after_seconds %d\n", t.notAfter.Load())
	fmt.Fprintf(&b, "# HELP borgo_tls_cert_reloads_total times the certificate files changed and were read again\n# TYPE borgo_tls_cert_reloads_total counter\nborgo_tls_cert_reloads_total %d\n", t.reloads.Load())
	fmt.Fprintf(&b, "# HELP borgo_http2_errors_total errors net/http's HTTP/2 server reported of its connections and streams\n# TYPE borgo_http2_errors_total counter\nborgo_http2_errors_total %d\n", h2Errors.Load())
	return b.String()
}

// serveTLSOn makes srv the https server of t's certificate for one run, and
// returns what ends that: nothing at all for a nil t, a plain port
func serveTLSOn(srv *http.Server, t *frontTLS) func() {
	if t == nil {
		return func() {}
	}
	t.apply(srv)
	liveTLS.Store(t)
	stop := t.watch(24 * time.Hour)
	log.Printf("borgo: the public port answers https itself: HTTP/1.1 and HTTP/2, TLS 1.2 and up, the certificate of BORGO_TLS_CERT (it ends %s)", time.Unix(t.notAfter.Load(), 0).UTC().Format(time.RFC3339))
	return func() {
		stop()
		liveTLS.CompareAndSwap(t, nil)
	}
}

// tlsDirect reports a front that serves TLS itself with no proxy named: the
// feature is "no proxy in front", so the loopback that is believed by
// default has no honest user on the public port - only forwarders nobody
// named, a tunnel or a sidecar, whose headers would decide the scheme, the
// client address and with it every limit by client.
func tlsDirect() bool {
	return tlsRequested() && strings.TrimSpace(os.Getenv("BORGO_TRUSTED_PROXIES")) == ""
}

// publicTrust is the proxies the public port believes: nobody when the front
// serves TLS itself and none was named, the set of BORGO_TRUSTED_PROXIES
// otherwise. The internal listener is not the public port.
func publicTrust(trusted []*net.IPNet, t *frontTLS) []*net.IPNet {
	if t != nil && tlsDirect() {
		log.Print("borgo: the public port believes no forwarding header (X-Forwarded-For, X-Forwarded-Proto): it serves TLS itself and BORGO_TRUSTED_PROXIES names no proxy. Behind a CDN or a balancer, name its addresses there")
		return nil
	}
	return trusted
}

// servePublic serves srv on ln: https with both protocols when t is not nil,
// and as 1.x served it otherwise
func servePublic(srv *http.Server, ln net.Listener, t *frontTLS) error {
	if t == nil {
		return srv.Serve(ln)
	}
	// no files: the certificate is TLSConfig.GetCertificate's
	return srv.ServeTLS(ln, "", "")
}

// protoLabel is the protocol of a request for the counters and the access log
func protoLabel(r *http.Request) string {
	if r.ProtoMajor >= 2 {
		return strconv.Itoa(r.ProtoMajor)
	}
	return "1.1"
}
