package api

import (
	"net/http"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var asked atomic.Int64

type Count struct {
	Asked int64 `json:"asked"`
}

// a plain link: it changes something, and sends the visitor on
//
//borgo:route GET /api/sign
func Sign(w http.ResponseWriter, r *http.Request) {
	asked.Add(1)
	http.SetCookie(w, &http.Cookie{Name: "account", Value: "dark", Path: "/", SameSite: http.SameSiteLaxMode, HttpOnly: true, Secure: r.TLS != nil})
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

//borgo:route GET /api/asked
func Asked(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Count{Asked: asked.Load()})
}
