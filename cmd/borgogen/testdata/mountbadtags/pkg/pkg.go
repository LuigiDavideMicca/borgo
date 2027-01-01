package pkg

import (
	"context"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type note struct {
	Text string `json:"text" check:"requird"`
}

func save(ctx context.Context, n note) (int, error) { return 0, nil }

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.HandleExport("Save", borgo.Export1(save))
}
