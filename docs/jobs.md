# Background jobs

What this covers: work done after the request that caused it - a letter, a push, a post to somebody's webhook - kept in Postgres, or in SQLite for an app without one, until it is done, retried with a growing wait when it fails, run by whichever instance claims it first, and stopped with the server. It is package `github.com/LuigiDavideMicca/borgo/v2/jobs`, new in 1.3, [stable](api-stability.md) since 1.4, when it learned SQLite. 2.0 added [a job for later](#a-job-for-later), the history of a job's failed runs, and [what a jobs page asks](#an-admin-page), which are [provisional](api-stability.md); the table gained one column for them, and [a table made by 1.x](#a-table-made-by-1x) is upgraded by one statement. For work on a schedule - at three every night, every five minutes - see [scheduled jobs](cron.md).

A job is a row of one table, `borgo_jobs`. Nothing else is needed: no broker, no second process, no server of its own. The price is that every look at the table is a query.

## The table

borgo creates no table: [the database](database.md) is the app's, and so is its schema. The table is a migration of yours, and `jobs.Schema` is its text, which this block repeats - a test of borgo's fails when the two differ:

```sql
create table borgo_jobs (
    id           bigint generated always as identity primary key,
    kind         text not null,
    key          text not null,
    payload      text not null default '',
    state        text not null default 'ready' check (state in ('ready', 'running', 'done', 'dead')),
    attempts     integer not null default 0,
    run_at       timestamptz not null default now(),
    claim        text,
    locked_until timestamptz,
    last_error   text not null default '',
    history      text not null default '',
    waiting      integer not null default 0,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    finished_at  timestamptz,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
```

Copy it into a file of `db/migrations/`, `0007_jobs.sql` or whatever number comes next. A copy and not a call, for the reason every migration is a file: what ran against the database is history, and it stays what it was when a later borgo changes `jobs.Schema`. If one does, its [upgrade notes](upgrading.md) give the migration to write. CI runs it on Postgres 17.

`Start` reads the table once and refuses to start, naming `jobs.Schema`, if it is not there.

### A table made by 1.x

2.0 added a column, `history`, where the runs of a job that failed are kept, and what [a job that waits for others](#a-job-that-waits-for-others) needs: a column, an index that is empty until a job waits, and the `borgo_job_deps` table. A table created from 1.x's `jobs.Schema` lacks them, and `Start` refuses to start on one, naming the migration: `jobs.SchemaUpgrade`, or `jobs.SchemaUpgradeSQLite`, which differs in one word - `integer` where Postgres says `bigint`.

```sql
alter table borgo_jobs add column history text not null default '';
alter table borgo_jobs add column waiting integer not null default 0;
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
```

Copy it into the next file of `db/migrations/`, and run the migration **before** the new version is deployed: a 1.x process goes on working on the upgraded table - it never names the columns, and the defaults fill them - so the order that loses nothing is the migration first, the deploy after. On Postgres 11 or later, and on SQLite, the statements rewrite no row; the index is built on a table none of whose rows is in it. On a very large Postgres table, `create index concurrently`, outside a transaction, builds the same index without holding writes.

It is a migration, and is run once, as [`migrate`](migrate.md) runs every file once: run a second time it stops at its first statement, the column being there, and changes nothing. And one rule for the time the two versions share the table: **enqueue no job after another until no 1.x process is left on it.** A 1.x process knows nothing of a job that waits - [why](#a-job-that-waits-for-others) is below. Every job the table holds is kept and run as it would have been: the ones waiting, the ones a run of 1.x had begun, the dead ones an admin may still retry. Only their history begins with 2.0.

### On SQLite

An app with no Postgres keeps its queue in its SQLite file. Set the queue's `Backend` before anything else - `Enqueue` reads it too - and copy `jobs.SchemaSQLite` into a migration:

```go
func startQueue(conn *sql.DB) (*jobs.Queue, error) {
	q := jobs.New(conn)
	q.Backend = jobs.SQLite
	q.Register(jobs.Kind{Name: "mail", Run: func(ctx context.Context, j jobs.Job) error { return nil }})
	return q, q.Start(context.Background())
}
```

`jobs.ParseBackend` reads the choice from configuration - `"postgres"`, `"sqlite"`, or `""` for Postgres - so that one binary runs on either:

```sql
create table borgo_jobs (
    id           integer primary key autoincrement,
    kind         text not null,
    key          text not null,
    payload      text not null default '',
    state        text not null default 'ready' check (state in ('ready', 'running', 'done', 'dead')),
    attempts     integer not null default 0,
    run_at       integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    claim        text,
    locked_until integer,
    last_error   text not null default '',
    history      text not null default '',
    waiting      integer not null default 0,
    created_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    updated_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    finished_at  integer,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     integer not null,
    after_id   integer not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
```

The columns are Postgres's, with the times as integers: milliseconds since 1970, UTC. SQLite 3.35 or later, for `RETURNING`; the pure-Go `modernc.org/sqlite` the `full` template uses carries a newer one.

What changes from Postgres is the lock, and nothing a `Run` can see:

- **One writer at a time.** SQLite has no `SKIP LOCKED` and needs none: a claim is one statement, and a statement that writes holds the file's write lock from its first row to its last, so two processes on one file never claim the same job. They wait for each other instead, and so does every write of the app. Open the file with a busy timeout, or a write that meets another fails at once with `database is locked`; `Start` refuses a database opened without one. WAL lets the readers go on while a write waits:

```go no-check
conn, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)")
```

- **One machine.** The processes that share the queue are the ones that open the file: several on one host, behind one volume. A SQLite file on a network share is not a database the processes can share.
- **Every finished run is a write**, and each write waits for the disk unless `synchronous` is `NORMAL` under WAL. A queue of a few jobs a second - letters, webhooks - does not notice; a queue of hundreds a second wants Postgres.

Every rule on the rest of this page holds on both.

## Kinds

A kind is one sort of work and how it is done. Register the kinds and start the queue in `main`, after the migrations and before `borgo.Serve`:

```go
// what a letter needs. The payload is text; JSON is the usual shape of it
type letter struct {
	To      string `json:"to"`
	Subject string `json:"subject"`
	Body    string `json:"body"`
}

// a PLACEHOLDER for your mail provider
var mailer interface {
	Send(ctx context.Context, to, subject, body string) error
}

var queue *jobs.Queue

func startWork(conn *sql.DB) error {
	queue = jobs.New(conn)
	queue.Register(jobs.Kind{
		Name:        "mail",
		Concurrency: 2,           // at once, in this process
		Attempts:    8,           // the first run included
		Backoff:     time.Minute, // before the second run, doubled each time after
		MaxBackoff:  time.Hour,
		Timeout:     time.Minute, // one run's context ends then
		Visibility:  2 * time.Minute, // how long a claimed job is held
		Run:         sendLetter,
	})
	return queue.Start(context.Background())
}

func sendLetter(ctx context.Context, j jobs.Job) error {
	var l letter
	if err := json.Unmarshal([]byte(j.Payload), &l); err != nil {
		// it will read no better next time
		return jobs.Permanent(err)
	}
	return mailer.Send(ctx, l.To, l.Subject, l.Body)
}
```

```go no-check
func main() {
	conn, err := db.Open(context.Background(), env.Must().DATABASE_URL)
	if err != nil {
		log.Fatal(err)
	}
	if err := startWork(conn); err != nil {
		log.Fatal(err)
	}
	borgo.Serve()
}
```

What `Run` returns decides what happens next:

- **`nil`**: the job is done. The row stays, with its payload emptied, for `KeepDone` (a week), so that the same key enqueued again in that time is still the same job.
- **An error**: the job is tried again, `Backoff` after the first failure, twice that after the second, never more than `MaxBackoff`, and each wait somewhere between half of that and all of it, so that a thousand jobs that failed together do not all come back together. After `Attempts` runs it is **dead**.
- **`jobs.Permanent(err)`**: dead at once. For what trying again would repeat: a payload that does not decode, an address the mail server says does not exist.
- **A panic**: an error, `it panicked: …`, in `Run` or in the queue's `Open`. The process goes on.

`j.Attempt` is the run's number, from 1, and `j.Final` says that no run comes after this one: a webhook that gives up can tell its owner so before it does.

The defaults, for a field left at zero: `Concurrency` 1, `Attempts` 5, `Backoff` 10 seconds, `MaxBackoff` an hour, `Timeout` a minute, `Visibility` the `Timeout` and thirty seconds. `Register` panics on a kind without a name or a `Run`, on a `Visibility` no longer than the `Timeout`, on a name registered twice, and after `Start`.

## Enqueue, with the change that causes it

`queue.Enqueue(ctx, executor, kind, key, payload)` writes a job. The executor is the database or a transaction, and the transaction is the point: the invitation and the letter about it are committed together, or neither is, and there is no moment at which one exists without the other.

```go
func invite(ctx context.Context, conn *sql.DB, email string) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	if err := tx.QueryRowContext(ctx, `insert into invites (email) values ($1) returning id`, email).Scan(&id); err != nil {
		return err
	}
	raw, err := json.Marshal(letter{To: email, Subject: "You are invited", Body: "…"})
	if err != nil {
		return err
	}
	if _, err := queue.Enqueue(ctx, tx, "mail", "invite-"+strconv.FormatInt(id, 10), string(raw)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	// the job exists from the commit on: run it now, not at the next look
	queue.Wake()
	return nil
}
```

- **The key makes it one job.** A kind and a key are written once: enqueued again, by a retried request or a second click, the job is not written and `Enqueue` returns `false`. Make the key name the event - `invite-42`, `reset-<request id>` - and never a person: it is shown on the admin page.
- **A key is required**, and a kind nobody registered is refused with `jobs.ErrUnknownKind`. Both are refused before anything is written: a job with no key would be every job with no key, and a kind no process runs would wait in the table for ever.
- **On the database itself the queue is woken at once.** In a transaction it cannot be, because the job does not exist until the commit: call `Wake` after it, or the job waits for the next look, a second away (`Poll`).

## A job for later

`EnqueueAt` writes a job that no process runs before a time, and `EnqueueIn` one that waits for a duration: the reminder a day before, the trial's last day, the second letter three days after the first. New in 2.0.

```go
func remind(ctx context.Context, conn *sql.DB, bookingID int64, start time.Time) error {
	raw, err := json.Marshal(letter{To: "…", Subject: "Tomorrow", Body: "…"})
	if err != nil {
		return err
	}
	_, err = queue.EnqueueAt(ctx, conn, "mail", "remind-"+strconv.FormatInt(bookingID, 10), string(raw), start.Add(-24*time.Hour))
	return err
}

func followUp(ctx context.Context, tx *sql.Tx, signupID int64, payload string) error {
	_, err := queue.EnqueueIn(ctx, tx, "mail", "follow-up-"+strconv.FormatInt(signupID, 10), payload, 72*time.Hour)
	return err
}
```

Everything else is `Enqueue`'s: the transaction, the key that makes it one job, the refusals.

- **Never early, and up to a `Poll` late.** The time is compared with the database's clock, the one every instance agrees on, at each look at the table. A job for 09:00:00 is claimed at the first look after it: within a second, with the default `Poll`.
- **`EnqueueIn` counts on the database's clock**, from the moment the row is written; this machine's clock is not asked. `EnqueueAt` takes a time of yours, in any zone, and a time already past is now. The zero `time.Time` is refused: it is a time nobody set.
- **It survives everything a job survives**: a restart, a deploy, an instance that goes away. It is a row.
- **To take it back**, `queue.Cancel(ctx, id)` deletes a job no run has in hand, and frees its key; `queue.RunNow(ctx, id)` makes it due at once. To move it, cancel and enqueue again in one transaction of yours.
- **It is shown as `scheduled`** by `Counts`, `List` and `Get`, until its time; then `ready`. A job whose run failed and waits for the next is `retrying`. In the table both are `state = 'ready'` with a `run_at` in the future: no seventh state was added, and a query of yours that reads `state` reads what it did.

It is not a calendar: there is no "every Monday". That is [`borgo.Cron`](cron.md), whose job can enqueue one here.

## A job that waits for others

`EnqueueAfter` writes a job that no process runs before the jobs it names are done, and `EnqueueGraph` a small graph of them at once: resize and scan the upload, publish when both are done, tidy up whatever happened. New in 2.0, [provisional](api-stability.md).

```go
func process(ctx context.Context, tx *sql.Tx, upload string) error {
	_, err := queue.EnqueueGraph(ctx, tx, []jobs.Step{
		{Name: "resize", Kind: "resize", Key: upload},
		{Name: "scan", Kind: "scan", Key: upload},
		{Name: "publish", Kind: "publish", Key: upload, After: []string{"resize", "scan"}},
		{Name: "tidy", Kind: "tidy", Key: upload, After: []string{"publish"}, IfFailed: jobs.RunAnyway},
	})
	return err
}

func thenTell(ctx context.Context, tx *sql.Tx, upload string) error {
	first, _, err := queue.EnqueueAfter(ctx, tx, "publish", upload, "", jobs.After{})
	if err != nil {
		return err
	}
	_, _, err = queue.EnqueueAfter(ctx, tx, "mail", "published-"+upload, "", jobs.After{Jobs: []int64{first}})
	return err
}
```

`EnqueueAfter` returns the job's id, which `Enqueue` does not, for the next one to wait for. A step of a graph names the steps before it; they may be given in any order.

- **All of it or none.** The jobs and what each waits for are written in the transaction you give, with the change that causes them; with `nil`, in one of the queue's own, committed before the call returns. In yours, call `Wake` after the commit, as for `Enqueue`.
- **Never before, also after a crash.** A waiting job is let go by one statement, which asks that nothing it waits for is left; and what it waits for is struck off only by a statement that reads that job as `done`. No process of this version can claim it before: the claim takes no job that waits, and none that still has a row of what it waits for. If the process that ran a job dies after writing that it is done and before letting go what waited, the next pass of any instance does it. So it is never early, at once in the common case, and late by what the next point says after a crash.
- **How late.** The process that ends a job settles what waits for it there and then. Where that moment is missed - the process died between the two; the job ended, or was cancelled, while the transaction that enqueued after it was still open, or in the very instant it was committed; a 1.x process ended it - the waiting job is found by the pass every started queue makes over the jobs that wait, after each `Reap` (a minute) and at `Start`: **late by one `Reap` and the time of the pass while no more than 10,000 jobs are waiting, by one `Reap` more for each 10,000 beyond that, and never early.** The pass asks of the waiting jobs in the order of their ids, a thousand to a statement and 10,000 to a pass, the next pass going on where the last stopped; one that moved a job and has more to read goes on at once. A pass has ten seconds for the round, and ten more for a chain a call left off, the round first: a long chain being cancelled holds no other job for longer than the pass in hand. Reading 100,000 waiting jobs round takes 0.85 s on Postgres and 0.45 s on SQLite, every look by an index, and where no job waits it is one look into an empty one. The round begins when the `Reap` falls due, whatever the reaper is at - a reaper held by a row another transaction has locked holds no waiting job - and again when the reaper has ended; a place a call left off at is read by a pass of its own, which does not move the round.
- **An app that never enqueues after anything pays three reads and no write.** A started `Queue` that has seen no job that waits sends what 1.x sent - the look, the claim, the end of the run, the reaper's two statements - and beside them only reads: each `Reap`, one that asks whether there is such a job; after a claim that took nothing where the look had said a job was due, the same one, once a `Poll` at most; and on SQLite, after the statement that ends a run, one by an index that asks whether a job waits for that one (on Postgres the statement itself returns it). Nothing is late for it: a job another `Queue` enqueued after one this `Queue` runs - the process that serves the site enqueues, the worker runs - is let go when the run ends, whatever this `Queue` has seen, and so is one enqueued by this `Queue` while the run was ending.
- **Not while a 1.x process shares the table.** A 1.x process never claims a waiting job, but it knows nothing of one: its `Retry` of a job that was cancelled for another makes that job plain `ready` - this version still refuses to run it, and puts it back to waiting, but another 1.x process would run it - and its sweep can delete a job that is done before what waits for it has been let go. During a rolling deploy from 1.x, enqueue no job after another until the last 1.x process is gone.
- **Enqueue after others at the end of your transaction, and commit.** Nothing of the jobs waited for is locked, so a transaction left open holds up the job it writes and no other: they run, end and are retried as if it were not there. What the open transaction cannot see is one of them ending meanwhile. With `nil` the queue looks at the new job once more after its own commit, before the call returns. In your transaction the commit is yours and nobody looks at that moment: the job is found by the next pass, late as said above, never early - so the shorter the transaction after the enqueue, the rarer. On SQLite an open transaction that has written holds every other write of the file, whatever it wrote.
- **Keep `KeepDone` longer than your longest transaction that enqueues after a job.** A job that is done is kept, whatever its age, while a job that is committed waits for it; a row not yet committed is one no sweep can see. A transaction that enqueues after a job and stays open longer than `KeepDone` (a week) past that job's end finds it swept, and its own job is cancelled when it commits: `not run: the job it waited for (job 12) was no longer there to be checked - cancelled, deleted, or swept`. Nothing knows by then whether it had succeeded. In the very instant - the job there when the enqueue reads it and swept before the new job is written - the call returns `ErrNoSuchJob` and writes nothing.
- **On SQLite, write before you read in a transaction that enqueues.** SQLite waits `busy_timeout` for the file only on behalf of a transaction that has read nothing yet: one that has read, and then writes while another connection is writing, is refused at once with `database is locked`. `EnqueueAfter` and `EnqueueGraph` have to read - do the jobs exist - so with `nil` they begin their own transaction with a write and wait their turn like any `Enqueue`. In a transaction of yours they cannot choose: if you have read in it before, the refusal is yours, and the queue cannot try again for you, since what the transaction has read is yours too. Open the database with `_txlock=immediate`, or make a write the first statement of the transaction; a plain `Enqueue` after a read meets the same refusal.
- **On SQLite the wait for the file has an end, and then the call fails whole.** With `nil`, `Enqueue`, `EnqueueAfter` and `EnqueueGraph` wait their turn for as long as the connection's `busy_timeout` says and no longer: past it they return `database is locked`. Nothing was written - of a graph, not one job - and the queue does not try again: the retry is yours, and the same call with the same keys is safe to repeat. It takes a file held that long by other writers: in borgo's tests, 8 calls of 1,800 under six copies of the suite at once with the race detector, each after more than the ten seconds the tests set. The `full` template of `create-borgo` and the examples on this page open the database with `busy_timeout(5000)`, five seconds; `Start` refuses a SQLite database opened with none. The statement that ends a run waits for the file in the same way, as it did in 1.x: where other writers hold the file for longer than the kind's `Visibility`, the job is taken back and run again - at least once, not exactly once.
- **When a job it waits for does not succeed**, you choose, per job, with `IfFailed`. `jobs.CancelIt`, the default: the job is **dead**, without having run, its error naming the one that failed - `not run: the job it waited for, resize upload-7 (job 12), failed` - and what waits for *it* goes the same way, to the end of the graph. Nothing is left waiting for ever. `jobs.RunAnyway`: a job that is dead or gone counts as over, and this one runs once each job it waits for is done, dead or gone. "Does not succeed" is: out of attempts, `Permanent`, or deleted by `Cancel`, `Discard` or the sweep before it was done. A run that failed and will be tried again is neither: the job waits for it still.
- **`Cancel` of a job others wait for** deletes it and settles them before it returns: cancelled, or let go if they said `RunAnyway`. A long chain is followed for a second by the call, and to its end by the queue, in passes that hold up no claim and no reaper: a job to a transaction, 2 to 4 ms each on Postgres and under half a millisecond on SQLite where this was measured, so a chain of 10,000 is cancelled to its end in twenty to forty seconds on Postgres and under five on SQLite. A job enqueued after the cancelled one in a transaction still open when `Cancel` returns is not seen by it: it never runs, and is cancelled by the first pass after its commit - or, written with `nil`, by its own enqueue before that returns.
- **`Retry` of a cancelled job puts it back to waiting**, and it is looked at before `Retry` returns: with the job it waited for still dead, it is cancelled again. Retry the one that failed first, then the ones cancelled for it; `Get` says which they waited for. Retrying a job brings back none of those that were cancelled for it. When the job that failed is gone - discarded, or swept after `KeepDead` - no retry brings its dependants back, and their error says so: discard them and enqueue them again. A job enqueued with `RunAnyway` that was let go when another died is not called back if that one is retried: the two may then run in either order.
- **No cycle can be written.** `EnqueueAfter` takes ids, and a job has none before it is written, so it waits only for jobs older than itself, and nothing adds to what an existing job waits for. `EnqueueGraph` refuses steps that wait for each other with `jobs.ErrCycle`, a name used twice, a name no step has and two steps of one kind and key, before anything is written. An id that is no job is refused with `jobs.ErrNoSuchJob`: it may have succeeded and been swept, and nothing tells.
- **A key that is already there writes nothing**, as with `Enqueue`, and the job that has it stands for the step: what comes after waits for that one, whatever its state. The same graph enqueued twice is enqueued once. For `EnqueueAfter` too: with a key already taken it returns the id of the job that has it and `false`, and that job is as it was - it does not come to wait for the jobs you named. A job waited for that is already done is not waited for.
- **It is shown as `waiting`** by `Counts`, `List` and `Get`, and says for what: `List` gives each waiting job its `WaitsFor`, the ids, and `Get` its `After` - each job with its kind, key and state, or with no state when it is gone. Its `RunAt` is the zero time: it has none. `RunNow` does not take a waiting job. In the table it is `state = 'ready'` with `waiting = 1` and a `run_at` in the year 9999, which is what keeps every claim from it with the index and the statements they had; what it waits for is in `borgo_job_deps`.
- **Nothing is passed from a job to the next.** The queue keeps no result - a job that is done has not even its payload - so a step reads what the step before wrote to your tables. Keys that share the event's name, as above, are how a step finds it.
- **A waiting job has no time of its own.** It runs when the last job it waits for ends; `EnqueueAt` and `EnqueueIn` are for a job that waits for nothing. A step that must run an hour after another is enqueued by that one's `Run`, with `EnqueueIn`.
- **At most 64 jobs to wait for, for a step of a graph too, and 256 steps in a graph.** What an app that never calls either pays for them is said above: a look into the empty `borgo_job_deps` inside the claim, and reads; the look at the table every `Poll` is the statement it was.

It is not a workflow engine: no loops, no conditions, no timers, no signals, no versions of a graph that is running, no compensation. The graph is fixed when it is written. The reasons are in [the design note](design/job-workflows.md).

## Running jobs

The queue looks at the table every `Poll` (a second), and at once when woken. For each kind with a worker free it claims due jobs - with `FOR UPDATE SKIP LOCKED` on Postgres, under the file's write lock on SQLite - so two instances on one database never take the same job, and each instance runs at most `Concurrency` jobs of a kind at once.

**A job runs at least once, not exactly once.** A process that dies in the middle of a run cannot say it did not finish, and one whose database is away as a run ends cannot say it did: it writes the end of the run again and again for as long as the job is still its own - the `Visibility`, less a second - and a failure that is to be tried again three times in a few seconds, and then lets go. A run that succeeded and could not say so in all that time is run again; on its last attempt it is dead, and the jobs that waited for it with `CancelIt` are cancelled for a job that did its work. Its jobs are held for the kind's `Visibility` - the visibility timeout, the `Timeout` and thirty seconds unless set - and the next sweep of any instance after that - every `Reap`, a minute - gives them back, counting the run that did not finish: a job on its last attempt is dead, with `the process running it stopped before it finished`. So `Run` has to be safe to run twice for one job: a webhook carries the job's key for the receiver to drop a second delivery, a row is written with `on conflict do nothing`. A run that outlives its hold - one that ignores its context - may be taken by another instance while it still runs: honour `ctx`.

What a job carried is emptied when it is done. A dead one keeps it, so that a retry can run it.

## Shutdown

A queue started in a process that runs `borgo.Serve` or `ServeContext` stops with it, with no call of yours. On `SIGTERM`, it goes on claiming through [`BORGO_SHUTDOWN_DELAY`](deploy.md#shutdown-and-zero-downtime-redeploys), as the server goes on answering; then it claims nothing more, and the runs in progress are given `BORGO_SHUTDOWN_TIMEOUT` to finish, the same grace as the requests in flight, at the same time. A run still going when the grace ends has its context cancelled, and two seconds later its job is given back to the table as if it had never been claimed: the next instance runs it, and the attempt is not counted. `ServeContext` returns after that.

So the supervisor's patience - `docker stop -t`, `stop_grace_period`, `TimeoutStopSec` - has to cover the delay, the grace and those two seconds. With `BORGO_SHUTDOWN_TIMEOUT=0`, which waits for the last request however long it takes, the queue waits for the last run too.

A queue in a program that does not run `borgo.Serve` - a test, a worker binary of its own - is stopped by `queue.Stop(ctx)`, with `ctx` as the grace. `Stop` is safe to call twice, and after the shutdown has.

## More than one instance

That is what the table is for - on Postgres, any number of machines; on SQLite, the processes of the one machine that holds the file. Every instance that registers a kind and starts its queue takes a share of its jobs; an instance that only enqueues registers the kinds and does not start. A kind registered on one instance and not another is run by the first alone. `Concurrency` is per instance: three instances of `Concurrency: 2` run six at once.

The look at the table costs one query per `Poll` per instance when nothing is due. With many instances or a database far away, a longer `Poll` with `Wake` after each enqueue keeps the latency where it was for the jobs this instance writes.

## What a job carries

The payload is text, kept in the table until the job is done - and for thirty days after, on a dead one. If it holds what nobody should read in a backup - a link that signs somebody in, a message - seal it. The queue has a place for that and no key of its own:

```go no-check
queue.Seal = func(kind, key, payload string) (string, error) { return box.Seal(kind+":"+key, payload) }
queue.Open = func(kind, key, stored string) (string, error) { return box.Open(kind+":"+key, stored) }
```

`Seal` is given what `Enqueue` is given and its answer is what is stored; `Open` turns it back before `Run` sees it. Both or neither: `Start` refuses one alone. A job whose payload does not open is dead at once - the key that sealed it is gone, and it will not open next time either. Binding the seal to the kind and the key, as above, keeps a payload copied onto another row from opening there.

## An admin page

borgo draws no admin page. The queue answers what one asks, as functions and - new in 2.0, [provisional](api-stability.md) - as handlers that answer JSON, for the app to mount behind its own check of who is an admin:

```go
// a PLACEHOLDER: who may see and change the queue is the app's decision
func isAdmin(r *http.Request) bool { return false }

func mountJobsAdmin(queue *jobs.Queue) {
	admin := &jobs.Admin{Queue: queue, Allow: isAdmin}
	borgo.Handle("GET /api/admin/jobs", admin.List)
	borgo.Handle("GET /api/admin/jobs/counts", admin.Counts)
	borgo.Handle("GET /api/admin/jobs/{id}", admin.Job)
	borgo.Handle("POST /api/admin/jobs/{id}/retry", admin.Retry)
	borgo.Handle("POST /api/admin/jobs/{id}/discard", admin.Discard)
	borgo.Handle("POST /api/admin/jobs/{id}/cancel", admin.Cancel)
	borgo.Handle("POST /api/admin/jobs/{id}/run-now", admin.RunNow)
}
```

`Allow` is asked on every request before anything is read, and **with no `Allow` set nobody is let in**: every handler answers `403`. So does one whose `Allow` panics. The addresses are yours; a handler that takes a job reads it from `{id}`. The four that change something answer `405` to anything but a `POST`, and as routes of the app they are under its [CSRF check](security.md) like any other.

| Handler | Asks | Answers |
| --- | --- | --- |
| `Counts` | | `200` `{"counts":[{"kind","state","n"}]}` |
| `List` | `?state=` one of the seven, or none for all; `?kind=`; `?limit=` (50, at most 500); `?before=` | `200` `{"jobs":[…],"next":123}`; `400` `{"error":"bad_request"}` |
| `Job` | `{id}` | `200` a job with its `history` and, as `after`, the jobs it waits for; `404` `{"error":"not_found"}` |
| `Retry` | `{id}` of a dead job | `204`; `404` when no dead job has that id |
| `Discard` | `{id}` of a dead job | `204`; `404` |
| `Cancel` | `{id}` of a job that is ready, scheduled, retrying or waiting | `204`; `404` |
| `RunNow` | `{id}` of a job that is scheduled or retrying | `204`; `404` |

Every one answers `403` `{"error":"forbidden"}` to a request `Allow` refuses, and `500` `{"error":"unavailable"}` when the database does not answer, with the error told to the queue's `Logf`. Every answer is `Cache-Control: no-store`.

The functions under them, for a page that is rendered on the server or an API of another shape:

- **`Counts(ctx)`** is how many jobs each kind has in each state. The states are seven: `ready`, due and waiting for a worker; `scheduled`, [enqueued for later](#a-job-for-later) and not due; `retrying`, failed and waiting for its next run; `waiting`, [for other jobs](#a-job-that-waits-for-others); `running`; `done`; `dead`. Until 2.0 the second and third were counted as `ready`.
- **`List(ctx, jobs.ListOptions{State, Kind, Limit, Before})`** is one page of jobs, the newest first, with a `Next` to ask the following page with - `0` on the last. A waiting job has its `WaitsFor`, in JSON `waitsFor`: the ids of the jobs it waits for. Pages are cut by id, so a job enqueued while somebody reads does not move the ones after it. On a table of millions, a state few jobs are in is found by reading past the others: it is a page for an admin, not a query for every request.
- **`Get(ctx, id)`** is one job - its kind, key, state, attempts, last error, and when it was created, may next run and finished - with `MaxAttempts`, when this process registered its kind, and `History`: every run of it that failed, with its number, its time and its scrubbed error, oldest first, the latest hundred. A run whose process died is there too. `After`, in JSON `after`, is the jobs it waits for, or waited for when it was cancelled, each with its kind, key and state now.
- **`Dead(ctx, limit)`** is the dead jobs, the latest to die first: what 1.x had, kept.
- **`Retry(ctx, id)`** gives a dead job all its attempts again, from now; its history is kept. **`Discard(ctx, id)`** deletes it, and its key with it. Both answer `false` for an id that is not a dead job, so neither can touch a job that is running or done.
- **`Cancel(ctx, id)`** deletes a job that is ready, scheduled, retrying or waiting, and frees its key; [the jobs that wait for it](#a-job-that-waits-for-others) are cancelled or let go before it returns. A running job is not cancelled: its run would go on regardless. **`RunNow(ctx, id)`** makes a scheduled or retrying job due at once, its attempts as they are.

None of them reads a payload: an admin page has no business reading letters.

The last error is scrubbed before it is written: `jobs.Scrub` cuts an address to its scheme and host - a webhook's path is often its secret - a mailbox to its domain, and any run of 24 letters and digits, which is what a token, a key or a hash looks like; then folds whitespace and keeps 500 characters. It is a filter for the errors such work produces, not a guarantee: an error that spells a secret some other way keeps it, so do not build errors out of the payload.

Done jobs are deleted after `KeepDone` (a week) and dead ones after `KeepDead` (thirty days), by whichever instance's queue sweeps first; both are fields of the queue.

## What it is not

- **Not a calendar.** [A job for later](#a-job-for-later) runs once, at its time. "Every night at three" is [`borgo.Cron`](cron.md), whose job can enqueue one here with a key that names the time, `report-2026-12-07`, and the key does the rest.
- **Not an admin page.** The data one needs is [here](#an-admin-page); the page is the app's.
- **Not ordered.** Jobs of a kind are claimed oldest first, and run in parallel up to `Concurrency` per instance, on as many instances as run the kind. Nothing waits for the job before it, unless it was [enqueued after it](#a-job-that-waits-for-others).
- **Not a workflow engine.** A job can wait for others, in a graph fixed when it is written; there are no loops, conditions, signals or results handed on.
- **Not a priority queue**, and not a rate limiter towards whoever the jobs call: `Concurrency` is the one knob, and it is per instance.
- **Not woken by `NOTIFY`.** An instance learns of a job another instance wrote at its next look, up to `Poll` later. Every statement the queue sends stands alone, so a pooler in transaction mode is no obstacle.
