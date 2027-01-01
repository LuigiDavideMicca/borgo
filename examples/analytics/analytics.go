// Package analytics is the Go half of borgo's example package: first-party
// page views, counted in the app's own database. It is here as the proof of
// the package surface and as its test fixture, not as a product.
//
// An app mounts it in main, before borgo.Serve:
//
//	analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db, Queue: queue, Dialect: migrate.SQLite})
//
// Importing it mounts nothing.
package analytics

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Options is what the app gives the package: its database, and its queue
// when it has one.
type Options struct {
	DB *sql.DB
	// the rollup job is registered on it. What a package registers is read
	// by the build and held against what runs, so it does not depend on
	// what the package is handed: the queue is not optional
	Queue *jobs.Queue
	// migrate.Postgres or migrate.SQLite: how a parameter is spelled
	Dialect migrate.Dialect
}

// View is what the browser reports.
type View struct {
	Path string `json:"path"`
}

// Validate refuses what is not the path of a page.
func (v View) Validate() error {
	bad := borgo.Invalid{}
	if !strings.HasPrefix(v.Path, "/") || len(v.Path) > 2048 {
		bad["path"] = "the path of a page, starting with /"
	}
	return bad.OrNil()
}

// Stat is one line of GET /stats.
type Stat struct {
	Path  string `json:"path"`
	Views int64  `json:"views"`
}

type store struct {
	db      *sql.DB
	dialect migrate.Dialect
}

// q spells the parameters of a query written with $1 for the database
func (s store) q(query string) string {
	if s.dialect == migrate.Postgres {
		return query
	}
	for i := 9; i >= 1; i-- {
		query = strings.ReplaceAll(query, fmt.Sprintf("$%d", i), "?")
	}
	return query
}

// Mount registers the package under the place the app gave it.
//
//borgo:package analytics
func Mount(m *borgo.Mounter, o Options) {
	m.Package("analytics")
	if o.DB == nil {
		panic("analytics.Mount: Options.DB is nil: the package keeps its views in the app's database")
	}
	s := store{db: o.DB, dialect: o.Dialect}
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		panic(err)
	}
	m.Migrations(files)
	m.Middleware(marked)
	m.Handle("POST /collect", s.collect)
	m.Handle("GET /stats", s.stats)
	m.Jobs(o.Queue, jobs.Kind{Name: "rollup", Run: func(ctx context.Context, _ jobs.Job) error { return s.rollup(ctx) }})
	m.Cron("0 3 * * *", "nightly", s.rollup)
	m.Command("prune", s.prune)
	m.Ready(func(ctx context.Context) error { return o.DB.PingContext(ctx) })
	// what the package's own page asks Go for: go.analytics.total()
	m.HandleExport("Total", borgo.Export0(s.total))
}

// total is every view kept
func (s store) total(ctx context.Context) (int64, error) {
	var n int64
	err := s.db.QueryRowContext(ctx, `select count(*) from analytics_views`).Scan(&n)
	return n, err
}

// marked says a route is this package's: the header is on its routes and on
// no other
func marked(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Analytics", "1")
		next.ServeHTTP(w, r)
	})
}

func (s store) collect(w http.ResponseWriter, r *http.Request) {
	view, err := borgo.BindValid[View](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	if _, err := s.db.ExecContext(r.Context(), s.q(`insert into analytics_views (path) values ($1)`), view.Path); err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "the view was not kept"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s store) stats(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), `select path, count(*) from analytics_views group by path order by count(*) desc, path limit 100`)
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "the views cannot be read"})
		return
	}
	defer rows.Close()
	out := []Stat{}
	for rows.Next() {
		var one Stat
		if err := rows.Scan(&one.Path, &one.Views); err != nil {
			borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "the views cannot be read"})
			return
		}
		out = append(out, one)
	}
	borgo.JSON(w, http.StatusOK, out)
}

// rollup is the nightly job: here it only proves the table answers
func (s store) rollup(ctx context.Context) error {
	var n int64
	return s.db.QueryRowContext(ctx, `select count(*) from analytics_views`).Scan(&n)
}

// prune is `borgo analytics prune`: every view is deleted, and counted
func (s store) prune(ctx context.Context, args []string, out io.Writer) int {
	if len(args) > 0 {
		fmt.Fprintf(out, "analytics prune takes no argument, got %q\n", args[0])
		return 2
	}
	done, err := s.db.ExecContext(ctx, `delete from analytics_views`)
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	n, _ := done.RowsAffected()
	fmt.Fprintf(out, "pruned %d views\n", n)
	return 0
}
