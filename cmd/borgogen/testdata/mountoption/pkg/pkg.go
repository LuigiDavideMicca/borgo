package pkg

import "github.com/LuigiDavideMicca/borgo/v2"

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
}
