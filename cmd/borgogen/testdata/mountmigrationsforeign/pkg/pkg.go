package pkg

import (
	"embed"
	"io/fs"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//go:embed migrations/*.sql
var files embed.FS

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	sub, _ := fs.Sub(files, "migrations")
	m.Migrations(sub)
}
