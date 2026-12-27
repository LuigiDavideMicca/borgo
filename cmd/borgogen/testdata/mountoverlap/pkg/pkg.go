package pkg

import "github.com/LuigiDavideMicca/borgo"

//borgo:package my
func Mount(m *borgo.Mounter) {
	m.Package("my")
}
