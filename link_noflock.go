//go:build !windows && !linux && !darwin && !freebsd && !netbsd && !openbsd && !dragonfly

package borgo

import "os"

// no flock in package syscall here (solaris, aix): the socket is claimed by
// the probe alone, and two starters at the same moment are not kept apart
func lockSocket(string) (*os.File, error) { return nil, nil }
