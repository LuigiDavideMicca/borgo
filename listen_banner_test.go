package borgo

import (
	"context"
	"io"
	"net"
	"os"
	"strings"
	"testing"
	"time"
)

// printed is what f writes to standard output
func printed(t *testing.T, f func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	before := os.Stdout
	os.Stdout = w
	out := make(chan string, 1)
	go func() {
		b, _ := io.ReadAll(r)
		out <- string(b)
	}()
	defer r.Close()
	func() {
		defer func() { os.Stdout = before; w.Close() }()
		f()
	}()
	return <-out
}

// The banner names the address listened on. With BORGO_HOST=127.0.0.1 it
// went on saying ":3000", which is how every interface is written, so the
// setting read as ignored while the port was on loopback alone.
func TestTheBannerNamesTheAddressListenedOn(t *testing.T) {
	restoreRegistry(t)
	for _, c := range []struct{ host, loopback, reload, want string }{
		{"127.0.0.1", "", "", " 127.0.0.1:PORT"},
		{"::1", "", "", " [::1]:PORT"},
		{"127.0.0.1", "", "1", " restarted on 127.0.0.1:PORT"},
		{"", "1", "", " 127.0.0.1:PORT"},
	} {
		port := freePort(t)
		t.Setenv("API_PORT", port)
		t.Setenv("BORGO_HOST", c.host)
		t.Setenv("BORGO_API_LOOPBACK", c.loopback)
		t.Setenv("BORGO_RELOAD", c.reload)
		t.Setenv("SESSION_SECRET", "")
		if c.host == "::1" {
			ln, err := net.Listen("tcp", "[::1]:0")
			if err != nil {
				continue // no ipv6 here
			}
			ln.Close()
		}
		out := printed(t, func() {
			ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
			defer cancel()
			if err := ServeContext(ctx); err != nil {
				t.Error(err)
			}
		})
		if want := strings.ReplaceAll(c.want, "PORT", port); !strings.Contains(out, want) {
			t.Errorf("BORGO_HOST=%q BORGO_API_LOOPBACK=%q: no %q in %q", c.host, c.loopback, want, firstLines(out))
		}
	}
	// and on every interface the line is the one it always was
	out := printed(t, func() { printStartup(nil, ":3501") })
	if !strings.Contains(out, " :3501") || strings.Contains(out, "::3501") {
		t.Errorf("%q", out)
	}
}

func firstLines(s string) string {
	if len(s) > 200 {
		return s[:200]
	}
	return s
}

// and the setting itself: the port answers on loopback, and on no other
// address this machine has
func TestBorgoHostListensOnThatAddressAlone(t *testing.T) {
	restoreRegistry(t)
	var others []string
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLoopback() && !n.IP.IsLinkLocalUnicast() {
			others = append(others, n.IP.String())
		}
	}
	if len(others) == 0 {
		t.Skip("this machine has loopback alone")
	}
	port := freePort(t)
	t.Setenv("API_PORT", port)
	t.Setenv("BORGO_HOST", "127.0.0.1")
	t.Setenv("SESSION_SECRET", "")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	defer func() { cancel(); <-done }()
	waitListening(t, port)
	for _, ip := range others {
		c, err := net.DialTimeout("tcp", net.JoinHostPort(ip, port), 300*time.Millisecond)
		if err == nil {
			c.Close()
			t.Errorf("BORGO_HOST=127.0.0.1 answers on %s", ip)
		}
	}
}
