package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountmigrationsforeign/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountmigrationsforeign/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
