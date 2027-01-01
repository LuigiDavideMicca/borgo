package pkg

import "github.com/LuigiDavideMicca/borgo/v2"

//borgo:package my
func Mount(m *borgo.Mounter) {
	m.Package("my")
}
