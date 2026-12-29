// Package db opens the app's database and keeps its schema current. sqlite
// through a pure-Go driver, so the binary stays static and needs no C
// toolchain; the migrations are borgo's runner, package migrate, which runs
// the same files against postgres with migrate.Postgres and its driver.
package db

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io"
	"io/fs"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
	_ "modernc.org/sqlite"
)

// the whole directory, not *.sql: a file the pattern missed - 0002_tags.SQL -
// would be skipped in silence, where the runner refuses it by name. all:,
// because a plain directory embed skips names starting with . or _ in
// silence too
//
//go:embed all:migrations
var migrations embed.FS

// DB is the app's handle, opened by Open before borgo.Serve.
var DB *sql.DB

// connect opens the sqlite file at path. A file database answers one writer
// at a time: wait for the lock instead of failing, and keep foreign keys on,
// which sqlite does not by default
func connect(ctx context.Context, path string) (*sql.DB, *migrate.Migrator, error) {
	conn, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, nil, fmt.Errorf("db: open %s: %w", path, err)
	}
	if err := conn.PingContext(ctx); err != nil {
		conn.Close()
		return nil, nil, fmt.Errorf("db: open %s: %w", path, err)
	}
	dir, err := fs.Sub(migrations, "migrations")
	if err != nil {
		conn.Close()
		return nil, nil, err
	}
	return conn, migrate.New(conn, dir, migrate.SQLite), nil
}

// Open opens the sqlite file at path and applies the migrations this build
// carries. Nothing is served until the schema is current.
func Open(ctx context.Context, path string) error {
	conn, runner, err := connect(ctx, path)
	if err != nil {
		return err
	}
	if _, err := runner.Up(ctx); err != nil {
		conn.Close()
		return err
	}
	DB = conn
	return nil
}

// Command is `migrate status` and `migrate up [--dry-run]` on the file at
// path, for main: what `borgo migrate` runs. It returns the exit code.
func Command(ctx context.Context, path string, args []string, out io.Writer) int {
	conn, runner, err := connect(ctx, path)
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	defer conn.Close()
	return runner.Command(ctx, args, out)
}
