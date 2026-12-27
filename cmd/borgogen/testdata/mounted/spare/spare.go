// Package spare is imported by the app and never mounted.
package spare

import "github.com/LuigiDavideMicca/borgo"

//borgo:package spare
func Mount(m *borgo.Mounter) {
	m.Package("spare")
}
