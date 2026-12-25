package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsrows/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsrows/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
