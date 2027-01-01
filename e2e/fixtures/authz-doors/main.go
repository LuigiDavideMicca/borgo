package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"

	_ "authzapp/api"
)

func main() {
	borgo.Serve()
}
