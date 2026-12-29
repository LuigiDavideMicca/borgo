package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package Pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle("GET /x", func(w http.ResponseWriter, r *http.Request) {})
}
