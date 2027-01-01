package api

import (
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Sent struct {
	OK bool `json:"ok"`
}

// guarded is a wrapper of the app's own: what it returns is a value, and no
// function a generator can read
func guarded(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if allowed(w, r) {
			next(w, r)
		}
	}
}

func allowed(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Key") == "" {
		borgo.JSON(w, http.StatusForbidden, map[string]string{"error": "no"})
		return false
	}
	return true
}

func send(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Sent{OK: true})
}

//borgo:route POST /api/ignored
var Ignored = guarded(send)

var (
	//borgo:route POST /api/ignored-too
	IgnoredToo = guarded(send)
)

var sendLimit = borgo.Limit(5, 10*time.Minute, nil)

func init() {
	borgo.Handle("POST /api/limited", sendLimit(send))
	borgo.HandleCrossSite("POST /api/hook", sendLimit(send))
	borgo.Handle("/api/any", guarded(send))
}

// what the warnings tell a person to write, and it is typed

//borgo:route POST /api/limited-typed limit=5/10m
func LimitedTyped(w http.ResponseWriter, r *http.Request) { send(w, r) }

//borgo:route POST /api/guarded-typed
func GuardedTyped(w http.ResponseWriter, r *http.Request) {
	if !allowed(w, r) {
		return
	}
	send(w, r)
}
