package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

func init() {
	borgo.Handle("GET /api/x", func(w http.ResponseWriter, r *http.Request) {})
}
