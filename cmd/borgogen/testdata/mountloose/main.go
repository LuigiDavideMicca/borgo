package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountloose/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountloose/pkg"
)

func main() {
	m := borgo.Under("/api/pkg")
	pkg.Mount(m)
	borgo.Serve()
}
