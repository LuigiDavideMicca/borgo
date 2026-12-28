package pkgcms

import "github.com/LuigiDavideMicca/borgo/v2"

//borgo:package my-cms
func Mount(m *borgo.Mounter) {
	m.Package("my-cms")
}
