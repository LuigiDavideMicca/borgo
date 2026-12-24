package borgo

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The link is what joins the front to the render service. In 1.x it is two
// loopback ports and a key minted per boot, which holds while both halves
// are processes of one container. BORGO_LINK_DIR names a directory instead:
// the render service listens on <dir>/render.sock, the front's internal
// listener on <dir>/api.sock, and the two halves can be two containers that
// mount the directory. Nothing listens on a routable address, and the key
// and the session header never cross a network.
//
// What closes the directory: its mode (not writable by group or others,
// refused otherwise), the mode of each socket (0600: the user that created
// it and nobody else connects), and the key, still checked on every request
// - the socket is not the key. Both halves therefore run as one user.
//
// docs/design/front-http2-tls-split.md, option A.

const (
	linkRenderSocket = "render.sock"
	linkAPISocket    = "api.sock"
	// what a socket address holds: 104 bytes with the terminating zero on
	// macOS and the BSDs, 108 on Linux. The smaller, so that a path that
	// boots on one boots on the other.
	linkMaxPath = 103
	// how long a boot waits on a socket file that is already there to learn
	// whether somebody answers on it
	linkProbe = time.Second
)

// linkSupported is whether this platform can close the directory. On Windows
// a mode says nothing about who opens a file, so the link is refused there
// and the loopback ports stay. A variable for the tests, which drive the
// listener and the dialer on any platform.
var linkSupported = linkSupportedHere()

type frontLink struct{ dir string }

func (l *frontLink) socket(name string) string { return filepath.Join(l.dir, name) }

// linkEnvRefusal is what CheckEnv says of BORGO_LINK_DIR
func linkEnvRefusal() error {
	_, err := linkFromEnv()
	return err
}

// linkFromEnv reads BORGO_LINK_DIR: nil with it unset, the directory when it
// can be used, a refusal for anything else. Nothing is created here.
func linkFromEnv() (*frontLink, error) {
	dir := os.Getenv("BORGO_LINK_DIR")
	if dir == "" {
		return nil, nil
	}
	if !linkSupported {
		return nil, errors.New("borgo: BORGO_LINK_DIR is not available on this system: the modes that keep other users out of the directory and its sockets mean nothing here. Unset it, and the two halves are joined over loopback as before [BORGO_E3120]")
	}
	// borgo dev restarts each half on its own and joins them over loopback
	if dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); dev {
		return nil, errors.New("borgo: BORGO_LINK_DIR is set under borgo dev: the directory joins the two halves of a production deployment, and the dev server joins its own over loopback. Unset it here [BORGO_E3120]")
	}
	if !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("borgo: BORGO_LINK_DIR: %q is not an absolute path: the two halves must name one directory whatever each was started from [BORGO_E3120]", dir)
	}
	dir = filepath.Clean(dir)
	info, err := os.Stat(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("borgo: BORGO_LINK_DIR: %s does not exist: create it, owned by the user both halves run as, mode 0700 [BORGO_E3120]", dir)
		}
		return nil, fmt.Errorf("borgo: BORGO_LINK_DIR: %s: %v [BORGO_E3120]", dir, pathless(err))
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("borgo: BORGO_LINK_DIR: %s is not a directory [BORGO_E3120]", dir)
	}
	l := &frontLink{dir: dir}
	for _, name := range []string{linkRenderSocket, linkAPISocket} {
		if err := socketPathRefusal(l.socket(name)); err != nil {
			return nil, fmt.Errorf("borgo: BORGO_LINK_DIR: %w", err)
		}
	}
	if err := linkDirRefusal(dir, info); err != nil {
		return nil, err
	}
	return l, nil
}

// socketPathRefusal refuses a path longer than a socket address holds. The
// kernel would truncate nothing and say "invalid argument", which names
// neither the path nor the limit.
func socketPathRefusal(path string) error {
	if len(path) > linkMaxPath {
		return fmt.Errorf("%s is %d bytes, and a socket's address holds %d: name a shorter directory [BORGO_E3122]", path, len(path), linkMaxPath)
	}
	return nil
}

// pathless is err without the path an *os.PathError repeats
func pathless(err error) error {
	var pe *os.PathError
	if errors.As(err, &pe) {
		return pe.Err
	}
	return err
}

// listen binds the socket name in the directory, mode 0600. A socket file
// already there is a question: somebody answers on it, and it is another
// front's, never unlinked under it; or nobody does - the process that made
// it was killed - and it is replaced. A file that is no socket is somebody's
// file, refused and left as it is.
func (l *frontLink) listen(name string) (net.Listener, error) {
	path := l.socket(name)
	// one starter at a time, and one listener for as long as it lives: the
	// lock is taken before the socket is looked at and kept until the
	// listener closes, so two processes cannot both find the file stale and
	// remove each other's. The kernel drops it with the process.
	lock, err := lockSocket(path)
	if err != nil {
		return nil, err
	}
	ln, err := l.bind(path)
	if err != nil {
		if lock != nil {
			lock.Close()
		}
		return nil, err
	}
	own := &linkListener{Listener: ln, path: path, lock: lock}
	// the file is removed by this listener, and only while it is still the
	// one it made: net's own unlink-on-close removes whatever has the name
	if unix, ok := ln.(*net.UnixListener); ok {
		unix.SetUnlinkOnClose(false)
	}
	own.file, _ = os.Lstat(path)
	return loopbackPeers{own}, nil
}

func (l *frontLink) bind(path string) (net.Listener, error) {
	if info, err := os.Lstat(path); err == nil {
		if !isSocketFile(path, info) {
			return nil, fmt.Errorf("borgo: %s is in the way and is not a socket: nothing was removed. The directory of BORGO_LINK_DIR is for the two sockets alone [BORGO_E3123]", path)
		}
		probe := linkProbeDial(path)
		if probe == nil {
			return nil, fmt.Errorf("borgo: %s is already served by another process: two fronts cannot share one BORGO_LINK_DIR [BORGO_E3123]", path)
		}
		// refused, or gone: the process that left it is dead. Anything
		// else - a dial that timed out on a front that is stopped or whose
		// queue is full - is a process that is there
		if !socketLeftBehind(probe) {
			return nil, fmt.Errorf("borgo: %s did not answer and was not refused either (%v): a process holds it, stopped or busy, and its socket is not removed under it. Stop that process, or remove the file by hand once it is gone [BORGO_E3123]", path, pathless(probe))
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("borgo: the socket file %s was left by a process that is gone, and cannot be removed: %v [BORGO_E3123]", path, pathless(err))
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("borgo: %s: %v [BORGO_E3123]", path, pathless(err))
	}
	ln, err := listenOwnerOnly(path)
	if err != nil {
		return nil, fmt.Errorf("borgo: cannot listen on %s: %v [BORGO_E3123]", path, err)
	}
	return ln, nil
}

// linkProbeDial asks a socket file whether anybody listens: nil when
// somebody answered
var linkProbeDial = func(path string) error {
	conn, err := net.DialTimeout("unix", path, linkProbe)
	if err == nil {
		conn.Close()
	}
	return err
}

// socketLeftBehind reads the error of a probe: true only for the two that
// say nobody listens - the dial was refused, or the file went away
func socketLeftBehind(err error) bool {
	return err != nil && (errors.Is(err, errConnRefused) || errors.Is(err, os.ErrNotExist))
}

// linkListener is a listener of the link with what it must give back: the
// socket file, if the name still leads to the one it made, and the lock.
type linkListener struct {
	net.Listener
	path string
	file os.FileInfo
	lock *os.File
	once sync.Once
}

func (l *linkListener) Close() error {
	err := l.Listener.Close()
	l.once.Do(func() {
		if now, statErr := os.Lstat(l.path); statErr == nil && l.file != nil && os.SameFile(now, l.file) {
			os.Remove(l.path)
		}
		// last: until here nobody else was let near the name
		if l.lock != nil {
			l.lock.Close()
		}
	})
	return err
}

// isSocketFile reports a socket file. Windows marks one as a reparse point
// that Go reads as irregular, not as a socket, on some versions: there the
// name the link gave it is the evidence.
func isSocketFile(path string, info os.FileInfo) bool {
	if info.Mode()&os.ModeSocket != 0 {
		return true
	}
	return socketsAreIrregular && info.Mode()&os.ModeIrregular != 0 && strings.HasSuffix(path, ".sock")
}

// loopbackPeers gives the connections of a unix listener the peer address
// every handler behind the internal listener has always seen. A unix socket
// has no peer address ("@", or nothing), and the code past the key - ClientIP,
// the trusted-proxy rule, the logs - reads a host and a port. The peer of the
// link is this machine by construction.
type loopbackPeers struct{ net.Listener }

func (l loopbackPeers) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return loopbackPeer{conn}, nil
}

type loopbackPeer struct{ net.Conn }

var linkPeerAddr net.Addr = &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)}

func (loopbackPeer) RemoteAddr() net.Addr { return linkPeerAddr }

// A render service on a socket is named to the rest of the front as a host:
// the pool, the proxy, the probe and the cache's own client all build urls
// and compare hosts, and none of them needs to know. The transport's dialer
// is the one place that does.

// .invalid never resolves (RFC 6761): a name of the link that misses the
// link's dialer reaches nobody, where .internal is a private dns's to answer
const linkHostSuffix = ".sock.borgo.invalid"

var linkHosts sync.Map // host -> socket path

// unixRenderURL names the socket at path as a url the front can carry
func unixRenderURL(path string) *url.URL {
	sum := sha256.Sum256([]byte(path))
	host := hex.EncodeToString(sum[:8]) + linkHostSuffix
	linkHosts.Store(host, path)
	return &url.URL{Scheme: "http", Host: host}
}

// linkSocketOf is the socket a host stands for, or ""
func linkSocketOf(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	if path, ok := linkHosts.Load(host); ok {
		return path.(string)
	}
	return ""
}

// linkOwnerAllowed is whose a directory of the link may be: this process's
// user, or root. Anybody else's is one its owner can take the sockets out of
// and put their own in, whatever its mode says - the case of two halves that
// run as root in a directory a user made.
func linkOwnerAllowed(owner, me int) bool { return owner == me || owner == 0 }

// linkPeerAllowed is who may be at the other end of the link: a process of
// this process's user. Not root either: root does not need the socket.
func linkPeerAllowed(peer, me int) bool { return peer == me }

// the two checks of the platform, as variables for the tests
var (
	linkDirRefusal  = platformLinkDirRefusal
	linkPeerRefusal = platformLinkPeerRefusal
)

// renderSocketURL reads the unix: spelling of BORGO_RENDER_URL. The socket
// is in a directory, and that directory is asked about as BORGO_LINK_DIR is:
// the key goes to whoever listens at the path.
func renderSocketURL(v string) (*url.URL, error) {
	if !linkSupported {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: %q names a socket, and the modes that keep other users out of one mean nothing on this system: name the render service by http://host:port [BORGO_E3120]", v)
	}
	path := strings.TrimPrefix(v, "unix:")
	if path == "" || !filepath.IsAbs(path) || strings.ContainsAny(path, "?#") {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: invalid address %q (want unix:/an/absolute/path/render.sock, or http://host:port)", v)
	}
	path = filepath.Clean(path)
	if err := socketPathRefusal(path); err != nil {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: %w", err)
	}
	dir := filepath.Dir(path)
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: the directory of %s is not there: the render service's socket is in a directory both halves can name [BORGO_E3120]", path)
	}
	if err := linkDirRefusal(dir, info); err != nil {
		return nil, err
	}
	return unixRenderURL(path), nil
}

// linkErrors is borgo_render_link_errors_total: dials of the render
// service's socket that failed. In the split the render service's container
// has no /metrics; the front reports the link.
var linkErrors atomic.Int64

// one line a minute for a peer that is refused
var linkPeerSaid = sparseLog{every: time.Minute}

var tcpDialer = &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}

// linkDial is the dialer of every transport that reaches the render service:
// the socket for a host that stands for one, tcp as before for any other
func linkDial(ctx context.Context, network, addr string) (net.Conn, error) {
	path := linkSocketOf(addr)
	if path == "" {
		// a name of the link that no socket stands behind is never looked
		// up: the request that follows the dial carries the key
		if host, _, err := net.SplitHostPort(addr); err == nil && strings.HasSuffix(host, linkHostSuffix) {
			linkErrors.Add(1)
			return nil, fmt.Errorf("borgo: %s names a socket of the link that this process never opened: nothing was dialled", host)
		}
		return tcpDialer.DialContext(ctx, network, addr)
	}
	conn, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", path)
	if err != nil {
		if ctx.Err() == nil {
			linkErrors.Add(1)
		}
		return nil, err
	}
	// who answered, before a byte is written: the first thing the front
	// says on this connection is the key. A socket swapped while the front
	// runs is met here, which no check at boot can
	if err := linkPeerRefusal(path, conn); err != nil {
		conn.Close()
		linkErrors.Add(1)
		linkPeerSaid.say(fmt.Sprintf("borgo: the socket %s was answered, and not by the render service: %v. Nothing was sent on it [BORGO_E3125]", path, err), func(line string) { log.Print(line) })
		return nil, fmt.Errorf("borgo: the peer of %s is refused: %w", path, err)
	}
	return conn, nil
}

// renderLinkMetrics is the link's part of /metrics: nothing without a socket
func renderLinkMetrics() string {
	used := false
	linkHosts.Range(func(_, _ any) bool { used = true; return false })
	if !used {
		return ""
	}
	return fmt.Sprintf("# HELP borgo_render_link_errors_total dials of the render service's socket that failed\n# TYPE borgo_render_link_errors_total counter\nborgo_render_link_errors_total %d\n", linkErrors.Load())
}

// keyFingerprint names a key without being one: the first eight hex digits
// of its SHA-256. Both halves log it at boot, so a mismatch between two
// containers is read off two lines.
func keyFingerprint(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:4])
}

// keyFromFile reads BORGO_INTERNAL_KEY_FILE: one line, as a secret mount
// writes it. The mode of the file is not checked - a container's secret is
// mounted world-readable inside a container that holds one user - and the
// key itself is never quoted in a refusal.
func keyFromFile(file string) (string, error) {
	refuse := func(why string) (string, error) {
		return "", fmt.Errorf("borgo: BORGO_INTERNAL_KEY_FILE: %s: %s [BORGO_E3124]", file, why)
	}
	info, err := os.Stat(file)
	if err != nil {
		return refuse(pathless(err).Error())
	}
	if !info.Mode().IsRegular() || info.Size() > 4096 {
		return refuse("not a file that holds a key")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return refuse(pathless(err).Error())
	}
	key := strings.TrimRight(string(raw), "\r\n")
	if strings.ContainsAny(key, "\r\n") {
		return refuse("the key is one line, and this file has more")
	}
	if len(key) < internalKeyMinLen {
		return refuse(fmt.Sprintf("the key is %d bytes, and the link needs at least %d bytes (openssl rand -base64 48)", len(key), internalKeyMinLen))
	}
	// the same key twice is not two keys: the supervisor of both halves in
	// one container hands its child what it read from the file
	if stated := os.Getenv("BORGO_INTERNAL_KEY"); stated != "" && !keysEqual(stated, key) {
		return refuse("BORGO_INTERNAL_KEY is set as well and the two differ - both cannot be the key: unset one")
	}
	return key, nil
}
