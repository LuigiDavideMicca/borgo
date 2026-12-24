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
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The guard of hijack.go, attacked: what a handler can and cannot do with
// the connection, and what reaches the wire either way.

// taken counts for one test, restored after it
func resetHijacks(t *testing.T) {
	t.Helper()
	max := hijackedConns.max.Load()
	t.Cleanup(func() {
		hijackedConns.max.Store(max)
		deadline := time.Now().Add(2 * time.Second)
		for hijackedConns.held.Load() != 0 && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
		if held := hijackedConns.held.Load(); held != 0 {
			t.Errorf("%d taken connections are still counted after the test", held)
			hijackedConns.held.Store(0)
		}
	})
}

// the chain of the public port around an api: counters, security headers,
// progress deadlines, then borgo.Middleware
func publicChain(m *metrics, api http.Handler) http.Handler {
	return observeRequests(m, false, observation{}, (&securityConfig{enabled: true}).middleware(progressDeadlines(Middleware(api))))
}

// exchange writes a request by hand and reads everything the server sends
// until it closes or goes quiet
func exchange(t *testing.T, base, request string) string {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(base, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, request)
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	got, _ := io.ReadAll(conn)
	return string(got)
}

const takenGreeting = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: tunnel\r\nConnection: Upgrade\r\n\r\nhello from the handler"

func TestAHandlerTakesTheConnectionBeforeItWrites(t *testing.T) {
	ways := map[string]func(http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error){
		"the assertion": func(w http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error) {
			h, ok := w.(http.Hijacker)
			if !ok {
				return nil, nil, errors.New("w is not an http.Hijacker")
			}
			return h.Hijack()
		},
		"the controller": func(w http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error) {
			return http.NewResponseController(w).Hijack()
		},
		"borgo.Hijack": Hijack,
	}
	chains := map[string]func(http.Handler) http.Handler{
		"the api-only server": Middleware,
		"the public port":     func(h http.Handler) http.Handler { return publicChain(nil, h) },
	}
	for way, take := range ways {
		for chain, wrap := range chains {
			t.Run(way+" on "+chain, func(t *testing.T) {
				resetHijacks(t)
				before := hijacks.ok.Load()
				var during atomic.Int64
				srv := httptest.NewServer(wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					conn, _, err := take(w)
					if err != nil {
						t.Errorf("refused: %v", err)
						http.Error(w, "refused", 500)
						return
					}
					during.Store(hijackedConns.held.Load())
					io.WriteString(conn, takenGreeting)
					conn.Close()
				})))
				defer srv.Close()
				got := exchange(t, srv.URL, "GET /tunnel HTTP/1.1\r\nHost: app.test\r\nConnection: Upgrade\r\nUpgrade: tunnel\r\n\r\n")
				// nothing of borgo's around the handler's bytes: no header a
				// writer staged, no status, no gzip
				if got != takenGreeting {
					t.Errorf("the wire carried %q", got)
				}
				if n := hijacks.ok.Load() - before; n != 1 {
					t.Errorf("counted %d times", n)
				}
				if during.Load() != 1 {
					t.Errorf("the gauge read %d while the connection was held", during.Load())
				}
			})
		}
	}
}

// every way a response begins, each refused, and the response then completes
// as if nobody had asked
func TestAHijackAfterTheResponseBeganIsRefused(t *testing.T) {
	big := strings.Repeat("0123456789abcdef", 200) // past the gzip threshold
	begun := map[string]struct {
		begin  func(http.ResponseWriter)
		status string
		want   string
	}{
		"a status":               {func(w http.ResponseWriter) { w.WriteHeader(201) }, "201 Created", "after"},
		"a write under 1 KiB":    {func(w http.ResponseWriter) { io.WriteString(w, "small ") }, "200 OK", "small after"},
		"a write past 1 KiB":     {func(w http.ResponseWriter) { io.WriteString(w, big) }, "200 OK", big + "after"},
		"a flush":                {func(w http.ResponseWriter) { w.(http.Flusher).Flush() }, "200 OK", "after"},
		"a cookie, nothing else": {func(w http.ResponseWriter) { http.SetCookie(w, &http.Cookie{Name: "s", Value: "v"}) }, "200 OK", "after"},
	}
	for name, c := range begun {
		for _, chain := range []string{"the api-only server", "the public port"} {
			t.Run(name+" on "+chain, func(t *testing.T) {
				resetHijacks(t)
				before := hijacks.committed.Load()
				h := http.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					c.begin(w)
					for _, take := range []func() error{
						func() error { _, _, err := w.(http.Hijacker).Hijack(); return err },
						func() error { _, _, err := http.NewResponseController(w).Hijack(); return err },
						func() error { _, _, err := Hijack(w); return err },
					} {
						if err := take(); !errors.Is(err, ErrCommitted) {
							t.Errorf("answered %v, want ErrCommitted", err)
						}
					}
					io.WriteString(w, "after")
				}))
				if chain == "the public port" {
					h = publicChain(nil, h)
				} else {
					h = Middleware(h)
				}
				srv := httptest.NewServer(h)
				defer srv.Close()
				res, err := http.Get(srv.URL)
				if err != nil {
					t.Fatal(err)
				}
				body, _ := io.ReadAll(res.Body)
				res.Body.Close()
				if res.Status != c.status || string(body) != c.want {
					t.Errorf("answered %s with %d bytes, want %s with %d", res.Status, len(body), c.status, len(c.want))
				}
				if name == "a cookie, nothing else" && res.Header.Get("Set-Cookie") != "s=v" {
					t.Errorf("the staged cookie did not arrive: %v", res.Header)
				}
				if n := hijacks.committed.Load() - before; n != 3 {
					t.Errorf("three refusals counted %d times", n)
				}
				if held := hijackedConns.held.Load(); held != 0 {
					t.Errorf("a refusal holds %d places", held)
				}
			})
		}
	}
}

// early hints are not the response: net/http sent them and stays uncommitted
func TestAHijackAfterEarlyHintsIsAllowed(t *testing.T) {
	resetHijacks(t)
	srv := httptest.NewServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", "</a.css>; rel=preload")
		w.WriteHeader(http.StatusEarlyHints)
		w.Header().Del("Link")
		conn, _, err := Hijack(w)
		if err != nil {
			t.Errorf("refused: %v", err)
			return
		}
		io.WriteString(conn, takenGreeting)
		conn.Close()
	})))
	defer srv.Close()
	got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
	if !strings.HasPrefix(got, "HTTP/1.1 103 Early Hints\r\n") || !strings.HasSuffix(got, takenGreeting) {
		t.Errorf("the wire carried %q", got)
	}
}

// an HTTP/2 stream has no connection: refused as unsupported, and the
// response is still there to answer on
func TestAHijackOnHTTP2IsNotSupported(t *testing.T) {
	resetHijacks(t)
	before := hijacks.unsupported.Load()
	srv := httptest.NewUnstartedServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := w.(http.Hijacker); !ok {
			t.Error("the assertion is false on HTTP/2: a library would report the wrong reason")
		}
		_, _, err := Hijack(w)
		if !errors.Is(err, http.ErrNotSupported) {
			t.Errorf("answered %v on %s, want http.ErrNotSupported", err, r.Proto)
		}
		http.Error(w, "cannot upgrade", http.StatusUpgradeRequired)
	})))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.ProtoMajor != 2 || res.StatusCode != http.StatusUpgradeRequired {
		t.Errorf("answered %d over %s", res.StatusCode, res.Proto)
	}
	if n := hijacks.unsupported.Load() - before; n != 1 {
		t.Errorf("counted %d times", n)
	}
	if held := hijackedConns.held.Load(); held != 0 {
		t.Errorf("a refusal holds %d places", held)
	}
}

// a body left on the connection would be the first frame of the protocol the
// handler speaks next
func TestAHijackWithAnUnreadBodyIsRefused(t *testing.T) {
	resetHijacks(t)
	var read atomic.Bool
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if read.Load() {
			io.Copy(io.Discard, r.Body)
		}
		conn, _, err := Hijack(w)
		if err != nil {
			if !errors.Is(err, ErrBodyUnread) {
				t.Errorf("answered %v, want ErrBodyUnread", err)
			}
			http.Error(w, "read it first", http.StatusBadRequest)
			return
		}
		io.WriteString(conn, takenGreeting)
		conn.Close()
	})))
	defer srv.Close()
	for _, framing := range []string{
		"Content-Length: 11\r\n\r\nGET /secret",
		"Transfer-Encoding: chunked\r\n\r\nb\r\nGET /secret\r\n0\r\n\r\n",
		// both: net/http reads it as chunked and closes after it
		"Content-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\nb\r\nGET /secret\r\n0\r\n\r\n",
	} {
		read.Store(false)
		got := exchange(t, srv.URL, "POST /tunnel HTTP/1.1\r\nHost: app.test\r\nConnection: Upgrade\r\nUpgrade: tunnel\r\n"+framing)
		if !strings.HasPrefix(got, "HTTP/1.1 400 ") || strings.Contains(got, "hello from the handler") {
			t.Errorf("unread, %q: the wire carried %q", framing, got)
		}
		read.Store(true)
		got = exchange(t, srv.URL, "POST /tunnel HTTP/1.1\r\nHost: app.test\r\nConnection: Upgrade\r\nUpgrade: tunnel\r\n"+framing)
		if got != takenGreeting {
			t.Errorf("read, %q: the wire carried %q", framing, got)
		}
	}
}

// a second request sent behind the upgrade, in the same packet: it is the
// handler's bytes to read, never a request borgo serves
func TestARequestPipelinedBehindAnUpgradeIsNotServed(t *testing.T) {
	resetHijacks(t)
	var secret atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/secret", func(w http.ResponseWriter, r *http.Request) { secret.Add(1) })
	mux.HandleFunc("/tunnel", func(w http.ResponseWriter, r *http.Request) {
		conn, rw, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		line, _ := rw.Reader.ReadString('\n')
		io.WriteString(conn, "the handler read: "+line)
	})
	srv := httptest.NewServer(publicChain(nil, mux))
	defer srv.Close()
	got := exchange(t, srv.URL, "GET /tunnel HTTP/1.1\r\nHost: app.test\r\n\r\nGET /secret HTTP/1.1\r\nHost: app.test\r\n\r\n")
	if got != "the handler read: GET /secret HTTP/1.1\r\n" {
		t.Errorf("the wire carried %q", got)
	}
	if secret.Load() != 0 {
		t.Error("the pipelined request was served")
	}
}

// what the handler does to the old writer after taking the connection
// reaches nobody: no staged header, no status, no body, no gzip stream
func TestNothingStagedReachesATakenConnection(t *testing.T) {
	resetHijacks(t)
	for _, chain := range []string{"the api-only server", "the public port"} {
		t.Run(chain, func(t *testing.T) {
			h := http.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, _, err := Hijack(w)
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.Close()
				io.WriteString(conn, "first;")
				http.SetCookie(w, &http.Cookie{Name: "late", Value: "cookie"})
				w.WriteHeader(http.StatusTeapot)
				if _, err := io.WriteString(w, "a late body"); !errors.Is(err, http.ErrHijacked) {
					t.Errorf("a write after the hijack answered %v, want http.ErrHijacked", err)
				}
				if _, err := io.WriteString(w, strings.Repeat("late", 1024)); !errors.Is(err, http.ErrHijacked) {
					t.Errorf("a large write after the hijack answered %v", err)
				}
				if err := http.NewResponseController(w).Flush(); !errors.Is(err, http.ErrHijacked) {
					t.Errorf("a flush after the hijack answered %v, want http.ErrHijacked", err)
				}
				if _, _, err := Hijack(w); err == nil {
					t.Error("the connection was taken twice")
				}
				io.WriteString(conn, "last")
			}))
			if chain == "the public port" {
				h = publicChain(nil, h)
			} else {
				h = Middleware(h)
			}
			srv := httptest.NewServer(h)
			defer srv.Close()
			if got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\nAccept-Encoding: gzip\r\n\r\n"); got != "first;last" {
				t.Errorf("the wire carried %q", got)
			}
		})
	}
}

func TestTakenConnectionsAreCapped(t *testing.T) {
	resetHijacks(t)
	hijackedConns.max.Store(2)
	// the process's limit is what is asked here, and every connection of a
	// test is one address: its share is the whole
	hijackedClientShare = 1
	defer func() { hijackedClientShare = 10 }()
	before := hijacks.capped.Load()
	release := make(chan struct{})
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if errors.Is(err, ErrTooManyHijacked) {
			http.Error(w, "full", http.StatusServiceUnavailable)
			return
		}
		if err != nil {
			t.Error(err)
			return
		}
		io.WriteString(conn, "held\n")
		// the handler returns and keeps the connection, as a library does
		go func() {
			<-release
			conn.Close()
		}()
	})))
	defer srv.Close()
	open := func() (net.Conn, string) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		line, _ := bufio.NewReader(conn).ReadString('\n')
		return conn, line
	}
	var held []net.Conn
	for i := 0; i < 2; i++ {
		conn, line := open()
		held = append(held, conn)
		if line != "held\n" {
			t.Fatalf("connection %d: %q", i, line)
		}
	}
	// the handlers returned long ago: the places are held by the connections
	if n := hijackedConns.held.Load(); n != 2 {
		t.Errorf("%d held, want 2", n)
	}
	third, line := open()
	third.Close()
	if !strings.HasPrefix(line, "HTTP/1.1 503 ") {
		t.Errorf("the third was answered %q", line)
	}
	if n := hijacks.capped.Load() - before; n != 1 {
		t.Errorf("the refusal was counted %d times", n)
	}
	if !strings.Contains(renderGauges(), "borgo_hijacked_connections 2\n") || !strings.Contains(renderGauges(), "borgo_hijacked_connections_max 2\n") {
		t.Errorf("the gauges do not say 2 of 2:\n%s", renderGauges())
	}
	close(release)
	for _, c := range held {
		c.Close()
	}
	deadline := time.Now().Add(2 * time.Second)
	for hijackedConns.held.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	// and closing twice gives one place back, not two
	if n := hijackedConns.held.Load(); n != 0 {
		t.Fatalf("%d held after every connection closed", n)
	}
	conn, line := open()
	defer conn.Close()
	if line != "held\n" {
		t.Errorf("after the places came back: %q", line)
	}
	release = make(chan struct{})
	close(release)
}

func TestClosingATakenConnectionTwiceGivesOnePlaceBack(t *testing.T) {
	resetHijacks(t)
	a, b := net.Pipe()
	defer b.Close()
	hijackedConns.held.Add(2)
	c := &hijackedConn{Conn: a}
	c.Close()
	c.Close()
	if n := hijackedConns.held.Load(); n != 1 {
		t.Errorf("%d held, want 1", n)
	}
	hijackedConns.held.Add(-1)
}

// a panic after the connection was taken: logged and counted as a panic,
// the connection closed, its place given back, and no 500 written into
// whatever protocol the handler was speaking
func TestAPanicAfterAHijackClosesTheConnection(t *testing.T) {
	resetHijacks(t)
	before := panicsTotal.Load()
	srv := httptest.NewServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		io.WriteString(conn, "before the panic")
		panic("the tunnel broke")
	})))
	defer srv.Close()
	var got string
	logged := captureLog(t, func() {
		got = exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
	})
	if got != "before the panic" {
		t.Errorf("the wire carried %q", got)
	}
	if panicsTotal.Load()-before != 1 || !strings.Contains(logged, "the tunnel broke") {
		t.Errorf("the panic was not counted and logged: %q", logged)
	}
	deadline := time.Now().Add(2 * time.Second)
	for hijackedConns.held.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if n := hijackedConns.held.Load(); n != 0 {
		t.Errorf("%d places held after the panic", n)
	}
}

// one request, one record: status 101 and never the status a writer held,
// counted once however the handler misused the writer afterwards
func TestATakenConnectionIsRecordedOnce(t *testing.T) {
	resetHijacks(t)
	buf := captured(t)
	counters := newMetrics(time.Now())
	api := http.NewServeMux()
	api.HandleFunc("GET /api/tunnel", func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, takenGreeting)
		w.WriteHeader(http.StatusInternalServerError)
		io.WriteString(w, "late")
	})
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(Middleware(api), frontOptions{
		trusted: trustAll, access: true, metrics: counters, apiPatterns: []string{"GET /api/tunnel"},
	}, u, testInternalKey, time.Second))
	defer front.Close()
	if got := exchange(t, front.URL, "GET /api/tunnel HTTP/1.1\r\nHost: app.test\r\n\r\n"); got != takenGreeting {
		t.Fatalf("the wire carried %q", got)
	}
	var requests []map[string]any
	deadline := time.Now().Add(2 * time.Second)
	for len(requests) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		requests = requests[:0]
		for _, rec := range records(t, buf) {
			if rec["msg"] == "request" {
				requests = append(requests, rec)
			}
		}
	}
	if len(requests) != 1 {
		t.Fatalf("%d records for one request:\n%s", len(requests), buf.String())
	}
	if rec := requests[0]; rec["status"] != float64(101) || rec["hijacked"] != true || rec["route"] != "GET /api/tunnel" {
		t.Errorf("recorded as %v", rec)
	}
	page := counters.render(time.Now())
	if !strings.Contains(page, `status="101"} 1`) || strings.Contains(page, `status="500"`) || strings.Contains(page, `status="200"`) {
		t.Errorf("the counters:\n%s", page)
	}
}

// the relay takes its sockets by the same guard and is not a handler's
// hijack: not under BORGO_MAX_HIJACKED, not in its gauge, recorded as before
func TestTheRelayIsNotCountedAsAHandlersHijack(t *testing.T) {
	resetHijacks(t)
	hijackedConns.max.Store(1)
	hijackedConns.held.Add(1) // the one place is taken
	defer hijackedConns.held.Add(-1)
	ok := hijacks.ok.Load()
	counters := newMetrics(time.Now())
	resetTopicChecks(t)
	CanSubscribe(func(*http.Request, string) bool { return true })
	relay := newWSRelay(wsRelayOptions{allowNoOrigin: true})
	withProcessRelay(t, relay)
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, ws: relay, metrics: counters}, u, testInternalKey, time.Second))
	defer front.Close()
	p := dialWSRaw(t, front.URL, []byte("GET /ws?topics=a HTTP/1.1\r\nHost: app.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"+
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"))
	if p.res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("the relay answered %d with the handlers' places full", p.res.StatusCode)
	}
	if hijacks.ok.Load() != ok || hijackedConns.held.Load() != 1 {
		t.Error("the relay's socket was counted as a handler's hijack")
	}
	p.conn.Close()
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(counters.render(time.Now()), `route="/ws"`) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if page := counters.render(time.Now()); !strings.Contains(page, `route="/ws",status="200"} 1`) {
		t.Errorf("the socket is not recorded as it was in 1.7:\n%s", page)
	}
}

// one goroutine writes while another takes the connection: a handler's own
// race, as on any http.ResponseWriter. Whichever wins, the process stands,
// a refused hijack leaves a whole response, and a place is never leaked
func TestAWriteRacingAHijackLeavesNothingBroken(t *testing.T) {
	if raceEnabled {
		t.Skip("the handler under test races on purpose")
	}
	resetHijacks(t)
	srv := httptest.NewServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			io.WriteString(w, "a write from the other goroutine")
		}()
		conn, _, err := Hijack(w)
		wg.Wait()
		if err == nil {
			io.WriteString(conn, "taken")
			conn.Close()
		}
	})))
	defer srv.Close()
	for i := 0; i < 200; i++ {
		got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n")
		if !strings.HasSuffix(got, "taken") && !strings.HasPrefix(got, "HTTP/1.1 200 OK\r\n") {
			t.Fatalf("round %d: the wire carried %q", i, got)
		}
	}
}

func TestOriginRefusalIsTheRelaysRule(t *testing.T) {
	at := func(origin string) *http.Request {
		r := httptest.NewRequest("GET", "http://app.test/tunnel", nil)
		r.RemoteAddr = "203.0.113.9:4000"
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		return r
	}
	if why := OriginRefusal(at("http://app.test")); why != "" {
		t.Errorf("the page's own origin is refused: %s", why)
	}
	for _, origin := range []string{"http://evil.test", "https://app.test", "null", ""} {
		if OriginRefusal(at(origin)) == "" {
			t.Errorf("origin %q is admitted", origin)
		}
	}
	// a scheme stated by a peer that is no trusted proxy is not believed
	r := at("https://app.test")
	r.Header.Set("X-Forwarded-Proto", "https")
	if OriginRefusal(r) == "" {
		t.Error("X-Forwarded-Proto from a stranger was believed")
	}
	t.Setenv("BORGO_WS_ALLOW_NO_ORIGIN", "1")
	if why := OriginRefusal(at("")); why != "" {
		t.Errorf("BORGO_WS_ALLOW_NO_ORIGIN=1 still refuses: %s", why)
	}
	t.Setenv("BORGO_TRUSTED_PROXIES", "not-an-address")
	if OriginRefusal(at("http://app.test")) == "" {
		t.Error("a setting that cannot be read admits")
	}
}

func TestMaxHijackedIsRefusedWhenItIsNotANumber(t *testing.T) {
	t.Setenv("BORGO_MAX_HIJACKED", "many")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_MAX_HIJACKED") {
		t.Errorf("CheckEnv answered %v", err)
	}
}

// a library that asserts http.Hijacker, as the websocket libraries do, and
// writes its own 101: under borgo.Middleware it now finds the method
func TestALibraryUpgradeWorksUnderTheMiddleware(t *testing.T) {
	resetHijacks(t)
	upgrade := func(w http.ResponseWriter, r *http.Request) (net.Conn, error) {
		h, ok := w.(http.Hijacker)
		if !ok {
			return nil, errors.New("response does not implement http.Hijacker")
		}
		conn, brw, err := h.Hijack()
		if err != nil {
			return nil, err
		}
		if brw.Reader.Buffered() > 0 {
			conn.Close()
			return nil, errors.New("client sent data before handshake is complete")
		}
		io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+wsAccept(r.Header.Get("Sec-WebSocket-Key"))+"\r\n\r\n")
		return conn, nil
	}
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if why := OriginRefusal(r); why != "" {
			http.Error(w, why, http.StatusForbidden)
			return
		}
		conn, err := upgrade(w, r)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer conn.Close()
		io.Copy(conn, conn) // echo
	})))
	defer srv.Close()
	host := strings.TrimPrefix(srv.URL, "http://")
	handshake := func(origin string) (net.Conn, *http.Response) {
		conn, err := net.Dial("tcp", host)
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, "GET /echo HTTP/1.1\r\nHost: "+host+"\r\nOrigin: "+origin+"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"+
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
		conn.SetDeadline(time.Now().Add(3 * time.Second))
		res, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatal(err)
		}
		return conn, res
	}
	conn, res := handshake("http://" + host)
	defer conn.Close()
	if res.StatusCode != 101 || res.Header.Get("Sec-WebSocket-Accept") != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("answered %d %v", res.StatusCode, res.Header)
	}
	io.WriteString(conn, "ping")
	echo := make([]byte, 4)
	if _, err := io.ReadFull(conn, echo); err != nil || string(echo) != "ping" {
		t.Errorf("the echo: %q %v", echo, err)
	}
	// and the page of another site, which sends the visitor's cookies too
	other, res := handshake("http://evil.test")
	other.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Errorf("another site's page was answered %d", res.StatusCode)
	}
}

// net/http's Shutdown neither waits for a taken connection nor closes it:
// the one thing a handler could keep past the end of its server. Each is
// closed as the server shuts down, and its place given back
func TestATakenConnectionIsClosedAtShutdown(t *testing.T) {
	resetHijacks(t)
	srv := httptest.NewServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		io.WriteString(conn, "held\n")
		// kept, and never closed by the handler
		go io.Copy(io.Discard, conn)
	})))
	defer srv.Close()
	conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	reader := bufio.NewReader(conn)
	if line, _ := reader.ReadString('\n'); line != "held\n" {
		t.Fatalf("the wire carried %q", line)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := srv.Config.Shutdown(ctx); err != nil {
		t.Errorf("the shutdown waited: %v", err)
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		t.Errorf("the taken connection outlived its server: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for hijackedConns.held.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if n := hijackedConns.held.Load(); n != 0 {
		t.Errorf("%d places held after the shutdown", n)
	}
}

// a handler still running while its server shuts down cannot take the
// connection then: refused, and the response is still there to answer on.
// Armed as Serve arms its servers; one borgo did not start is armed by the
// first connection a handler takes on it (takenOf says what that leaves)
func TestAHijackDuringShutdownIsRefused(t *testing.T) {
	resetHijacks(t)
	before := hijacks.shutdown.Load()
	entered, stopping := make(chan struct{}), make(chan struct{})
	srv := httptest.NewUnstartedServer(nil)
	takenOf(srv.Config)
	srv.Config.Handler = (Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-stopping
		// the hooks of a shutdown run beside it: wait for this server's
		deadline := time.Now().Add(3 * time.Second)
		for !takenOf(r.Context().Value(http.ServerContextKey).(*http.Server)).isDown() && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
		conn, _, err := Hijack(w)
		if !errors.Is(err, http.ErrServerClosed) {
			t.Errorf("answered %v, want an error that is http.ErrServerClosed", err)
		}
		if conn != nil {
			conn.Close()
		}
		http.Error(w, "going away", http.StatusServiceUnavailable)
	})))
	srv.Start()
	defer srv.Close()
	answered := make(chan string, 1)
	go func() {
		answered <- exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n")
	}()
	<-entered
	done := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		done <- srv.Config.Shutdown(ctx)
	}()
	// Shutdown has begun once the listener refuses
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", strings.TrimPrefix(srv.URL, "http://"), 200*time.Millisecond)
		if err != nil {
			break
		}
		c.Close()
		time.Sleep(10 * time.Millisecond)
	}
	close(stopping)
	if got := <-answered; !strings.HasPrefix(got, "HTTP/1.1 503 ") {
		t.Errorf("the wire carried %q", got)
	}
	if err := <-done; err != nil {
		t.Errorf("the shutdown: %v", err)
	}
	if n := hijacks.shutdown.Load() - before; n != 1 {
		t.Errorf("the refusal was counted %d times", n)
	}
	if held := hijackedConns.held.Load(); held != 0 {
		t.Errorf("a refusal holds %d places", held)
	}
}

// the public port's write deadline is a response's: a connection that was
// taken has none, and says so by outliving it
func TestATakenConnectionHasNoDeadlineOfThePublicPort(t *testing.T) {
	resetHijacks(t)
	srv := httptest.NewUnstartedServer(publicChain(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "first;")
		time.Sleep(450 * time.Millisecond)
		if _, err := io.WriteString(conn, "after the timeout"); err != nil {
			t.Errorf("the write past the write timeout: %v", err)
		}
	})))
	srv.Config.WriteTimeout = 150 * time.Millisecond
	srv.Config.ReadTimeout = 150 * time.Millisecond
	srv.Start()
	defer srv.Close()
	if got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n"); got != "first;after the timeout" {
		t.Errorf("the wire carried %q", got)
	}
}

// what runs before a handler still runs before it: a handler that takes the
// connection is reached by no request the CSRF check, the cross-site rule or
// the app's own middleware refused
func TestNoCheckBeforeTheHandlerIsSkippedByAHijack(t *testing.T) {
	resetHijacks(t)
	var reached atomic.Int32
	api := http.NewServeMux()
	api.HandleFunc("/api/tunnel", func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
		io.Copy(io.Discard, r.Body)
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		io.WriteString(conn, takenGreeting)
		conn.Close()
	})
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Member") == "" {
				http.Error(w, "sign in", http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r)
		})
	}}
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(Middleware(api), frontOptions{csrf: true, app: app, maxBody: 1 << 20}, u, testInternalKey, time.Second))
	defer front.Close()
	host := strings.TrimPrefix(front.URL, "http://")
	refused := map[string]string{
		"a POST from another site":         "POST /api/tunnel HTTP/1.1\r\nHost: " + host + "\r\nX-Member: 1\r\nOrigin: http://evil.test\r\nSec-Fetch-Site: cross-site\r\nContent-Length: 0\r\n\r\n",
		"a GET the app's middleware stops": "GET /api/tunnel HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: tunnel\r\nConnection: Upgrade\r\n\r\n",
	}
	for name, request := range refused {
		got := exchange(t, front.URL, request)
		if !strings.HasPrefix(got, "HTTP/1.1 40") || strings.Contains(got, "hello from the handler") {
			t.Errorf("%s: the wire carried %q", name, got)
		}
	}
	if reached.Load() != 0 {
		t.Errorf("the handler was reached %d times by requests that were refused", reached.Load())
	}
	// and the one that passes them all is the handler's
	if got := exchange(t, front.URL, "GET /api/tunnel HTTP/1.1\r\nHost: "+host+"\r\nX-Member: 1\r\n\r\n"); got != takenGreeting {
		t.Errorf("admitted: the wire carried %q", got)
	}
}

// the body that matters is the connection's: a middleware that read it whole
// and handed the handler a copy has left nothing on the wire, whatever the
// handler does with the copy
func TestABodyAMiddlewareReadIsNotUnread(t *testing.T) {
	resetHijacks(t)
	h := recoverMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		whole, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(strings.NewReader(string(whole)))
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, _, err := Hijack(w)
			if err != nil {
				t.Errorf("refused: %v", err)
				http.Error(w, "refused", 500)
				return
			}
			io.WriteString(conn, takenGreeting)
			conn.Close()
		})).ServeHTTP(w, r)
	}))
	srv := httptest.NewServer(h)
	defer srv.Close()
	if got := exchange(t, srv.URL, "POST / HTTP/1.1\r\nHost: app.test\r\nContent-Length: 11\r\n\r\nGET /secret"); got != takenGreeting {
		t.Errorf("the wire carried %q", got)
	}
}

// a connection the handler dropped without closing is not a place held for
// ever: it comes back when the connection is collected
func TestADroppedConnectionGivesItsPlaceBack(t *testing.T) {
	resetHijacks(t)
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, _, err := Hijack(w)
		if err != nil {
			t.Error(err)
			return
		}
		io.WriteString(conn, "dropped")
		// no Close, and nothing keeps it
	})))
	defer srv.Close()
	conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := io.ReadFull(conn, make([]byte, 7)); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for hijackedConns.held.Load() != 0 && time.Now().Before(deadline) {
		runtime.GC()
		time.Sleep(20 * time.Millisecond)
	}
	if n := hijackedConns.held.Load(); n != 0 {
		t.Errorf("%d places held by a connection nobody has", n)
		hijackedConns.held.Store(0)
	}
}
