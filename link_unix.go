//go:build !windows

package borgo

import (
	"fmt"
	"net"
	"os"
	"sync"
	"syscall"
)

func linkSupportedHere() bool { return true }

const socketsAreIrregular = false

// linkDirRefusal refuses a directory group or others can write to: whoever
// creates a file there can put a socket of their own where a half expects
// the other's, and be handed the key with the first request.
func platformLinkDirRefusal(dir string, info os.FileInfo) error {
	// and one that is another user's: its owner can replace what is in it,
	// whatever the mode
	if st, ok := info.Sys().(*syscall.Stat_t); ok && !linkOwnerAllowed(int(st.Uid), os.Geteuid()) {
		return fmt.Errorf("borgo: BORGO_LINK_DIR: %s belongs to uid %d, and this process runs as uid %d: the owner of the directory can replace the sockets in it. chown it to the user both halves run as, or to root [BORGO_E3121]", dir, st.Uid, os.Geteuid())
	}
	if info.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("borgo: BORGO_LINK_DIR: %s is writable by group or others (mode %04o): whoever can create a file there can stand in for either half. chmod 700, owned by the user both halves run as [BORGO_E3121]", dir, info.Mode().Perm())
	}
	return nil
}

var umaskMu sync.Mutex

const errConnRefused = syscall.ECONNREFUSED

// listenOwnerOnly binds a unix socket that is 0600 from the moment it
// exists: bind creates the file with the mode the umask leaves, and a chmod
// afterwards would leave a moment in which another user connects. The umask
// is the process's, so it is narrowed for the length of the bind alone, at
// boot, before anything is served.
func listenOwnerOnly(path string) (net.Listener, error) {
	umaskMu.Lock()
	old := syscall.Umask(0o177)
	ln, err := net.Listen("unix", path)
	syscall.Umask(old)
	umaskMu.Unlock()
	if err != nil {
		return nil, err
	}
	// and said outright, whatever the umask was thought to be
	if err := os.Chmod(path, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
}
