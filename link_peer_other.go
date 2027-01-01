//go:build !windows && !linux

package borgo

import (
	"fmt"
	"net"
	"os"
	"syscall"
)

// platformLinkPeerRefusal, where the standard library reads no peer
// credentials (macOS and the BSDs have LOCAL_PEERCRED, outside package
// syscall): the owner of the socket file stands in for the peer. It is asked
// by path, so it does not see a file swapped between the dial and the stat;
// the directory's owner and mode are what keep others from swapping it.
func platformLinkPeerRefusal(path string, _ net.Conn) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok && !linkPeerAllowed(int(st.Uid), os.Geteuid()) {
		return fmt.Errorf("the socket file belongs to uid %d, and this process is uid %d", st.Uid, os.Geteuid())
	}
	return nil
}
