package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type SiteAnswer struct {
	Site   string `json:"site"`
	Origin string `json:"origin"`
}

// the site the front decided: on the public port from the Host, and for a
// loader's call, the site of the loader's page
//
//borgo:route GET /api/site
func SiteHandler(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, SiteAnswer{Site: borgo.Site(r), Origin: borgo.SiteOrigin(r)})
}

type Dropped struct {
	Error string `json:"error"`
}

// drops every shared copy of one site: the tag every shared answer of a site
// carries. A GET because this is a fixture the spec drives with fetch; an app
// guards such a route
//
//borgo:route GET /api/drop-site
func DropSite(w http.ResponseWriter, r *http.Request) {
	answer := Dropped{}
	if err := borgo.RevalidateTag("site:" + r.URL.Query().Get("site")); err != nil {
		answer.Error = err.Error()
	}
	borgo.JSON(w, http.StatusOK, answer)
}
