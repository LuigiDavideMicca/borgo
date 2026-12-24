// Package cms is a package an app mounts, for the generator's tests.
package cms

import (
	"context"
	"embed"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"

	"github.com/LuigiDavideMicca/borgo"
	"github.com/LuigiDavideMicca/borgo/jobs"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Options struct {
	Site  string
	Queue *jobs.Queue
}

type Entry struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

type NewEntry struct {
	Title string `json:"title"`
}

type store struct{ site string }

const reindex = "reindex"

// Mount registers the cms under the place the app gave it.
//
//borgo:package cms
func Mount(m *borgo.Mounter, o Options) {
	m.Package("cms")
	s := store{site: o.Site}
	files, _ := fs.Sub(migrations, "migrations")
	m.Migrations(files)
	m.Middleware(func(next http.Handler) http.Handler { return next })
	m.Handle("GET /", s.list)
	m.Handle("POST /entries", create)
	routes(m)
	m.Jobs(o.Queue, jobs.Kind{Name: "publish", Run: func(context.Context, jobs.Job) error { return nil }}, later())
	m.Cron("0 3 * * *", "sweep", func(context.Context) error { return nil })
	m.Command(reindex, func(context.Context, []string, io.Writer) int { return 0 })
	m.Ready(func(context.Context) error { return nil })
	m.HandleExport("Count", borgo.Export1(s.count))
	m.HandleExport("Latest", borgo.Export0(latest))
	m.HandleExport("Raw", func(context.Context, []json.RawMessage) (any, error) { return nil, nil })
}

type Counted struct {
	Status string `json:"status"`
	Total  int64  `json:"total"`
}

func (s store) count(ctx context.Context, status string) (Counted, error) {
	return Counted{Status: status}, nil
}

func latest(ctx context.Context) (*Entry, error) { return nil, nil }

// a helper of the package registers through the same Mounter
func routes(m *borgo.Mounter) {
	m.Handle("GET /entries/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") == "0" {
			borgo.Error(w, http.StatusNotFound, map[string]string{"error": "no such entry"})
			return
		}
		borgo.JSON(w, http.StatusOK, Entry{ID: 1})
	})
}

func later() jobs.Kind {
	return jobs.Kind{Name: "later", Run: func(context.Context, jobs.Job) error { return nil }}
}

func (s store) list(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, []Entry{})
}

func create(w http.ResponseWriter, r *http.Request) {
	in, err := borgo.Bind[NewEntry](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusCreated, Entry{ID: 2, Title: in.Title})
}
