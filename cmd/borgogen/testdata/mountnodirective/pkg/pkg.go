package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle("GET /x", func(w http.ResponseWriter, r *http.Request) {})
}
