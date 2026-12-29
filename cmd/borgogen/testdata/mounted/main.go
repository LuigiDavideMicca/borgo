package main

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted/api"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted/cms"
	_ "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/mounted/spare"
)

// the place of the package is a constant, wherever it is declared
const cmsAt = "/api/cms"

func main() {
	cms.Mount(borgo.Under(cmsAt, borgo.Over("GET /api/{section}/entries/{id}"), borgo.ReadyAdvisory()), cms.Options{Site: "test"})
	borgo.Serve()
}
