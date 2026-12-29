package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Pong struct {
	Ok bool `json:"ok"`
}

//borgo:route GET /api/ping
func Ping(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Pong{Ok: true})
}
