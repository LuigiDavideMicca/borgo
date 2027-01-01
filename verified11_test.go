package borgo

// What the independent verifier of 1.1 broke, kept as it wrote it: each test
// failed against the commit under review and states the property it holds
// now.

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func verifierTrust(t *testing.T) []*net.IPNet {
	t.Helper()
	t.Setenv("BORGO_TRUSTED_PROXIES", "10.0.0.1")
	trusted, err := trustedProxies()
	if err != nil {
		t.Fatal(err)
	}
	return trusted
}

// P1: a request forwarded by a trusted proxy reads /metrics with no token
// when the client sends an empty X-Forwarded-For line of its own and the
// proxy appends its line as a second header (haproxy "option forwardfor",
// and any proxy that adds a line instead of extending the first).
func TestVerifierP1MetricsThroughProxyWithEmptyFirstForwardedLine(t *testing.T) {
	trusted := verifierTrust(t)
	t.Setenv("BORGO_METRICS_TOKEN", "")
	h := metricsHandler(newMetrics(time.Now()), trusted)

	r := httptest.NewRequest("GET", "/metrics", nil)
	r.RemoteAddr = "10.0.0.1:40000" // the trusted proxy
	r.Header["X-Forwarded-For"] = []string{"", "203.0.113.9"}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Errorf("empty first X-Forwarded-For line + proxy's own line: metrics answered %d to a forwarded request (ClientIP sees %q)", w.Code, clientAddress(r, trusted))
	}

	// the same through a proxy that states the client some other way
	for _, name := range []string{"X-Real-Ip", "X-Forwarded-Host", "X-Forwarded-Proto", "Via", "Cf-Connecting-Ip", "True-Client-Ip"} {
		r := httptest.NewRequest("GET", "/metrics", nil)
		r.RemoteAddr = "10.0.0.1:40000"
		r.Header.Set(name, "203.0.113.9")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusNotFound {
			t.Errorf("forwarded by the trusted proxy with %s only: metrics answered %d", name, w.Code)
		}
	}
}

// P1 over a real socket: net/http keeps the empty header line, so the
// request above is one a client can really make a proxy send.
func TestVerifierP1EmptyForwardedLineSurvivesTheWire(t *testing.T) {
	t.Setenv("BORGO_METRICS_TOKEN", "")
	loopback := []*net.IPNet{{IP: net.IPv4(127, 0, 0, 0), Mask: net.CIDRMask(8, 32)}}
	srv := httptest.NewServer(metricsHandler(newMetrics(time.Now()), loopback))
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "GET /metrics HTTP/1.1\r\nHost: x\r\nX-Forwarded-For:\r\nX-Forwarded-For: 203.0.113.9\r\nConnection: close\r\n\r\n")
	buf := make([]byte, 64)
	n, _ := conn.Read(buf)
	if !strings.HasPrefix(string(buf[:n]), "HTTP/1.1 404") {
		t.Errorf("forwarded request read the metrics: %q", string(buf[:n]))
	}
}

// P4: the sign-in limit is check-then-count. Requests that arrive together
// all pass the check before any failure is recorded.
type verifierSlowHasher struct{ verifies *atomic.Int64 }

func (h verifierSlowHasher) Hash(string) (string, error) { return "h", nil }
func (h verifierSlowHasher) Verify(password, hash string) bool {
	h.verifies.Add(1)
	time.Sleep(5 * time.Millisecond)
	return false
}

func TestVerifierP4SignInLimitIsBypassedByParallelRequests(t *testing.T) {
	t.Setenv("BORGO_TRUSTED_PROXIES", "none")
	before := loginAttempts
	loginAttempts = &attemptLimiter{most: 10, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
	t.Cleanup(func() { loginAttempts = before })

	var verifies atomic.Int64
	auth := &Auth[string]{
		Lookup: func(context.Context, string) (string, string, error) { return "u", "h", nil },
		Hasher: verifierSlowHasher{&verifies},
	}
	const attempts = 200
	var wg sync.WaitGroup
	var refused atomic.Int64
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := httptest.NewRequest("POST", "/api/login", strings.NewReader(fmt.Sprintf(`{"username":"victim","password":"guess%d"}`, i)))
			r.Header.Set("Content-Type", "application/json")
			r.RemoteAddr = "203.0.113.7:5000"
			w := httptest.NewRecorder()
			auth.LoginHandler(w, r)
			if w.Code == http.StatusTooManyRequests {
				refused.Add(1)
			}
		}()
	}
	wg.Wait()
	if n := verifies.Load(); n > 10 {
		t.Errorf("one address had %d passwords checked in one window, the limit is 10 (%d of %d answered 429)", n, refused.Load(), attempts)
	}
}

// P4: a proxy that writes the client with its port (Azure Application
// Gateway, IIS ARR) makes every client the proxy: one bucket for everybody,
// and ten failures by anyone lock the sign-in for all.
func TestVerifierP4ForwardedAddressWithPortFoldsEveryClientIntoOne(t *testing.T) {
	trusted := verifierTrust(t)
	a := httptest.NewRequest("GET", "/", nil)
	a.RemoteAddr = "10.0.0.1:1"
	a.Header.Set("X-Forwarded-For", "203.0.113.7:51000")
	b := httptest.NewRequest("GET", "/", nil)
	b.RemoteAddr = "10.0.0.1:2"
	b.Header.Set("X-Forwarded-For", "[2001:db8::1]:51000")
	if ka, kb := clientKey(clientAddress(a, trusted)), clientKey(clientAddress(b, trusted)); ka == kb {
		t.Errorf("two clients behind the proxy share the key %q", ka)
	}
}

// P4: the book is emptied when it is full, so a client that can name 50,000
// keys (a routed IPv6 /48 holds 65,536 /64s) clears everybody's count,
// its own included.
func TestVerifierP4FullBookForgetsEveryCount(t *testing.T) {
	l := &attemptLimiter{most: 1, per: time.Hour, now: time.Now, book: map[string]*attemptWindow{}}
	if l.take("victim") != 0 || l.take("victim") <= 0 {
		t.Fatal("setup")
	}
	for i := 0; i < attemptBookCap; i++ {
		l.take(fmt.Sprintf("2001:db8:%x:%x::/64", i>>16, i&0xffff))
	}
	if wait := l.take("victim"); wait <= 0 {
		t.Errorf("a key over its limit was served again after %d other keys were seen", attemptBookCap)
	}
}

// P4: what a full book weighs (the bound holds: 50,000 keys a book)
func TestVerifierP4BookMemoryIsBounded(t *testing.T) {
	l := &attemptLimiter{most: 1, per: time.Hour, now: time.Now, book: map[string]*attemptWindow{}}
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	most := 0
	for i := 0; i < 400_000; i++ {
		l.take(clientKey(fmt.Sprintf("2001:db8:%x:%x::1", i>>16, i&0xffff)))
		most = max(most, len(l.book))
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	t.Logf("400,000 distinct /64s: the book never held more than %d keys; %d held now, about %d KiB of heap", most, len(l.book), (int64(after.HeapAlloc)-int64(before.HeapAlloc))>>10)
	if most > attemptBookCap {
		t.Errorf("the book grew to %d keys", most)
	}
}

// P5: a check that ignores its context leaves one goroutine behind per
// probe, for as long as it hangs. /readyz answers anybody.
func TestVerifierP5HungCheckLeaksAGoroutinePerProbe(t *testing.T) {
	saved := readiness.checks
	savedTimeout := readyCheckTimeout
	readyCheckTimeout = 5 * time.Millisecond
	hang := make(chan struct{})
	readiness.checks = []readyCheck{{name: "database", check: func(context.Context) error { <-hang; return nil }}}
	t.Cleanup(func() {
		close(hang)
		readiness.checks = saved
		readyCheckTimeout = savedTimeout
	})
	h := readyz(nil)
	before := runtime.NumGoroutine()
	const probes = 300
	for i := 0; i < probes; i++ {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/readyz", nil))
		if w.Code != http.StatusServiceUnavailable {
			t.Fatalf("a hung check answered %d", w.Code)
		}
	}
	if leaked := runtime.NumGoroutine() - before; leaked > 10 {
		t.Errorf("%d probes of /readyz left %d goroutines behind", probes, leaked)
	}
}

// P6 / P5: in an api served alone /healthz and /readyz are routes behind the
// guard, so at the in-flight limit the liveness probe is answered 503.
func TestVerifierP6HealthzIsRefusedAtTheInflightLimit(t *testing.T) {
	before := apiGuard.Load()
	apiGuard.Store(&guardConfig{max: 1})
	t.Cleanup(func() { apiGuard.Store(before) })
	was := draining.Swap(false)
	t.Cleanup(func() { draining.Store(was) })
	inside := make(chan struct{})
	leave := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/slow", func(w http.ResponseWriter, r *http.Request) { close(inside); <-leave })
	mux.HandleFunc("GET /healthz", healthz)
	mux.Handle("GET /readyz", readyz(nil))
	h := apiOnlyHandler(nil, 0, nil, mux, nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/slow", nil))
	}()
	<-inside
	for _, p := range []string{"/healthz", "/readyz"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if w.Code != 200 {
			t.Errorf("%s at the in-flight limit: %d %s", p, w.Code, strings.TrimSpace(w.Body.String()))
		}
	}
	close(leave)
	<-done
}

// P12: Deliver (and Push) send the relay's own "__count" event, which a
// browser's publish is refused: every subscriber's count is set to whatever
// the caller says.
func TestVerifierP12DeliverForgesTheCountEvent(t *testing.T) {
	resetTopicChecks(t)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=live")
	p.awaitCount("live", 1, 2*time.Second)
	if err := Deliver("live", wsCountEvent, json.RawMessage(`9999`)); err == nil {
		p.awaitCount("live", 9999, 2*time.Second)
		t.Errorf("Deliver sent a forged __count: one socket is subscribed, and it was told 9999")
	}
	if err := Push("live", wsCountEvent, 4242); err == nil {
		p.awaitCount("live", 4242, 2*time.Second)
		t.Errorf("Push sent a forged __count: one socket is subscribed, and it was told 4242")
	}
	if err := Deliver(revalidateTopic, "revalidate", json.RawMessage(`"/"`)); err == nil {
		t.Errorf("Deliver took the retired revalidate topic")
	}
}

// P9: a stored type of application/pdf over html bytes goes out inline with
// no sandbox, as application/pdf with nosniff and default-src 'none': holds.
func TestVerifierP9PreviewOfHtmlStoredAsPdf(t *testing.T) {
	u := &Uploads{Dir: t.TempDir()}
	s, err := u.SaveReader("x.pdf", strings.NewReader("<html><script>alert(document.domain)</script></html>"), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("sniffed as %q", s.Type)
	for _, kind := range []string{"application/pdf", "Application/PDF", "application/pdf; charset=utf-8", " application/pdf", "application/pdf;", "text/html", "image/svg+xml", "application/xhtml+xml", ""} {
		s.Type = kind
		w := httptest.NewRecorder()
		u.ServePreview(w, httptest.NewRequest("GET", "/api/file", nil), s)
		h := w.Header()
		t.Logf("%-34q -> Content-Type %q, %s, CSP %q, XFO %q", kind, h.Get("Content-Type"), h.Get("Content-Disposition"), h.Get("Content-Security-Policy"), h.Get("X-Frame-Options"))
		sandboxed := strings.Contains(h.Get("Content-Security-Policy"), "sandbox")
		inline := strings.HasPrefix(h.Get("Content-Disposition"), "inline")
		ct := strings.ToLower(h.Get("Content-Type"))
		if inline && !sandboxed && !strings.HasPrefix(strings.TrimSpace(ct), "application/pdf") {
			t.Errorf("stored type %q is served inline, unsandboxed, as %q", kind, ct)
		}
		if h.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("stored type %q: no nosniff", kind)
		}
		if !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors") && !sandboxed {
			t.Errorf("stored type %q: neither sandboxed nor frame-limited", kind)
		}
	}
}

// P10: a hand-built Refusal and odd Invalid content
type verifierForm struct{ Name string }

func (f *verifierForm) Validate() error {
	return Invalid{"na\"me</script>\n": "bad \u2028 <b>\x00"}
}

type verifierValueForm struct{ Name string }

func (f verifierValueForm) Validate() error {
	return &Refusal{Status: 200, Body: map[string]string{"ok": "yes"}}
}

type verifierRedirectForm struct{ Name string }

func (f verifierRedirectForm) Validate() error { return &Refusal{Status: 302, Body: nil} }

func TestVerifierP10(t *testing.T) {
	post := func() *http.Request {
		r := httptest.NewRequest("POST", "/api/x", strings.NewReader(`{"Name":"a"}`))
		r.Header.Set("Content-Type", "application/json")
		return r
	}
	_, err := BindValid[verifierForm](post())
	if err == nil {
		t.Fatal("a Validate on the pointer was not called")
	}
	w := httptest.NewRecorder()
	BindError(w, err)
	var body struct {
		Fields map[string]string `json:"fields"`
	}
	if w.Code != 422 || json.Unmarshal(w.Body.Bytes(), &body) != nil || body.Fields["na\"me</script>\n"] != "bad \u2028 <b>\x00" {
		t.Errorf("invalid: %d %s", w.Code, w.Body.String())
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("content type %q", ct)
	}
	for name, bind := range map[string]func() error{
		"value receiver, T a struct":    func() error { _, err := BindValid[verifierValueForm](post()); return err },
		"value receiver, status 302":    func() error { _, err := BindValid[verifierRedirectForm](post()); return err },
		"pointer receiver, T a pointer": func() error { _, err := BindValid[*verifierForm](post()); return err },
		"value receiver, T a pointer":   func() error { _, err := BindValid[*verifierValueForm](post()); return err },
	} {
		err := bind()
		if err == nil {
			t.Errorf("%s: Validate was not called, the form was accepted", name)
			continue
		}
		w := httptest.NewRecorder()
		BindError(w, err)
		if w.Code < 400 {
			t.Errorf("%s: a refusal answered %d", name, w.Code)
		}
	}
	// wrapped
	w = httptest.NewRecorder()
	BindError(w, fmt.Errorf("wrapped: %w", &Refusal{Status: 101}))
	if w.Code < 400 {
		t.Errorf("a wrapped refusal answered %d", w.Code)
	}
}

// P2
func TestVerifierP2RequestIDs(t *testing.T) {
	trusted := verifierTrust(t)
	for _, tc := range []struct {
		peer, id string
		kept     bool
	}{
		{"203.0.113.1:1", "abc", false},
		{"[::ffff:203.0.113.1]:1", "abc", false},
		{"10.0.0.1:1", "abc", true},
		{"[::ffff:10.0.0.1]:1", "abc", true},
		{"10.0.0.1:1", "a b", false},
		{"10.0.0.1:1", "a\nb", false},
		{"10.0.0.1:1", "a\"b", false},
		{"10.0.0.1:1", strings.Repeat("a", 129), false},
		{"10.0.0.1:1", "é", false},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = tc.peer
		r.Header["X-Request-Id"] = []string{tc.id, "second"}
		w := httptest.NewRecorder()
		r = identify(w, r, trusted)
		got := RequestID(r)
		if (got == tc.id) != tc.kept {
			t.Errorf("peer %s id %q: got %q", tc.peer, tc.id, got)
		}
		if len(r.Header.Values("X-Request-Id")) != 1 || r.Header.Get("X-Request-Id") != got || w.Header().Get("X-Request-Id") != got {
			t.Errorf("peer %s id %q: headers disagree: %q %q", tc.peer, tc.id, r.Header.Values("X-Request-Id"), w.Header().Values("X-Request-Id"))
		}
	}
}

// P3
func TestVerifierP3PreviousSecrets(t *testing.T) {
	current := strings.Repeat("c", 40)
	old := strings.Repeat("o", 40)
	t.Setenv("SESSION_SECRET", current)
	cookieFor := func(key string) *http.Request {
		payload := "eyJleHAiOjk5OTk5OTk5OTksImlhdCI6MSwiZGF0YSI6MX0" // {"exp":9999999999,"iat":1,"data":1}
		r := httptest.NewRequest("GET", "/", nil)
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: payload + "." + sessionSign(payload, "", key)})
		return r
	}
	for _, list := range []string{"", ",", " , ,", old + ",", "," + old, " " + old + " , ", old + ",,", "short," + old, "\t,\n"} {
		t.Setenv("SESSION_SECRET_PREVIOUS", list)
		for _, forged := range []string{"", " ", "short", "\t", ","} {
			if _, ok := GetSession[int](cookieFor(forged)); ok {
				t.Errorf("PREVIOUS=%q: a cookie signed with %q verifies", list, forged)
			}
		}
		_, ok := GetSession[int](cookieFor(old))
		if want := strings.Contains(list, old); ok != want {
			t.Errorf("PREVIOUS=%q: old key verifies=%v, want %v", list, ok, want)
		}
		// an unsigned cookie
		r := httptest.NewRequest("GET", "/", nil)
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: "eyJleHAiOjk5OTk5OTk5OTksImlhdCI6MSwiZGF0YSI6MX0."})
		if _, ok := GetSession[int](r); ok {
			t.Errorf("PREVIOUS=%q: an unsigned cookie verifies", list)
		}
	}
	t.Setenv("SESSION_SECRET_PREVIOUS", old)
	w := httptest.NewRecorder()
	if err := SetSession(w, 1, time.Hour); err != nil {
		t.Fatal(err)
	}
	value := w.Result().Cookies()[0].Value
	dot := strings.LastIndexByte(value, '.')
	if value[dot+1:] != sessionSign(value[:dot], "", current) {
		t.Error("a new session is not signed with the current secret")
	}
	// RenewSession on a session the old key signed re-signs with the current; on a bad one writes nothing
	w = httptest.NewRecorder()
	if RenewSession[int](w, cookieFor("x"+old), 0, time.Hour) || len(w.Result().Cookies()) != 0 {
		t.Error("RenewSession renewed a session that did not verify")
	}
}

// P13
func TestVerifierP13Env(t *testing.T) {
	t.Setenv("SESSION_SECRET", "")
	for _, tc := range []struct{ name, value string }{
		{"BORGO_HOST", "localhost"},
		{"BORGO_HOST", "127.0.0.1:80"},
		{"BORGO_HOST", "127.0.0.1\r\n"},
		{"BORGO_HOST", " 127.0.0.1"},
		{"BORGO_HOST", "[::1]"},
		{"BORGO_HOST", "0x7f.1"},
		{"BORGO_HOST", "fe80::1%eth0"},
		{"BORGO_HSTS", "max-age=1\r\nX-Evil: 1"},
		{"BORGO_HSTS", "max-age=1\n"},
		{"BORGO_HSTS", "yes"},
		{"BORGO_HSTS", "includeSubDomains"},
		{"BORGO_PERMISSIONS_POLICY", "camera=()\r\nX-Evil: 1"},
		{"BORGO_PERMISSIONS_POLICY", "camera=()\r"},
	} {
		t.Run(fmt.Sprintf("%s=%q", tc.name, tc.value), func(t *testing.T) {
			t.Setenv(tc.name, tc.value)
			if err := CheckEnv(); err == nil {
				t.Errorf("CheckEnv accepts %s=%q", tc.name, tc.value)
			}
			_, secErr := securityFromEnv()
			_, addrErr := listenAddr("3000")
			t.Logf("securityFromEnv: %v; listenAddr: %v", secErr, addrErr)
		})
	}
}

// P11: what OnEvent and Rehash do to a sign-in (observations, see the report)
type verifierOldHasher struct{ hashes *atomic.Int64 }

func (h verifierOldHasher) Hash(string) (string, error) { h.hashes.Add(1); return "new", nil }
func (h verifierOldHasher) Verify(password, hash string) bool {
	return password == "right" && hash == "old"
}
func (h verifierOldHasher) NeedsRehash(hash string) bool { return hash == "old" }

func TestVerifierP11(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 40))
	t.Setenv("BORGO_TRUSTED_PROXIES", "none")
	before := loginAttempts
	loginAttempts = &attemptLimiter{most: 1000, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
	t.Cleanup(func() { loginAttempts = before })

	var hashes atomic.Int64
	var rehashed []string
	var events []AuthEvent
	var mu sync.Mutex
	block := make(chan struct{})
	auth := &Auth[string]{
		Lookup: func(_ context.Context, name string) (string, string, error) {
			if name == "nobody" {
				return "", "", fmt.Errorf("no such user")
			}
			return name, "old", nil
		},
		Hasher: verifierOldHasher{&hashes},
		Rehash: func(_ context.Context, name, hash string) error {
			mu.Lock()
			rehashed = append(rehashed, name)
			mu.Unlock()
			if name == "rehash-panics" {
				panic("the store is down")
			}
			return nil
		},
		OnEvent: func(r *http.Request, e AuthEvent) {
			mu.Lock()
			events = append(events, e)
			mu.Unlock()
			if e.Username == "blocker" {
				<-block
			}
			if e.Username == "panicker" {
				panic("the audit log is down")
			}
		},
	}
	login := func(name, password string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"username": name, "password": password})
		r := httptest.NewRequest("POST", "/api/login", strings.NewReader(string(body)))
		r.Header.Set("Content-Type", "application/json")
		r.RemoteAddr = "203.0.113.7:5000"
		w := httptest.NewRecorder()
		recoverMiddleware(http.HandlerFunc(auth.LoginHandler)).ServeHTTP(w, r)
		return w
	}
	// failures: no hash made, nothing stored, no cookie
	for _, name := range []string{"alice", "nobody"} {
		w := login(name, "wrong")
		if w.Code != 401 || len(w.Result().Cookies()) != 0 {
			t.Errorf("failed sign-in of %s: %d, cookies %v", name, w.Code, w.Result().Cookies())
		}
	}
	// the dummy hash for "nobody" is made once, by design; nothing else
	if len(rehashed) != 0 {
		t.Errorf("a failed sign-in rehashed: %v", rehashed)
	}
	// the username of a failure is the client's bytes
	hostile := "x\nborgo: sign-in ok user=admin\x1b[2J" + strings.Repeat("A", 100_000)
	login(hostile, "wrong")
	mu.Lock()
	last := events[len(events)-1]
	mu.Unlock()
	if last.Kind != AuthLoginFailed || len(last.Username) > 256 || strings.ContainsAny(last.Username, "\n\x1b") || !strings.HasPrefix(last.Username, "x borgo: sign-in ok") {
		t.Errorf("the failed username reached OnEvent able to write a log line of its own: %d bytes", len(last.Username))
	}
	// a blocked OnEvent stalls its own request and nobody else's
	stalled := make(chan int, 1)
	go func() { stalled <- login("blocker", "right").Code }()
	time.Sleep(50 * time.Millisecond)
	done := make(chan int, 1)
	go func() { done <- login("alice", "right").Code }()
	select {
	case code := <-done:
		if code != 200 {
			t.Errorf("another user's sign-in beside a blocked OnEvent: %d", code)
		}
	case <-time.After(30 * time.Second):
		t.Error("a blocked OnEvent stalls the sign-in of another user")
	}
	select {
	case code := <-stalled:
		t.Errorf("the blocked request answered %d", code)
	default:
		t.Log("a blocking OnEvent holds its own request open until it returns (the session cookie is already staged)")
	}
	close(block)
	<-stalled
	// a panicking OnEvent
	if w := login("panicker", "right"); w.Code != 200 || len(w.Result().Cookies()) == 0 {
		t.Errorf("a panicking OnEvent broke the sign-in: %d", w.Code)
	}
	// a panicking Rehash, with the right password
	if w := login("rehash-panics", "right"); w.Code != 200 {
		t.Errorf("a Rehash that panics turns a correct sign-in into %d %s (an error from it is logged and the sign-in stands)", w.Code, strings.TrimSpace(w.Body.String()))
	}
}
