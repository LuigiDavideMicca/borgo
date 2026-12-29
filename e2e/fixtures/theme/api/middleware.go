package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// the setting of whoever is signed in, read from their session in a real
// app; here the cookie "account" stands in for the session
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if account, err := r.Cookie("account"); err == nil {
			r = borgo.SetTheme(r, account.Value, "density=compact")
		}
		next.ServeHTTP(w, r)
	})
}
