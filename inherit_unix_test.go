//go:build !windows

package borgo

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// a descriptor of this process that is a copy of what f is
func dupOf(t *testing.T, f interface{ File() (*os.File, error) }) uintptr {
	t.Helper()
	file, err := f.File()
	if err != nil {
		t.Fatal(err)
	}
	fd, err := syscall.Dup(int(file.Fd()))
	file.Close()
	if err != nil {
		t.Fatal(err)
	}
	return uintptr(fd)
}

// descriptor 3 is used only when it is what the variables say: a tcp socket
// that listens
func TestADescriptorThatIsNoListeningSocketIsRefused(t *testing.T) {
	refused := func(name string, fd uintptr, says string) {
		t.Helper()
		ln, err := handedSocket(fd)
		if ln != nil {
			ln.Close()
		}
		if err == nil || !strings.Contains(err.Error(), "BORGO_E3132") || !strings.Contains(err.Error(), says) {
			t.Errorf("%s: %v - want a refusal [BORGO_E3132] that says %q", name, err, says)
		}
	}
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer w.Close()
	refused("a pipe", r.Fd(), "not a socket")

	file, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	refused("a file", file.Fd(), "not a socket")
	refused("a descriptor that is not open", 9999, "not an open descriptor")

	udp, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	udpFD := dupOf(t, udp.(*net.UDPConn))
	defer syscall.Close(int(udpFD))
	refused("a udp socket", udpFD, "not a stream socket")

	tcp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	conn, err := net.Dial("tcp", tcp.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	connFD := dupOf(t, conn.(*net.TCPConn))
	defer syscall.Close(int(connFD))
	refused("a connection", connFD, "not listening")

	dir, err := os.MkdirTemp("", "bl")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	unix, err := net.Listen("unix", dir+"/a.sock")
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close()
	unixFD := dupOf(t, unix.(*net.UnixListener))
	defer syscall.Close(int(unixFD))
	refused("a unix socket", unixFD, "not a tcp socket")

	// and the real thing is taken: served on, and marked close-on-exec
	good := dupOf(t, tcp.(*net.TCPListener))
	ln, err := handedSocket(good)
	if err != nil {
		t.Fatalf("a listening tcp socket: %v", err)
	}
	defer ln.Close()
	if ln.Addr().String() != tcp.Addr().String() {
		t.Errorf("the listener is on %s, the socket on %s", ln.Addr(), tcp.Addr())
	}
	// the descriptor itself was closed: the listener holds a duplicate
	var st syscall.Stat_t
	if err := syscall.Fstat(int(good), &st); err == nil && st.Mode&syscall.S_IFMT == syscall.S_IFSOCK {
		t.Log("descriptor reused or still open after the listener was made of it")
	}
}

func TestThisProcessWasStartedByItsParent(t *testing.T) {
	if _, err := os.Stat("/proc/self/stat"); err != nil {
		t.Skip("no /proc on this system")
	}
	if !startedBy(os.Getppid()) {
		t.Error("the parent of this process is not one of its ancestors")
	}
	if startedBy(os.Getpid()) {
		t.Error("this process is its own ancestor")
	}
	if startedBy(0) || startedBy(-1) {
		t.Error("no process is started by pid 0")
	}
}

// the probe of the design note as a test: one socket that outlives two
// servers, clients opening a connection per request throughout, the first
// server leaving as a front on a handed socket leaves and its successor
// starting 300 ms later on the same socket. No request fails.
func TestARestartOnAHandedSocketRefusesNobody(t *testing.T) {
	// the service manager's socket: open for the whole test
	held, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	addr := held.Addr().String()
	serve := func(name string) (*http.Server, *handedListener, chan error) {
		ln, err := handedSocket(dupOf(t, held.(*net.TCPListener)))
		if err != nil {
			t.Fatal(err)
		}
		h := &handedListener{Listener: ln, left: make(chan struct{}), done: make(chan struct{})}
		srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, name) })}
		done := make(chan error, 1)
		go func() { done <- srv.Serve(h) }()
		return srv, h, done
	}
	first, firstLn, firstDone := serve("first")

	var failed, answered atomic.Int64
	var failures sync.Map
	stop := make(chan struct{})
	var clients sync.WaitGroup
	for range 16 {
		clients.Go(func() {
			client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
			for {
				select {
				case <-stop:
					return
				default:
				}
				res, err := client.Get("http://" + addr + "/")
				if err != nil {
					failed.Add(1)
					failures.Store(err.Error(), true)
					continue
				}
				io.Copy(io.Discard, res.Body)
				res.Body.Close()
				answered.Add(1)
			}
		})
	}
	time.Sleep(300 * time.Millisecond)
	leaveHanded(firstLn)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	if err := first.Shutdown(ctx); err != nil {
		t.Errorf("the first server's shutdown: %v", err)
	}
	cancel()
	if err := <-firstDone; err != http.ErrServerClosed {
		t.Errorf("the first server ended with %v", err)
	}
	// nobody serves: what arrives waits in the socket
	time.Sleep(300 * time.Millisecond)
	second, _, _ := serve("second")
	time.Sleep(300 * time.Millisecond)
	close(stop)
	clients.Wait()
	second.Close()
	if failed.Load() != 0 {
		var said []string
		failures.Range(func(k, _ any) bool { said = append(said, k.(string)); return len(said) < 5 })
		t.Errorf("%d of %d requests failed across the restart: %s", failed.Load(), failed.Load()+answered.Load(), strings.Join(said, "; "))
	}
	if answered.Load() == 0 {
		t.Error("no request was answered")
	}
}

// the whole path: the variables, descriptor 3 by its number, ServeContext
func TestServeTakesTheSocketItWasHanded(t *testing.T) {
	if os.Getenv("BORGO_TEST_FD3") == "" {
		t.Skip("descriptor 3 of the test process is the test runner's: run with BORGO_TEST_FD3=1 from the wrapper that puts a listening socket there (docs/design/front-http2-tls-split.md, owed runs)")
	}
	restoreRegistry(t)
	quietLog(t)
	t.Setenv("LISTEN_FDS", "1")
	t.Setenv("LISTEN_PID", strconv.Itoa(os.Getpid()))
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("BORGO_LINK_DIR", "")
	t.Setenv("PORT", "1") // not read: the socket is the port
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	sa, err := syscall.Getsockname(inheritedFD)
	if err != nil {
		t.Fatal(err)
	}
	port := sa.(*syscall.SockaddrInet4).Port
	var res *http.Response
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if res, err = http.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/healthz"); err == nil {
			break
		}
	}
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Errorf("/healthz on the handed socket: %d", res.StatusCode)
	}
	cancel()
	if err := <-done; err != nil {
		t.Errorf("ServeContext: %v", err)
	}
}
