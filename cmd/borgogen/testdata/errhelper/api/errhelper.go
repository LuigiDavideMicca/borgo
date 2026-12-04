package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo"
)

type Thing struct {
	Name string `json:"name"`
}

type Refusal struct {
	Error string `json:"error"`
}

// the helper every app writes: its status is a parameter, so nothing at the
// call says it is an error
func fail(w http.ResponseWriter, status int, message string) {
	borgo.Error(w, status, Refusal{Error: message})
}

// the same helper through JSON: the status cannot be read, and the refusal
// is typed as something the route answers
func failTyped(w http.ResponseWriter, status int, message string) {
	borgo.JSON(w, status, Refusal{Error: message})
}

//borgo:route GET /api/things/{id}
func GetThing(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("id") == "" {
		fail(w, http.StatusNotFound, "no such thing")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

//borgo:route GET /api/typed/{id}
func GetTyped(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("id") == "" {
		failTyped(w, http.StatusNotFound, "no such thing")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

//borgo:route DELETE /api/things/{id}
func DeleteThing(w http.ResponseWriter, r *http.Request) {
	borgo.Error(w, http.StatusConflict, Refusal{Error: "kept"})
}
