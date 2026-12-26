# Migrations: package migrate

What this covers: keeping an app's schema current with ordered SQL files, on Postgres or SQLite, from one process or several started together; what the runner refuses and why; files that build an index `CONCURRENTLY`; `borgo migrate status` and `up`; [checking the pending files before a deploy](#checking-before-a-deploy) - what they destroy, lock or break, and a backup proved to restore - new in 2.0 and provisional; and moving onto it from the runner the `full` template copies into an app. It is package `github.com/LuigiDavideMicca/borgo/migrate`, new in 1.4 and [stable](api-stability.md).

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
- **`migrate check`** and **`migrate backup <file>`**, new in 2.0, are [below](#checking-before-a-deploy); `up` takes `--fail-on <classes>`.
- Anything else prints the usage and exits `2`.

`borgo migrate status`, `up`, `check` and `backup` build the app into `.borgo/` and run it so, with the environment `borgo dev` sees, `.env` included, and exit with its code. In a container, where there is no Go, the binary takes the same arguments: `docker compose run --rm app ./app migrate up`.

## From an older runner

The table of an older runner is read as it is, so an app moves onto the package without a migration:

- **The `full` template's** copy, `db/migrate.go` in an app made before 1.4, records `name` and `checksum`. Replace its `Migrate(ctx, db, dir)` with `migrate.Up(ctx, db, dir, migrate.SQLite)` and delete the file; the files and the table stay as they are. That runner ordered files by name and took two of one number, `0002_tags.sql` and `0002_users.sql` as two merged branches leave them: where both are recorded they stay a history, in that order, and the next file that shares a number is refused. A 1.4 template's `db/db.go` is [that change made](database.md#migrations).
- **piazza's** runner records `version` and `applied_at`, and no checksum, and takes advisory lock `7142086`. Set `Lock` to that number, so that an old build and a new one started together during the deploy still take turns. The first `Up` adds a `checksum` column and fills it with the checksum of each applied file as this build has it - those files are taken to be the ones that ran - and from then on a change to one is refused. Its `-- outside a transaction` files run as they did.

`Table` names a table of another name. A table that has neither a `version` nor a `name` column is refused: it is not a table of migrations.

## Checking before a deploy

New in 2.0, and **provisional**: `Classify`, `Check`, `Gate`, `Backup`, the `check` and `backup` subcommands and the `--fail-on` flag may change in a minor, with a note in [upgrading](upgrading.md). The runner above is as stable as it was. The reasons for each choice are in [the design note](design/migration-safety.md).

The runner knows whether a file ran. It does not know what a file that has not run yet will do. `migrate check` reads the pending files and answers the questions a person asks before a deploy: does it lose data, does it stop a large table, will the release that is still running work on the schema it leaves, and does it apply at all.

```bash
bunx borgo migrate check                         # the app's database, as borgo dev sees it
./app migrate check --fail-on destructive,incompatible   # in a container, or in CI
```

```text
pending 0002_drop_notes.sql
  destructive     line 1  drop table notes
    the table and its rows are removed (postgresql.org/docs/current/sql-droptable.html, sqlite.org/lang_droptable.html)
  incompatible    line 1  drop table notes
    the release still running during a deploy was written for the schema before this statement: it reads and writes this table
pending 0003_more.sql
  could not tell  line 2  select count(*) from users
    a query may call a function, and what a function does is not read
trial: passed - 2 applied to a copy of the database, which was then removed
2 pending
```

That is the output of a run, on the `full` template's SQLite database with two files added.

It writes nothing to the database it is given. It is a report on your own files: nothing here stops a migration from running unless you ask for [a gate](#deploys-in-steps).

### What a pending file does

Each statement of a pending file is read - by the reader the runner already uses to refuse a `COMMIT`, so a `DROP TABLE` in a comment, in a string or in a function's body is not a statement - and given zero or more classes:

| Class | Means |
| --- | --- |
| `destructive` | data that is there now is gone afterwards, or overwritten in every row |
| `blocking` | the engine documents a lock that stops writes, or reads, for as long as the table is big |
| `incompatible` | code written for the schema before this file may fail on the schema after it |
| `unknown`, printed "could not tell" | the reader has no rule for the statement. It is never read as safe |

| Statement | Postgres | SQLite |
| --- | --- | --- |
| `DROP TABLE` | destructive, incompatible | destructive, incompatible |
| `DROP TABLE x` after a copy of every row - `INSERT INTO y [(..)] SELECT .. FROM x [ORDER BY ..]`, with no `WHERE`, `LIMIT`, join, `DISTINCT`, grouping or second query - and with `ALTER TABLE y RENAME TO x` later in the file | unknown: a rebuild, and what the new table keeps is not compared | the same |
| `ALTER TABLE .. DROP [COLUMN]` | destructive, incompatible | destructive, incompatible, blocking: SQLite rewrites the table |
| `TRUNCATE` | destructive | - |
| `DELETE` or `UPDATE` with no `WHERE`, or with a `WHERE` that names no column (`TRUE`, `1=1`, `2 > 1`, `now() is not null`) | destructive | destructive |
| `DROP SCHEMA`, `DROP DATABASE`, `DROP MATERIALIZED VIEW` | destructive, incompatible | - |
| `DROP VIEW`, any `RENAME` | incompatible | incompatible |
| `ADD COLUMN .. NOT NULL` with no `DEFAULT` | incompatible | incompatible; SQLite refuses the statement |
| `ADD COLUMN` with a default Postgres documents as volatile (`clock_timestamp()`, `random()`, `timeofday()`, `currval()`), `GENERATED .. STORED`, identity | blocking: the table is rewritten | - |
| `ADD COLUMN` with a default of `now()`, `transaction_timestamp()`, `CURRENT_TIMESTAMP` or a constant | no class: evaluated once, no rewrite | no class |
| `ADD COLUMN` whose default calls any other function (`gen_random_uuid()`, `nextval()`, yours), or of a `serial` type | unknown: if the function is volatile the table is rewritten, and the reader does not guess | - |
| `ALTER COLUMN .. TYPE` | blocking, and unknown: it may narrow | - |
| `ALTER COLUMN .. SET NOT NULL` | blocking, incompatible | - |
| `ADD CONSTRAINT .. CHECK` or `FOREIGN KEY` | incompatible; blocking unless `NOT VALID` | - |
| `ADD CONSTRAINT .. PRIMARY KEY` or `UNIQUE` | incompatible; blocking unless `USING INDEX` | - |
| `CREATE INDEX` without `CONCURRENTLY` | blocking: writes wait | no class |
| `CREATE UNIQUE INDEX` | incompatible, and blocking as above | incompatible |
| `DROP CONSTRAINT`, `ALTER COLUMN .. DROP DEFAULT` | unknown: whether the code relies on it cannot be read | - |

Given no class: `CREATE TABLE`, `VIEW`, `TYPE`, `SEQUENCE`, `SCHEMA`, `EXTENSION`; `INSERT`; `UPDATE` and `DELETE` with a `WHERE`; `COMMENT ON`; `ANALYZE`; `DROP INDEX`; and of `ALTER TABLE`, `ADD COLUMN` outside the rows above, `SET DEFAULT`, `DROP NOT NULL`, `VALIDATE CONSTRAINT`. Everything else is `unknown`: a `SELECT` (it may call a function), `DO`, `CALL`, a function, a procedure or a trigger, `CREATE OR REPLACE` of anything, `INSERT OR REPLACE` and `ON CONFLICT DO UPDATE`, `PRAGMA`, `GRANT`, `VACUUM`, a file with a NUL byte in it, a file that is a symbolic link.

What it cannot know, said plainly. It reads one file and not the schema: it does not know how large a table is, so `blocking` is noise on a table of ten rows; it does not know that the table a file drops was made by the file before it; it follows no function. And whether a `WHERE` ever leaves a row out cannot be decided from the text: one that names no column at all is read as none, but `WHERE id > 0` names a column and is taken as a filter, though it may match every row. Quoted text counts as a name, since the reader does not tell `"id"` from `'id'`. It is a second reader beside yours, not a proof.

**Acknowledging a finding.** A class is acknowledged in the file itself, in a comment line among those that open it, with a reason:

```sql
-- borgo: destructive, legacy_sessions was emptied in 0041 and nothing reads it
-- borgo: incompatible, the release before this one never names the table
drop table legacy_sessions;
```

One line per class - `destructive`, `blocking`, `incompatible`, `unknown` (for a statement that could not be read: `-- borgo: unknown, calls cleanup_old_rows(), which deletes sessions older than a year`) - and the reason is not optional. It covers that class for that file; the finding stays in the report, with the reason beside it, and no longer fails a gate. Only `--` lines before the first statement count. Because it is in the file, it is in the review of the change.

`migrate.Classify(body, dialect)` is the same reading for a test of your own.

### What check verifies

- **What `status` does**: a file that changed after it ran, a file the database records and the build lacks. Exit `1`, as `up` would refuse.
- **Order**: a pending file numbered below one the database already has - two branches merged. `up` applies it; this database gets it after the later one, a new database before. Named `order`.
- **A trial.** On SQLite the pending files are applied, by `Up` itself, to a copy: `VACUUM INTO` a file in a temporary folder - the engine's own snapshot, which reads the database and does not write it - opened with your driver, foreign keys as your connection has them; the folder is removed. The copy is your whole database, so the folder is made for your user alone (`0700`, the file `0600`), removed when the command ends or is interrupted, and - for a process killed outright - a `borgo-migrate-check-*` folder more than a day old is removed by the next run. A database above 1 GiB is not copied unless you pass `--try`. On Postgres nothing is tried unless you pass `--try`: then the pending files are sent in one transaction that is rolled back, with a `lock_timeout` of three seconds. **That transaction takes the locks the real run takes, for as long as it lasts** - a rolled-back `ALTER TABLE` still rewrote the table while holding it - so `--try` on Postgres is for a staging copy or a CI database, not for the one that serves. A file that runs [outside a transaction](#concurrently) is never tried. No database is created or dropped on your server.

| Flag | Does |
| --- | --- |
| `--fail-on <classes>` | exit `3` when a class of the list - `destructive`, `blocking`, `incompatible`, `unknown`, `order`, commas between - is found unacknowledged. **A gate on `destructive`, `blocking` or `incompatible` stops on `unknown` too**: a statement that could not be read was not found free of anything, and the output says "could not be read, so the gate did not judge it" |
| `--json` | one object: `version` (`1`), `dialect`, `offline`, `migrations` (each `name`, `outside`, `findings` with `class`, `rule`, `line`, `statement`, `why` and `acknowledged`), `problems`, `trial` (`state`: `passed`, `failed`, `not tried`; `reason`; `failed`) and `failed` |
| `--try`, `--no-try` | try whatever the size or the engine; do not try |
| `--offline` | read no database: every file of the build is classified, or with `--since <file>` those after the last one production has. No trial |

Exit codes: `0` nothing stands in the way; `1` `up` would refuse the database, the trial failed, or the database could not be read; `2` a misuse; `3` `--fail-on` found something. `migrate.New(...).Check(ctx, migrate.CheckOptions{})` returns the same report as a value.

### Deploys in steps

During a deploy two releases meet one schema. Under [`borgo deploy push`](deploy.md#borgo-deploy-push) the new release migrates at boot, and when it then fails its health check the push starts the release before again - on a database that was already migrated, for as long as it takes you to fix the new one. With two instances behind a proxy, or a migration run as a step before the deploy, it is by design. So a migration is written for the release *before* it too:

1. **Expand.** Add what the new code needs and take nothing away: a new table, a new column that is nullable or has a default. The old code does not name it and goes on working.
2. **Move.** Deploy the code that writes the new shape and no longer needs the old one. Copy old rows across in batches, with a `WHERE`.
3. **Contract.** In a later release, when no running code needs the old shape, a file drops or renames it. That file is `destructive` and `incompatible`, and says so on its first lines.

A rename is a contract and an expand at once, which is why it is `incompatible`: add the new column, write both, move, drop the old.

`borgo deploy push` runs no migration - the release's own `main` does, at boot - so the gate is not in the push. It is in the runner, and only if you ask for it:

```go no-check
runner := migrate.New(conn, dir, migrate.Postgres)
runner.Gate = []migrate.Class{migrate.Destructive, migrate.Incompatible}
```

With a `Gate`, `Up` refuses - before anything is applied, the files before it included - a pending file with a finding of one of those classes that its file does not acknowledge: `migrate.ErrGate`, [BORGO_E9078](errors.md#borgo_e9078). A gate also refuses what the reader could not read (`unknown`) until the file says what it does, and a migration that is a symbolic link, which no comment acknowledges. At boot under `borgo deploy push` that is a release that does not come up: the push starts the one before again and says so, and the database is as it was. `migrate up --fail-on destructive,incompatible` is the same gate for a step that runs once per deploy, and `borgo migrate check --fail-on ...` in CI, against a database the job can reach or `--offline --since <the last file production has>`, says it before the push. An app that sets none of these runs as it did in 1.x.

### A backup proved to restore

`ErrAhead` says "restore the backup taken before the upgrade". `migrate backup <file>` takes one, on SQLite, and does not call it a backup until it has been read back:

```bash
./app migrate backup /data/backups/before-0012.db
```

1. The file is created first, mode `0600`, and never over one that exists.
2. The source's write lock is taken on a connection of its own, so the source stands still: **writers wait** until the command ends, readers do not. A pool held to one connection has none to spare; then the lock is not taken and the output says so.
3. SQLite writes the backup itself, `VACUUM INTO`, its snapshot of a live database.
4. The backup is opened and `PRAGMA integrity_check` must answer `ok`.
5. The schema as `sqlite_master` states it, the number of rows of every table, and the names and checksums in the table of migrations are compared, backup against source.

Exit `0` only when all of it agrees; otherwise `1`, and the file is removed. `--json` prints `path`, `verified`, `held`, `tables`, `rows`, `migrations`, `bytes`. `Backup(ctx, path)` is the same as a function.

What this is not. It compares counts, not every row - the integrity check is the engine's word on the pages. It verifies **one backup at one moment**: it is no schedule, keeps nothing elsewhere and prunes nothing; a backup on the disk that fails with the database is not one. For continuous replication of a SQLite file, a tool made for it does that.

**On Postgres** a backup is proved by restoring it somewhere else, so the command needs to be told where:

```bash
./app migrate backup /backups/before-0012.dump --restore-into env:RESTORE_CHECK_URL
```

`--restore-into` names a scratch database - an address, or better `env:NAME`, the variable that holds it, which keeps it out of the shell's history and the process list; `--source` is the address `pg_dump` connects by, `env:DATABASE_URL` unless said. It needs `pg_dump` and `pg_restore` on `PATH`. Then:

1. The scratch database is refused when it is the source - the two servers are asked who they are, so `localhost` for `127.0.0.1` does not pass - and when it holds a table, a view or a sequence, unless `--allow-not-empty`.
2. A snapshot of the source is exported, and `pg_dump --format=custom --snapshot` writes it to the file, made `0600` and never over one that exists.
3. `pg_restore --exit-on-error` restores the file into the scratch database.
4. Columns, indexes and constraints, the number of rows of every table, and the table of migrations are compared, restore against the source at that same snapshot - writes that came meanwhile do not count as a difference.

Exit `0` only when all of it agrees; otherwise `1`, and the dump is removed. The scratch database is left as restored: creating it and dropping it are yours, and nothing here drops anything. The passwords reach the two tools in a password file only your user can read, removed afterwards - not in an argument, where `ps` shows them - and no message prints an address or a password. `migrate.BackupPostgres(ctx, path, migrate.PostgresBackup{Source, RestoreInto})` is the same as a function.

Without `--restore-into`, or without the tools, the command writes nothing and exits `1` with "not verified", and prints the commands to do it by hand:

```bash
pg_dump --format=custom --no-owner --file=backup.dump "$DATABASE_URL"
createdb restore_check        # an empty database, not on the server that serves
pg_restore --no-owner --exit-on-error --dbname="$RESTORE_CHECK_URL" backup.dump
psql "$RESTORE_CHECK_URL" -c 'select count(*) from schema_migrations'
```

A dump that has never been restored is a hope. No command here prints a connection string, and none restores over anything.
