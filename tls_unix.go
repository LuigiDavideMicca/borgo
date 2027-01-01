//go:build !windows

package borgo

import (
	"fmt"
	"os"
)

// keyFileRefusal refuses a private key that others on the machine can read:
// the file's own mode, through a symlink to the file it reaches. Checked at
// boot and again at every reload.
func keyFileRefusal(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("borgo: BORGO_TLS_KEY: %v [BORGO_E3111]", err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("borgo: BORGO_TLS_KEY=%q is not a file [BORGO_E3111]", path)
	}
	if perm := info.Mode().Perm(); perm&0o077 != 0 {
		return fmt.Errorf("borgo: BORGO_TLS_KEY=%q has mode %04o: a private key readable by its group or by others is read by every process of theirs. chmod 600 it, owned by the user borgo runs as (a secret mounted by docker or kubernetes takes a mode: 0400) [BORGO_E3112]", path, perm)
	}
	return nil
}
