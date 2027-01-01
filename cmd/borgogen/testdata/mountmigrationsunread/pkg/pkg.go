package pkg

import (
	"os"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Migrations(os.DirFS("migrations"))
}
