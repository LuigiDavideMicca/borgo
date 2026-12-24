package borgo

import (
	"errors"
	"net"
)

// no service manager hands a process a socket by descriptor here
const inheritSupported = false

func startedBy(int) bool { return false }

func handedSocket(uintptr) (net.Listener, error) {
	return nil, errors.New("borgo: a socket cannot be handed to a process on this system [BORGO_E3130]")
}
