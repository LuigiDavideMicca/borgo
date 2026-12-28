package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// a signed-in user's setting, read from their session in a real app; here
// the header the spec sends stands in for the session
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if setting := r.Header.Get("X-Test-Setting"); setting != "" {
			r = borgo.SetLanguage(r, setting)
		}
		next.ServeHTTP(w, r)
	})
}
