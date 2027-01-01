package h1

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/deepresp/h2"
)

type ROne struct {
	N int `json:"n"`
}

func One(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, ROne{})
	h2.Two(w, r)
}
