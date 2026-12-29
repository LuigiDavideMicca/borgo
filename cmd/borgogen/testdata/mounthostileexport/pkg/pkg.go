package pkg

import (
	"context"

	"github.com/LuigiDavideMicca/borgo/v2"
)

func total(ctx context.Context) (int, error) { return 0, nil }

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.HandleExport("Total\"]);alert(1);//", borgo.Export0(total))
}
