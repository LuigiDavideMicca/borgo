package api

import "net/http"

// everything under /w - and under /kw, where packages are mounted - is for whoever holds the cookie, and the front is
// where that is decided: before the page cache and the render service
var Matcher = []string{"/w/*", "/kw/*"}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := r.Cookie("user"); err != nil {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}
