//go:build !windows

package migrate

import (
	"os"
	"syscall"
)

// the signals that end a process and can be answered
var endSignals = []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}

// raise gives sig back to the process once this package no longer listens
// for it: with no handler of the app's, the process ends as the signal says
func raise(sig os.Signal) {
	if s, ok := sig.(syscall.Signal); ok {
		syscall.Kill(syscall.Getpid(), s)
	}
}
