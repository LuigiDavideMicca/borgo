package borgo

import (
	"net"
	"os"
)

// a mode says nothing about who opens a file here: the link is refused, and
// the loopback ports join the halves (link.go)
func linkSupportedHere() bool { return false }

// an AF_UNIX socket file is a reparse point, which Stat reports as irregular
const socketsAreIrregular = true

func platformLinkDirRefusal(string, os.FileInfo) error { return nil }

func platformLinkPeerRefusal(string, net.Conn) error { return nil }

// reached by the tests alone, which switch the link on to drive the listener
func listenOwnerOnly(path string) (net.Listener, error) { return net.Listen("unix", path) }
