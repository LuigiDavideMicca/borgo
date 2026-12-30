package api

import (
	"context"
	"net/http"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// how often each was asked for: what the second drawing of borgo dev must not move
var read, written, asked atomic.Int64

var (
	ReadPage  = borgo.NewAction("page.read")
	WritePage = borgo.NewAction("page.write")
)

//borgo:permit
func permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	asked.Add(1)
	return action == ReadPage, nil
}

//borgo:route GET /api/read
func readOne(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, read.Add(1)) }

//borgo:route POST /api/write
func writeOne(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "wrote", Value: "yes", Path: "/"})
	borgo.JSON(w, http.StatusOK, written.Add(1))
}

//borgo:route GET /api/counts
func counts(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, []int64{read.Load(), written.Load(), asked.Load()})
}
