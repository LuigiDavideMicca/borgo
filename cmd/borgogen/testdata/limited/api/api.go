// Package api holds routes that declare a limit on their directive.
package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Sent struct {
	ID int `json:"id"`
}

type Letter struct {
	Text string `json:"text"`
}

// by the client's address, in this process's memory
//
//borgo:route POST /api/contact limit=5/1m
func contact(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.Bind[Letter](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusAccepted, Sent{ID: len(form.Text)})
}

func bySession(r *http.Request) string {
	me, ok := borgo.GetSession[struct{ Name string }](r)
	if !ok {
		return borgo.ByClient(r)
	}
	return me.Name
}

var limits borgo.LimitStore = borgo.NewMemoryLimitStore()

// counted by a key of the app's, in a store every instance shares
//
//borgo:route POST /api/export/{kind} store=limits limit=3/1h30m by=bySession
func export(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Sent{})
}

// a limit and other sites: the attributes in either order
//
//borgo:route POST /api/paid limit=100/1s cross-site
func paid(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

//borgo:route GET /api/free
func free(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Sent{})
}
