package pkg

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:package pkg
func Mount(m *borgo.Mounter) {
	m.Package("pkg")
	m.Handle("GET /x", func(w http.ResponseWriter, r *http.Request) {})
}

//borgo:permit-each
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) { return nil, nil }
