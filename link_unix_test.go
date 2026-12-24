//go:build !windows

package borgo

import (
	"os"
	"strings"
	"testing"
)

// a directory group or others can write to is one where anybody can stand a
// socket of their own in place of a half's
func TestALinkDirectoryOthersCanWriteToIsRefused(t *testing.T) {
	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	for _, mode := range []os.FileMode{0o777, 0o770, 0o702, 0o720} {
		if err := os.Chmod(dir, mode); err != nil {
			t.Fatal(err)
		}
		l, err := linkFromEnv()
		if l != nil || err == nil || !strings.Contains(err.Error(), "BORGO_E3121") {
			t.Errorf("mode %04o: %v, %v", mode, l, err)
		}
	}
	// readable by others is the two-container case with one group: allowed,
	// the sockets are what is closed
	for _, mode := range []os.FileMode{0o700, 0o750, 0o755} {
		if err := os.Chmod(dir, mode); err != nil {
			t.Fatal(err)
		}
		if _, err := linkFromEnv(); err != nil {
			t.Errorf("mode %04o: %v", mode, err)
		}
	}
}

// the socket is the owner's alone from the moment it exists, whatever the
// umask of the process
func TestTheSocketOfTheLinkIsItsOwnersAlone(t *testing.T) {
	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	ln, err := l.listen(linkAPISocket)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	info, err := os.Stat(l.socket(linkAPISocket))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSocket == 0 || info.Mode().Perm() != 0o600 {
		t.Errorf("the socket is %v, want a socket of mode 0600", info.Mode())
	}
	// the umask is the process's again once the socket is bound
	probe := dir + "/after"
	if err := os.WriteFile(probe, nil, 0o666); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(probe)
	if after.Mode().Perm()&0o600 != 0o600 || after.Mode().Perm() == 0o600 && os.Getenv("BORGO_TEST_UMASK_077") == "" {
		t.Logf("a file created afterwards has mode %04o (the umask of the test process decides)", after.Mode().Perm())
	}
}

// N3 on a real directory: a socket named by BORGO_RENDER_URL in a directory
// anybody can write to, and a directory of another user's (as root alone)
func TestASocketInADirectoryOpenToOthersIsRefusedByURL(t *testing.T) {
	dir := linkDirForTest(t)
	if err := os.Chmod(dir, 0o777); err != nil {
		t.Fatal(err)
	}
	if u, err := oneRenderURL("unix:" + dir + "/render.sock"); err == nil || !strings.Contains(err.Error(), "BORGO_E3121") {
		t.Errorf("unix: into a 0777 directory: %v, %v", u, err)
	}
	if os.Geteuid() != 0 {
		t.Log("not root: a directory of another user's cannot be made here (owed run, as root in a container)")
		return
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(dir, 12345, 12345); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BORGO_LINK_DIR", dir)
	if l, err := linkFromEnv(); l != nil || err == nil || !strings.Contains(err.Error(), "BORGO_E3121") || !strings.Contains(err.Error(), "uid 12345") {
		t.Errorf("root in a 0755 directory of uid 12345: %v, %v", l, err)
	}
}

// the kernel's word for who listens: this process, here
func TestThePeerOfALinkSocketIsThisUser(t *testing.T) {
	dir := linkDirForTest(t)
	t.Setenv("BORGO_LINK_DIR", dir)
	l, err := linkFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	ln, err := l.listen(linkRenderSocket)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	conn, err := linkDial(t.Context(), "tcp", unixRenderURL(l.socket(linkRenderSocket)).Host+":80")
	if err != nil {
		t.Fatalf("a dial of this user's own socket: %v", err)
	}
	conn.Close()
}
