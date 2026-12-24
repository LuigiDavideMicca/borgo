package pkg

import "github.com/LuigiDavideMicca/borgo"

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
}
