# Migrations: package migrate

What this covers: keeping an app's schema current with ordered SQL files, on Postgres or SQLite, from one process or several started together; what the runner refuses and why; files that build an index `CONCURRENTLY`; `borgo migrate status` and `up`; and moving onto it from the runner the `full` template copies into an app. It is package `github.com/LuigiDavideMicca/borgo/migrate`, new in 1.4 and [stable](api-stability.md).

It is the runner the `full` template and piazza ran in production, made a package an app imports - the `full` template imports it since 1.4 - so that a fix reaches every app with `go get` instead of with a copy. [The database](database.md) has the rest: the driver, where the runner is called, tests.

## Files and order

A migration is a `.sql` file, named for its place in the order: a number, an underscore, a name of letters, digits and underscores - `0001_init.sql`, `0002_add_tags.sql`. Files are applied in the order of their numbers, so `10_x.sql` comes after `9_x.sql` however wide the numbers are; two files with one number are refused - unless both are already recorded as applied, [an older runner's history](#from-an-older-runner) - as is a file named otherwise (`0002_tags.SQL`, `init.sql`) - by name, so that it is not skipped in silence. Directories, and what an editor or a file manager leaves beside the files (`.DS_Store`, `.gitkeep`, macOS's `._` twins), are passed over.

Embed the directory whole, `all:` included, not `*.sql`: a pattern skips a file it does not match without a word, and a plain directory embed skips names that start with `.` or `_`.

```go no-check
//go:embed all:migrations
var migrations embed.FS
```

## Applying them

In `main`, before `borgo.Serve`, so that nothing is answered on a schema that is not current:

```go
func openDatabase(ctx context.Context, url string, migrations fs.FS) (*sql.DB, error) {
	conn, err := sql.Open("pgx", url)
	if err != nil {
		return nil, err
	}
	dir, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return nil, err
	}
	if err := migrate.Up(ctx, conn, dir, migrate.Postgres); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}
```

`migrate.Up(ctx, db, fsys, dialect)` applies every file of `fsys` the database has not recorded, in order, each in a transaction together with the row that records it, and stops at the first that fails. `migrate.New(db, fsys, dialect)` is the same runner as a value, with four fields to set before `Up`:

- **`Table`**, `schema_migrations`: where what ran is recorded.
- **`Lock`**, the Postgres advisory lock the runs take; `0` derives one from `Table` (`migrate.LockKey`).
- **`Logf`**: told what is applied, and when the run waits for another; nothing when nil.
- **`Dialect`**, `migrate.Postgres` or `migrate.SQLite`, and `DB` and `FS`, as given to `New`.

Its `Up` returns the names it applied, `Plan` what `Up` would apply without applying it, and `Status` [where each stands](#status).

The table records the name of each file applied, its checksum and when. borgo creates it on the first `Up`: `version text primary key, checksum text, applied_at`.

## What it refuses

A migration that ran is history. Everything below is refused before anything is applied, by name, with an error that `errors.Is` one of the package's:

- **`migrate.ErrChanged`**: a file whose bytes changed after it was applied. Undo it in a new file. The checksum is the sha256 of the text with CRLF read as LF, so a Windows checkout and a Linux build agree that one file is one file.
- **`migrate.ErrAhead`**: a database that records a file this build does not have: an older build started against a database a newer one migrated. Its tables have columns this binary does not write and rules it does not keep; run the newer build, or restore the backup taken before the upgrade.
- **`migrate.ErrName`**: a file with no place in the order.
- **`migrate.ErrTransaction`**: a file that begins or ends a transaction of its own - `BEGIN`, `COMMIT`, `END`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`, `ABORT`, `START TRANSACTION` - wherever it sits on a line. The runner owns the transaction: a `COMMIT` in the file ended it half way, and a failure after it left the first half applied and unrecorded, so that every later boot failed on "table already exists". A trigger's `BEGIN ... END`, a Postgres function's dollar-quoted body or its `BEGIN ATOMIC ... END`, and the words in comments or quoted text are not statements.
- **`migrate.ErrConcurrently`**: on Postgres, a file that mixes a statement built `CONCURRENTLY` with statements that need a transaction ([below](#concurrently)).

There is no down. A migration that fails rolls back whole and is not recorded, so fixing the file and starting again retries it; the files before it stay applied. That holds where DDL is transactional, as it is in Postgres and SQLite.

## CONCURRENTLY

`CREATE INDEX CONCURRENTLY` builds an index without stopping the writes to its table, and Postgres refuses it inside a transaction. A file whose every statement builds or drops an index `CONCURRENTLY` (`CREATE INDEX`, `DROP INDEX`, `REINDEX`, and `ALTER TABLE ... DETACH PARTITION ... CONCURRENTLY`) runs outside one, a statement at a time, each committed as it ends. So does any file whose first line is

```sql
-- outside a transaction
```

which is `migrate.Outside`, for a file that has more to do - an `ANALYZE` after the build. A file that mixes such a statement with statements that need a transaction, without that line, is refused: move the index to a file of its own.

Nothing rolls a file outside a transaction back. If it stops half way it is not recorded, and runs again from its first statement next time - so write it to survive that, beginning by taking away what a failed run left: a failed `CREATE INDEX CONCURRENTLY` leaves an invalid index behind.

```sql
-- outside a transaction
drop index concurrently if exists messages_body_search;
create index concurrently messages_body_search on messages using gin (to_tsvector('simple', body));
analyze messages;
```

On SQLite there is no `CONCURRENTLY`, and the line is for what SQLite will not run in a transaction, `VACUUM`.

## More than one instance

Instances started together take turns:

- **On Postgres**, a run holds a session advisory lock on its own connection from before it reads the table to after its last file, and an instance that finds it taken logs that it waits, and waits - for as long as the `ctx` it was given allows. The lock goes with the connection when a process dies. A pooler in transaction mode (PgBouncer's default) does not keep a session lock across statements: run migrations on a direct connection.
- **On SQLite**, each migration takes the file's write lock with `BEGIN IMMEDIATE`, reads the table again under it, and finds the file recorded if another process got there first. A connection opened with no busy timeout is given one of five seconds for the run.

Either way, each file is applied once. With Postgres behind several instances, a step that runs once per deploy - the same binary, `migrate up`, before the new instances start - keeps a slow migration out of the boot.

## SQLite

Three details are SQLite's, and the runner handles them as the template's always did:

- **Foreign keys are off while a migration runs**, when the connection had them on. SQLite's own way to change a table - create the new one, copy, drop the old, rename - would otherwise cascade the drop into every child table and delete their rows without an error. `PRAGMA foreign_key_check` runs before each commit instead, so a migration that leaves a row pointing at nothing is refused; the keys are on again before the connection returns to the pool, or it does not return.
- **The placeholders are `?1`, `?2`**, which every SQLite driver reads.
- **A test uses a file in `t.TempDir()`**, not `:memory:`, which is a database per connection of the pool.

## Status

`Status` lists every migration of the build and every one the database records, each with its `State`:

| State | Means |
| --- | --- |
| `applied` | recorded, with this file's checksum |
| `pending` | not applied yet |
| `changed` | recorded with another checksum: `Up` refuses |
| `missing` | recorded, and not in this build: `Up` refuses |
| `unchecked` | recorded by a runner that kept no checksum: `Up` records this file's |

It changes nothing, and reads a database with no table yet as every file pending.

## The command

An app's binary holds its migrations and its driver, so the command is the app's. Hand it the arguments in `main`:

```go no-check
func main() {
	conn, err := sql.Open("pgx", env.Must().DATABASE_URL)
	if err != nil {
		log.Fatal(err)
	}
	dir, _ := fs.Sub(migrations, "migrations")
	runner := migrate.New(conn, dir, migrate.Postgres)
	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		os.Exit(runner.Command(context.Background(), os.Args[2:], os.Stdout))
	}
	if _, err := runner.Up(context.Background()); err != nil {
		log.Fatal(err)
	}
	borgo.Serve()
}
```

- **`migrate status`** prints each migration, its state and when it was applied, and exits `1` when `Up` would refuse the database.
- **`migrate up`** applies what is pending and names each file; `--dry-run` names them and applies nothing.
- Anything else prints the usage and exits `2`.

`borgo migrate status` and `borgo migrate up [--dry-run]` build the app into `.borgo/` and run it so, with the environment `borgo dev` sees, `.env` included, and exit with its code. In a container, where there is no Go, the binary takes the same arguments: `docker compose run --rm app ./app migrate up`.

## From an older runner

The table of an older runner is read as it is, so an app moves onto the package without a migration:

- **The `full` template's** copy, `db/migrate.go` in an app made before 1.4, records `name` and `checksum`. Replace its `Migrate(ctx, db, dir)` with `migrate.Up(ctx, db, dir, migrate.SQLite)` and delete the file; the files and the table stay as they are. That runner ordered files by name and took two of one number, `0002_tags.sql` and `0002_users.sql` as two merged branches leave them: where both are recorded they stay a history, in that order, and the next file that shares a number is refused. A 1.4 template's `db/db.go` is [that change made](database.md#migrations).
- **piazza's** runner records `version` and `applied_at`, and no checksum, and takes advisory lock `7142086`. Set `Lock` to that number, so that an old build and a new one started together during the deploy still take turns. The first `Up` adds a `checksum` column and fills it with the checksum of each applied file as this build has it - those files are taken to be the ones that ran - and from then on a change to one is refused. Its `-- outside a transaction` files run as they did.

`Table` names a table of another name. A table that has neither a `version` nor a `name` column is refused: it is not a table of migrations.
