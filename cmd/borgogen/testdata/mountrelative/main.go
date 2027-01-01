package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountrelative/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountrelative/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
