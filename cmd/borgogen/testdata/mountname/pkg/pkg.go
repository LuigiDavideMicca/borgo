package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("other")
	m.Handle("GET /x", func(w http.ResponseWriter, r *http.Request) {})
}
