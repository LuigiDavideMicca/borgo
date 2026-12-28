package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// Anon is an alias of a struct with no name of its own: encoding/json
// flattens it all the same when it is embedded
type Anon = struct {
	X int `json:"x"`
}

type Holder struct {
	Anon
	Y int `json:"y"`
}

type Page[T any] struct {
	Items []T `json:"items"`
}

type Città struct {
	Name string `json:"name"`
}

//borgo:route GET /api/holder
func holder(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Holder{})
}

//borgo:route GET /api/first
func first(w http.ResponseWriter, r *http.Request) {
	type row struct {
		A int `json:"a"`
	}
	borgo.JSON(w, http.StatusOK, Page[row]{})
}

//borgo:route GET /api/second
func second(w http.ResponseWriter, r *http.Request) {
	type row struct {
		B string `json:"b"`
	}
	borgo.JSON(w, http.StatusOK, Page[row]{})
}

// Spaced is mounted with the blanks net/http takes between the two
//
//nolint:revive
func Spaced(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Holder{})
}

func init() {
	borgo.Handle("GET  /api/spaced", Spaced)
	borgo.Handle("GET\t/api/tabbed", Spaced)
}

// Été has a name that starts past ASCII, and so does its type
//
//borgo:export
func Été(ctx context.Context, città Città) (Città, error) { return città, nil }

//borgo:export
func Swap(ctx context.Context, new string, new_ string, _ int, arg4 int, callExport bool) error {
	return nil
}
