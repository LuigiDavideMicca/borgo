package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// Hello is what the app's own route answers.
type Hello struct {
	Greeting string `json:"greeting"`
}

// a route of the app's own, beside the package's: no middleware of a
// package stands in front of it
func init() {
	borgo.Handle("GET /api/hello", hello)
}

func hello(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Hello{Greeting: "hello"})
}
