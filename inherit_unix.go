//go:build !windows

package borgo

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
)

const inheritSupported = true

// startedBy reports whether pid is an ancestor of this process, by the
// parent each process names in /proc. Where there is no /proc there is no
// systemd either, and the answer is no.
func startedBy(pid int) bool {
	at := os.Getppid()
	for hops := 0; hops < 8 && at > 1; hops++ {
		if at == pid {
			return true
		}
		stat, err := os.ReadFile("/proc/" + strconv.Itoa(at) + "/stat")
		if err != nil {
			return false
		}
		// "pid (comm) state ppid ...": comm may hold spaces and parentheses
		rest := string(stat)
		if i := strings.LastIndexByte(rest, ')'); i >= 0 {
			rest = rest[i+1:]
		}
		fields := strings.Fields(rest)
		if len(fields) < 2 {
			return false
		}
		if at, err = strconv.Atoi(fields[1]); err != nil {
			return false
		}
	}
	return at == pid && pid > 1
}

// handedSocket makes a listener of descriptor fd after looking at what it
// is. The variables only say a socket was handed over; a descriptor is used
// as the public port only when it is a socket, a stream socket, of the
// internet family, and listening - anything else is a file, a pipe or
// somebody's connection that happens to have the number.
func handedSocket(fd uintptr) (net.Listener, error) {
	refuse := func(what string) (net.Listener, error) {
		return nil, fmt.Errorf("borgo: LISTEN_FDS says descriptor %d is a socket to serve on, and it is %s: nothing is served on it. The .socket unit wants one ListenStream= with a tcp port [BORGO_E3132]", fd, what)
	}
	var st syscall.Stat_t
	if err := syscall.Fstat(int(fd), &st); err != nil {
		return refuse("not an open descriptor (" + err.Error() + ")")
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
		return refuse("not a socket")
	}
	if kind, err := syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_TYPE); err != nil || kind != syscall.SOCK_STREAM {
		return refuse("not a stream socket")
	}
	sa, err := syscall.Getsockname(int(fd))
	if err != nil {
		return refuse("a socket with no address (" + err.Error() + ")")
	}
	switch sa.(type) {
	case *syscall.SockaddrInet4, *syscall.SockaddrInet6:
	default:
		return refuse("not a tcp socket")
	}
	if listening, err := syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_ACCEPTCONN); err != nil || listening == 0 {
		return refuse("a socket that is not listening")
	}
	// not for whatever this process starts
	syscall.CloseOnExec(int(fd))
	file := os.NewFile(fd, "handed socket")
	// FileListener serves a duplicate; the descriptor itself is closed, so
	// that leaving the listener leaves the socket
	ln, err := net.FileListener(file)
	file.Close()
	if err != nil {
		return refuse("not a socket a listener can be made of (" + err.Error() + ")")
	}
	return ln, nil
}
