package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountcomputedkind/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountcomputedkind/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
