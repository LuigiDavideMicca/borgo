package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Hello struct {
	Greeting string `json:"greeting"`
}

func init() {
	borgo.Handle("GET /api/hello", hello)
}

func hello(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Hello{Greeting: "hello"})
}
