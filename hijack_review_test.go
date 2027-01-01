package borgo

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// What the security review of the guard found, one test a finding: each goes
// through the chain a request really takes.

// a front around api, with nothing behind it to render
func reviewFront(t *testing.T, api *http.ServeMux, opts frontOptions) *httptest.Server {
	t.Helper()
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(Middleware(api), opts, u, testInternalKey, testRenderWait))
	t.Cleanup(front.Close)
	return front
}

// opens a connection, sends the request, and returns it with the first line
// the server wrote
func openTunnel(t *testing.T, base, request string) (net.Conn, string) {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(base, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	io.WriteString(conn, request)
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, _ := bufio.NewReader(conn).ReadString('\n')
	return conn, line
}

// H1: a handler that serves the connection it took inside the handler - a
// websocket library, a tunnel - holds no place among the requests in flight
// and is not on the handler's clock
func TestATakenConnectionServedInTheHandlerLeavesTheGuard(t *testing.T) {
	resetHijacks(t)
	prev := apiGuard.Load()
	apiGuard.Store(&guardConfig{max: 2, timeout: time.Second})
	defer apiGuard.Store(prev)
	timeouts := timeoutsTotal.Load()
	type seen struct {
		serving int64
		ctxErr  error
	}
	during := make(chan seen, 3)
	api := http.NewServeMux()
	api.HandleFunc("GET /api/tunnel", func(w http.ResponseWriter, r *http.Request) {
		conn, rw, err := Hijack(w)
		if err != nil {
			t.Errorf("refused: %v", err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "held\n")
		// the life of the tunnel, inside the handler: until the peer speaks
		conn.SetReadDeadline(time.Now().Add(30 * time.Second))
		rw.Reader.ReadString('\n')
		during <- seen{guardServing.Load(), context.Cause(r.Context())}
	})
	api.HandleFunc("GET /api/hello", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("hi")) })
	front := reviewFront(t, api, frontOptions{})
	var tunnels []net.Conn
	for range 3 { // one more than the places
		conn, line := openTunnel(t, front.URL, "GET /api/tunnel HTTP/1.1\r\nHost: app.test\r\n\r\n")
		if line != "held\n" {
			t.Fatalf("a tunnel was answered %q", line)
		}
		tunnels = append(tunnels, conn)
	}
	// the api is still the api, with three tunnels open and two places
	res, err := http.Get(front.URL + "/api/hello")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Errorf("with three tunnels held, the api answered %d", res.StatusCode)
	}
	// and a tunnel older than BORGO_HANDLER_TIMEOUT is not a handler that ran late
	time.Sleep(1500 * time.Millisecond)
	for _, conn := range tunnels {
		io.WriteString(conn, "bye\n")
	}
	got := <-during
	if got.serving != 0 {
		t.Errorf("%d places of BORGO_MAX_INFLIGHT were held by taken connections", got.serving)
	}
	if got.ctxErr != nil {
		t.Errorf("the request's context ended under the tunnel: %v", got.ctxErr)
	}
	if n := timeoutsTotal.Load() - timeouts; n != 0 {
		t.Errorf("%d tunnels were counted as handlers past BORGO_HANDLER_TIMEOUT", n)
	}
}

// M1: one address does not hold every taken connection of the process: a
// tenth of BORGO_MAX_HIJACKED each, and each one also counted against
// BORGO_MAX_CONNECTIONS_PER_CLIENT with the sockets and streams of the address
func TestOneClientCannotHoldEveryTakenConnection(t *testing.T) {
	api := http.NewServeMux()
	api.HandleFunc("GET /api/tunnel", func(w http.ResponseWriter, r *http.Request) {
		conn, rw, err := Hijack(w)
		if errors.Is(err, ErrTooManyFromClient) {
			http.Error(w, "too many", http.StatusTooManyRequests)
			return
		}
		if err != nil {
			t.Errorf("refused: %v", err)
			return
		}
		io.WriteString(conn, "held\n")
		// kept past the handler, as a library keeps it
		go func() {
			conn.SetReadDeadline(time.Now().Add(5 * time.Second))
			rw.Reader.ReadString('\n')
			conn.Close()
		}()
	})
	const request = "GET /api/tunnel HTTP/1.1\r\nHost: app.test\r\n\r\n"
	for name, limits := range map[string][2]int64{
		"a tenth of BORGO_MAX_HIJACKED":    {20, 0},
		"BORGO_MAX_CONNECTIONS_PER_CLIENT": {1000, 2},
	} {
		t.Run(name, func(t *testing.T) {
			resetHijacks(t)
			hijackedConns.max.Store(limits[0])
			perClient := clientConnections.max.Load()
			clientConnections.max.Store(limits[1])
			defer clientConnections.max.Store(perClient)
			refused := hijacks.client.Load()
			front := reviewFront(t, api, frontOptions{})
			first, line := openTunnel(t, front.URL, request)
			second, line2 := openTunnel(t, front.URL, request)
			if line != "held\n" || line2 != "held\n" {
				t.Fatalf("the first two were answered %q and %q", line, line2)
			}
			_, line = openTunnel(t, front.URL, request)
			if !strings.HasPrefix(line, "HTTP/1.1 429 ") {
				t.Errorf("the third from one address was answered %q", line)
			}
			if n := hijacks.client.Load() - refused; n != 1 {
				t.Errorf("the refusal was counted %d times", n)
			}
			if held := hijackedConns.held.Load(); held != 2 {
				t.Errorf("%d places of the process are held, want the two that were taken", held)
			}
			// a place comes back with its connection
			io.WriteString(first, "bye\n")
			deadline := time.Now().Add(3 * time.Second)
			for hijackedConns.held.Load() != 1 && time.Now().Before(deadline) {
				time.Sleep(5 * time.Millisecond)
			}
			third, line := openTunnel(t, front.URL, request)
			if line != "held\n" {
				t.Errorf("after one closed, the next was answered %q", line)
			}
			io.WriteString(second, "bye\n")
			io.WriteString(third, "bye\n")
		})
	}
}

// an app's middleware that issues a cookie on everything it covers: a
// sliding session, a visitor id
func cookieSettingApp() *appMiddleware {
	return &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.SetCookie(w, &http.Cookie{Name: "visitor", Value: "v1", Path: "/"})
			next.ServeHTTP(w, r)
		})
	}}
}

// M3: the relay behind a middleware that staged a cookie opens its socket,
// on the front and on an api served alone, and the cookie is on the 101
func TestTheRelayOpensBehindAMiddlewareThatSetsACookie(t *testing.T) {
	resetHijacks(t)
	resetTopicChecks(t)
	CanSubscribe(admitAll)
	relay := newWSRelay(wsRelayOptions{})
	withProcessRelay(t, relay)
	app := cookieSettingApp()
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, app: app, ws: relay}, u, testInternalKey, testRenderWait))
	defer front.Close()
	alone := httptest.NewServer(apiOnlyHandler(nil, 1<<20, app, http.NewServeMux(), relay))
	defer alone.Close()
	taken := hijacks.ok.Load()
	for name, base := range map[string]string{"the front": front.URL, "an api served alone": alone.URL} {
		p := dialWSRaw(t, base, wsHandshakeOn("/ws?topics=a"))
		if p.res.StatusCode != http.StatusSwitchingProtocols {
			t.Errorf("%s: the handshake was answered %d", name, p.res.StatusCode)
			continue
		}
		if got := p.res.Header.Values("Set-Cookie"); len(got) != 1 || !strings.HasPrefix(got[0], "visitor=v1") {
			t.Errorf("%s: the 101 carries the cookies %q", name, got)
		}
		p.conn.Close()
	}
	if hijacks.ok.Load() != taken || hijackedConns.held.Load() != 0 {
		t.Error("the relay's sockets were counted as a handler's")
	}
}

// a server behind a proxy that answers an upgrade as a websocket library
// would: its own 101, then a line
func upgradingBackend(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") == "" {
			w.WriteHeader(404)
			return
		}
		conn, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Errorf("the backend could not take its own connection: %v", err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: tunnel\r\nConnection: Upgrade\r\n\r\nfrom the backend\n")
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		bufio.NewReader(conn).ReadString('\n')
	}))
	t.Cleanup(srv.Close)
	return srv
}

const upgradeRequest = "GET /socket HTTP/1.1\r\nHost: www.example.com\r\nConnection: Upgrade\r\nUpgrade: tunnel\r\n\r\n"

// M2: an upgrade a reverse proxy of borgo's carries - the render service's
// 101 through the front, the origin's through a mirror - is no handler's
// hijack: not counted against BORGO_MAX_HIJACKED, not refused for a cookie
// the app's middleware staged, which reaches the 101 as in 1.7, and recorded
// as it was
func TestAnUpgradeThroughAProxyIsNotAHandlersHijack(t *testing.T) {
	resetHijacks(t)
	hijackedConns.max.Store(1)
	hijackedConns.held.Add(1) // the handlers' one place is taken
	defer hijackedConns.held.Add(-1)
	backend := upgradingBackend(t)
	u, _ := url.Parse(backend.URL)

	counters := newMetrics(time.Now())
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, app: cookieSettingApp(), metrics: counters}, u, testInternalKey, testRenderWait))
	defer front.Close()

	cfg := &mirrorConfig{origin: u, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey, memMax: 1 << 20, timeout: 2 * time.Second}
	cache, err := newMirrorCache(t.TempDir(), cfg.memMax, 1<<20, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	// the chain serveMirror mounts
	mirror := httptest.NewServer(observeRequests(nil, false, observation{}, progressDeadlines(newMirror(cfg, cache, nil, nil))))
	defer mirror.Close()

	for _, c := range []struct {
		name, base string
		cookie     bool
	}{{"the front", front.URL, true}, {"a mirror", mirror.URL, false}} {
		taken := hijacks.ok.Load()
		conn, err := net.Dial("tcp", strings.TrimPrefix(c.base, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, upgradeRequest)
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		br := bufio.NewReader(conn)
		res, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if res.StatusCode != http.StatusSwitchingProtocols {
			t.Errorf("%s: the upgrade was answered %d with the handlers' places full", c.name, res.StatusCode)
			conn.Close()
			continue
		}
		if line, _ := br.ReadString('\n'); line != "from the backend\n" {
			t.Errorf("%s: the tunnel carried %q", c.name, line)
		}
		if got := res.Header.Values("Set-Cookie"); c.cookie && (len(got) != 1 || !strings.HasPrefix(got[0], "visitor=v1")) {
			t.Errorf("%s: the 101 carries the cookies %q, want the one the middleware staged", c.name, got)
		}
		if hijacks.ok.Load() != taken || hijackedConns.held.Load() != 1 {
			t.Errorf("%s: the proxied upgrade was counted as a handler's hijack", c.name)
		}
		io.WriteString(conn, "bye\n")
		conn.Close()
	}
}

// L2: net/http panics when Hijack is called after the handler returned. The
// place taken for the attempt comes back all the same.
func TestAHijackThatPanicsInNetHTTPLeaksNoPlace(t *testing.T) {
	resetHijacks(t)
	late := make(chan http.ResponseWriter, 1)
	// the mirror's chain: no gzip writer, no recovery writer
	srv := httptest.NewServer(observeRequests(nil, false, observation{}, progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		late <- w
	}))))
	defer srv.Close()
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	w := <-late
	panicked := func() (v any) {
		defer func() { v = recover() }()
		Hijack(w)
		return nil
	}()
	if panicked == nil {
		t.Skip("this net/http returns from a Hijack after ServeHTTP finished: nothing to leak")
	}
	if held := hijackedConns.held.Load(); held != 0 {
		t.Errorf("%d places are held after a Hijack that panicked", held)
		hijackedConns.held.Store(0)
	}
}

// L3: an empty file handed to the kernel's copy puts nothing on the wire, so
// a panic after it is still answered 500
func TestAnEmptyFileThenAPanicIsStillA500(t *testing.T) {
	quietLog(t)
	empty := filepath.Join(t.TempDir(), "empty.bin")
	if err := os.WriteFile(empty, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// the recovery writer with no gzip writer above it: the app's middleware
	srv := httptest.NewServer(recoverMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, err := os.Open(empty)
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		// the file itself, as http.ServeContent hands one over: io.Copy
		// would wrap it first
		w.(io.ReaderFrom).ReadFrom(f)
		panic("after an empty file")
	})))
	defer srv.Close()
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusInternalServerError || !strings.Contains(string(body), "internal server error") {
		t.Errorf("answered %d %q, want the 500", res.StatusCode, body)
	}
}

// L4: a source that is a file to Go and not to the kernel - a pipe, the
// output of a command - keeps a deadline that moves with every write: a
// producer slower than the write timeout is not cut while its reader reads
func TestASlowPipeIsNotCutByTheWriteTimeout(t *testing.T) {
	srv := httptest.NewUnstartedServer(progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pr, pw, err := os.Pipe()
		if err != nil {
			t.Error(err)
			return
		}
		defer pr.Close()
		go func() {
			defer pw.Close()
			for _, part := range []string{"one ", "two ", "three"} {
				time.Sleep(350 * time.Millisecond)
				pw.WriteString(part)
			}
		}()
		w.Header().Set("Content-Type", "text/plain")
		// the *os.File itself reaches the writers, under a limit as
		// http.ServeContent passes one
		io.Copy(w, &io.LimitedReader{R: pr, N: 1 << 20})
	})))
	srv.Config.WriteTimeout = 150 * time.Millisecond
	srv.Start()
	defer srv.Close()
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if string(body) != "one two three" {
		t.Errorf("the reader got %q (%v)", body, err)
	}
}

// a connection whose Close takes its time, as a tls.Conn's does while it
// writes its alert to a peer that stopped reading
type slowClosingConn struct {
	net.Conn
	closing time.Duration
	closed  atomic.Bool
	forced  atomic.Bool
}

func (c *slowClosingConn) Close() error {
	time.Sleep(c.closing)
	c.closed.Store(true)
	return nil
}

// what tls.Conn names its own: the connection under it, closed without a word
func (c *slowClosingConn) NetConn() net.Conn { return forcedConn{c} }

type forcedConn struct{ c *slowClosingConn }

func (f forcedConn) Close() error                   { f.c.forced.Store(true); return nil }
func (forcedConn) Read([]byte) (int, error)         { return 0, io.EOF }
func (forcedConn) Write(p []byte) (int, error)      { return len(p), nil }
func (forcedConn) LocalAddr() net.Addr              { return nil }
func (forcedConn) RemoteAddr() net.Addr             { return nil }
func (forcedConn) SetDeadline(time.Time) error      { return nil }
func (forcedConn) SetReadDeadline(time.Time) error  { return nil }
func (forcedConn) SetWriteDeadline(time.Time) error { return nil }

// L6: the shutdown closes what handlers took all at once, and waits for the
// slow ones no longer than one bound: past it the connection underneath is
// closed, so none outlives the server
func TestShutdownClosesTakenConnectionsTogetherAndWithinABound(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		bound := takenCloseBound
		takenCloseBound = 300 * time.Millisecond
		defer func() { takenCloseBound = bound }()
		st := &serverTaken{}
		var quick, slow []*slowClosingConn
		var keep []*hijackedConn
		for i := range 8 {
			c := &slowClosingConn{closing: 100 * time.Millisecond}
			if i%2 == 1 {
				c.closing = 5 * time.Second
				slow = append(slow, c)
			} else {
				quick = append(quick, c)
			}
			hijackedConns.held.Add(1)
			held := &hijackedConn{Conn: c}
			keep = append(keep, held)
			st.hold(held)
		}
		began := time.Now()
		st.shut()
		if took := time.Since(began); took != takenCloseBound {
			t.Errorf("the shutdown took %s for eight connections, four of them 5 s to close", took)
		}
		for _, c := range quick {
			if !c.closed.Load() {
				t.Error("a connection that closes in 100 ms was not closed")
			}
		}
		for _, c := range slow {
			if !c.forced.Load() {
				t.Error("a connection still closing at the bound was left open underneath")
			}
		}
		if held := hijackedConns.held.Load(); held != 0 {
			t.Errorf("%d places are still held after the shutdown", held)
			hijackedConns.held.Store(0)
		}
		_ = keep
		time.Sleep(5 * time.Second) // the slow ones end before the bubble does
	})
}

// a writer of somebody else's with a Hijack of its own and an Unwrap, as
// chi's and httpsnoop's have: it asks the writer under it by the assertion
type foreignWriter struct{ http.ResponseWriter }

func (f foreignWriter) Unwrap() http.ResponseWriter { return f.ResponseWriter }

func (f foreignWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return f.ResponseWriter.(http.Hijacker).Hijack()
}

// L1: the relay's socket stays the relay's through such a writer, put there
// by the app's middleware: not counted as a handler's, not recorded as taken
func TestAForeignWriterBetweenBorgosDoesNotMakeTheRelayAHandler(t *testing.T) {
	resetHijacks(t)
	hijackedConns.max.Store(1)
	hijackedConns.held.Add(1) // the handlers' one place is taken
	defer hijackedConns.held.Add(-1)
	resetTopicChecks(t)
	CanSubscribe(admitAll)
	relay := newWSRelay(wsRelayOptions{})
	withProcessRelay(t, relay)
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(foreignWriter{w}, r)
		})
	}}
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	counters := newMetrics(time.Now())
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, app: app, ws: relay, metrics: counters}, u, testInternalKey, testRenderWait))
	defer front.Close()
	taken := hijacks.ok.Load()
	p := dialWSRaw(t, front.URL, wsHandshakeOn("/ws?topics=a"))
	if p.res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("the relay answered %d with the handlers' places full", p.res.StatusCode)
	}
	if hijacks.ok.Load() != taken || hijackedConns.held.Load() != 1 {
		t.Error("the relay's socket was counted as a handler's hijack")
	}
	p.conn.Close()
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(counters.render(time.Now()), `route="/ws"`) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if page := counters.render(time.Now()); !strings.Contains(page, `route="/ws",status="200"} 1`) {
		t.Errorf("the socket is not recorded as the relay's:\n%s", page)
	}
}
