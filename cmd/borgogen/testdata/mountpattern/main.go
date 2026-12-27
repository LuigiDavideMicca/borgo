package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountpattern/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountpattern/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	borgo.Serve()
}
