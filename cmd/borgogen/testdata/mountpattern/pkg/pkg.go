package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo"
)

func pattern() string { return "GET /x" }

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle(pattern(), func(w http.ResponseWriter, r *http.Request) {})
}
