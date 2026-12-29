package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Me struct{}

//borgo:route POST /api/paid cross-site
func paid(w http.ResponseWriter, r *http.Request) {
	if _, ok := borgo.GetSession[Me](r); !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
}
