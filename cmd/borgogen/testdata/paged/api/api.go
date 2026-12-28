// Package api holds a list served a page at a time.
package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Task struct {
	ID    int    `json:"id"`
	Title string `json:"title"`
}

func tasksAfter(id, n int) []Task { return nil }

//borgo:route GET /api/tasks
func list(w http.ResponseWriter, r *http.Request) {
	q, err := borgo.Paging(r, 20, 100)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	var after int
	if _, err := q.Cursor.Open(&after); err != nil {
		borgo.BadCursor(w)
		return
	}
	page, err := borgo.PageOf(tasksAfter(after, q.Limit+1), q.Limit, func(last Task) any { return last.ID })
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	borgo.JSON(w, http.StatusOK, page)
}

type Search struct {
	Text   string       `json:"text"`
	Cursor borgo.Cursor `json:"cursor"`
}

// the cursor in a body, read with Bind
//
//borgo:route POST /api/search
func search(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.Bind[Search](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusOK, borgo.Page[*Task]{Next: form.Cursor})
}
