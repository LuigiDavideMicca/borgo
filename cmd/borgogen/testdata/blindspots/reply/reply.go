// Package reply answers for handlers of api/, through methods.
package reply

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Thing struct {
	Name string `json:"name"`
}

type Listed struct {
	Things []Thing `json:"things"`
}

// Reply holds the writer: its methods take neither it nor the request
type Reply struct {
	W http.ResponseWriter
}

func To(w http.ResponseWriter) *Reply { return &Reply{W: w} }

func (r *Reply) Thing(name string) {
	borgo.JSON(r.W, http.StatusOK, Thing{Name: name})
}

type Service struct{}

// List is a method that takes the writer and the request itself
func (s *Service) List(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Listed{})
}
