package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountoption/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mountoption/pkg"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg", options()...))
	borgo.Serve()
}

func options() []borgo.MountOption { return []borgo.MountOption{borgo.ReadyAdvisory()} }
