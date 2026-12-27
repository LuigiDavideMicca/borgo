package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountcomputed/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountcomputed/pkg"
)

func place() string { return "/api/pkg" }

func main() {
	pkg.Mount(borgo.Under(place()))
	borgo.Serve()
}
