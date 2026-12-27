package pkg

import (
	"context"
	"io"

	"github.com/LuigiDavideMicca/borgo"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Command("prune\x1b[2J", func(context.Context, []string, io.Writer) int { return 0 })
}
