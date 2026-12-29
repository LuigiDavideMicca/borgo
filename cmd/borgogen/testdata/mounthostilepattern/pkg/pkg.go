package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle("GET /x\x1b[2J\"`${process.exit()}", func(w http.ResponseWriter, r *http.Request) {})
}
