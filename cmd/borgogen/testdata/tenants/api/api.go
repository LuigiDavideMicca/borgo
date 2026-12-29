package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Brand struct {
	Name  string  `json:"name"`
	Owner *string `json:"owner,omitempty"`
}

type Keys struct {
	Billing string
}

//borgo:tenant
func ByHost(ctx context.Context, host string) (borgo.Tenant[Brand, Keys], error) {
	return borgo.Tenant[Brand, Keys]{}, borgo.ErrNoTenant
}

//borgo:tenant-by-id
func ByID(ctx context.Context, id string) (borgo.Tenant[Brand, Keys], error) {
	return borgo.Tenant[Brand, Keys]{}, borgo.ErrNoTenant
}

type Moved struct {
	ID int `json:"id"`
}

//borgo:route POST /api/move
func Move(w http.ResponseWriter, r *http.Request) {
	borgo.PushIn(r.Context(), "orders", "moved", Moved{ID: 1})
	borgo.JSON(w, http.StatusOK, Moved{ID: 1})
}
