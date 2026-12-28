package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Where struct {
	Country string `json:"country"`
}

// the visitor's country as the front decided it: on the public port for a
// browser's own call, and for a loader's call the country of the page request
// it belongs to
//
//borgo:route GET /api/country
func CountryHandler(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Where{Country: borgo.Country(r)})
}
