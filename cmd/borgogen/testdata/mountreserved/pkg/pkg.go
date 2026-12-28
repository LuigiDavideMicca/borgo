package pkg

import "github.com/LuigiDavideMicca/borgo/v2"

//borgo:package migrate
func Mount(m *borgo.Mounter) {
	m.Package("migrate")
}
