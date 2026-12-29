package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:route GET /api/a
func A(w http.ResponseWriter, r *http.Request) {
	borgo.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
