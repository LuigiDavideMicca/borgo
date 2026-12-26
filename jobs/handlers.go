package jobs

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
)

// Admin is the queue as a jobs page reads and changes it: seven handlers
// that answer JSON, for the app to mount under an address of its own. borgo
// draws no page; this is what one asks for.
//
//	admin := &jobs.Admin{Queue: queue, Allow: isAdmin}
//	borgo.Handle("GET /api/admin/jobs", admin.List)
//	borgo.Handle("GET /api/admin/jobs/counts", admin.Counts)
//	borgo.Handle("GET /api/admin/jobs/{id}", admin.Job)
//	borgo.Handle("POST /api/admin/jobs/{id}/retry", admin.Retry)
//	borgo.Handle("POST /api/admin/jobs/{id}/discard", admin.Discard)
//	borgo.Handle("POST /api/admin/jobs/{id}/cancel", admin.Cancel)
//	borgo.Handle("POST /api/admin/jobs/{id}/run-now", admin.RunNow)
//
// The pattern of each that takes a job names it {id}.
type Admin struct {
	Queue *Queue
	// who may read and change the queue: asked on every request, before
	// anything is read. With none set nobody may - a page of every job's key
	// and error is not what a missing line should open
	Allow func(r *http.Request) bool
}

func answer(w http.ResponseWriter, status int, v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		status, raw = http.StatusInternalServerError, []byte(`{"error":"unavailable"}`)
	}
	w.Header().Set("Content-Type", "application/json")
	// a list of jobs is nobody's to keep: not a proxy's, not the browser's
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	w.Write(raw)
}

func refuse(w http.ResponseWriter, status int, code string) {
	answer(w, status, map[string]string{"error": code})
}

// allowed answers 403 itself when the request is not let in
func (a *Admin) allowed(w http.ResponseWriter, r *http.Request) bool {
	ok := false
	if a.Allow != nil && a.Queue != nil {
		func() {
			// a check that panics lets nobody in
			defer func() {
				if recover() != nil {
					ok = false
				}
			}()
			ok = a.Allow(r)
		}()
	}
	if !ok {
		refuse(w, http.StatusForbidden, "forbidden")
	}
	return ok
}

func (a *Admin) failed(w http.ResponseWriter, what string, err error) {
	if a.Queue.Logf != nil {
		a.Queue.Logf("borgo jobs: admin %s: %v", what, err)
	}
	refuse(w, http.StatusInternalServerError, "unavailable")
}

// Counts answers {"counts": [{kind, state, n}]}: 200, or 403.
func (a *Admin) Counts(w http.ResponseWriter, r *http.Request) {
	if !a.allowed(w, r) {
		return
	}
	counts, err := a.Queue.Counts(r.Context())
	if err != nil {
		a.failed(w, "counts", err)
		return
	}
	answer(w, http.StatusOK, map[string][]Count{"counts": counts})
}

// List answers a Page: ?state= one of the seven or none, ?kind=, ?limit= (50,
// at most 500) and ?before= the next of the page before. 200; 400 with
// {"error":"bad_request"} for a state, a limit or a before it cannot read;
// 403.
func (a *Admin) List(w http.ResponseWriter, r *http.Request) {
	if !a.allowed(w, r) {
		return
	}
	query := r.URL.Query()
	o := ListOptions{State: query.Get("state"), Kind: query.Get("kind")}
	var err error
	if v := query.Get("limit"); v != "" {
		if o.Limit, err = strconv.Atoi(v); err != nil || o.Limit < 1 {
			refuse(w, http.StatusBadRequest, "bad_request")
			return
		}
	}
	if v := query.Get("before"); v != "" {
		if o.Before, err = strconv.ParseInt(v, 10, 64); err != nil || o.Before < 1 {
			refuse(w, http.StatusBadRequest, "bad_request")
			return
		}
	}
	page, err := a.Queue.List(r.Context(), o)
	switch {
	case errors.Is(err, ErrUnknownState):
		refuse(w, http.StatusBadRequest, "bad_request")
	case err != nil:
		a.failed(w, "list", err)
	default:
		answer(w, http.StatusOK, page)
	}
}

func jobID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil && id > 0
}

// Job answers a Detail: 200, 404 with {"error":"not_found"}, or 403.
func (a *Admin) Job(w http.ResponseWriter, r *http.Request) {
	if !a.allowed(w, r) {
		return
	}
	id, ok := jobID(r)
	if !ok {
		refuse(w, http.StatusNotFound, "not_found")
		return
	}
	d, found, err := a.Queue.Get(r.Context(), id)
	switch {
	case err != nil:
		a.failed(w, "job", err)
	case !found:
		refuse(w, http.StatusNotFound, "not_found")
	default:
		answer(w, http.StatusOK, d)
	}
}

func (a *Admin) change(w http.ResponseWriter, r *http.Request, what string, do func(id int64) (bool, error)) {
	if !a.allowed(w, r) {
		return
	}
	// a change is a POST wherever it is mounted: a link, an image or a
	// prefetch never retries or deletes a job
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		refuse(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	id, ok := jobID(r)
	if !ok {
		refuse(w, http.StatusNotFound, "not_found")
		return
	}
	done, err := do(id)
	switch {
	case err != nil:
		a.failed(w, what, err)
	case !done:
		// no job of that id, or one in a state this does not apply to
		refuse(w, http.StatusNotFound, "not_found")
	default:
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	}
}

// Retry gives a dead job its attempts again: 204, 404 when no dead job has
// that id, 403.
func (a *Admin) Retry(w http.ResponseWriter, r *http.Request) {
	a.change(w, r, "retry", func(id int64) (bool, error) { return a.Queue.Retry(r.Context(), id) })
}

// Discard deletes a dead job: 204, 404 when no dead job has that id, 403.
func (a *Admin) Discard(w http.ResponseWriter, r *http.Request) {
	a.change(w, r, "discard", func(id int64) (bool, error) { return a.Queue.Discard(r.Context(), id) })
}

// Cancel deletes a job that is ready, scheduled, retrying or waiting, and
// settles the jobs that wait for it: 204, 404 when no such job has that id,
// 403.
func (a *Admin) Cancel(w http.ResponseWriter, r *http.Request) {
	a.change(w, r, "cancel", func(id int64) (bool, error) { return a.Queue.Cancel(r.Context(), id) })
}

// RunNow makes a scheduled or retrying job due at once: 204, 404 when no
// such job has that id - a job that waits for other jobs included - 403.
func (a *Admin) RunNow(w http.ResponseWriter, r *http.Request) {
	a.change(w, r, "run-now", func(id int64) (bool, error) { return a.Queue.RunNow(r.Context(), id) })
}
