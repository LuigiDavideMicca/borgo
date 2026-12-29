package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// a session written by hand, and no route borgogen mounts
func Login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, "ada", 0); err != nil {
		http.Error(w, "no", http.StatusInternalServerError)
	}
}
