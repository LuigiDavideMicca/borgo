package dbtest

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/examples/analytics"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The example package, mounted as an app mounts it, on a real database: its
// migrations beside the app's, its routes behind its own middleware, its job
// kind, its command. One test, and this file is read before serve_test.go: a
// package is mounted once in a process, before anything serves.
func TestTheExamplePackageMountedInAnApp(t *testing.T) {
	b := sqliteBackend
	if os.Getenv("DATABASE_URL") != "" {
		b = postgresBackend
	}
	db := withJobs(t, b)
	if got := borgo.MountedPackages(); len(got) != 0 {
		t.Fatalf("importing the package mounted it: %+v", got)
	}
	queue := quick(db, b)
	borgo.Handle("GET /api/hello", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "hello") })
	analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db, Queue: queue, Dialect: b.migrate})

	got := borgo.MountedPackages()
	want := []borgo.MountedPackage{{
		Name: "analytics", Prefix: "/api/analytics", Import: "github.com/LuigiDavideMicca/borgo/v2/examples/analytics",
		Routes:     []string{"GET /api/analytics/stats", "POST /api/analytics/collect"},
		Exports:    []string{"analytics.Total"},
		Jobs:       []string{"analytics.rollup"},
		Crons:      []string{"analytics.nightly"},
		Commands:   []string{"prune"},
		Middleware: true, Migrations: true, Ready: true,
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("MountedPackages = %+v\nwant %+v", got, want)
	}

	migrations := migrate.New(db, files(map[string]string{"0001_tasks.sql": "create table tasks (id integer);"}), b.migrate)
	migrations.Sources = borgo.PackageMigrations()
	applied, err := migrations.Up(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(applied, []string{"0001_tasks.sql", "analytics/0001_views.sql"}) {
		t.Fatalf("applied = %v", applied)
	}

	t.Setenv("BORGO_HOST", "127.0.0.1")
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("BORGO_CRON", "0")
	port := freePort(t)
	t.Setenv("API_PORT", port)
	t.Setenv("BORGO_SHUTDOWN_DELAY", "0s")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- borgo.ServeContext(ctx) }()
	waitUp(t)
	base := "http://127.0.0.1:" + port
	post := func(body string) *http.Response {
		req, _ := http.NewRequest("POST", base+"/api/analytics/collect", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res
	}
	for _, path := range []string{"/", "/about", "/"} {
		if res := post(`{"path":"` + path + `"}`); res.StatusCode != http.StatusNoContent || res.Header.Get("X-Analytics") != "1" {
			t.Fatalf("POST collect %s = %d, X-Analytics %q", path, res.StatusCode, res.Header.Get("X-Analytics"))
		}
	}
	if res := post(`{"path":"no-slash"}`); res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("a path that is none = %d", res.StatusCode)
	}
	read := func(path string) (string, http.Header) {
		res, err := http.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		if res.StatusCode != 200 {
			t.Fatalf("GET %s = %d %s", path, res.StatusCode, body)
		}
		return strings.TrimSpace(string(body)), res.Header
	}
	if body, _ := read("/api/analytics/stats"); body != `[{"path":"/","views":2},{"path":"/about","views":1}]` {
		t.Fatalf("stats = %s", body)
	}
	// the package's middleware is in front of its own routes and no other
	if body, header := read("/api/hello"); body != "hello" || header.Get("X-Analytics") != "" {
		t.Fatalf("the app's route: %q, X-Analytics %q", body, header.Get("X-Analytics"))
	}
	// its readiness check passes: /readyz is a 200
	read("/readyz")

	// the job kind, under the package's name
	if err := queue.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if fresh, err := queue.Enqueue(context.Background(), db, "analytics.rollup", "once", ""); err != nil || !fresh {
		t.Fatalf("enqueue analytics.rollup: %v %v", fresh, err)
	}
	eventually(t, "the rollup ran", func() bool {
		var left int
		db.QueryRow(b.q(`select count(*) from borgo_jobs where kind = $1 and state in ('ready', 'running')`), "analytics.rollup").Scan(&left)
		return left == 0
	})

	// `borgo analytics prune`, as the binary is started for it
	var out bytes.Buffer
	if code, ran := borgo.PackageCommand(context.Background(), []string{"package", "analytics", "prune"}, &out); !ran || code != 0 || out.String() != "pruned 3 views\n" {
		t.Fatalf("prune: ran %v, code %d, %q", ran, code, out.String())
	}
	if body, _ := read("/api/analytics/stats"); body != `[]` {
		t.Fatalf("stats after prune = %s", body)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("ServeContext did not return")
	}
}
