package pkg

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

func pattern() string { return "GET /x" }

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle(pattern(), func(w http.ResponseWriter, r *http.Request) {})
}
