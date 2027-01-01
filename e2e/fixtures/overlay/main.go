package main

import "github.com/LuigiDavideMicca/borgo/v2"

// no api of its own: the front, the page cache, /_vitals and /metrics
func main() {
	borgo.Serve()
}
