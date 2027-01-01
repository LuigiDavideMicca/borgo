package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounttwice/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounttwice/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	pkg.Mount(borgo.Under("/api/again"))
	borgo.Serve()
}
