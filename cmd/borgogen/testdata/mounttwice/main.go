package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mounttwice/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mounttwice/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	pkg.Mount(borgo.Under("/api/again"))
	borgo.Serve()
}
