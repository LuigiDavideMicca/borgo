package main

import (
	"github.com/LuigiDavideMicca/borgo"

	_ "tenantsfixture/api"
)

func main() {
	borgo.Serve()
}
