//go:build !windows

package migrate

import (
	"os"
	"syscall"
)

// the signals that end a process and can be answered
var endSignals = []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}
