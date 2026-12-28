package main

import "github.com/LuigiDavideMicca/borgo/v2"

// A site needs no api of its own: the go binary is the front - the port, the
// files of public/, the page cache - and the pages are rendered by bun behind
// it. The day the site needs a route of its own (a form, a counter), add a
// package api with a //borgo:route handler and import it here:
//
//	import _ "{{name}}/api"
func main() {
	borgo.Serve()
}
