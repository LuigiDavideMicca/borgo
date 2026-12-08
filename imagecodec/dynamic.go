//go:build !nodynamic

package imagecodec

import (
	"log"
	"runtime"
)

// built without -tags nodynamic: on linux and macOS the codecs' libraries
// would use a libavif or libwebp of the host when one is installed, and the
// binary is linked to the C library to look for them
func warnDynamic() {
	if runtime.GOOS == "linux" || runtime.GOOS == "darwin" || runtime.GOOS == "freebsd" {
		log.Print("borgo/imagecodec: built without -tags nodynamic - this binary is linked to the C library and uses a libavif or libwebp of the host when one is installed; borgo build passes the tag")
	}
}
