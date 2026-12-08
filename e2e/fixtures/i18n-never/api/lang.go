package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo"
)

type Lang struct {
	Lang string `json:"lang"`
}

//borgo:route GET /api/lang
func LangHandler(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Lang{Lang: borgo.Language(r)})
}
