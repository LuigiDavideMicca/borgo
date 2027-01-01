package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountloose/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountloose/pkg"
)

func main() {
	m := borgo.Under("/api/pkg")
	pkg.Mount(m)
	borgo.Serve()
}
