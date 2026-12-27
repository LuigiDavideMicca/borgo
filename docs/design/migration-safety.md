# Design note: migrations that can be checked before they run

Status: **built for 2.0**, provisional (`migrate/classify.go`, `migrate/check.go`, `migrate/backup.go`; documented in [migrations](../migrate.md#checking-before-a-deploy)). It covers the line of the 2.0 plan that reads "Migrations: verification before deploy, detection of destructive ones, compatibility with progressive deploys, verification of backup and restore". Where the build differs from this note, a line beginning "As built" says how.

## What 1.x does, and what it leaves open

Package `migrate` applies ordered `.sql` files, each in a transaction with the row that records it, refuses a file that changed after it ran and a database a newer build migrated, and has no down. `migrate status` says where each file stands; `migrate up --dry-run` names what would run. Nothing reads what a pending file *does*. The questions a person asks before a deploy are answered by reading the SQL by eye:

- does this file lose data;
- does it stop the table for as long as the table is big;
- will the release that is still running - for the seconds of a switch, or for the hours of a two-step deploy - work on the schema this file leaves;
- does it apply at all on the database as it is now;
- if it goes wrong, is there a backup, and does that backup restore.

Where migrations run matters for the third part. **`borgo deploy push` runs no migration**: it uploads, builds and starts the release, and the release's own `main` calls `Up` at boot (or the box runs `./app migrate up` as a step of its own). So the check is not wired into `deploy push` - that would be the push reaching for a database it has never touched, from a machine that usually cannot reach it. It is wired where migrations run: the app's binary.

## The four parts

### 1. Classification

Every statement of a pending file is read and given zero or more classes:

| Class | Means |
| --- | --- |
| `destructive` | data that is there now is gone afterwards, or overwritten in every row |
| `blocking` | the engine documents a lock that stops writes (or reads) for as long as the table is big |
| `incompatible` | code written for the schema before this file may fail on the schema after it |
| `unknown` | the reader could not tell. Never read as safe |

The reader is `split` (`statements.go`), the one the runner already uses to refuse `COMMIT`: comments dropped, quoted text folded to one word, dollar-quoted bodies whole. No second tokenizer is written; the classifier only cuts those words further at `(`, `)` and `,`. A `DROP TABLE` inside a comment, a string or a function body is therefore not a statement, and a statement the classifier has no rule for is `unknown`, by a closed list of the statements it knows to be additive - not by a list of the ones it knows to be dangerous.

This is a report on the app's own files, which stay the app's business: nothing here refuses to run one unless the developer asked for a gate (part 3). The grammar of a *package's* migrations (`grammar.go`) is another thing - it restricts - and is not reused: it refuses most of what an app legitimately writes.

The rules, each with the page of the engine's documentation it was checked against:

| Statement | Postgres | SQLite | Source |
| --- | --- | --- | --- |
| `DROP TABLE` | destructive, incompatible | destructive, incompatible | pg `sql-droptable`; sqlite `lang_droptable` ("completely removed from the database schema and the disk file") |
| `DROP TABLE x` after `INSERT INTO y .. SELECT .. FROM x` and followed in the file by `ALTER TABLE y RENAME TO x` | unknown (the same) | unknown (a rebuild: what the new table keeps is not compared); with no such copy before it, a `DROP TABLE` like any other | sqlite `lang_altertable` §7, the twelve steps |
| `ALTER TABLE .. DROP [COLUMN]` | destructive, incompatible | destructive, incompatible, blocking | pg `sql-altertable` ("makes it invisible to SQL operations"); sqlite `lang_altertable` §5 ("rewrites its content to purge the data") |
| `TRUNCATE` | destructive | (no such statement: unknown) | pg `sql-truncate` |
| `DELETE`/`UPDATE` with no `WHERE`, or a `WHERE` that names no column | destructive | destructive | sqlite `lang_delete` ("all records in the table are deleted"). Whether a `WHERE` that names a column ever leaves a row out is undecidable from the text, and is not decided |
| `UPDATE` with no `WHERE` | destructive | destructive | every row is overwritten |
| `DROP SCHEMA`, `DROP DATABASE`, `DROP MATERIALIZED VIEW` | destructive, incompatible | - | pg `sql-dropschema` ("removes schemas from the database"), `sql-dropdatabase` ("deletes the directory containing the data ... cannot be undone"), `sql-dropmaterializedview` |
| `DROP VIEW` | incompatible | incompatible | |
| `ALTER TABLE .. RENAME ..` (table, column, constraint), `ALTER .. RENAME` | incompatible | incompatible | pg `sql-altertable`; sqlite `lang_altertable` §2-3 |
| `ADD COLUMN .. NOT NULL` with no `DEFAULT` | incompatible | incompatible (and SQLite refuses it) | sqlite `lang_altertable` §4 |
| `ADD COLUMN` with a default of `clock_timestamp()`, `random()`, `timeofday()`, `currval()`; `GENERATED .. STORED`; identity | blocking (table rewritten under `ACCESS EXCLUSIVE`) | - | pg `sql-altertable`, Notes (names `clock_timestamp()`); pg `xfunc-volatility` ("some examples are `random()`, `currval()`, `timeofday()`") |
| `ADD COLUMN` with a default of `now()`, `transaction_timestamp()`, `CURRENT_TIMESTAMP` | no class | - | pg `xfunc-volatility` ("the `current_timestamp` family of functions qualify as `STABLE`"), `functions-datetime` (`now()` is `transaction_timestamp()`); `sql-altertable` rewrites only for a volatile default |
| `ADD COLUMN` whose default calls any other function, or of a `serial` type | unknown | - | no page read says `gen_random_uuid()` or `nextval()` is volatile in so many words, so the reader does not |
| `ALTER COLUMN .. TYPE` | blocking, unknown (may narrow) | - | pg `sql-altertable`, Notes ("will normally cause the entire table and its indexes to be rewritten") |
| `ALTER COLUMN .. SET NOT NULL` | blocking, incompatible | - | pg `sql-altertable` ("scanning the entire table") |
| `ADD [CONSTRAINT] CHECK / FOREIGN KEY` | incompatible; blocking unless `NOT VALID` | - | pg `sql-altertable` ("this potentially-lengthy scan is skipped") |
| `ADD [CONSTRAINT] PRIMARY KEY / UNIQUE` | incompatible; blocking unless `USING INDEX` | - | pg `sql-altertable`, `ADD table_constraint_using_index` |
| `CREATE INDEX` without `CONCURRENTLY` | blocking ("locks out writes (but not reads)") | - | pg `sql-createindex` |
| `CREATE UNIQUE INDEX` | incompatible (and blocking as above) | incompatible | a rule the old code was not written to keep |
| `DROP CONSTRAINT`, `DROP DEFAULT` | unknown (whether the old code relies on it cannot be read) | - | |
| anything not in the list of additive statements | unknown | unknown | |

Additive, and given no class: `CREATE TABLE`, `CREATE INDEX` (within the rules above), `CREATE VIEW` (not `OR REPLACE`), `CREATE TYPE`, `CREATE SEQUENCE`, `CREATE SCHEMA`, `CREATE EXTENSION`, `INSERT` (not `OR REPLACE`, not `ON CONFLICT DO UPDATE`), `UPDATE`/`DELETE` with a `WHERE`, `COMMENT ON`, `ANALYZE`, `DROP INDEX`, and of `ALTER TABLE`: `ADD COLUMN` within the rules above, `SET DEFAULT`, `DROP NOT NULL`, `VALIDATE CONSTRAINT`.

What `unknown` covers: a `SELECT` (it may call a function), `DO`, `CALL`, `CREATE [OR REPLACE] FUNCTION`/`PROCEDURE`/`TRIGGER` (what the body does when it runs is not read), `PRAGMA`, `GRANT`, `MERGE`, `REPLACE`, `VACUUM`, `REINDEX`, `CLUSTER`, any `ALTER` this table does not name, a file holding a NUL byte (SQLite stops reading a statement there), a file that is a symbolic link, and a type change, of which the reader cannot say whether the new type holds every old value.

Limits said plainly: the reader sees one file, not the schema. It does not know how large a table is, so `blocking` means "for as long as the table is big", and is noise on a table of ten rows. It does not know that the table a file drops was created by the file before it. It does not follow a function. A `WHERE` is taken as a filter without being evaluated, three spellings of "always true" aside.

**The acknowledgment.** (As first built, per file; since the review it is per statement, the line directly above it - see [After the review](#after-the-review).) A finding is silenced where the developer wrote, among the comment lines that open the file, on purpose:

```sql
-- borgo: destructive, the legacy_sessions table was emptied in 0041 and nothing reads it
drop table legacy_sessions;
```

`-- borgo: <class>, <reason>`, one line per class, the reason not empty. It covers that class for that file, is printed in the report with its reason, and - being in the file - is in the review of the change and in the checksum. Only `--` lines before the first statement count: one inside a block comment or after a statement is text.

Rejected: an acknowledgment in a file beside the migrations (drifts from what it vouches for), a flag on the command line (acknowledges whatever is pending that day), and per-statement marks (a second syntax to get wrong; a file that needs two reasons is two files).

### 2. Verification before a deploy: `migrate check`

A third subcommand of the app's own `migrate`, so that it has the files and the driver: `./app migrate check`, and `borgo migrate check`, which builds and runs it as it does `status`.

It reports, changing nothing in the database it is given:

- what `status` reports - `changed`, `missing` - and exits 1 for them as `up` would refuse;
- a pending file numbered below one already applied (**out of order**: this database gets it after, every other one before);
- the classification of every pending file, with acknowledgments;
- **a trial**: whether the pending files apply.

The trial never writes to the database it checks:

- **SQLite**: `VACUUM INTO` a file in a temporary directory of its own - the engine's snapshot of a live database, which reads the source and does not write it - opened with the same driver (`db.Driver()`), foreign keys set as the app's connection has them; the real `Up` runs on that copy; the copy is deleted. Skipped, and said so, above 1 GiB unless `--try`.
- **Postgres**: not tried by default. With `--try`, the pending files are sent inside one transaction that is rolled back, with a `lock_timeout`, when none of them runs outside a transaction. That takes the locks the real run would take, for as long as the trial lasts, so it is for a staging copy or a CI database and the page says so. No database is created or dropped. A sequence advanced by the trial stays advanced.

As built differently from the first guidance: that guidance had the Postgres trial on by default. A rolled-back `ALTER TABLE` on the live database still held `ACCESS EXCLUSIVE` while it rewrote the table - the check would have been the outage it is there to prevent.

`--offline` reads no database: every file is classified, or those after `--since <file>`; no trial. `--json` prints one object with `"version": 1`. `--fail-on` takes a list of `destructive`, `blocking`, `incompatible`, `unknown`, `order`.

Exit codes: `0` nothing stands in the way; `1` `up` would refuse the database, or the trial failed, or the database could not be read; `2` misuse; `3` a class named by `--fail-on` was found, unacknowledged.

### 3. Progressive deploys

The pattern is expand, then contract, in borgo's words: a release only *adds* what it needs (a new column nullable or with a default, a new table); the release after it stops using the old shape; a third file, in a later release, removes it. A file that removes or renames is `incompatible` and belongs to a release that deploys after the code that stopped needing the old shape is the only code running. `docs/upgrading.md` already speaks this way of `borgo_jobs`: the migration first, the deploy after.

The gate is opt-in, and sits in the runner:

- `Migrator.Gate []Class`: `Up` refuses, before anything is applied, a pending file with an unacknowledged finding of one of those classes - `ErrGate`, [BORGO_E9078]. At boot under `borgo deploy push` that is a release that does not come up: the push starts the one before again and says so (`BORGO_E8009`), with nothing migrated.
- `migrate up --fail-on <classes>` is the same for the step that runs once per deploy.

No default changes: an app that sets neither runs as in 1.x. Rejected: making `deploy push` run the check (it runs no migration and usually cannot reach the database), and a gate on by default (the app's migrations are the app's; a 1.x app with a `DROP TABLE` pending would stop booting on upgrade).

### 4. A backup that is proved to restore: `migrate backup`

The smallest thing that is true. `./app migrate backup <file>`:

- **SQLite**: takes the write lock on the source (`BEGIN IMMEDIATE`, on a connection of its own - writers wait, readers do not), so that the source stands still; on a second connection writes the backup with `VACUUM INTO`, into a file it created first with mode 0600 and refuses to overwrite; attaches the backup; runs `PRAGMA integrity_check` on it; compares, backup against source, the schema (`sqlite_master`), the number of rows of every table, and the rows of the migrations table; detaches, releases. Exit 0 only when all of it agrees. A backup that fails a check is removed.
- **Postgres**: the binary has a `*sql.DB`, not the URL, and shells out to nothing. It reports "not verified" (exit 1) with the commands to do it by hand - `pg_dump` to a file, `pg_restore` into a scratch database - written with `$DATABASE_URL`, never with a value.

It never restores over anything, and prints no connection string. It verifies one backup at one moment: not a schedule, not retention, not that the file is kept somewhere else.

As built, second round: with `--restore-into <url or env:NAME>` and `pg_dump`/`pg_restore` on `PATH`, the dump is taken of an exported snapshot, restored into the scratch database the developer names, and compared at that snapshot. The scratch is refused when the servers say it is the source, or when it is not empty. Passwords go to the tools in a 0600 password file (`PGPASSFILE`), which libpq documents as the alternative to `PGPASSWORD`, whose own page warns that an environment can be visible in `ps`.

As built, second round, the gate: a gate on `destructive`, `blocking` or `incompatible` also stops on `unknown`. The first build let `SELECT drop_everything()` through a gate named "destructive" because it had not been read; a statement not read was not found free of anything. `PRAGMA integrity_check` answers "a single row with the value 'ok'" when it finds no errors (sqlite `pragma.html`), which is what the backup requires.

## Hostile input

The files come from the `fs.FS` the app hands over; `fs.ReadDir` gives base names only, so no name reaches outside it. A symbolic link among them (an `os.DirFS` follows it) is reported `unknown`. The backup's path is the only path a person gives: it is created exclusively, passed to SQLite as a bound value, never spliced into SQL. The classifier is linear in the size of the file.

## After the review

An independent review of the first build ran 229 statements through the reader, and found 29 it gave no class or a milder one, three of them ways to run a statement the gate never saw. What changed, and why each way.

**The reader and the engine must end a statement at the same place.** The splitter read Postgres's `E'..'` escapes, dollar quotes and SQLite's trigger bodies on both engines. Each is one engine's: read on the other, the reader took for a string or a body what the engine ran as statements. Each is now read only where the engine reads it, and a test (`dbtest`, the differential test) gives one corpus to the reader and to both engines and fails wherever an engine drops a table the reader did not read a `DROP` of. It found two more partings the review had not: a Postgres trigger on a table called `begin`, and a function parameter called `begin` of a type called `atomic`. What no file can settle is asked of the server (`standard_conforming_strings`) or said (a SQLite driver that runs a text with an unbound `$name`).

**What runs inside a statement is the statement's.** A function called from an `INSERT`, a `DEFAULT`, a `CHECK`, an index, a view; a `DELETE` in a `WITH` under `CREATE TABLE .. AS`. Rejected: following the function (the reader reads a file, not a database). Chosen: a closed list of the engines' own functions that their documentation describes as computing a value, and `unknown` for any other name before a parenthesis - with the keywords, the types written with a length, and the places where a name before a parenthesis is a table, listed. The list is short on purpose: a function missing from it costs one line of acknowledgment, a function wrongly on it costs a table.

**An acknowledgment covers one statement.** A line at the top of a file covered every statement of its class in the file, those added after the review of the line included, and a file that acknowledged `unknown` for its trigger was ungated for anything else unreadable. The line now stands directly above its statement. Rejected: a count in the file-level line (`-- borgo: destructive x2`), which says how many and not which. The file-level form is gone rather than kept beside the new one: the API is provisional, and two forms would be two things to review. A line that acknowledges nothing is reported, so the old form does not fail in silence.

**A package's files are outside the gate.** Their hash is locked and they were held to a grammar stricter than any class here; an app could only have removed its gate.

**Named rules for what was a shrug.** `GRANT`, `ALTER TYPE .. ADD VALUE` and `CREATE FUNCTION` get no class, each on the page that says it touches no row; `CREATE TRIGGER`, row security, `REVOKE` and a replaced view are `incompatible`; the lock-takers are `blocking` by the lock their page names. A default of `gen_random_uuid()` or `nextval()`, and a serial column, are `blocking`: no page calls them volatile, the catalog does, and the table was seen to be rewritten on PostgreSQL 18. On thirty ordinary migrations a gate on `destructive` stopped nine files, every one on `unknown`; it now stops three (an upsert, `setval`, and a column of an enum type, which the reader cannot tell from a domain).

**A trial runs the files, so it does not run every file.** `ATTACH`, `VACUUM INTO`, `load_extension`; `setval`, `nextval`, an advisory lock, a timeout set by the file. Rejected: SQLite's authorizer, which would refuse them at the engine - `database/sql` does not reach it, and borgo does not import a driver. The Postgres trial's session is ended, not returned to the pool.

**A backup is the whole database, and "verified" lists what it was said of.** The dump keeps owners and privileges; the restore drops them only where the scratch role cannot be the owners, and says so. Views, functions, triggers, enum types, policies and sequence values joined the comparison; row content is optional (`--content`), since it reads every row twice. The file is written under another name until it is proved.

Left as they are, each for its reason: `"random"()` as a default is `unknown`, not `blocking` (quoted text is folded before the reader sees it); a rebuild whose copy selects `NULL` is `unknown` (the select list is not read); `COPY .. FROM stdin` and a `psql` backslash line are `unknown` (the driver refuses them); `ALTER INDEX .. RENAME`, `statement_timestamp()` and a table made and dropped in one file are over-reported. All the Postgres rules were observed on 18 only.
