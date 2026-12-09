# The database

borgo imposes no database and grows no ORM: the API is a Go program, and every `database/sql` driver works in it unchanged. What it does not do is leave you without a next step. This page is that step: a driver, a schema kept current by a migration runner small enough to read in one sitting, where to call it, and how it behaves with more than one instance. The `full` template scaffolds exactly this, so a new app starts on it rather than on maps in memory.

## A driver

The template uses SQLite through [`modernc.org/sqlite`](https://pkg.go.dev/modernc.org/sqlite), a pure-Go driver: the binary stays static (`CGO_ENABLED=0` in the Dockerfile keeps working) and nothing needs a C toolchain. It opens the file with two pragmas a web server wants - wait up to five seconds for the write lock instead of failing at once, and enforce foreign keys, which SQLite leaves off by default:

```go no-check
conn, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
```

The migrations run on SQLite or Postgres alike: the runner is told which by `migrate.SQLite` or `migrate.Postgres`. For Postgres, import a driver such as `github.com/jackc/pgx/v5/stdlib` and open `sql.Open("pgx", url)` - declare the URL in `env.ts` with `type: "url"` so a malformed one refuses the boot by name. The handlers do not change, with one exception every database/sql user meets: SQLite writes placeholders as `?`, Postgres as `$1`, `$2`.

## Migrations

A migration is a `.sql` file in `db/migrations/`, embedded into the binary, named for its place in the order: `0001_init.sql`, `0002_add_tags.sql`. At boot, before anything is served, borgo's runner - [package `migrate`](migrate.md) - applies every file the database has not recorded, in the order of the numbers, each in a transaction together with the row that records it. The `full` template's `db/db.go` is all the code an app holds for it:

```go no-check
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

	"github.com/LuigiDavideMicca/borgo/migrate"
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
```

A migration that ran is history: a file whose bytes changed after it was applied is refused, and so is a database that records a file this build does not have - an older build started against a newer database. Fix forward with a new file. A migration that fails rolls back whole and is not recorded, so fixing the file and booting again retries it; a file must not hold a `BEGIN` or `COMMIT` of its own, since the runner owns the transaction. What the runner refuses and why, the SQLite details it handles - foreign keys off while a table is rebuilt, and checked before the commit - and the files that run outside a transaction are on [its page](migrate.md).

`db.Command` is what `borgo migrate status` and `borgo migrate up` reach: the template's `main` hands it the arguments when the first is `migrate`, and serves nothing then.

Up to 1.3 the template copied the runner itself into `db/migrate.go`. An app made from it moves onto the package by replacing its `Migrate(ctx, conn, dir)` call with `migrate.New(conn, dir, migrate.SQLite).Up(ctx)` and deleting the file: the `schema_migrations` table it kept - `name`, `checksum` - is read as it is.

## Where it runs

In `main.go`, before `borgo.Serve`, so nothing is answered on a schema that is not current yet:

```go no-check
func main() {
	// DB_PATH and its default are declared once, in env.ts: env/env.gen.go
	// reads them with the same rules (see the environment page)
	if err := db.Open(context.Background(), env.Must().DB_PATH); err != nil {
		log.Fatal(err)
	}
	borgo.Serve()
}
```

`log.Fatal` is the right answer to a failed migration: the process exits, the supervisor or the container's restart policy brings it back, and the error is the last line in the log.

## More than one instance

Two instances booting at once take turns: on SQLite each migration takes the file's write lock with `BEGIN IMMEDIATE` and reads the record again under it, so the second finds the work done and goes on; on Postgres the runner holds an advisory lock for the whole run. Either way each file is applied once - [several instances](migrate.md#more-than-one-instance) has the details. With Postgres behind several instances, the cleaner shape is a step that runs once per deploy - the same binary, `./app migrate up` - before the new instances start.

## Tables borgo names

borgo creates no table of its own accord. Two packages of the module need one, and each is a migration of yours, copied into `db/migrations/` like any other, so that it is in the history the runner checks and a later borgo cannot change a table under you:

- [package `jobs`](jobs.md), the background job queue, works on `borgo_jobs`: `jobs.Schema` on Postgres, `jobs.SchemaSQLite` on SQLite. `Start` refuses, naming the schema, when the table is not there.
- a [scheduled job](cron.md) with a store works on `borgo_cron`: `cron.SchemaPostgres` or `cron.SchemaSQLite`. `Serve` refuses to start when it is not there.

The one table borgo makes is [package `migrate`](migrate.md)'s record of what ran, `schema_migrations`, on its first run.

## Tests

Test against a database the test owns: a file in `t.TempDir()`, not `:memory:`. An in-memory SQLite database belongs to one connection, and `database/sql` keeps a pool of them, so a second connection sees an empty database. The template's `db/db_test.go` does this.

## In a container

The scaffolded Dockerfile creates `/data` owned by the app's user. The `full` template's Dockerfile sets `DB_PATH=/data/app.db`, so `docker run` works as it is, and its `docker-compose.yml` mounts a volume at `/data`, so the database outlives the container; `borgo deploy init compose` writes the same volume for any app with `db/migrations/`. A volume mounted at a path the image does not have is created root-owned and the app cannot write there; [deploy](deploy.md) has the details.
