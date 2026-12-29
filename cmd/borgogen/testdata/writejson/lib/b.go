package lib

import (
	"net/http"

	b "github.com/LuigiDavideMicca/borgo/v2"
)

// another package of the app, under another name for the import
func B(w http.ResponseWriter) {
	b.WriteJSON(w, http.StatusOK, 1)
}

type own struct{}

func (own) WriteJSON(int) {}

// not borgo's: left alone
func C() { own{}.WriteJSON(1) }
