package borgo

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// what LISTEN_FDS and LISTEN_PID say, read apart from any descriptor: the
// refusals are the same on every system
func TestAHandedSocketIsAskedForByItsTwoVariables(t *testing.T) {
	const me, parent = 4242, 4000
	for _, c := range []struct {
		name, fds, pid, supervisor string
		want                       bool
		code                       string
	}{
		{"nothing set", "", "", "", false, ""},
		{"a pid alone", "", "4242", "", false, ""},
		{"zero descriptors", "0", "4242", "", false, ""},
		{"one descriptor, for this process", "1", "4242", "", true, ""},
		// borgo start was handed the socket and hands it on: it names itself
		// in LISTEN_PID and in BORGO_PARENT_PID, and it is this process's parent
		{"one descriptor, for the supervisor that started this process", "1", "4000", "4000", true, ""},
		// N5: an ancestor further up, or a parent that did not say it is the
		// supervisor, is a leftover in the environment
		{"for the parent, which did not name itself the supervisor", "1", "4000", "", false, "BORGO_E3131"},
		{"for the parent, with another supervisor named", "1", "4000", "3999", false, "BORGO_E3131"},
		{"for a supervisor that is not the parent", "1", "3000", "3000", false, "BORGO_E3131"},
		{"one descriptor and no pid", "1", "", "", false, "BORGO_E3131"},
		{"one descriptor, for another process", "1", "999", "", false, "BORGO_E3131"},
		{"a pid that is not a number", "1", "systemd", "", false, "BORGO_E3131"},
		{"two descriptors", "2", "4242", "", false, "BORGO_E3130"},
		{"not a number", "many", "4242", "", false, "BORGO_E3130"},
		{"a negative number", "-1", "4242", "", false, "BORGO_E3130"},
	} {
		got, err := handedSocketAsked(c.fds, c.pid, me, parent, c.supervisor)
		if got != c.want || (err != nil) != (c.code != "") || (err != nil && !strings.Contains(err.Error(), c.code)) {
			t.Errorf("%s: %v, %v - want %v and the code %q", c.name, got, err, c.want, c.code)
		}
	}
}

func TestOnWindowsNoSocketIsHandedOver(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("the descriptor is read on this system: inherit_unix_test.go")
	}
	t.Setenv("LISTEN_FDS", "1")
	t.Setenv("LISTEN_PID", strconv.Itoa(os.Getpid()))
	ln, err := listenPublic("127.0.0.1:0")
	if ln != nil {
		ln.Close()
	}
	if err == nil || !strings.Contains(err.Error(), "BORGO_E3130") {
		t.Errorf("LISTEN_FDS on Windows: %v", err)
	}
	if err := inheritEnvRefusal(); err == nil || !strings.Contains(err.Error(), "BORGO_E3130") {
		t.Errorf("CheckEnv: %v", err)
	}
	t.Setenv("LISTEN_FDS", "")
	ln, err = listenPublic("127.0.0.1:0")
	if err != nil {
		t.Fatalf("with nothing handed over: %v", err)
	}
	ln.Close()
}

// the order a server on a handed socket leaves in: its copy of the listener
// first, then the wait, then Shutdown - and Serve ends as a shutdown does,
// not as a listener that failed
func TestAHandedListenerIsLeftBeforeTheShutdown(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ln := &handedListener{Listener: inner, left: make(chan struct{}), done: make(chan struct{})}
	entered := make(chan struct{})
	release := make(chan struct{})
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			close(entered)
			<-release
		}
		io.WriteString(w, "answered")
	})}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	addr := inner.Addr().String()

	answer := make(chan string, 1)
	go func() {
		res, err := http.Get("http://" + addr + "/slow")
		if err != nil {
			answer <- err.Error()
			return
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		answer <- string(body)
	}()
	<-entered

	wait := inheritedLeaveWait
	inheritedLeaveWait = 150 * time.Millisecond
	defer func() { inheritedLeaveWait = wait }()
	began := time.Now()
	leaveHanded(ln)
	if took := time.Since(began); took < inheritedLeaveWait {
		t.Errorf("the listener was left and the shutdown could begin after %s, before the wait of %s", took, inheritedLeaveWait)
	}
	// this copy accepts nothing more (under systemd the socket itself stays
	// open, and what arrives waits there for the next process)
	if conn, err := net.DialTimeout("tcp", addr, 300*time.Millisecond); err == nil {
		conn.Close()
		t.Error("the listener still accepts after it was left")
	}
	select {
	case err := <-served:
		t.Fatalf("Serve ended when the listener was left, with %v: the run would be reported as failed", err)
	case <-time.After(100 * time.Millisecond):
	}
	// a second leave is the first
	leaveHanded(ln)
	// a listener that was not handed over is left alone
	other, _ := net.Listen("tcp", "127.0.0.1:0")
	leaveHanded(other)
	if conn, err := net.Dial("tcp", other.Addr().String()); err != nil {
		t.Errorf("a listener of the process's own was closed before its shutdown: %v", err)
	} else {
		conn.Close()
	}
	other.Close()

	close(release)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		t.Errorf("Shutdown: %v", err)
	}
	if got := <-answer; got != "answered" {
		t.Errorf("the request in flight when the listener was left got %q", got)
	}
	if err := <-served; !errors.Is(err, http.ErrServerClosed) {
		t.Errorf("Serve ended with %v, want http.ErrServerClosed", err)
	}
}
