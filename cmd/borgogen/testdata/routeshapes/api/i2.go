package api

import (
	"errors"
	"github.com/LuigiDavideMicca/borgo/v2"
	"log"
	"net/http"
)

type Draft struct {
	Kept bool `json:"kept"`
}

func validate(r *http.Request) error { return borgo.Invalid{"name": "required"} }

//borgo:route PUT /api/i2-draft
func i2(w http.ResponseWriter, r *http.Request) {
	var inv borgo.Invalid
	if errors.As(validate(r), &inv) {
		log.Print("saved as a draft: ", inv.Error())
		borgo.JSON(w, 202, Draft{true})
		return
	}
	borgo.JSON(w, 200, Thing{})
}
