package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Paid struct {
	Order string `json:"order"`
}

// paid is where the payment page has the browser post its answer.
//
//borgo:route POST /api/paid cross-site
func paid(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Paid{Order: r.PostFormValue("order")})
}

//borgo:route POST /api/orders
func orders(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func acs(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func init() {
	borgo.HandleCrossSite("POST /api/saml/acs", acs)
}
