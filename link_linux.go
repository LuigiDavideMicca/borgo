package borgo

import (
	"errors"
	"fmt"
	"net"
	"os"
	"syscall"
)

// platformLinkPeerRefusal asks the kernel who is at the other end of a
// connection of the link (SO_PEERCRED): the credentials of the process that
// called listen, which no file mode and no rename can forge. The peer is
// this process's user or the connection is closed with nothing sent.
func platformLinkPeerRefusal(path string, conn net.Conn) error {
	unix, ok := conn.(*net.UnixConn)
	if !ok {
		return errors.New("not a unix connection")
	}
	raw, err := unix.SyscallConn()
	if err != nil {
		return err
	}
	var cred *syscall.Ucred
	var credErr error
	if err := raw.Control(func(fd uintptr) {
		cred, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return err
	}
	if credErr != nil {
		return fmt.Errorf("the peer's credentials cannot be read: %w", credErr)
	}
	if !linkPeerAllowed(int(cred.Uid), os.Geteuid()) {
		return fmt.Errorf("the process listening is uid %d (pid %d), and this one is uid %d", cred.Uid, cred.Pid, os.Geteuid())
	}
	return nil
}
