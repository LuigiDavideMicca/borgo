package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountreserved/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountreserved/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
