package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Order struct {
	Email string `json:"email"`
	Seats int    `json:"seats"`
}

func (o Order) Validate() error { return nil }

type Placed struct {
	ID int64 `json:"id"`
}

func init() {
	// a form that judges itself is a request type like any other
	borgo.Handle("POST /api/orders", func(w http.ResponseWriter, r *http.Request) {
		order, err := borgo.BindValid[Order](r)
		if err != nil {
			borgo.BindError(w, err)
			return
		}
		_ = order
		borgo.JSON(w, http.StatusCreated, Placed{ID: 1})
	})
}
