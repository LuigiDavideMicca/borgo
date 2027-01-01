package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var limits borgo.LimitStore = borgo.NewMemoryLimitStore()

var notAStore = 3

func notAKey(r *http.Request) int { return 0 }

//borgo:route POST /api/x limit=5/1m store=notAStore
func x(w http.ResponseWriter, r *http.Request) {
	_ = limits
	_ = notAStore
	_ = notAKey
	borgo.JSON(w, http.StatusOK, 1)
}
