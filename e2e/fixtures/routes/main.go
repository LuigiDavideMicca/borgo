package main

import "github.com/LuigiDavideMicca/borgo/v2"

// no api of its own: the front and the render service, as an app has them
func main() {
	borgo.Serve()
}
