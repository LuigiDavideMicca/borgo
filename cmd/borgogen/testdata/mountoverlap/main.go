package main

import (
	"github.com/LuigiDavideMicca/borgo"
	_ "github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountoverlap/api"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountoverlap/pkg"
	"github.com/LuigiDavideMicca/borgo/cmd/borgogen/testdata/mountoverlap/pkgcms"
)

func main() {
	pkg.Mount(borgo.Under("/api/pkg"))
	pkgcms.Mount(borgo.Under("/api/cms"))
	borgo.Serve()
}
