package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"

	_ "tenantsfixture/api"
)

func main() {
	borgo.Serve()
}
