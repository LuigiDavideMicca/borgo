// Package api holds one route of every way a handler refuses, for the
// errors member of ApiRoutes.
package api

import (
	"encoding/json"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/errortypes/forms"
)

type Thing struct {
	Name string `json:"name"`
}

type Refusal struct {
	Error string `json:"error"`
	Field string `json:"field,omitempty"`
}

type Conflict struct {
	With int `json:"with"`
}

func fail(w http.ResponseWriter, status int, message string) {
	borgo.JSON(w, status, Refusal{Error: message})
}

// a constant status in the call, one handed to a helper, borgo.Error, and
// text
//
//borgo:route GET /api/things/{id}
func get(w http.ResponseWriter, r *http.Request) {
	switch r.PathValue("id") {
	case "0":
		fail(w, http.StatusNotFound, "no such thing")
		return
	case "1":
		borgo.JSON(w, http.StatusConflict, Conflict{With: 2})
		return
	case "2":
		borgo.Error(w, http.StatusGone, Refusal{Error: "gone"})
		return
	case "3":
		http.Error(w, "teapot", http.StatusTeapot)
		return
	case "4":
		// two shapes under one status
		fail(w, http.StatusConflict, "also a conflict")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{Name: "one"})
}

type Invite struct {
	Email string `json:"email"`
}

func (f Invite) Validate() error {
	bad := borgo.Invalid{}
	if f.Email == "" {
		bad["email"] = "an address is needed"
	}
	return bad.OrNil()
}

// BindValid and BindError: 400, 413, 415 and the 422 of an Invalid
//
//borgo:route POST /api/invites
func invite(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[Invite](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, Thing{Name: form.Email})
}

// Bind without Validate: no 422
//
//borgo:route POST /api/things
func create(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.Bind[Thing](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, form)
}

type Picky struct {
	Name string `json:"name"`
}

func (f Picky) Validate() error {
	if f.Name == "admin" {
		return borgo.Refuse(http.StatusConflict, Conflict{With: 1})
	}
	return nil
}

// a Validate that answers with a Refuse: what BindError writes is its own
//
//borgo:route POST /api/picky
func picky(w http.ResponseWriter, r *http.Request) {
	if _, err := borgo.BindValid[Picky](r); err != nil {
		borgo.BindError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// a form of another package of the module: its Validate is read there
//
//borgo:route POST /api/elsewhere
func elsewhere(w http.ResponseWriter, r *http.Request) {
	if _, err := borgo.BindValid[forms.Elsewhere](r); err != nil {
		borgo.BindError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// a status written, then its body: encoded is typed, written raw is not
//
//borgo:route GET /api/header
func header(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Has("a") {
		w.WriteHeader(http.StatusForbidden)
		json.NewEncoder(w).Encode(Refusal{Error: "no"})
		return
	}
	if r.URL.Query().Has("b") {
		w.WriteHeader(http.StatusBadGateway)
		w.Write([]byte("upstream"))
		return
	}
	if r.URL.Query().Has("c") {
		w.WriteHeader(http.StatusNotAcceptable)
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

// a status only the request decides: nothing is said of it
//
//borgo:route GET /api/dynamic
func dynamic(w http.ResponseWriter, r *http.Request) {
	status := http.StatusBadRequest
	if r.URL.Query().Has("x") {
		status = http.StatusNotFound
	}
	if r.URL.Query().Has("y") {
		borgo.JSON(w, status, Refusal{Error: "which"})
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

// no refusal at all: no errors member
//
//borgo:route GET /api/plain
func plain(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Thing{})
}

func secret(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Thing{})
}

func init() {
	// Authed answers 401 itself
	borgo.Handle("GET /api/secret", borgo.Authed(secret))
}
