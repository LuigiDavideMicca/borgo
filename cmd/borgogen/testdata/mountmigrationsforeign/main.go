package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsforeign/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountmigrationsforeign/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
