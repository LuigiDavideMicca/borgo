package main

import (
	"github.com/LuigiDavideMicca/borgo"

	_ "authzapp/api"
)

func main() {
	borgo.Serve()
}
