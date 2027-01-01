# Migrations: package migrate

What this covers: keeping an app's schema current with ordered SQL files, on Postgres or SQLite, from one process or several started together; what the runner refuses and why; files that build an index `CONCURRENTLY`; `borgo migrate status` and `up`; [checking the pending files before a deploy](#checking-before-a-deploy) - what they destroy, lock or break, and a backup proved to restore - new in 2.0 and provisional; and moving onto it from the runner the `full` template copies into an app. It is package `github.com/LuigiDavideMicca/borgo/v2/migrate`, new in 1.4 and [stable](api-stability.md).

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
| `DROP TABLE x` after a copy of every row - `INSERT INTO y [(..)] SELECT .. FROM x [ORDER BY ..]`, with no `WHERE`, `LIMIT`, join, `DISTINCT`, grouping or second query - with `ALTER TABLE y RENAME TO x` later in the file, and no `DELETE` or `UPDATE` of `y` between the two | unknown, incompatible: a rebuild, and what the new table keeps is not compared | the same |
| `ALTER TABLE .. DROP [COLUMN]` | destructive, incompatible | destructive, incompatible, blocking: SQLite rewrites the table |
| `TRUNCATE` | destructive | - |
| `DELETE` or `UPDATE` with no `WHERE`, or with a `WHERE` that names no column (`TRUE`, `1=1`, `'a' = 'a'`, `now() > '2000-01-01'`, `current_user <> ''`) or holds its one column only against itself (`id = id`, `id IS NULL OR id IS NOT NULL`, SQLite's `WHERE rowid`) - wherever it stands: at the top, in a `WITH`, inside `CREATE TABLE .. AS` or `INSERT .. SELECT` | destructive | destructive |
| the same with a `WHERE` of more than 256 words, or on SQLite one that holds nothing but `"quoted"` names, which SQLite reads as strings where no such column exists | unknown | unknown |
| a call to a function that is not on the list below, anywhere in a statement: a `DEFAULT`, a `CHECK`, an index expression, `VALUES`, `RETURNING`, a `WHERE`, the query of a view or of `CREATE TABLE .. AS` | unknown: "calls a function that was not read" | unknown |
| `UPDATE OR REPLACE`, a write to `sqlite_master` | - | unknown |
| `DROP OWNED` | destructive, incompatible | - |
| `DROP INDEX` | unknown - a unique index is a rule, and the file does not say which it is - and blocking unless `CONCURRENTLY`: `ACCESS EXCLUSIVE` on the table | unknown |
| `DROP SCHEMA`, `DROP DATABASE`, `DROP MATERIALIZED VIEW` | destructive, incompatible | - |
| `DROP VIEW`, any `RENAME` | incompatible | incompatible |
| `ADD COLUMN .. NOT NULL` with no `DEFAULT` | incompatible | incompatible; SQLite refuses the statement |
| `ADD COLUMN` with a volatile default - `clock_timestamp()`, `random()`, `timeofday()`, `currval()`, which the documentation names volatile, and `gen_random_uuid()`, `uuidv4()`, `uuidv7()`, `nextval()`, which it describes without the word and `pg_proc` marks volatile -, of a `serial` type, `GENERATED .. STORED`, identity | blocking: the table is rewritten. For the second group and `serial`: seen on PostgreSQL 18 (the table's file changed) | - |
| `ADD COLUMN` of a type that is none of Postgres's own (table 8.1 of its documentation) | unknown: a domain with a constraint rewrites the table, and the file does not say whether the type is a domain or an enum | - |
| `ADD COLUMN .. UNIQUE`, `PRIMARY KEY`, `REFERENCES`, `CHECK` written with the column | blocking, incompatible, as the table's own constraint | `CHECK`, or `NOT NULL` on a generated column: blocking, every row is tested |
| `ADD COLUMN` with a default of `now()`, `transaction_timestamp()`, `CURRENT_TIMESTAMP` or a constant | no class: evaluated once, no rewrite | no class |
| `ADD COLUMN` whose default calls a function the reader does not know (yours, `statement_timestamp()`, one written `"quoted"`) | unknown: if the function is volatile the table is rewritten, and the reader does not guess | - |
| `ALTER COLUMN .. TYPE` | blocking, and unknown: it may narrow | - |
| `ALTER COLUMN .. SET NOT NULL` | blocking, incompatible | - |
| `ADD CONSTRAINT .. CHECK` or `FOREIGN KEY` | incompatible; blocking unless `NOT VALID` | - |
| `ADD CONSTRAINT .. PRIMARY KEY` or `UNIQUE` | incompatible; blocking unless `USING INDEX` | - |
| `CREATE INDEX` without `CONCURRENTLY` | blocking: writes wait | no class |
| `CLUSTER`, `VACUUM FULL`, `REFRESH MATERIALIZED VIEW` without `CONCURRENTLY`, `LOCK TABLE` with no mode or `ACCESS EXCLUSIVE`, `REINDEX` without `CONCURRENTLY` | blocking | - |
| `ALTER TABLE .. SET LOGGED`/`UNLOGGED`, `SET TABLESPACE`, `ATTACH PARTITION`; `CREATE TABLE .. PARTITION OF` | blocking | - |
| `ALTER TABLE .. SET SCHEMA`, `ENABLE`/`FORCE ROW LEVEL SECURITY`; `CREATE POLICY`; `REVOKE` | incompatible | - |
| `CREATE TRIGGER` | unknown and incompatible: every write now runs it - the statements after it in the file, and the running release's. What it does is not read | the same |
| `CREATE FUNCTION`, `PROCEDURE`, `AGGREGATE`, `RULE`, `EVENT TRIGGER` | unknown, each under its own rule name (`create-function`, ..): code that runs later, on other statements. Say what it does in the acknowledgment | - |
| a statement with a character the reader does not vouch for outside every quote and comment: U+FEFF anywhere but first in the file, a no-break space or another Unicode space | unknown (`byte`), and no comment acknowledges it | the same |
| `CREATE OR REPLACE VIEW` | incompatible: the columns stay, the rows the running release reads through it are the new query's | unknown |
| `CREATE UNIQUE INDEX` | incompatible, and blocking as above | incompatible |
| `DROP CONSTRAINT` | unknown: whether the code relies on it cannot be read | - |
| `ALTER COLUMN .. DROP DEFAULT` | incompatible: an `INSERT` of the running release that leaves the column out gets no value for it. No row changes | - |

Given no class: `CREATE TABLE`, `VIEW`, `TYPE`, `SEQUENCE`, `SCHEMA`, `EXTENSION`; `INSERT`; `UPDATE` and `DELETE` with a `WHERE`; `COMMENT ON`; `ANALYZE`; and of `ALTER TABLE`, `ADD COLUMN` outside the rows above, `SET DEFAULT`, `DROP NOT NULL`, `VALIDATE CONSTRAINT`. On Postgres also `GRANT` (privileges, no data), and `ALTER TYPE .. ADD VALUE` (a value added to an enum; no row changes). Everything else is `unknown`: a `SELECT` (it may read a view or call a function), `DO`, `CALL`, `CREATE OR REPLACE` of anything but a view, `INSERT OR REPLACE` and `ON CONFLICT DO UPDATE`, `PRAGMA`, `ATTACH`, `VACUUM`, `COPY`, a file with a NUL byte in it, a file that is a symbolic link.

**The functions a statement may call** without becoming `unknown` are a closed list of the engine's own, each one documented to compute a value and change nothing. Postgres: `lower`, `upper`, `length`, `char_length`, `replace`, `trim`, `btrim`, `substring`, `concat`, `md5`, `abs`, `floor`, `ceil`, `round`, `random`, `coalesce`, `nullif`, `greatest`, `least`, `count`, `max`, `min`, `sum`, `avg`, `now`, `transaction_timestamp`, `statement_timestamp`, `clock_timestamp`, `timeofday`, `gen_random_uuid`, `uuidv4`, `uuidv7`, `current_setting`, `split_part`, `left`, `right`, `lpad`, `rpad`, `ltrim`, `rtrim`, `strpos`, `initcap`, `substr`, `starts_with`, `to_char`, `date_trunc`, `date_part`, and `nextval` and `currval`, which is what a serial column's default calls. SQLite: `abs`, `coalesce`, `ifnull`, `length`, `lower`, `upper`, `nullif`, `replace`, `round`, `substr`, `trim`, `random`, `max`, `min`, `count`, `sum`, `avg`, `total`, `group_concat`, `instr`, `printf`, `format`, `hex`, `quote`, `typeof`, and the date functions `date`, `time`, `datetime`, `julianday`, `unixepoch`, `strftime`, `timediff`. Anything else - yours, an extension's, `setval`, `load_extension`, a name written in quotes - is "calls a function that was not read". 

**The list is checked against the database.** A name on the list - or one of the keywords and types that stand before a parenthesis, `key (`, `list (`, `hash (`, `varchar (` - can be a function of your own: `hash()`, `list()`, a `length(int)` beside the engine's `length(text)`. So `check` with a database, and the gate, ask it which function names are not the engine's alone - on Postgres every function outside `pg_catalog`, in any schema; on SQLite the functions your app or driver registered on the connection (`pragma_function_list`, SQLite 3.30 and later) - and a call of one of those is `unknown`, listed or not. So is a call of a name that a pending file defines, from that file on. With `--offline` there is no database to ask, and the output says `functions not checked against the database`: then a function the database already has under such a name is read as the engine's.

**Where a statement ends** is read as the engine reads it, each engine its own way: a backslash escapes a quote only in Postgres's `E'...'`, `$tag$` quotes only in Postgres, `[name]` and `` `name` `` only in SQLite, comments nest only in Postgres, a trigger has a body only in SQLite and a function only in Postgres (`BEGIN ATOMIC`). A test gives the same texts to the reader and to each engine and fails where the engine runs a statement the reader did not read. The reader's alphabet is each engine's own and no wider: words are cut at the engine's white space only, only `a`-`z` are folded, a semicolon inside parentheses ends nothing on Postgres, and SQLite's reading of U+FEFF as white space is followed.

**On Postgres the database itself refuses what the reader did not see.** A reader of two SQL dialects written by hand ends a statement, somewhere, at another place than the database does - it has, more than once. So the runner does not lean on it: every migration is sent as the statements the reader read, one at a time and each as a prepared statement, and Postgres refuses to prepare a text it reads two commands in. A piece that hides a second statement is then an error - `migrate.ErrSeveral`, [BORGO_E9079](errors.md#borgo_e9079), with the file and the line - and nothing of it runs. The runner also turns `standard_conforming_strings` on for each file, whatever the database says, so a backslash in an ordinary string is read by the server as the reader read it. On SQLite no driver refuses a second statement, so under a gate the runner looks at what each statement did instead: [what stands behind a gate](#what-stands-behind-a-gate).

**What the reader does not vouch for, and no comment acknowledges** (`unknown`, rules `byte`, `bind-variable`, `nul`, `symlink`): a control byte outside every quote and comment - any byte below 0x20 that is not a tab, a line feed, a carriage return or a form feed, and 0x7F; SQLite takes a vertical tab after a space for white space and alone for an error, and no list of such places is kept -; a byte order mark that does not begin the file; a character that looks like white space and is a letter to the database; a variable outside every quote - SQLite's `?`, `?1`, `:name`, `@name`, `#name` and `$name`, whose name SQLite ends at the next `)` whatever stands between, and Postgres's `$1` anywhere but in a function or procedure written with `RETURN` or `BEGIN ATOMIC` and in `PREPARE`, where it is an argument - since a migration is given no values; a NUL; a symbolic link. Take the byte out or write the value: a gate does not pass these under any comment.

**Refused when a file is read, gate or no gate**, beside a transaction of the file's own: a file that ends inside a `/*` comment that is never closed ([BORGO_E9081](errors.md#borgo_e9081)), and on Postgres a file that holds `COPY .. FROM STDIN` ([BORGO_E9080](errors.md#borgo_e9080)) - the rows after it are `psql`'s to send, and the server would wait for them with the migration lock held. Write `INSERT`s, or `COPY .. FROM` a file the server can read.

What it cannot know, said plainly. It reads one file and not the schema: it does not know how large a table is, so `blocking` is noise on a table of ten rows; it does not know that the table a file drops was made by the file before it, or two lines above; it follows no function, no trigger and no view. And whether a `WHERE` ever leaves a row out cannot be decided from the text: one that names no column at all is read as none, but `WHERE id > 0` names a column and is taken as a filter, though it may match every row, and so is `WHERE active`. The rules were written against the documentation of PostgreSQL 18 and observed on 18 only; on an older server a rule may say more or less than the server does. It is a second reader beside yours, not a proof.

**Acknowledging a finding.** A finding is acknowledged in the file itself, in a comment line directly above its statement, with a reason:

```sql
-- borgo: destructive, legacy_sessions was emptied in 0041 and nothing reads it
-- borgo: incompatible, the release before this one never names the table
drop table legacy_sessions;
```

One line per class - `destructive`, `blocking`, `incompatible`, `unknown` (for a statement that could not be read: `-- borgo: unknown, calls cleanup_old_rows(), which deletes sessions older than a year`) - and the reason is not optional. **It covers the statement below it and no other**: a second `drop table` in the same file needs lines of its own, and a statement added to the file later is found again. The finding stays in the report, with the reason beside it, and no longer fails a gate. **Directly above means directly**: the acknowledgment lines end where the statement begins, with no blank line and no other comment between them - an acknowledgment left above a statement you commented out does not pass to the next one - and one inside a block comment, in a string, or on the line the statement before ends on is text. The reason is words: at least three letters. A line that reads like an acknowledgment and is none - no comma, no reason, a class that is not one, a class the statement below does not have, or a place where none is read - is printed by `check` as a `note`, with why. Because it is in the file, it is in the review of the change. (Until this round one line at the top of a file covered every statement of its class in the file; that form is gone, and a file-level line now covers the first statement only.)

A package's migrations ([packages](packages.md)) are read and shown like any other, marked with their package, and **no gate stops on them**: their hash is locked, so you could not write the line into one, and they were held to the package grammar when you accepted the package.

`migrate.Classify(body, dialect)` is the same reading for a test of your own.

### What stands behind a gate

A gate is a reader's judgment of a text, and a reader can be wrong about where a statement ends: three reviews found three such places in this one. So on each engine something stands behind it that does not depend on the reader being right. What that is differs, and so does how far it goes.

**Postgres: the reader and the server.** Every migration is sent as the statements the reader read, one at a time, each as a prepared statement, and Postgres refuses to prepare a text in which it reads two commands ([BORGO_E9079](errors.md#borgo_e9079)). Whatever the reader took for one statement and the server reads as more does not run, gate or no gate. A gate on Postgres therefore judges every statement the server runs, or the server runs nothing. What is left to the reader alone is the class it gives a statement it did read - whether a `WHERE` leaves a row out, what a function does - and that is what `unknown` and the acknowledgments are for.

**SQLite: the reader and the effect check.** No SQLite driver refuses a second statement in a text; one runs them all. So with a gate set (`Migrator.Gate`, `migrate up --fail-on`) the runner sends the app's file to SQLite one statement at a time, as the reader read them, and after each one looks at four things:

- **the objects** of the schema and of the temporary schema (`sqlite_master` and `sqlite_temp_master`: type, name, table and text of each), before and after;
- **the rows changed** while the statement ran (`total_changes()`, which counts every row inserted, updated or deleted on the connection, a trigger's included);
- **how many times the schema changed** (`PRAGMA schema_version`, and `PRAGMA temp.schema_version` for the temporary schema). SQLite adds one for each statement that changes a schema, whatever the schema looks like afterwards: a table dropped and made again with the same text leaves the objects as they were and the number two further;
- **whose transaction it is.** A savepoint is set before the statement, under a name made for the run, and released after it. If it is no longer there, something in the text ended the transaction.

What a statement may do is decided by its first words and by the name it gives. An `INSERT`, `UPDATE`, `DELETE`, `REPLACE` or `WITH` changes rows and changes no schema. A `CREATE TABLE`, `INDEX`, `VIEW` or `TRIGGER` makes the one object of that kind and name (a table: with the indexes SQLite makes for it, and `sqlite_sequence`), takes nothing away, alters nothing, changes no row, and changes a schema once at most. A `DROP` takes away the object it names and what hangs on it - a table's indexes and triggers, a view's triggers -, changes no row, and changes a schema once at most (the temporary schema once too, when a temporary trigger hung on the table). An `ALTER TABLE` touches the table it names: a rename also what refers to it, where each text has the words it had but for the name; an `ADD COLUMN` only by adding to the table's text; no row; a schema changed once. `ANALYZE` and `VACUUM` may make SQLite's own tables. Anything else - a `SELECT`, a `PRAGMA` - changes nothing. The numbers are measured, not assumed: one test runs each kind of statement on the driver and fails if the number or the row count is another (`TestTheSchemaCookieMovesOncePerStatement`).

A statement that did more is refused with `migrate.ErrEffect` ([BORGO_E9082](errors.md#borgo_e9082)) and the file is rolled back. So behind a statement the reader misread, these do not get through a gate on SQLite: a table, index, view, trigger or column dropped, altered or made; a table dropped and made again with the same text, or a column dropped and added back - the table or the column would be empty, and nothing in the names or texts shows it; a second object behind a `CREATE`, a temporary trigger included; and rows changed behind a statement that writes none.

**Virtual tables.** `CREATE VIRTUAL TABLE` changes the schema more than once - its module makes tables of its own -, so the number is not held for it. What it may make is the table it names and the tables its module keeps beside it, by a list a module: FTS5 `_data`, `_idx`, `_content`, `_docsize`, `_config`; rtree and geopoly `_node`, `_rowid`, `_parent`; FTS3 `_content`, `_segments`, `_segdir`, and FTS4 those with `_docsize` and `_stat` (the last two from [SQLite's page](https://www.sqlite.org/fts3.html), not from a run: the SQLite the tests use has neither module). A table that is not on the list is not the virtual table's, whatever its name begins with: a `DROP TABLE x` after which a real `x_archive` is gone is refused. The rows a module writes as its table is made or renamed are allowed up to the number of those tables. A module that is not on the list and keeps tables of its own is refused under a gate; run that migration without one.

**If the text ended the transaction.** A hidden `COMMIT` is SQLite's to obey, and what ran before it is then permanent. The check sees it at that statement: nothing more of the file is sent, the file is not recorded, and the refusal says that the transaction was ended and that what ran stays - it does not say the database is as it was. And when SQLite answers the `ROLLBACK` that follows a failed migration with an error - there was no transaction left to roll back - the message carries that answer, gate or no gate.

**What the effect check does not see**, precisely: rows changed by a statement hidden inside a statement that is itself an `INSERT`, `UPDATE`, `DELETE` or `REPLACE`, or that begins with `WITH` - the count says that rows changed, not whose, and not whether they were deleted, so an `insert into log ..` with a `delete from users` hidden behind it empties `users`; a hidden statement that changed no row and no schema; behind a `CREATE VIRTUAL TABLE`, a table dropped and made again with the same text, since the number is not held there; what a trigger does when a later statement fires it (where its body can be read, [making it is `destructive`](#what-a-pending-file-does)); a database that is attached. For those the reader is the only line on SQLite. And a file that runs `-- outside a transaction` cannot be rolled back: there the check stops at the statement, says what changed, sends nothing more and does not record the file, and what ran stays; a transaction such a statement left open is rolled back, and the message says that this is all that was. Without a gate nothing of this runs: the file is sent whole, as it always was. A migration that reaches past its kind on purpose - an `UPDATE` of `sqlite_master` under `PRAGMA writable_schema`, a `PRAGMA schema_version = ..` - is refused under a gate; run that one without it. All of it was measured on one driver (modernc.org/sqlite 1.64, SQLite 3.54): another driver's `total_changes()` and handling of two statements were not.

**Neither engine: the database's own code.** The gate reads the migration, not what the database already holds. A trigger or a rule on a table the migration writes to, a column's stored default, a domain's check, an operator or a cast defined over a function, a view over a function: each runs when a plain `INSERT` does, and none of it is in the file. An `insert into t values (1)` passes a gate on all four classes and deletes rows if a trigger on `t` says so. With a database, `check` names the triggers and rules it finds on the tables the pending files write to (`note 0007_x.sql writes to orders, which has the trigger orders_audit ..`; `existing` in the JSON) - Postgres's `pg_trigger` and `pg_rewrite`, SQLite's `sqlite_master`, a table matched by its name in any schema, a quoted table name not looked up. It is a note, and no gate stops on it: the body of a trigger is not read, and the commonest trigger there is - the one that keeps `updated_at` - would otherwise stop every migration that writes to its table. Defaults, domains, operators, casts and views are not looked up at all.

### What check verifies

- **What `status` does**: a file that changed after it ran, a file the database records and the build lacks. Exit `1`, as `up` would refuse.
- **Order**: a pending file numbered below one the database already has - two branches merged. `up` applies it; this database gets it after the later one, a new database before. Named `order`.
- **A trial.** On SQLite the pending files are applied, by `Up` itself, to a copy: `VACUUM INTO` a file in a temporary folder - the engine's own snapshot, which reads the database and does not write it - opened with your driver, foreign keys as your connection has them; the folder is removed. The copy is your whole database, so the folder is made for your user alone (`0700`, the file `0600`; [on Windows](#file-permissions-on-windows) that is the folder's own access list), removed when the command ends or is interrupted, and - for a process killed outright - a `borgo-migrate-check-*` folder more than a day old is removed by the next run. An interrupt removes the copy and ends the trial; it does not end your process when `Check` is called from your own code - your handler has the signal too. A database above 1 GiB is not copied unless you pass `--try`. **In a rollback journal** (`journal_mode` other than `wal`) the copy holds a read lock for as long as it reads the file, and SQLite makes writers wait for it or fail after their `busy_timeout`: the trial's line says so when that is the mode. In WAL it holds nobody up. On Postgres nothing is tried unless you pass `--try`: then the pending files are sent in one transaction that is rolled back, on a session of its own that is then ended, with a `lock_timeout` of three seconds and a `statement_timeout` of a minute (`Migrator.TrialTimeout`). A file can lift a session's own timeouts, so the limit that holds is kept by the command: each statement runs under a deadline a quarter longer, and when it passes the query is cancelled from outside. **That transaction takes the locks the real run takes, for as long as it lasts** - a rolled-back `ALTER TABLE` still made every query on the table wait while it ran - so it is for a staging copy, not for the database that serves. A file that runs outside a transaction is never tried.
- **What a trial does not run.** A trial runs your files, and a file reaches wherever it points. So the pending files are **not tried** - `trial: not tried`, with the file and the reason - when one of them, on SQLite, attaches or detaches a database, writes a copy with `VACUUM INTO`, or calls `load_extension`; and on Postgres when one calls `setval` or `nextval` (a rollback does not undo a sequence, and a trial could move one backward), takes an advisory lock, runs a command on the server with `COPY .. PROGRAM`, or sets `lock_timeout` or `statement_timeout` (the limits the trial runs under). A file can reach a sequence in ways the reader does not read - `"setval"(..)`, a `DO` block, a function - so the trial also looks: every sequence is read before and after each file, and when one moved the trial's state is not `passed`, and the line names the file, the sequence and both values (`moved` in the JSON). It is **`passed, with gaps`** when that is an `INSERT`'s doing and nothing else can be: every sequence that moved belongs to a column (serial or identity), moved in its own direction by no more than the rows the trial inserted into that column's table - or by a thousand values at most, for the rows that took a value and were not inserted, as with `ON CONFLICT DO NOTHING` -, and the file holds no statement the reader could not read; the next rows of those tables skip the ids the trial used. It is **`unknown`** otherwise - a sequence of no column, a sequence that a default's function threw far ahead, a `DO` block, a call, a `SELECT` in the file. What is said of a sequence is where it stands after the rollback: an `ALTER SEQUENCE .. RESTART` goes back with it, and the line says that it did. A sequence is never set back: your app may have used it meanwhile. **A trial on Postgres runs on the live database, inside a transaction that is rolled back; sequence values it uses are not given back** - the trial's own line says so each time. What else is not undone on Postgres: a `NOTIFY` is never sent, and whatever a function does outside the database - a file, another server - stays done. On SQLite the refusal is a scan of the file's words: the driver's authorizer, which could refuse these at the engine, is not reachable through `database/sql`, and nothing else keeps a connection from attaching another file.
- **If the command is killed.** An interrupt (Ctrl-C, `SIGTERM`) removes the SQLite copy and ends a Postgres trial's session. `SIGKILL` cannot be caught: the SQLite copy - your whole database, in a `0700` folder - stays in the temporary directory until a `check` run more than a day later removes it, so remove `borgo-migrate-check-*` yourself after one; and on Postgres the statement that was running goes on until it ends, the server notices the client is gone (on 14 and later the trial asks it to look every second, with `client_connection_check_interval`), or its timeout fires - holding its locks until then.

| Flag | Does |
| --- | --- |
| `--fail-on <classes>` | exit `3` when a class of the list - `destructive`, `blocking`, `incompatible`, `unknown`, `order`, commas between - is found unacknowledged. **A gate on `destructive`, `blocking` or `incompatible` stops on `unknown` too**: a statement that could not be read was not found free of anything, and the output says "could not be read, so the gate did not judge it" |
| `--json` | one object: `version` (`1`), `dialect`, `offline`, `migrations` (each `name`, `outside`, `package`, `findings` with `class`, `rule`, `line`, `statement`, `why` and `acknowledged`, and `ignored` with `line`, `text`, `why`), `problems`, `functions` (`checked`, or why the database was not asked), `trial` (`state`: `passed`, `failed`, `not tried`, `unknown`; `reason`; `failed`; `moved`) and `failed`. When the database cannot be read: `version` and `error` |
| `--try`, `--no-try` | try whatever the size or the engine; do not try |
| `--offline` | read no database: every file of the build is classified, or with `--since <file>` those after the last one production has. No trial |

Exit codes: `0` nothing stands in the way; `1` `up` would refuse the database, the trial failed, or the database could not be read; `2` a misuse; `3` `--fail-on` found something (when both `1` and `3` apply, `1`); and from `borgo migrate` alone, `4`: borgo could not build or run the app's binary - no Go, a build that fails - and nothing was asked of the database. With `--json` that too is an object on stdout, `version` and `error`. `migrate.New(...).Check(ctx, migrate.CheckOptions{})` returns the same report as a value.

### Deploys in steps

During a deploy two releases meet one schema. Under [`borgo deploy push`](deploy.md#borgo-deploy-push) the new release migrates at boot, and when it then fails its health check the push starts the release before again - on a database that was already migrated, for as long as it takes you to fix the new one. With two instances behind a proxy, or a migration run as a step before the deploy, it is by design. So a migration is written for the release *before* it too:

1. **Expand.** Add what the new code needs and take nothing away: a new table, a new column that is nullable or has a default. The old code does not name it and goes on working.
2. **Move.** Deploy the code that writes the new shape and no longer needs the old one. Copy old rows across in batches, with a `WHERE`.
3. **Contract.** In a later release, when no running code needs the old shape, a file drops or renames it. That file is `destructive` and `incompatible`, and says so above the statement.

A rename is a contract and an expand at once, which is why it is `incompatible`: add the new column, write both, move, drop the old.

`borgo deploy push` runs no migration - the release's own `main` does, at boot - so the gate is not in the push. It is in the runner, and only if you ask for it:

```go no-check
runner := migrate.New(conn, dir, migrate.Postgres)
runner.Gate = []migrate.Class{migrate.Destructive, migrate.Incompatible}
```

With a `Gate`, `Up` refuses - before anything is applied, the files before it included - a pending file with a finding of one of those classes that no line above its statement acknowledges: `migrate.ErrGate`, [BORGO_E9078](errors.md#borgo_e9078). A gate also refuses what the reader could not read (`unknown`) until the file says what it does, and a migration that is a symbolic link, which no comment acknowledges. It does not judge a package's files. On a new Postgres database a refusal leaves the empty table of migrations behind, made before the files were judged, and nothing else. At boot under `borgo deploy push` that is a release that does not come up: the push starts the one before again and says so, and the database is as it was. `migrate up --fail-on destructive,incompatible` is the same gate for a step that runs once per deploy, and `borgo migrate check --fail-on ...` in CI, against a database the job can reach or `--offline --since <the last file production has>`, says it before the push. An app that sets none of these runs as it did in 1.x.

### A backup proved to restore

`ErrAhead` says "restore the backup taken before the upgrade". `migrate backup <file>` takes one, on SQLite, and does not call it a backup until it has been read back:

```bash
./app migrate backup /data/backups/before-0012.db
```

1. The backup is written as `<file>.partial`, created first with mode `0600`, and given its name only when everything below has passed: a run that is killed leaves no file that reads as a backup. Never over a file that exists. Write it into a folder only you can write: the name is made, then opened again by SQLite.
2. The source's write lock is taken on a connection of its own, so the source stands still: **writers wait for their own `busy_timeout`, then fail**, until the command ends; readers do not wait. A pool held to one connection has none to spare, and a pool whose other connections are all in use has none now: the command asks for a second for one second, then goes on without it; the lock is not taken, `held` is `false`, and the output says so.
3. SQLite writes the backup itself, `VACUUM INTO`, its snapshot of a live database.
4. The backup is opened and `PRAGMA integrity_check` must answer `ok`.
5. The schema as `sqlite_master` states it, the number of rows of every table, and the names and checksums in the table of migrations are compared, backup against source. With `--content`, every row of every table as well - both are read in full, under the lock.

Exit `0` only when all of it agrees; otherwise `1`, and the file is removed. The output says what "verified" was said of, and of what it was not:

```text
verified /data/backups/before-0012.db: 28672 bytes, sqlite's integrity check passed; 4 tables (1 rows) and 1 migrations
compared with the source and the same: sqlite's integrity check of the file; the schema: every table, index, view and trigger as sqlite_master states it; row counts of every table; the migrations recorded, name and checksum
not compared: row content: the rows were counted, not read (--content reads them); foreign keys, which the integrity check does not look at; user_version, application_id and the other values of the file's header
this is one backup, at one moment: not a schedule, and not a copy kept elsewhere
```

That is a run's output, on a small database, with the path changed.

`--json` prints `path`, `verified`, `held`, `tables`, `rows`, `migrations`, `bytes`, `compared` and `notCompared`. `Backup(ctx, path, migrate.BackupOptions{Content: true})` is the same as a function.

What this is not. Without `--content` it compares counts, not rows - the integrity check is the engine's word on the pages. It verifies **one backup at one moment**: it is no schedule, keeps nothing elsewhere and prunes nothing; a backup on the disk that fails with the database is not one. For continuous replication of a SQLite file, a tool made for it does that.

**On Postgres** a backup is proved by restoring it somewhere else, so the command needs to be told where:

```bash
./app migrate backup /backups/before-0012.dump --restore-into env:RESTORE_CHECK_URL
```

`--restore-into` names a scratch database - an address, or better `env:NAME`, the variable that holds it, which keeps it out of the shell's history and the process list; `--source` is the address `pg_dump` connects by, `env:DATABASE_URL` unless said. It needs `pg_dump` and `pg_restore` on `PATH`. Then:

1. The scratch database is refused when it is the source - the two servers are asked who they are, so `localhost` for `127.0.0.1` does not pass - and when it is not empty: a table, a view, a sequence, a function, a type or a schema of its own.
2. A snapshot of the source is exported, and `pg_dump --format=custom --snapshot` writes it to `<file>.partial`, made `0600`, never over a file that exists, and given its name only when it is proved. **The file is a full logical backup of the database: owners and privileges are in it.** (Roles and tablespaces are the server's, and in no `pg_dump` of a database.)
3. `pg_restore --exit-on-error --single-transaction` restores the file into the scratch database - with its owners and grants when the scratch role is a superuser of a server that has every role the source names. Anywhere else it is restored with `--no-owner --no-privileges`, and the output says "restored without owners and grants; not compared": the file holds them, and they were not proved to restore.
4. Compared, restore against the source at that same snapshot - writes that came meanwhile do not count as a difference: the table of migrations; columns, indexes and constraints; views and materialized views, functions and procedures, by their definition; triggers; enum types, extensions and row security policies; the number of rows of every table; owners and grants of tables, views and sequences, when they were restored; and sequence values, which are outside every snapshot - the value restored must lie between the source's before the dump and after it. With `--content`, a checksum of the rows of every table: every row of both databases is read once more, which on a large database takes about as long as the dump did.

Not compared, and printed as such: row content without `--content`; comments, large objects, event triggers, publications and subscriptions; grants on functions, types and schemas, and default privileges.

Exit `0` only when all of it agrees; otherwise `1`, and the dump is removed. The scratch database is left as restored: creating it and dropping it are yours, and nothing here drops anything. The source holds one read-only transaction from the dump to the end of the comparison: no lock beyond `pg_dump`'s own, and vacuum keeps the rows that transaction can see for that long. The passwords reach the two tools in a password file only your user can read, removed afterwards and on an interrupt - not in an argument, where `ps` shows them - and no message prints an address or a password; an address you write out after `--restore-into` or `--source` is in the process list all the same, and the command says so. `migrate.BackupPostgres(ctx, path, migrate.PostgresBackup{Source, RestoreInto, Content})` is the same as a function.

Without `--restore-into`, or without the tools, the command writes nothing and exits `1` with "not verified", and prints the commands to do it by hand:

```bash
pg_dump --format=custom --file=backup.dump "$DATABASE_URL"
createdb restore_check        # an empty database, not on the server that serves
pg_restore --no-owner --exit-on-error --dbname="$RESTORE_CHECK_URL" backup.dump
psql "$RESTORE_CHECK_URL" -c 'select count(*) from schema_migrations'
```

A dump that has never been restored is a hope. No command here prints a connection string, and none restores over anything.

### File permissions on Windows

`0600` and `0700` are what these commands ask of the system, and on Linux and macOS they are what the file gets. Windows has no such modes: Go maps them to the read-only bit, and a file takes the access list of the folder it is made in. The trial's copy and the password file are made under `%TEMP%`, which is your user's own unless the machine was set up otherwise. A backup is as open as the folder you name for it: name one only you can read. And Windows deletes no file that is open, so an interrupt during a trial may leave the copy's folder behind until the run that finds it a day old.
