// Package api holds one route for each place the analysis used to stop:
// the ones it follows since 2.0, and the ones it names.
package api

import (
	"encoding/json"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/blindspots/reply"
)

type Stored struct {
	N int `json:"n"`
}

// an encoder kept in a variable
//
//borgo:route GET /api/stored
func stored(w http.ResponseWriter, r *http.Request) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(Stored{N: 1})
}

// a method of another package, on a value that holds the writer
//
//borgo:route GET /api/holder
func holder(w http.ResponseWriter, r *http.Request) {
	reply.To(w).Thing("one")
}

var things = &reply.Service{}

// a method of another package that takes the writer
//
//borgo:route GET /api/method
func method(w http.ResponseWriter, r *http.Request) {
	things.List(w, r)
}

// converted to any in the call: the type is the value's
//
//borgo:route GET /api/converted
func converted(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, any(Stored{N: 2}))
}

// an any from somewhere else: only the run knows
//
//borgo:route GET /api/dynamic
func dynamic(w http.ResponseWriter, r *http.Request) {
	var v any = Stored{}
	if r.URL.Query().Has("x") {
		v = "x"
	}
	borgo.JSON(w, http.StatusOK, v)
}

type renderer interface {
	Render(w http.ResponseWriter)
}

type plain struct{}

func (plain) Render(w http.ResponseWriter) { borgo.JSON(w, http.StatusOK, Stored{}) }

var chosen renderer = plain{}

// through an interface
//
//borgo:route GET /api/iface
func iface(w http.ResponseWriter, r *http.Request) {
	chosen.Render(w)
}

var respond = func(w http.ResponseWriter) { borgo.JSON(w, http.StatusOK, Stored{}) }

// through a function value
//
//borgo:route GET /api/value
func value(w http.ResponseWriter, r *http.Request) {
	respond(w)
}

// a closure of the handler's own is read in place, and says nothing
//
//borgo:route GET /api/closure
func closure(w http.ResponseWriter, r *http.Request) {
	send := func(w http.ResponseWriter) { borgo.JSON(w, http.StatusOK, Stored{}) }
	send(w)
}
