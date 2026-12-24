package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsunread/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsunread/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
