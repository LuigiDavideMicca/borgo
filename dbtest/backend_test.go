// Package dbtest runs borgo's packages that keep state in a database - jobs,
// cron and migrate - against real ones: SQLite always, through the pure-Go
// modernc.org/sqlite, and Postgres when DATABASE_URL names one. It is a
// module of its own so that the drivers it needs are no requirement of
// borgo's.
//
//	DATABASE_URL=postgres://... go test ./...
//
// Without DATABASE_URL the Postgres half is skipped, unless
// JOBS_REQUIRE_DATABASE is set, as it is in CI: there a skip would read as a
// pass. Every test that can runs once per backend, as a subtest named after
// it: the same test is the conformance of both.
package dbtest

import (
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// backend is one database the tests run on
type backend struct {
	name string
	// an empty database of its own, dropped at the end
	open    func(t *testing.T) *sql.DB
	jobs    jobs.Backend
	cron    cron.Dialect
	migrate migrate.Dialect
	// what the jobs and cron tables are made of
	jobsSchema, cronSchema string
}

// q spells a query written with $1, $2 in the backend's own way
func (b backend) q(query string) string {
	if b.name != "sqlite" {
		return query
	}
	return dollar.ReplaceAllString(query, "?$1")
}

var dollar = regexp.MustCompile(`\$(\d+)`)

// ago is an expression of the time d before now, as the jobs table keeps
// times: a timestamptz on postgres, milliseconds on sqlite. A negative d is
// the future
func (b backend) ago(d time.Duration) string {
	if b.name != "sqlite" {
		return fmt.Sprintf("now() - interval '%d milliseconds'", d.Milliseconds())
	}
	return fmt.Sprintf("(cast((julianday('now') - 2440587.5) * 86400000 as integer) - %d)", d.Milliseconds())
}

var sqliteBackend = backend{
	name: "sqlite", jobs: jobs.SQLite, cron: cron.SQLite, migrate: migrate.SQLite,
	jobsSchema: jobs.SchemaSQLite, cronSchema: cron.SchemaSQLite,
	open: func(t *testing.T) *sql.DB {
		t.Helper()
		// a file, not :memory:, which is a database per connection; WAL, so
		// that a reader does not wait for a writer, and a wait for the
		// write lock instead of a failure
		path := filepath.Join(t.TempDir(), "test.db")
		db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		// the first connection turns the new file to WAL; several opened at
		// once before that can find the switch under way and fail
		if err := db.Ping(); err != nil {
			t.Fatal(err)
		}
		return db
	},
}

var postgresBackend = backend{
	name: "postgres", jobs: jobs.Postgres, cron: cron.Postgres, migrate: migrate.Postgres,
	jobsSchema: jobs.Schema, cronSchema: cron.SchemaPostgres,
	open: func(t *testing.T) *sql.DB {
		t.Helper()
		raw := os.Getenv("DATABASE_URL")
		if raw == "" {
			if os.Getenv("JOBS_REQUIRE_DATABASE") != "" {
				t.Fatal("JOBS_REQUIRE_DATABASE is set and DATABASE_URL is not")
			}
			t.Skip("DATABASE_URL is not set: postgres is not tested")
		}
		admin, err := sql.Open("pgx", raw)
		if err != nil {
			t.Fatal(err)
		}
		defer admin.Close()
		// a schema of its own inside the database DATABASE_URL names
		schema := fmt.Sprintf("borgo_test_%d", time.Now().UnixNano())
		if _, err := admin.Exec(`create schema ` + schema); err != nil {
			t.Fatalf("no database to test on: %v", err)
		}
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		query := u.Query()
		query.Set("search_path", schema)
		u.RawQuery = query.Encode()
		pool, err := sql.Open("pgx", u.String())
		if err != nil {
			t.Fatal(err)
		}
		// the server is shared and has a hundred connections: a test takes
		// twenty of them at most
		pool.SetMaxOpenConns(20)
		t.Cleanup(func() {
			pool.Close()
			if again, err := sql.Open("pgx", raw); err == nil {
				again.Exec(`drop schema ` + schema + ` cascade`)
				again.Close()
			}
		})
		return pool
	},
}

// each runs test once per backend
func each(t *testing.T, test func(t *testing.T, b backend)) {
	for _, b := range []backend{sqliteBackend, postgresBackend} {
		t.Run(b.name, func(t *testing.T) { test(t, b) })
	}
}

// withJobs is an empty database with the jobs table
func withJobs(t *testing.T, b backend) *sql.DB {
	t.Helper()
	db := b.open(t)
	if _, err := db.Exec(b.jobsSchema); err != nil {
		t.Fatal(err)
	}
	return db
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("%s: not within fifteen seconds", what)
}

func TestTheDollarIsSpelledForSQLite(t *testing.T) {
	if got := sqliteBackend.q(`where a = $1 and b = $12`); got != `where a = ?1 and b = ?12` {
		t.Error(got)
	}
	if got := postgresBackend.q(`$1`); got != `$1` {
		t.Error(got)
	}
	if !strings.Contains(sqliteBackend.ago(time.Second), "- 1000") {
		t.Error(sqliteBackend.ago(time.Second))
	}
}
