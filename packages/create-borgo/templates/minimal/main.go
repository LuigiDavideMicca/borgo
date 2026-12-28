package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"

	_ "{{name}}/api"
)

func main() {
	borgo.Serve()
}
