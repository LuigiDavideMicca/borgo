//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly

package borgo

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

// lockSocket takes the lock beside a socket of the link: an exclusive flock
// on <socket>.lock, never waited for. The lock belongs to the open file, so
// it is gone when the process is, however it ended - no stale lock to read.
// The file itself stays: removing it would let a third starter lock a new
// file of the same name beside a holder of the old one.
func lockSocket(path string) (*os.File, error) {
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, fmt.Errorf("borgo: the lock of %s cannot be opened: %v [BORGO_E3123]", path, pathless(err))
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, fmt.Errorf("borgo: %s is held by another process, which is serving on it or starting to: two of the same half cannot share one BORGO_LINK_DIR [BORGO_E3123]", path)
		}
		return nil, fmt.Errorf("borgo: the lock of %s cannot be taken: %v [BORGO_E3123]", path, err)
	}
	return lock, nil
}
