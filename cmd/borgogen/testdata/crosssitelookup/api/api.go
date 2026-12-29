package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Me struct{ ID int }

func who(r *http.Request) string {
	_, ok := borgo.GetSession[Me](r)
	if !ok {
		return "guest"
	}
	return "user"
}

func init() {
	borgo.HandleCrossSite("POST /api/paid", func(w http.ResponseWriter, r *http.Request) {
		borgo.JSON(w, 200, who(r))
	})
}
