package pkg

import (
	"context"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.HandleExport("Total", borgo.Export0(func(context.Context) (int, error) { return 1, nil }))
}
