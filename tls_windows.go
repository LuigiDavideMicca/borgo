package borgo

import (
	"fmt"
	"os"
)

// keyFileRefusal on windows checks that the key is a file and no more: the
// mode bits of a file say nothing there, and who may read it is an access
// list borgo does not judge. docs/security.md says so.
func keyFileRefusal(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("borgo: BORGO_TLS_KEY: %v [BORGO_E3111]", err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("borgo: BORGO_TLS_KEY=%q is not a file [BORGO_E3111]", path)
	}
	return nil
}
