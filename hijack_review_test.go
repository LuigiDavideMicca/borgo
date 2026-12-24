package borgo

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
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
	front := httptest.NewServer(newFrontHandler(Middleware(api), opts, u, testInternalKey, time.Second))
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
	apiGuard.Store(&guardConfig{max: 2, timeout: 150 * time.Millisecond})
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
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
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
	time.Sleep(400 * time.Millisecond)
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
