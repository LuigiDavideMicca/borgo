package lib

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Status struct {
	Ready bool `json:"ready"`
}

func WriteStatus(w http.ResponseWriter) {
	borgo.JSON(w, http.StatusOK, Status{Ready: true})
}
