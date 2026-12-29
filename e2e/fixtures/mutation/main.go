package main

import (
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type newTask struct {
	Title string `json:"title"`
}

var (
	mu    sync.Mutex
	tasks []string
	calls int
	// the list cannot be read: a database that is down
	down bool
	// the calls waiting for the spec's word, by the title they are about
	waiting = map[string]chan int{}
)

// hold notes the call and waits until the spec says how it ends
func hold(r *http.Request, title string) int {
	mu.Lock()
	calls++
	end, ok := waiting[title]
	if !ok {
		end = make(chan int)
		waiting[title] = end
	}
	mu.Unlock()
	select {
	case status := <-end:
		return status
	case <-r.Context().Done():
		return 499
	}
}

func change(w http.ResponseWriter, r *http.Request, title string, apply func()) {
	status := hold(r, title)
	switch status {
	case http.StatusOK:
		mu.Lock()
		apply()
		mu.Unlock()
		if err := borgo.InvalidateTags(w, r, "tasks"); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, status, newTask{Title: title})
	case http.StatusUnprocessableEntity:
		borgo.JSON(w, status, map[string]any{"error": "refused", "fields": map[string]string{"title": "taken already"}})
	default:
		borgo.JSON(w, status, map[string]string{"error": "refused"})
	}
}

func init() {
	borgo.CanSubscribe(func(*http.Request, string) bool { return true })
	borgo.Handle("GET /api/tasks", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if down {
			http.Error(w, "down", http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, http.StatusOK, append([]string{}, tasks...))
	})
	// stored and told to every page that listens, and only then answered
	borgo.Handle("POST /api/pushed", func(w http.ResponseWriter, r *http.Request) {
		body, err := borgo.Bind[newTask](r)
		if err != nil {
			borgo.BindError(w, err)
			return
		}
		mu.Lock()
		tasks = append(tasks, body.Title)
		now := len(tasks)
		mu.Unlock()
		if err := borgo.Push("tasks", "changed", now); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		change(w, r, body.Title, func() {})
	})
	// accepted at once, and nothing changed
	borgo.Handle("POST /api/quiet", func(w http.ResponseWriter, r *http.Request) {
		if err := borgo.InvalidateTags(w, r); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, http.StatusOK, true)
	})
	borgo.Handle("GET /api/down", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		down = r.URL.Query().Get("is") == "true"
		mu.Unlock()
		borgo.JSON(w, http.StatusOK, true)
	})
	borgo.Handle("POST /api/tasks", func(w http.ResponseWriter, r *http.Request) {
		body, err := borgo.Bind[newTask](r)
		if err != nil {
			borgo.BindError(w, err)
			return
		}
		change(w, r, body.Title, func() { tasks = append(tasks, body.Title) })
	})
	borgo.Handle("DELETE /api/tasks/{title}", func(w http.ResponseWriter, r *http.Request) {
		title := r.PathValue("title")
		change(w, r, title, func() { tasks = slices.DeleteFunc(tasks, func(one string) bool { return one == title }) })
	})

	// the spec's own doors: ends a call that waits, or is about to; starts over
	borgo.Handle("GET /api/release", func(w http.ResponseWriter, r *http.Request) {
		status, _ := strconv.Atoi(r.URL.Query().Get("status"))
		title := r.URL.Query().Get("title")
		mu.Lock()
		end, ok := waiting[title]
		if !ok {
			end = make(chan int)
			waiting[title] = end
		}
		mu.Unlock()
		select {
		case end <- status:
			borgo.JSON(w, http.StatusOK, true)
		case <-time.After(10 * time.Second):
			http.Error(w, "no call about "+title+" is waiting", http.StatusGatewayTimeout)
		}
	})
	borgo.Handle("GET /api/reset", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		tasks, calls, down = []string{"one"}, 0, false
		mu.Unlock()
		if err := borgo.RevalidateTag("tasks"); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, http.StatusOK, true)
	})
	borgo.Handle("GET /api/calls", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		borgo.JSON(w, http.StatusOK, calls)
	})
}

func main() {
	borgo.Serve()
}
