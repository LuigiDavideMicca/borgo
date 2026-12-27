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

## After the second review: the engine refuses what the reader did not see

A second review found five more places where the reader read less than the database ran - an empty `BEGIN ATOMIC END` body, an `E` string continued on the next line, the `e` that ends a name before a string, U+FEFF as SQLite's white space, a function of the app's named like a keyword. Two reviews, new holes each time: a reader of two dialects written by hand will keep having them. So the first answer is not a better reader. It is a runner under which a wrong reader is a refusal.

### One statement per round trip (Postgres)

1.x sent the app's own file whole, in one `Exec`. With no arguments a driver sends that by the simple query protocol, and Postgres runs every command it finds in the text: the statements that ran were the ones *its* lexer found. A package's file was already sent a statement at a time, each prepared first.

What `PrepareContext` then `ExecContext` does, run on PostgreSQL 18.7 with pgx 5.13 (`database/sql`), no arguments:

| Statement | Result |
| --- | --- |
| `CREATE TABLE`, `ALTER TABLE`, `INSERT`, `UPDATE`, `SELECT`, `TRUNCATE`, `COMMENT ON`, `GRANT`, `CREATE VIEW`, `CREATE TYPE`, `ALTER TYPE .. ADD VALUE`, `ANALYZE`, `EXPLAIN`, `LISTEN` | runs |
| `CREATE INDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `REINDEX .. CONCURRENTLY`, `VACUUM`, outside a transaction | runs |
| `DO $$ .. $$`, `CREATE FUNCTION .. AS $f$ .. $f$`, `CALL` | runs |
| `CREATE FUNCTION .. BEGIN ATOMIC a; b; END`, the same with an empty body, `CREATE PROCEDURE .. BEGIN ATOMIC` | runs: one command to the server, its inner semicolons included |
| `CREATE RULE .. DO ALSO (a; b)` | runs, as one command |
| `SET`, `SET LOCAL` | runs |
| a text that ends in `;`, in `;;`, in a comment; a text that is only a comment; an empty text | runs (nothing, for the last two) |
| `a; b` - two commands, DDL or not, in a transaction or outside | refused at prepare: `cannot insert multiple commands into a prepared statement` (SQLSTATE 42601); neither ran |
| `COPY .. TO STDOUT` | runs |
| `COPY .. FROM STDIN` | waits for data that never comes, prepared or not: no migration through `database/sql` could use it before either |
| `LOCK TABLE` outside a transaction | refused by the server, as it is unprepared |

The same in every `default_query_exec_mode` of pgx - `cache_statement`, `cache_describe`, `describe_exec`, `exec`, `simple_protocol`: `Prepare` is a `Parse` message whatever the mode, and the refusal is the server's, of the `Parse`. Any driver's `Prepare` is one, since `database/sql` hands it the text and the server has no other way to prepare; a driver that emulated `Prepare` on the client would lose this, and none that borgo documents does.

So in 2.0 the runner sends every Postgres migration - the app's as well as a package's, in a transaction or outside one, and in `check --try` - as the statements the reader read, each prepared and run alone. A piece the server reads two commands in is refused before any of it runs: `migrate.ErrSeveral`, BORGO_E9079, naming the file and the line the piece begins on. To cut a rule's `(a; b)` as the server does, the reader keeps a semicolon inside parentheses in its statement, as psql does.

The proof that this does not lean on the reader: `dbtest/migrate_engine_refuses_test.go`, built with the tag `borgo_old_reader`, which takes the reader back to where it parted from Postgres before both reviews. Nine texts that once dropped a table nobody had read a `DROP` of - the empty bodies, the continued strings, `a$e'\'`, the trigger on a table named `begin`, the parameter list `( begin atomic )` - are given to `Up` with no gate; each is refused with `ErrSeveral` and every table is still there.

What it does not cover: a piece that is *one* command to the server and another one than the reader read (a string the two end at different places, with a function call in the difference). For that the runner pins the one setting that moves where a string ends: `standard_conforming_strings` is turned on at the start of every file, again after any statement that may have changed a setting (`SET`, `RESET`, `DO`, `CALL`, a `SELECT`, a call of a function not on the list), and read before the file is recorded - a file that leaves it off fails and is rolled back. And the engine's message is matched by its English text: on a server with another `lc_messages` the piece is still refused, with the server's own error and without the code.

**SQLite has no such line.** `sqlite3_prepare` compiles the first statement of a text and hands back the rest; what a driver does with the rest is its own. `modernc.org/sqlite` 1.64 (SQLite 3.54.1), measured: `Prepare` keeps the text and `Exec` runs every statement in it - `select 1; drop table a` dropped the table, prepared or not - and three `SELECT`s give one result set, so the count cannot be read back either. A cgo driver that compiles only the first statement would skip the rest in silence, which is no better. Nothing in `database/sql` asks the engine how many statements a text holds. So on SQLite the app's file is sent whole, as in 1.x, and the reader is the only line; the docs say so.

Rejected: sending SQLite files by the reader's pieces (no refusal gained, and a new way for a correct file to fail); `EXPLAIN` in front of a piece to make the engine parse it (a driver that loops runs the second statement for real).

### Functions by the catalog

The reader took a name before `(` for a call unless it was on a list of 78 words - keywords and types - and for a harmless call when it was on a list of the engine's functions. 27 of the 78 can be the name of a function on Postgres, and 29 of the 35 listed functions can be shadowed by one with other argument types. Now:

- `check` with a database, and the gate, ask it: on Postgres every function name outside `pg_catalog`, in any schema (the search path of the session that will run the file is not the one that asks); on SQLite `pragma_function_list` where `builtin = 0` (3.30 and later: the functions the app or the driver registered on the connection). A call of such a name is `unknown/calls-function`, keyword or listed or not.
- A function, procedure or aggregate a pending file defines makes its name the app's from there on, in that file and the ones after it; one defined under a quoted name, which the reader does not keep, makes every listed and keyword name suspect.
- `CREATE FUNCTION`, `PROCEDURE`, `AGGREGATE`, `TRIGGER`, `RULE` and `EVENT TRIGGER` are code that runs later, on other statements: each is `unknown` under its own rule name, to be acknowledged with what it does. A trigger plus the insert that fires it no longer passes a destructive gate.
- Offline there is no database: the lists are all there is, and the output says "functions not checked against the database".

Not built: stepping over keywords by their position in the grammar instead of by the list. With the catalog and the definitions the list can no longer hide a function that exists, which was the hole; a position grammar would only remove the list's false alarms where an app does have a function called `list`.

### The engines' alphabets

| | Postgres | SQLite | The reader |
| --- | --- | --- | --- |
| white space | space, tab, LF, CR, FF, VT (`scan.l`: `space [ \t\n\r\f\v]`; `drop\vtable` ran on 18.7) | space, tab, LF, FF, CR (`tokenize.c`, `CC_SPACE`); VT is an unrecognized token (measured) | cuts words at exactly these, per engine |
| U+FEFF | an error anywhere but at byte 0 (the second review, measured) | white space wherever a token begins; a letter when glued to the end of a word, and then a syntax error (measured: `select 1; <U+FEFF>drop table v1` drops) | SQLite: white space at the start of a token. Both: `unknown/byte`, not acknowledgeable, when it stands anywhere but first |
| NBSP, U+2028, U+3000 and the other Unicode spaces | letters of a name, like every byte from 0x80 (`ident_start [A-Za-z\200-\377_]`; `delete from zz<NBSP>where<NBSP>a` emptied the table so named) | the same (`IdChar`) | letters of a name, and `unknown/byte`, not acknowledgeable: a person reads a space there |
| case | in a UTF-8 database folds A-Z only (measured: `ſum()` stayed its own function, and was not `sum`) | folds A-Z only | folds a-z only; `strings.ToUpper` made `SUM` of `ſum` |
| `$` in a name | a letter after the first (`ident_cont`); after a number it opens a dollar quote (`select 1$$; ..$$` is a string to 18.7) | a letter | Postgres: `$` opens a quote unless the word before it is a name; after a number or `$1` it opens |
| the `e` before a quote | an escape string unless it ends a longer name - `a$e'\'`, `ée'\'` are a type and a plain string (measured) | a name | the same test as for `$`: word bytes, `$` and bytes from 0x80 make a longer name |
| a string continued | `'a'<newline>'b'` is one constant, `--` comments between, no block comment; an `E` string keeps its escapes in the continuation (`scan.l`, `quotecontinue`; measured) | no such thing | reads the continuation of an `E` string with escapes |
| NUL | refused | ends the text | `unknown/nul`, not acknowledgeable |

The file names in brackets say where a rule lives in the engine's source as the author knows it; they were not read again for this note. What each row rests on is the behaviour, measured by the differential test or by the second review's probes on PostgreSQL 18.7 and SQLite 3.54.1.

### The trial's limits, from outside the session

A file could lift `statement_timeout` (`reset all`, a quoted name, `set_config` in a block) and move a sequence (`"setval"`, a `DO`) where the scan of words did not see it. Now each statement of a trial runs under a deadline of the Go process, a quarter past the server's own; when it passes the context ends and the driver cancels the query. `SET LOCAL statement_timeout` stays as the first line, for its better message. `client_connection_check_interval` is set to a second where the server has it, so that a statement whose process was killed should end soon after (accepted by 18.7; not tried with a real kill). Every sequence is read before and after each file: one that moved is named, the trial's state is `unknown` and not `passed`, and nothing is written back - the app may have used the sequence meanwhile. (An `INSERT` into a serial column moves one too, and is named the same way.)

On SQLite the copy is opened with the app's own driver, and nothing driver-neutral keeps a connection from reaching outside its file: `ATTACH`, `VACUUM INTO` and `load_extension` are found by a scan of the reader's words. The scan now reads U+FEFF as SQLite does and takes a quoted name before a parenthesis for a possible `load_extension`. It is still a scan, and the docs say so.

### The rest

- A `WHERE` with a top-level `OR` one side of which names no column is taken as no filter (`true or a = 0`); so are `a = +a`, `a IN (a)` and `a IS NOT DISTINCT FROM a`. Considered and not built: asking Postgres's planner under `--try` (`EXPLAIN` of the `DELETE` runs nothing, and a plan with no filter on the target is all rows whatever the text says). It is sound one way only - no filter means every row; a filter in the plan says nothing, since `a = a` is planned as `a IS NOT NULL` - and it needs the tables of the earlier pending files, so it belongs inside the trial's transaction. Left for a later round.
- An acknowledgment is a `--` line directly above its statement: no blank line, no other comment, no block comment between or around; and its reason holds at least three letters.
- A stale `<file>.partial` is named for what it is, with what to do.
- A backup's "not compared" list now names domains, rules, aggregates, operators, casts, collations, partition bounds, generated expressions, identity and the row-security flag of a table. None of them is compared yet.

## After the third review: what stands behind a gate on each engine

The third review (27/12) found the Postgres line whole - no text that is one command to the server and another to the reader - and the SQLite line broken a third time, by a third byte (a vertical tab after a space: white space to SQLite, a letter to the reader), again through a trigger's `END`. Its judgment was that a reader alone cannot carry a gate, and that SQLite's gate is advisory unless something stands behind it that does not read the text. This section is what was built for that, and what was not.

### The effect check (SQLite)

Postgres gives a refusal for free: it will not prepare two commands. SQLite gives none, and no driver adds one. What SQLite does give, inside the transaction the runner already holds, is the effect: `sqlite_master` before and after a statement, and `total_changes()`, which counts every row changed on the connection. So under a gate the file is sent as the reader's statements, one `Exec` each, and each statement's effect is held against its kind, which is read from its first words - the part of a statement on which a reader and an engine that disagree about its end still agree.

| first words | may | may not |
|---|---|---|
| `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH` | change rows | change the schema in any way |
| `CREATE ..` | add objects (a virtual table: also rows of its own tables) | take away or alter an object, change a row |
| `DROP TABLE x`, `DROP VIEW x` | take away `x`, the indexes and triggers on it, a virtual table's own tables | take away anything else, alter or add an object, change a row |
| `DROP INDEX x`, `DROP TRIGGER x` | take away one object of that kind | anything else |
| `ALTER TABLE x RENAME TO y` | replace one table by one table, and its `sqlite_autoindex_*`; rewrite what refers to it | take away or add anything else, change a row |
| `ALTER TABLE x ADD ..` | add to the text of one table | take text out of it, alter another table, change a row |
| other `ALTER TABLE` | alter one table (a renamed column: also its indexes, triggers, views) | take away or add an object, change a row |
| anything else | add `sqlite_*` tables (`ANALYZE`) | take away, alter or add an object, change a row |

Facts it rests on, observed on SQLite 3.54.1 through modernc 1.64 and read at sqlite.org: `total_changes()` "returns the number of row changes caused by INSERT, UPDATE or DELETE statements since the current database connection was opened", triggers' and foreign key actions' included (c3ref/total_changes.html); `CREATE TABLE .. AS SELECT`, `DROP TABLE`, `ALTER TABLE` (add, drop and rename a column, rename a table), `CREATE INDEX`, `ANALYZE` and `REINDEX` leave it unchanged (observed, each one); the runner has foreign keys off for the run, so a `DROP TABLE` deletes no child rows.

The proof is the one Postgres has: with the build tag `borgo_old_reader` the reader is taken back - on SQLite to a state in which the holes of all three reviews are open at once - and the texts of M1 (note 33), N4 (note 39) and R2 (note 42) are given to `Up` under a gate on all four classes with the acknowledgments their first statement asks for. The gate passes each; the effect check refuses each with `ErrEffect`, and every table is as it was.

What it is not: a second reader. It does not see rows changed by a statement hidden inside another statement that writes rows, nor a hidden statement with no effect, nor a second object of the same kind behind a `DROP` or a `DROP COLUMN` on the same table, nor a trigger's doing, nor another database. For a file outside a transaction it can only stop: nothing rolls back. It runs only under a gate; without one the file is sent whole, as on 1.x, and nothing regresses for an app that asked for nothing.

Rejected: sending SQLite files a statement at a time always (a reader's mistake in the other direction - one statement cut in two - would then fail a file that 1.x applied, for apps that asked for no gate); counting rows per table before and after (a scan of every table for every statement); the driver's authorizer or update hook, which would see each change as it happens (not reachable through `database/sql`); refusing `-- outside a transaction` files under a gate (they are how `VACUUM` is run, and the check still stops them at the first statement that reaches past its kind).

### The reader, again

- A control byte outside quotes and comments (below 0x20 other than tab, LF, CR, FF; 0x7F) is read as white space and is `unknown/byte` on both engines, not acknowledgeable. No list of the places where an engine takes one for white space is kept.
- A variable outside quotes is `unknown/bind-variable`, not acknowledgeable: SQLite's `?`, `?NNN`, `:a`, `@a`, `#a`, `$a` with `::` and a `(..)` suffix "containing any text without whitespace" (lang_expr.html, parameters), cut as tokenize.c cuts them; Postgres's `$n` outside a function or procedure definition and `PREPARE`. The brief was to refuse `$1` on Postgres at read: not done, because `RETURN $1`, `BEGIN ATOMIC select $1 + $2` and `PREPARE p AS .. $1` are legal migrations that 1.x applied and that the server prepares (the regression table holds them). Elsewhere `database/sql` itself refuses to run a prepared statement that wants an argument it was not given.
- `WHEN (..)BEGIN` opens a trigger's body.
- A file that ends inside `/*` and, on Postgres, `COPY .. FROM STDIN` are refused at read (E9081, E9080).

### One connection

`Up` holds one connection for its run. The gate's questions to the catalog went to the pool with a context of their own, and on a pool of one connection waited for the connection `Up` held, for good. They are asked on that connection now, with `Up`'s context; the Postgres backup reads its sequences on the connection that holds the snapshot. Every entry point is tested on a pool of one, both engines.

### The database's own code

Said in the docs as it is: the gate reads the migration and not the triggers, rules, defaults, domains, operators, casts and views the database already has. Built: `check`, with a database, names the triggers and rules on the tables a pending file writes to. As a note, not a finding: a trigger's body is not read, so a finding could only ever be `unknown`, and the `updated_at` trigger would make every later write to its table stop a gate. The count of such stops on the noise sets was not taken.

### The trial

`passed, with gaps` (`TrialGaps`) when every sequence that moved belongs to a column (`pg_depend`, `a` or `i`), moved forward, and the file that moved it has no `unknown` finding; `unknown` otherwise. Every outcome of a Postgres trial says that it ran on the live database and that sequence values are not given back. `ALTER COLUMN .. TYPE .. USING` is `blocking` and `unknown` under a rule of its own, `alter-type-using`. Postgres's refusal of two commands is recognised by SQLSTATE 42601 with the routine `exec_parse_message`, read from the driver's error by field name, and by the English text where a driver gives only text; no server with another `lc_messages` was at hand to run it against.

## After the fourth review: the effect check counts, and says what is true

Note 45. The reader held (48 texts at the end of a trigger, the variables, the control bytes). What follows was reached with the reader taken back (`borgo_old_reader`), which is the case the effect check is there for, and the check did not hold.

### What a comparison of names and texts cannot see

The check of the third round compared `sqlite_master` before and after: type, name, table, text. Three hidden things leave all four as they were, or leave nothing the comparison looks at:

- `drop table v2; create table v2 (a integer); create index v2_a on v2 (a)` - the table is there, with its text, and has no rows;
- `alter table users add column tmp; alter table users drop column secret; alter table users add column secret text; alter table users drop column tmp` - the column is there and every value is NULL;
- a second object behind a `CREATE`: `create trigger evil after insert on log begin delete from users; end`, which a `CREATE` was allowed to add, and which empties `users` at the next `INSERT` of the same file. As `create temp trigger` it is in `sqlite_temp_master`, which was not read at all.

### The schema cookie

SQLite keeps a number in the database's header that it adds one to each time the schema changes (`PRAGMA schema_version`; the temporary schema has its own, `PRAGMA temp.schema_version`). It counts changes, not differences: what was dropped and made again moved it twice. Measured on modernc.org/sqlite 1.64 (SQLite 3.54), inside a transaction, one statement an `Exec`, and pinned by `TestTheSchemaCookieMovesOncePerStatement` in `dbtest`, which fails when a driver or an SQLite moves it otherwise:

| Statement | main | temp | rows counted |
| --- | --- | --- | --- |
| `CREATE TABLE`, also with `AUTOINCREMENT` (which makes `sqlite_sequence`) and `UNIQUE` (an automatic index) | +1 | 0 | 0 |
| `CREATE TABLE .. AS SELECT` | +1 | 0 | 0 |
| `CREATE INDEX`, `CREATE VIEW`, `CREATE TRIGGER` | +1 | 0 | 0 |
| `CREATE .. IF NOT EXISTS` of what exists, `DROP .. IF EXISTS` of what does not | 0 | 0 | 0 |
| `ALTER TABLE .. ADD COLUMN`, `DROP COLUMN`, `RENAME COLUMN`, `RENAME TO` | +1 | 0 | 0 |
| `DROP TABLE` with its indexes and triggers, `DROP VIEW` | +1 | 0 | 0 |
| `DROP TABLE` of a table of main that has a temporary trigger on it | +1 | +1 | 0 |
| `CREATE TEMP TABLE`, `VIEW`, `TRIGGER`, `CREATE INDEX temp.x`, `DROP TABLE` of a temporary table | 0 | +1 | 0 |
| `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH .. DELETE` | 0 | 0 | the rows |
| `SELECT`, `PRAGMA user_version`, `PRAGMA optimize`, `REINDEX`, `BEGIN`, `COMMIT` | 0 | 0 | 0 |
| `ANALYZE`, the first (it makes `sqlite_stat1`); `VACUUM` | +1 | 0 | 0 |
| `ANALYZE` again | 0 | 0 | 0 |
| `CREATE VIRTUAL TABLE .. USING fts5` | +6 | 0 | 3 |
| `CREATE VIRTUAL TABLE .. USING rtree` | +4 | 0 | 1 |
| `ALTER TABLE .. RENAME TO` and `DROP TABLE` of an FTS5 or rtree table | +1 | 0 | 0 |
| `drop table c; create table c (a)` behind a statement, in one text | +2 (+3 with the `create` before it) | 0 | 0 |
| a column dropped and added back, four statements in one text | +4 | 0 | 0 |

The pin holds the two virtual-table rows to "more than once" only: the number is the module's.

So the rule: a row statement, and anything that is no `CREATE`, `DROP`, `ALTER`, `ANALYZE` or `VACUUM`, moves neither number; one of those five moves each by one at most; `CREATE VIRTUAL TABLE` is not held to a number. The two numbers are held apart because one legal statement moves both (a table dropped with a temporary trigger on it).

One at most leaves one case, which the number alone does not close: a statement that itself changes nothing, with one change hidden behind it - `drop table if exists nope; drop table users`, `create trigger if not exists keep ..; create trigger evil ..`. So a `CREATE` and a `DROP` are also held to the kind and the name they give, read from the statement's own text (the reader's words fold a quoted name away): a `CREATE` makes the one object of that kind and name, a `DROP` takes that one and what hangs on it. An `ALTER TABLE` cannot change nothing without failing.

### The rows of a virtual table

`total_changes()` was read between statements, and FTS5 keeps what was inserted in memory until something makes it write: a rename, a drop, and the savepoint the check now sets. Those rows were counted against the next statement (`an ALTER changed rows - 4 rows`, the false refusal S5). The count is now taken straight before and straight after the statement, with the savepoint outside it. Measured so, a rename and a drop of an FTS5 or rtree table count no row once what was pending is written, and the rule allows a virtual table's `CREATE` and rename as many rows as tables it keeps.

The tables a module keeps are a closed list for each module (S6): `x_archive` beside a virtual `x` is not on FTS5's list, and a `DROP TABLE x` after which it is gone is refused. FTS5, rtree and geopoly are as the tests' SQLite makes them; FTS3 and FTS4 are from sqlite.org/fts3.html, since that SQLite has neither.

### A transaction that was ended

`insert ..; commit; drop table v1; begin; --` ended the runner's transaction, dropped a table for good, and began another for the runner to roll back - and the refusal said "the database is as it was" (S4). The check sets a savepoint before each statement and releases it after: where the release fails, the transaction that held it is gone. The name is made for the run from random bytes, so no file can name it; and since a file whose own statements hold `SAVEPOINT`, `BEGIN` or `COMMIT` is refused when it is read, a legal file has no savepoint of its own for this one to disturb. The refusal then says what is true: the transaction was ended, what ran stays, nothing more was sent, the file is not recorded. And `immediate` no longer throws away what `ROLLBACK` answers: when SQLite has nothing to roll back, the error says so, with or without a gate.

Rejected: `PRAGMA defer_foreign_keys` as the mark (it goes off at every `COMMIT`), since setting it changes when a legal file's foreign keys are checked.

### The trigger's body, and the temporary schema

Two acknowledgments, `unknown` and `incompatible`, made a trigger that deleted rows, and the `INSERT` that fired it was asked nothing (S7). A `CREATE TRIGGER` whose body can be read and holds `DELETE`, `UPDATE`, `DROP`, `REPLACE INTO` or `OR REPLACE` is now `destructive` as well (`trigger-writes`); on Postgres the body is the function the trigger names, when the same file makes it, searched for `DELETE`, `UPDATE`, `DROP`, `TRUNCATE` as words. `replace()` the function and `UPDATE OF` in what fires the trigger are not the statement.

No file stops that did not stop before: a gate on any class already stopped on the `unknown` of a `CREATE TRIGGER`. What changes is the word the acknowledgment needs. Of the five sets of ordinary migrations (30, 15 and 10 for Postgres, 15 and 10 for SQLite) two files hold a trigger whose body writes, both the SQLite trigger that keeps `updated_at`; each is asked for `destructive` once, where the trigger is made. Exempting an `UPDATE` of the trigger's own row was rejected: it would need the body's `WHERE` read, which the reader does not do, for one line in two files of eighty.

A temporary table, view or trigger of SQLite is `unknown` (`temporary`): it stays on the connection that goes back to the app's pool.

### The trial, the backup, a program

- `passed, with gaps` asked only that a sequence belong to a column and move forward (P1). A default's function that calls `setval('a_id_seq', 2147483646)` is both. The move is now held against the rows the trial inserted into the owning table (`pg_stat_xact_all_tables.n_tup_ins`, which counts within the transaction), with a thousand values to spare for rows that took a value and were not inserted - under a millionth of a serial's range.
- A sequence an `ALTER SEQUENCE .. RESTART` moved goes back with the rollback (P2). The sequences are read again after it, and what is said is where each stands then.
- A SQLite backup on a pool of two with one connection in use waited for a second until its deadline (P3). `VACUUM INTO` cannot run in a transaction of its own connection, so one connection cannot hold the source and write the copy; the command asks for the second for one second and goes on without it, `held: false`.
- `COPY .. PROGRAM` is `unknown` under a rule of its own (`program`) and a trial does not run it. It can be acknowledged: unlike a byte or a variable, what it does is written in the file for a person to read.

