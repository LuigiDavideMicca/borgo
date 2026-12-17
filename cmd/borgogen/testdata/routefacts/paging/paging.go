// Package paging is a helper of the app's own outside api/: it reads the
// query by the name each caller hands it.
package paging

import (
	"net/http"
	"strconv"
)

func Int(r *http.Request, name string, fallback int) int {
	if v, err := strconv.Atoi(r.URL.Query().Get(name)); err == nil {
		return v
	}
	return fallback
}
