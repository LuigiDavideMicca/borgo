package pkg

import "github.com/LuigiDavideMicca/borgo"

//borgo:package migrate
func Mount(m *borgo.Mounter) {
	m.Package("migrate")
}
