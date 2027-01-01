package pkg

import (
	"context"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

func later() jobs.Kind {
	return jobs.Kind{Name: "later", Run: func(context.Context, jobs.Job) error { return nil }}
}

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Jobs(nil, later())
}
