package borgo

import (
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// A restart that refuses nobody. Under systemd's socket activation the
// public socket is systemd's, not the process's: it is opened by a .socket
// unit, handed to the service as descriptor 3 (LISTEN_FDS=1, LISTEN_PID the
// service's pid), and stays open across a restart, so connections that
// arrive while no process is up wait in its queue instead of being refused.
// The front serves on that socket in place of calling net.Listen.
//
// docs/design/front-http2-tls-split.md, option A.

// the first descriptor systemd hands over (SD_LISTEN_FDS_START)
const inheritedFD = 3

// inheritedLeaveWait is how long a server on a handed socket goes on serving
// after it closed its copy of the listener and before Shutdown: a connection
// accepted a moment before would otherwise be closed unanswered when its
// request is read a moment after (measured in the design note: 1-7 failed
// requests per restart without the wait, none in five runs with it).
var inheritedLeaveWait = 100 * time.Millisecond

// handedSocketAsked reads LISTEN_FDS and LISTEN_PID: false when no socket is
// handed over, true when one is and it is this process's, a refusal for
// anything else. A descriptor that was handed to another process is never
// used: LISTEN_FDS left in the environment of a shell, or inherited by a
// process systemd did not start, names a descriptor that is something else
// here. The socket is this process's when LISTEN_PID is its own pid, or when
// it is the pid of its parent and that parent says, in BORGO_PARENT_PID,
// that it is the supervisor handing the socket on: borgo start, which was
// handed it by systemd, rewrites LISTEN_PID to itself for the front it
// starts and for nothing else it starts. No further ancestor counts.
func handedSocketAsked(fds, pid string, me, parent int, supervisor string) (bool, error) {
	if fds == "" {
		return false, nil
	}
	n, err := strconv.Atoi(fds)
	if err != nil || n < 0 {
		return false, fmt.Errorf("borgo: LISTEN_FDS: invalid value %q (want the number of sockets systemd handed over; unset means the port is opened here) [BORGO_E3130]", fds)
	}
	if n == 0 {
		return false, nil
	}
	if n > 1 {
		return false, fmt.Errorf("borgo: LISTEN_FDS=%d: borgo has one public port and serves one handed socket. Leave one ListenStream= in the .socket unit [BORGO_E3130]", n)
	}
	named, err := strconv.Atoi(pid)
	if err != nil {
		return false, fmt.Errorf("borgo: LISTEN_FDS is set and LISTEN_PID is %q, not a process: the socket cannot be told to be this process's, and is not used. Unset both to open the port here [BORGO_E3131]", pid)
	}
	handedOn := named == parent && supervisor == strconv.Itoa(named)
	if named != me && !handedOn {
		return false, fmt.Errorf("borgo: LISTEN_FDS is set for process %d, and this is process %d, which that one did not start as its front: descriptor %d here may be anything, and is not used. Unset LISTEN_FDS and LISTEN_PID to open the port here [BORGO_E3131]", named, me, inheritedFD)
	}
	return true, nil
}

// inheritEnvRefusal is what CheckEnv says of the two variables
func inheritEnvRefusal() error {
	asked, err := handedSocketAsked(os.Getenv("LISTEN_FDS"), os.Getenv("LISTEN_PID"), os.Getpid(), os.Getppid(), os.Getenv("BORGO_PARENT_PID"))
	if err != nil {
		return err
	}
	if asked && !inheritSupported {
		return errors.New("borgo: LISTEN_FDS is set, and a socket cannot be handed to a process on this system: unset LISTEN_FDS and LISTEN_PID, and the port is opened here [BORGO_E3130]")
	}
	return nil
}

var handedOnce sync.Mutex
var handedTaken bool

// handed is the socket this process serves and does not own, for the shutdown
var handed atomic.Pointer[handedListener]

// listenPublic is the listener of the public port: the socket systemd handed
// over when there is one, a socket of the process's own on addr otherwise.
// The handed socket is taken once: a second listener of the same process
// opens its own.
func listenPublic(addr string) (net.Listener, error) {
	if err := inheritEnvRefusal(); err != nil {
		return nil, err
	}
	asked, _ := handedSocketAsked(os.Getenv("LISTEN_FDS"), os.Getenv("LISTEN_PID"), os.Getpid(), os.Getppid(), os.Getenv("BORGO_PARENT_PID"))
	handedOnce.Lock()
	defer handedOnce.Unlock()
	if !asked || handedTaken {
		return net.Listen("tcp", addr)
	}
	ln, err := handedSocket(inheritedFD)
	if err != nil {
		return nil, err
	}
	handedTaken = true
	log.Printf("borgo: serving on the socket handed over by the service manager (%s, LISTEN_FDS): PORT and BORGO_HOST are not read, and a restart leaves the socket open", ln.Addr())
	h := &handedListener{Listener: ln, left: make(chan struct{}), done: make(chan struct{})}
	handed.Store(h)
	return h, nil
}

// handedListener is this process's copy of a socket that is not its own.
// Leaving it closes the copy and nothing else: the socket stays open in the
// service manager, and Serve goes on as if nothing happened until Shutdown,
// so the run is never reported as a listener that failed.
type handedListener struct {
	net.Listener
	left     chan struct{}
	done     chan struct{}
	leaveOne sync.Once
	closeOne sync.Once
}

func (h *handedListener) Accept() (net.Conn, error) {
	conn, err := h.Listener.Accept()
	if err != nil {
		select {
		case <-h.left:
			// left on purpose: the error is Shutdown's to give, when it
			// closes the listener for the server
			<-h.done
		default:
		}
	}
	return conn, err
}

func (h *handedListener) leave() {
	h.leaveOne.Do(func() {
		close(h.left)
		h.Listener.Close()
	})
}

func (h *handedListener) Close() error {
	h.leave()
	h.closeOne.Do(func() { close(h.done) })
	return nil
}

// leaveHanded is the first step of a shutdown: on a handed socket, close this
// process's copy and serve what was already accepted for a moment more. On a
// socket of the process's own it does nothing - closing that one early would
// refuse the connections that, on a handed socket, wait for the successor.
func leaveHanded(ln net.Listener) {
	h, ok := ln.(*handedListener)
	if !ok {
		return
	}
	select {
	case <-h.left:
		return
	default:
	}
	h.leave()
	time.Sleep(inheritedLeaveWait)
}
