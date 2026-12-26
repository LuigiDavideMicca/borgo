package pkgcms

import "github.com/LuigiDavideMicca/borgo"

//borgo:package my-cms
func Mount(m *borgo.Mounter) {
	m.Package("my-cms")
}
