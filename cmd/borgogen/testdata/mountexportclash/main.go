package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountexportclash/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountexportclash/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
