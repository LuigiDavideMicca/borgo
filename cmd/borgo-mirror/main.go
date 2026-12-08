// Command borgo-mirror is a borgo mirror with no app in it: the front of a
// borgo app run on a second server, keeping what the origin shares and
// forwarding the rest to it. It reads the same variables as the app's own
// binary started as a mirror (BORGO_MIRROR_OF, BORGO_MIRROR_KEY,
// BORGO_MIRROR_SITE...); see docs/mirror.md. Provisional.
//
//	go install github.com/LuigiDavideMicca/borgo/cmd/borgo-mirror@latest
package main

import (
	"log"
	"os"

	"github.com/LuigiDavideMicca/borgo"
)

func main() {
	if os.Getenv("BORGO_MIRROR_OF") == "" {
		log.Fatal("borgo-mirror: BORGO_MIRROR_OF is not set: name the origin this mirrors, https://origin.example.com (docs/mirror.md)")
	}
	borgo.Serve()
}
