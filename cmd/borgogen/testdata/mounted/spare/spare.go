// Package spare is imported by the app and never mounted.
package spare

import "github.com/LuigiDavideMicca/borgo/v2"

//borgo:package spare
func Mount(m *borgo.Mounter) {
	m.Package("spare")
}
