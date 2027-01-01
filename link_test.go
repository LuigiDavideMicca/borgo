package borgo

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// a directory for the two sockets with a path short enough for a socket
// address, which t.TempDir's is not on every machine. The link is switched
// on for the test where the platform leaves it off (Windows: the listener
// and the dialer are the same code, the modes mean nothing).
func linkDirForTest(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "bl")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	supported := linkSupported
	linkSupported = true
	t.Cleanup(func() { linkSupported = supported })
	return dir
}

// the render service on <dir>/render.sock
func socketRenderer(t *testing.T, dir string, handler http.Handler) {
	t.Helper()
	ln, err := net.Listen("unix", filepath.Join(dir, linkRenderSocket))
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: handler}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
}

// a client that speaks http over the socket at path
func socketClient(path string) *http.Client {
	return &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", path)
		},
	}}
}

func TestTheLinkIsOffUnlessADirectoryIsNamed(t *testing.T) {
	t.Setenv("BORGO_LINK_DIR", "")
	l, err := linkFromEnv()
	if l != nil || err != nil {
		t.Fatalf("with nothing set: %v, %v", l, err)
	}
}

func TestTheLinkRefusesADirectoryItCannotUse(t *testing.T) {
	dir := linkDirForTest(t)
	file := filepath.Join(dir, "a-file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	long := filepath.Join(dir, strings.Repeat("d", 100))
	if err := os.Mkdir(long, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ name, value, code, says string }{
		{"a relative path", "run/borgo", "BORGO_E3120", "absolute"},
		{"a directory that is not there", filepath.Join(dir, "missing"), "BORGO_E3120", "does not exist"},
		{"a file", file, "BORGO_E3120", "not a directory"},
		{"a path no socket address holds", long, "BORGO_E3122", "bytes"},
	} {
		t.Setenv("BORGO_LINK_DIR", c.value)
		l, err := linkFromEnv()
		if l != nil || err == nil || !strings.Contains(err.Error(), c.code) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: %v, %v - want a refusal [%s] that says %q", c.name, l, err, c.code, c.says)
		}
	}
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil || l == nil || l.socket(linkAPISocket) != filepath.Join(dir, "api.sock") || l.socket(linkRenderSocket) != filepath.Join(dir, "render.sock") {
		t.Fatalf("a good directory: %+v, %v", l, err)
	}
	t.Setenv("BORGO_DEV", "1")
	if l, err := linkFromEnv(); l != nil || err == nil || !strings.Contains(err.Error(), "borgo dev") {
		t.Errorf("under borgo dev: %v, %v", l, err)
	}
	t.Setenv("BORGO_DEV", "")
	// CheckEnv says the same before a port is bound
	t.Setenv("BORGO_LINK_DIR", "run/borgo")
	if err := linkEnvRefusal(); err == nil || !strings.Contains(err.Error(), "BORGO_E3120") {
		t.Errorf("linkEnvRefusal: %v", err)
	}
}

// where the modes that close the directory mean nothing, the link is refused
// and the loopback ports stay what joins the two halves
func TestTheLinkIsRefusedWhereItsModesMeanNothing(t *testing.T) {
	dir := linkDirForTest(t)
	linkSupported = false
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if l != nil || err == nil || !strings.Contains(err.Error(), "BORGO_E3120") || !strings.Contains(err.Error(), "loopback") {
		t.Errorf("%v, %v", l, err)
	}
	if runtime.GOOS == "windows" {
		linkSupported = linkSupportedHere()
		if linkSupported {
			t.Error("the link is on by default on Windows")
		}
	}
}

func TestTheKeyOfTheLinkComesFromAFile(t *testing.T) {
	dir := linkDirForTest(t)
	write := func(name, text string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	t.Setenv("BORGO_INTERNAL_KEY", "")
	// as a secret mount writes it: one line, a newline behind
	t.Setenv("BORGO_INTERNAL_KEY_FILE", write("key", testInternalKey+"\r\n"))
	// N6: the file is the link's. Without the directory the two halves are
	// on loopback, where the supervisor mints a key per boot and nothing
	// needs one that sits in a file for every user of the machine to read
	t.Setenv("BORGO_LINK_DIR", "")
	if key, err := internalKey(); key != "" || err == nil || !strings.Contains(err.Error(), "BORGO_E3124") || !strings.Contains(err.Error(), "BORGO_LINK_DIR") {
		t.Fatalf("a key file with no link directory: %q, %v", key, err)
	}
	t.Setenv("BORGO_LINK_DIR", dir)
	key, err := internalKey()
	if err != nil || key != testInternalKey {
		t.Fatalf("a key in a file: %q, %v", key, err)
	}
	if got := keyFingerprint(testInternalKey); len(got) != 8 || got != keyFingerprint(key) || got == keyFingerprint(key+"x") || strings.Contains(testInternalKey, got) {
		t.Errorf("the fingerprint is %q", got)
	}
	// the same key in the variable as well is one key: what the supervisor
	// of both halves hands its child
	t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
	if key, err := internalKey(); err != nil || key != testInternalKey {
		t.Errorf("the same key in both: %q, %v", key, err)
	}
	for _, c := range []struct{ name, file, env, says string }{
		{"a short key", write("short", "too-short\n"), "", "32 bytes"},
		{"an empty file", write("empty", "\n"), "", "32 bytes"},
		{"no file", filepath.Join(dir, "missing"), "", "BORGO_INTERNAL_KEY_FILE"},
		{"a directory", dir, "", "BORGO_INTERNAL_KEY_FILE"},
		{"two lines", write("two", testInternalKey+"\n"+testInternalKey+"\n"), "", "one line"},
		{"another key in the variable beside the file", write("both", testInternalKey), "another-key-another-key-another-key-0", "both"},
	} {
		t.Setenv("BORGO_INTERNAL_KEY_FILE", c.file)
		t.Setenv("BORGO_INTERNAL_KEY", c.env)
		key, err := internalKey()
		if key != "" || err == nil || !strings.Contains(err.Error(), "BORGO_E3124") || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: %q, %v - want a refusal [BORGO_E3124] that says %q", c.name, key, err, c.says)
		}
		// never the key itself in what is logged
		if err != nil && (strings.Contains(err.Error(), "too-short") || strings.Contains(err.Error(), "another-key")) {
			t.Errorf("%s: the refusal quotes the key: %v", c.name, err)
		}
	}
}

func TestTheRenderServiceIsNamedBySocket(t *testing.T) {
	dir := linkDirForTest(t)
	sock := filepath.Join(dir, "render.sock")
	u, err := oneRenderURL("unix:" + sock)
	if err != nil || u.Scheme != "http" || linkSocketOf(u.Host) != sock {
		t.Fatalf("unix:%s: %v, %v", sock, u, err)
	}
	again, _ := oneRenderURL("unix:" + sock)
	if again.Host != u.Host {
		t.Error("one socket has two names")
	}
	for _, bad := range []string{"unix:", "unix:render.sock", "unix://" + filepath.ToSlash(sock) + "?x=1", "unix:" + filepath.Join(dir, strings.Repeat("s", 110))} {
		if u, err := oneRenderURL(bad); err == nil {
			t.Errorf("%q was read as %v", bad, u)
		}
	}
	// the directory alone names it: a front in a container of its own is
	// given nothing else
	t.Setenv("BORGO_LINK_DIR", dir)
	t.Setenv("BORGO_RENDER_URL", "")
	got, err := renderURL()
	if err != nil || got == nil || linkSocketOf(got.Host) != sock {
		t.Errorf("renderURL with the directory alone: %v, %v", got, err)
	}
	// and a port named beside it is two answers to one question
	t.Setenv("BORGO_RENDER_URL", "http://127.0.0.1:3999")
	if got, err := renderURL(); err == nil || !strings.Contains(err.Error(), "BORGO_E3120") {
		t.Errorf("a tcp render service beside the directory: %v, %v", got, err)
	}
}

// the front's whole handler with the render service on a socket: a page, an
// upgrade the render service answers, and what is counted when nothing
// listens there
func TestTheFrontReachesTheRenderServiceOverASocket(t *testing.T) {
	quietLog(t)
	resetHijacks(t)
	dir := linkDirForTest(t)
	var seen http.Header
	seenAt := make(chan struct{}, 8)
	renderer := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") != "" {
			conn, _, err := http.NewResponseController(w).Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: tunnel\r\nConnection: Upgrade\r\n\r\nfrom the backend\n")
			return
		}
		if r.URL.Path == "/page" {
			seen = r.Header.Clone()
			seenAt <- struct{}{}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>rendered over the socket</html>")
	})}
	ln, err := net.Listen("unix", filepath.Join(dir, linkRenderSocket))
	if err != nil {
		t.Fatal(err)
	}
	go renderer.Serve(ln)
	u, err := oneRenderURL("unix:" + filepath.Join(dir, linkRenderSocket))
	if err != nil {
		t.Fatal(err)
	}
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, testRenderWait))
	defer front.Close()

	res, err := http.Get(front.URL + "/page")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(body), "rendered over the socket") {
		t.Fatalf("a page over the socket: %d %q", res.StatusCode, body)
	}
	<-seenAt
	if seen.Get(internalKeyHeader) != testInternalKey {
		t.Error("the key did not cross the socket: it is still what the render service checks")
	}

	conn, err := net.Dial("tcp", strings.TrimPrefix(front.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, upgradeRequest)
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer := make([]byte, 12)
	if _, err := io.ReadFull(conn, answer); err != nil || string(answer) != "HTTP/1.1 101" {
		t.Errorf("an upgrade over the socket was answered %q (%v)", answer, err)
	}

	// the render service gone: its socket file with it
	failed := linkErrors.Load()
	renderer.Close()
	res, err = http.Get(front.URL + "/other")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("with nothing on the socket the page is answered %d", res.StatusCode)
	}
	if linkErrors.Load() == failed {
		t.Error("borgo_render_link_errors_total did not count a socket nobody listens on")
	}
	if page := renderLinkMetrics(); !strings.Contains(page, "borgo_render_link_errors_total ") {
		t.Errorf("the counter is not on /metrics:\n%s", page)
	}
}

func TestTheSocketOfTheLinkAtBoot(t *testing.T) {
	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	path := l.socket(linkAPISocket)

	// a socket file a process that was killed left behind: nobody answers on
	// it, and it is replaced
	stale, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	stale.(*net.UnixListener).SetUnlinkOnClose(false)
	stale.Close()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("the stale socket file is not there to test with: %v", err)
	}
	ln, err := l.listen(linkAPISocket)
	if err != nil {
		t.Fatalf("over a stale socket file: %v", err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.RemoteAddr)
	})}
	go srv.Serve(ln)
	res, err := socketClient(path).Get("http://front/")
	if err != nil {
		t.Fatal(err)
	}
	peer, _ := io.ReadAll(res.Body)
	res.Body.Close()
	// what every handler behind the internal listener has always seen
	if host, _, err := net.SplitHostPort(string(peer)); err != nil || host != "127.0.0.1" {
		t.Errorf("the peer of a request over the socket is %q", peer)
	}

	// one that answers is another front: never unlinked under it
	second, err := l.listen(linkAPISocket)
	if err == nil {
		second.Close()
		t.Fatal("a second listener took the socket of a front that is serving")
	}
	// where there is a flock the lock beside the socket refuses first, and
	// the probe is never asked: both are the same refusal
	if !strings.Contains(err.Error(), "BORGO_E3123") || !(strings.Contains(err.Error(), "already") || strings.Contains(err.Error(), "held by another process")) {
		t.Errorf("the refusal: %v", err)
	}
	// and the probe on its own, as where there is no lock to take
	if probed, err := l.bind(path); err == nil {
		probed.Close()
		t.Fatal("a bind took the socket of a front that is serving")
	} else if !strings.Contains(err.Error(), "BORGO_E3123") || !strings.Contains(err.Error(), "already") {
		t.Errorf("the probe's refusal: %v", err)
	}
	if res, err := socketClient(path).Get("http://front/"); err != nil {
		t.Errorf("the first front stopped answering after the second was refused: %v", err)
	} else {
		res.Body.Close()
	}
	srv.Close()
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the socket file outlived its listener: %v", err)
	}

	// something that is not a socket is somebody's file: refused, and left
	if err := os.WriteFile(path, []byte("notes"), 0o600); err != nil {
		t.Fatal(err)
	}
	if ln, err := l.listen(linkAPISocket); err == nil || !strings.Contains(err.Error(), "BORGO_E3123") {
		if ln != nil {
			ln.Close()
		}
		t.Errorf("over a file that is no socket: %v", err)
	}
	if text, _ := os.ReadFile(path); string(text) != "notes" {
		t.Error("the file that was in the way was removed")
	}
}

// the two halves joined by the directory and nothing else: no loopback port
// for the api, the key from a file, a page and a loader's call
func TestServeJoinsItsHalvesByTheDirectory(t *testing.T) {
	restoreRegistry(t)
	logs := quietLog(t)
	dir := linkDirForTest(t)
	socketRenderer(t, dir, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>rendered</html>")
	}))
	keyFile := filepath.Join(dir, "key")
	if err := os.WriteFile(keyFile, []byte(testInternalKey+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	Handle("GET /api/link-hello", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "hello from the api") })
	port, apiPort := freePort(t), freePort(t)
	t.Setenv("PORT", port)
	t.Setenv("API_PORT", apiPort)
	t.Setenv("BORGO_LINK_DIR", dir)
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("BORGO_INTERNAL_KEY", "")
	t.Setenv("BORGO_INTERNAL_KEY_FILE", keyFile)
	t.Setenv("BORGO_DEV", "")
	t.Setenv("BORGO_TLS_CERT", "")
	t.Setenv("BORGO_TLS_KEY", "")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	stopped := false
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		cancel()
		if err := <-done; err != nil {
			t.Errorf("ServeContext: %v", err)
		}
	}
	defer stop()
	waitListening(t, port)

	res, err := http.Get("http://127.0.0.1:" + port + "/page")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(body), "rendered") {
		t.Errorf("a page: %d %q", res.StatusCode, body)
	}

	api := filepath.Join(dir, linkAPISocket)
	req, _ := http.NewRequest("GET", "http://front/api/link-hello", nil)
	req.Header.Set(internalKeyHeader, testInternalKey)
	res, err = socketClient(api).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || string(body) != "hello from the api" {
		t.Errorf("the api over its socket, with the key: %d %q", res.StatusCode, body)
	}
	// the socket is not the key: whoever opens it without one is refused
	res, err = socketClient(api).Get("http://front/api/link-hello")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Errorf("the api over its socket, without the key: %d", res.StatusCode)
	}
	// and no loopback port stands beside the socket
	if conn, err := net.DialTimeout("tcp", "127.0.0.1:"+apiPort, 300*time.Millisecond); err == nil {
		conn.Close()
		t.Error("the api still listens on its loopback port with the directory set")
	}
	said := logs.String()
	if !strings.Contains(said, keyFingerprint(testInternalKey)) || strings.Contains(said, testInternalKey) {
		t.Errorf("the boot names the key by its fingerprint and never by itself:\n%s", said)
	}
	stop()
	if _, err := os.Lstat(api); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the api's socket file is still there after the shutdown: %v", err)
	}
}

// N3: whose the directory is. A directory of another user - not this
// process's, not root's - is one its owner can swap the sockets in, whatever
// its mode says; and the peer of a dial is this user or nobody.
func TestTheLinkAsksWhoseItsDirectoryAndItsPeerAre(t *testing.T) {
	for _, c := range []struct {
		owner, me int
		want      bool
	}{
		{1000, 1000, true}, // the user both halves run as
		{0, 1000, true},    // root made it for them
		{0, 0, true},
		{1001, 1000, false}, // somebody else's
		{1000, 0, false},    // this process is root, in a directory a user owns
	} {
		if got := linkOwnerAllowed(c.owner, c.me); got != c.want {
			t.Errorf("a directory of uid %d for a process of uid %d: allowed is %v", c.owner, c.me, got)
		}
	}
	for _, c := range []struct {
		peer, me int
		want     bool
	}{{1000, 1000, true}, {0, 0, true}, {0, 1000, false}, {1001, 1000, false}, {1000, 0, false}} {
		if got := linkPeerAllowed(c.peer, c.me); got != c.want {
			t.Errorf("a peer of uid %d for a process of uid %d: allowed is %v", c.peer, c.me, got)
		}
	}
}

// a socket named in BORGO_RENDER_URL is in a directory too, and it is asked
// about as BORGO_LINK_DIR's is - the key goes to whoever listens there
func TestASocketNamedByURLIsInADirectoryThatIsChecked(t *testing.T) {
	dir := linkDirForTest(t)
	check := linkDirRefusal
	t.Cleanup(func() { linkDirRefusal = check })
	var asked []string
	linkDirRefusal = func(d string, info os.FileInfo) error {
		asked = append(asked, d)
		if strings.HasSuffix(d, "open") {
			return errors.New("borgo: writable by others [BORGO_E3121]")
		}
		return nil
	}
	if _, err := oneRenderURL("unix:" + filepath.Join(dir, "render.sock")); err != nil || len(asked) != 1 || asked[0] != dir {
		t.Fatalf("a socket in a good directory: %v, asked about %q", err, asked)
	}
	open := filepath.Join(dir, "open")
	if err := os.Mkdir(open, 0o777); err != nil {
		t.Fatal(err)
	}
	if u, err := oneRenderURL("unix:" + filepath.Join(open, "render.sock")); err == nil || !strings.Contains(err.Error(), "BORGO_E3121") {
		t.Errorf("a socket in a directory that is refused: %v, %v", u, err)
	}
	if u, err := oneRenderURL("unix:" + filepath.Join(dir, "missing", "render.sock")); err == nil || !strings.Contains(err.Error(), "BORGO_E3120") {
		t.Errorf("a socket in no directory: %v, %v", u, err)
	}
	// and where no directory can be closed, no socket is named
	linkSupported = false
	if u, err := oneRenderURL("unix:" + filepath.Join(dir, "render.sock")); err == nil || !strings.Contains(err.Error(), "BORGO_E3120") {
		t.Errorf("a unix: address where the link is not available: %v, %v", u, err)
	}
}

// the key is stated after the dial, so a dial whose peer is refused states
// nothing: the front answers 503 and the listener never sees a request
func TestAPeerThatIsRefusedIsNeverSentTheKey(t *testing.T) {
	quietLog(t)
	dir := linkDirForTest(t)
	var requests atomic.Int64
	socketRenderer(t, dir, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		io.WriteString(w, "<html>from whoever listens</html>")
	}))
	check := linkPeerRefusal
	t.Cleanup(func() { linkPeerRefusal = check })
	linkPeerRefusal = func(path string, conn net.Conn) error {
		return errors.New("the peer is another user's process")
	}
	u, err := oneRenderURL("unix:" + filepath.Join(dir, linkRenderSocket))
	if err != nil {
		t.Fatal(err)
	}
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, testRenderWait))
	defer front.Close()
	failed := linkErrors.Load()
	res, err := http.Get(front.URL + "/page")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusServiceUnavailable || requests.Load() != 0 {
		t.Errorf("answered %d, and the listener was sent %d requests", res.StatusCode, requests.Load())
	}
	if linkErrors.Load() == failed {
		t.Error("the refused peer was not counted")
	}
}

// N7: what "nobody answers" means. Only a dial that is refused, or a file
// that is gone, says the process that left the socket is dead. A dial that
// times out is a front that is stopped or whose queue is full: alive, and
// its socket is not removed under it.
func TestOnlyARefusedDialSaysTheSocketIsLeftBehind(t *testing.T) {
	if socketLeftBehind(nil) {
		t.Error("an answered dial read as dead")
	}
	if !socketLeftBehind(&net.OpError{Op: "dial", Net: "unix", Err: os.NewSyscallError("connect", errConnRefused)}) {
		t.Error("a refused dial not read as dead")
	}
	if !socketLeftBehind(&net.OpError{Op: "dial", Net: "unix", Err: os.ErrNotExist}) {
		t.Error("a file that is gone not read as dead")
	}
	if socketLeftBehind(&net.OpError{Op: "dial", Net: "unix", Err: os.ErrDeadlineExceeded}) {
		t.Error("a dial that timed out read as dead")
	}
	if socketLeftBehind(errors.New("anything else")) {
		t.Error("an error nobody named read as dead")
	}

	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	first, err := l.listen(linkAPISocket)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	dial := linkProbeDial
	t.Cleanup(func() { linkProbeDial = dial })
	linkProbeDial = func(path string) error {
		return &net.OpError{Op: "dial", Net: "unix", Err: os.ErrDeadlineExceeded}
	}
	// the bind and not listen: where there is a flock, listen is refused by
	// the lock the first holds before the probe is asked, and the probe is
	// what this is about - a holder with no lock, as the render service is
	second, err := l.bind(l.socket(linkAPISocket))
	if err == nil {
		second.Close()
		t.Fatal("a socket whose owner did not answer in time was taken from it")
	}
	if !strings.Contains(err.Error(), "BORGO_E3123") || !strings.Contains(err.Error(), "did not answer") {
		t.Errorf("the refusal: %v", err)
	}
	linkProbeDial = dial
	// and the first is still the one a dial reaches
	conn, err := net.DialTimeout("unix", l.socket(linkAPISocket), 2*time.Second)
	if err != nil {
		t.Fatalf("the socket of the front that was there is gone: %v", err)
	}
	conn.Close()
}

// a listener that lost its path - somebody removed its file and bound their
// own - leaves that file alone when it closes: it is not its own any more
func TestAListenerClosesItsOwnSocketFileAndNoOtherOnes(t *testing.T) {
	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	path := l.socket(linkAPISocket)
	first, err := l.listen(linkAPISocket)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	winner, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer winner.Close()
	first.Close()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("closing the listener that lost the path removed the winner's file: %v", err)
	}
	// its own, it does remove
	winner.Close()
	os.Remove(path)
	own, err := l.listen(linkAPISocket)
	if err != nil {
		t.Fatal(err)
	}
	own.Close()
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a listener closed and left its socket file: %v", err)
	}
}

// N9: the name that stands for a socket resolves nowhere, and a name of the
// link's shape that no socket stands behind is not handed to a resolver
func TestANameOfTheLinkIsNeverLookedUp(t *testing.T) {
	u := unixRenderURL(filepath.Join(linkDirForTest(t), "render.sock"))
	if !strings.HasSuffix(u.Hostname(), ".invalid") {
		t.Errorf("the render service on a socket is named %q: a name outside .invalid is somebody's to resolve", u.Hostname())
	}
	dialled := tcpDialer
	t.Cleanup(func() { tcpDialer = dialled })
	var asked atomic.Int64
	tcpDialer = &net.Dialer{Timeout: time.Second, Resolver: &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
		asked.Add(1)
		return nil, errors.New("no resolver in this test")
	}}}
	conn, err := linkDial(t.Context(), "tcp", "0123456789abcdef"+linkHostSuffix+":80")
	if err == nil {
		conn.Close()
		t.Fatal("a name of the link nobody registered was dialled")
	}
	if asked.Load() != 0 {
		t.Errorf("the name went to a resolver %d times", asked.Load())
	}
}

// a password written in BORGO_RENDER_URL by mistake is not printed by the
// refusal that tells its owner so: the error goes to the journal
func TestARefusedRenderURLIsPrintedWithoutItsPassword(t *testing.T) {
	for _, v := range []string{
		"http://render:s3cret-of-the-link@10.0.0.7:3001",      // credentials: refused
		"ftp://render:s3cret-of-the-link@10.0.0.7:3001",       // not http: refused
		"http://render:s3cret-of-the-link@10.0.0.7:3001/path", // a path: refused
		"http://render:s3cret-of-the-link@10.0.0 .7:3001",     // not a url at all
	} {
		_, err := oneRenderURL(v)
		if err == nil {
			t.Errorf("%q was taken", v)
			continue
		}
		if strings.Contains(err.Error(), "s3cret-of-the-link") {
			t.Errorf("the refusal prints the password: %v", err)
		}
		if !strings.Contains(err.Error(), "10.0.0") {
			t.Errorf("the refusal lost the address: %v", err)
		}
	}
	if shown := renderValueShown("http://render:s3cret-of-the-link@10.0.0.7:3001"); strings.Contains(shown, "s3cret") || !strings.Contains(shown, "10.0.0.7:3001") {
		t.Errorf("shown as %q", shown)
	}
	if shown := renderValueShown("http://10.0.0.7:3001"); shown != "http://10.0.0.7:3001" {
		t.Errorf("a value with no password is shown as %q", shown)
	}
}

// Whatever was written into BORGO_RENDER_URL, a refusal prints where it
// points and nothing that may be a secret: no user, no password, no query
func TestARefusedRenderValueNeverShowsASecret(t *testing.T) {
	for value, want := range map[string]string{
		"http://render:s3cret@10.0.0.7:3001":       "http://10.0.0.7:3001",
		"http://render:s3cret@10.0.0.7:3001/base":  "http://10.0.0.7:3001",
		"http://render:s3cret@10.0.0 .7:3001":      "http://10.0.0",
		"//render:s3cret@10.0.0.7:3001":            "10.0.0.7:3001",
		"render:s3cret@10.0.0.7:3001":              "10.0.0.7:3001",
		"http:/render:s3cret@10.0.0.7:3001":        "http://10.0.0.7:3001",
		"http://s3cret-token@10.0.0.7:3001":        "http://10.0.0.7:3001",
		"http://10.0.0.7:3001/?key=s3cret":         "http://10.0.0.7:3001",
		"http://10.0.0.7:3001/#s3cret":             "http://10.0.0.7:3001",
		"https://u:s3cret@[::1]:3001?x=s3cret":     "https://[::1]:3001",
		"s3cret@":                                  "(not shown)",
		"http://s3cret@":                           "http://(not shown)",
		"render:s3cret":                            "render",
		"unix:/run/borgo/render.sock":              "unix:/run/borgo/render.sock",
		"unix:/run/borgo/render.sock?token=s3cret": "unix:/run/borgo/render.sock",
		"http://10.0.0.7:3001":                     "http://10.0.0.7:3001",
		"http://10.0.0.7:3001/s3cret-in-the-path":  "http://10.0.0.7:3001",
		"UNIX:/run/borgo/render.sock?token=s3cret": "unix:/run/borgo/render.sock",
		"Unix:tok:s3cret@/run/borgo/render.sock":   "unix:/run/borgo/render.sock",
		// a secret with a slash, a question mark or a hash in it, and an @
		// after the host: what follows the last @ may be the host or the
		// rest of a secret, and nobody can tell which
		"http://dG9r/s3cret=@10.0.0.7:3001":       "http://(not shown)",
		"http://user:12/s3cret@10.0.0.7:3001":     "http://(not shown)",
		"http://us?er:s3cret@10.0.0.7:3001":       "http://(not shown)",
		"http://user:s3#cret@10.0.0.7:3001":       "http://(not shown)",
		"http://10.0.0.7:3001/path@s3cret":        "http://(not shown)",
		"http://10.0.0.7:3001/?k=a@s3cret":        "http://(not shown)",
		"http://u:s3cret@[fd00::7]:3001/base":     "http://[fd00::7]:3001",
		"http://u:s3%40cret@10.0.0.7:3001":        "http://10.0.0.7:3001",
		"http://u:s3 cret@10.0.0.7:3001":          "http://10.0.0.7:3001",
		"  http://u:s3cret@10.0.0.7:3001\t":       "http://10.0.0.7:3001",
		"http://u:s3cret@10.0.0.7:3001\nINJECTED": "http://10.0.0.7:3001",
		"http://u:s3\ncret@10.0.0.7:3001":         "http://10.0.0.7:3001",
		"unix:tok:s3cret@/run/borgo/render.sock":  "unix:/run/borgo/render.sock",
		"unix:/run/borgo/re\x1b[31mnder.sock":     "unix:/run/borgo/re[31mnder.sock",
		"unix:/run/borgo/render.sock\nINJECTED":   "unix:/run/borgo/render.sockINJECTED",
		"unix:/run/\u202eborgo.sock#s3cret":       "unix:/run/borgo.sock",
	} {
		got := renderValueShown(value)
		if strings.Contains(got, "s3cret") || strings.ContainsAny(got, "\n\x1b\u202e") {
			t.Errorf("%q is printed as %q: the secret is in it", value, got)
		} else if got != want {
			t.Errorf("%q is printed as %q, want %q", value, got, want)
		}
	}
}
