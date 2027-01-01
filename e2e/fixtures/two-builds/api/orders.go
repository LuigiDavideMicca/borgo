package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type line struct {
	Name string `json:"name" check:"required"`
}

type order struct {
	Email string `json:"email" check:"required,email"`
	Note  string `json:"note" check:"max=10"`
	Lines []line `json:"lines" check:"max=3"`
}

type placed struct {
	Email string `json:"email"`
}

//borgo:route POST /api/orders
func place(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[order](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, placed{Email: form.Email})
}
