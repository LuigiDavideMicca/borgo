# Design note: jobs that wait for other jobs

Status: **built**, for 2.0, provisional (`jobs/after.go`, `jobs/settle.go`; documented in [background jobs](../jobs.md#a-job-that-waits-for-others)). The plan's line is "jobs that depend on other jobs, on top of the `jobs` package". This note is what that was taken to mean, what it was taken not to mean, and why each statement is the one it is.

## What the package does today, and what follows from it

- **A job is a row of `borgo_jobs`**, in one of four states the table itself checks: `ready`, `running`, `done`, `dead` (`jobs/schema.go`). SQLite cannot change a `check` without rebuilding the table, so a fifth state is not an additive change. Whatever "waiting" is, it is not a new value of `state`.
- **Claiming is one statement by one index**: `state = 'ready' and kind = $1 and run_at <= now()`, on `borgo_jobs_due (kind, run_at) where state = 'ready'`, with `for update skip locked` on Postgres and the file's write lock on SQLite. The look that precedes it (`dueQuery`) asks the same index for one row per kind.
- **The end of a run is one statement** that names the claim (`finish`, `die`, `later`), sent outside any transaction and tried again when it fails. A process that dies mid-run leaves the row `running` until `locked_until`, and the reaper of any instance gives it back. That is the whole of "at least once".
- **`Enqueue` returns no id**, only whether the key was new; the id is the database's.
- **No result is stored.** `finish` empties even the payload. There is nothing of a job for a later one to read but what the job wrote to the app's own tables.
- **`Cancel` and `Discard` delete the row**; the sweep deletes `done` rows after `KeepDone` and `dead` ones after `KeepDead`. A job that others wait for can therefore stop existing.
- **A 1.x process may share the table with 2.0** for the length of a rolling deploy (`docs/upgrading.md`). It claims by `state` and `run_at` and knows no other column.

## What was built

A job can be enqueued **after** other jobs. It is written with the others' ids, in one transaction, and no process runs it until every one of them is `done`.

```go no-check
tx, _ := db.BeginTx(ctx, nil)
resize, _, _ := queue.EnqueueAfter(ctx, tx, "resize", "upload-7", "", jobs.After{})
scan, _, _ := queue.EnqueueAfter(ctx, tx, "scan", "upload-7", "", jobs.After{})
queue.EnqueueAfter(ctx, tx, "publish", "upload-7", "", jobs.After{Jobs: []int64{resize, scan}})
tx.Commit()
queue.Wake()
```

or the whole of a small graph at once, all of it or none:

```go no-check
steps, err := queue.EnqueueGraph(ctx, nil, []jobs.Step{
	{Name: "resize", Kind: "resize", Key: "upload-7"},
	{Name: "scan", Kind: "scan", Key: "upload-7"},
	{Name: "publish", Kind: "publish", Key: "upload-7", After: []string{"resize", "scan"}},
	{Name: "tidy", Kind: "tidy", Key: "upload-7", After: []string{"publish"}, IfFailed: jobs.RunAnyway},
})
```

The API, all of it provisional:

```go no-check
type IfFailed int
const (
	CancelIt  IfFailed = iota // the zero value
	RunAnyway
)
type After struct {
	Jobs     []int64
	IfFailed IfFailed
}
func (q *Queue) EnqueueAfter(ctx context.Context, tx *sql.Tx, kind, key, payload string, after After) (id int64, fresh bool, err error)

type Step struct {
	Name, Kind, Key, Payload string
	After    []string // names of other steps of the same graph
	IfFailed IfFailed
}
type Enqueued struct {
	Name  string
	ID    int64
	Fresh bool
}
func (q *Queue) EnqueueGraph(ctx context.Context, tx *sql.Tx, steps []Step) ([]Enqueued, error)

const StateWaiting = "waiting"
type Waited struct { ID int64; Kind, Key, State string } // State "" when the job is gone
// Info gains WaitsFor []int64, Detail gains After []Waited
var ErrNoSuchJob, ErrCycle error
```

A `nil` transaction means one of the queue's own, committed before the call returns. With the caller's, nothing exists until the caller commits, as with `Enqueue`.

### What happens when a dependency does not succeed

The caller chooses, per dependant, and the default is the safe one:

- **`CancelIt`** (default). When a job it waits for is dead - out of attempts, `Permanent`, or its process died on the last attempt - or is deleted by `Cancel`, `Discard` or the sweep before it succeeded, the dependant becomes **dead**, without having run, its `last_error` naming the job: `not run: the job it waited for, resize upload-7 (job 12), failed`. It is in the dead list like any dead job, and what waited for *it* is treated the same way, one level per transaction, to the end of the graph. Nothing is left waiting for ever.
- **`RunAnyway`**. A dependency that is dead or gone counts as over: the dependant runs once each of its dependencies is done, dead or gone. This is the one for a step that tidies up.

A dead job can be retried by an admin. `Retry` of a job that still waits for something puts it back to **waiting**, not ready, and it is looked at again at once: so retrying the dependency first and its dependants after it works, and retrying a dependant alone cancels it again with the same reason. `Retry` of a dependency does not bring back the dependants that were cancelled for it; that is said in the docs, and is a line of an admin page to write if an app wants it.

`Cancel` of a job others wait for deletes it, as before, and its dependants are settled in the same call: cancelled, or released if they said `RunAnyway`.

### How "waiting" is stored

Two columns on `borgo_jobs` and one table. All of it is additive and is in `SchemaUpgrade` with `history`.

```sql
alter table borgo_jobs add column waiting integer not null default 0;
alter table borgo_jobs add column awaited integer not null default 0;
create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
```

- **A waiting job is a `ready` row with `waiting = 1` and `run_at` at a time that does not come** (the first second of the year 9999). The `run_at` is what keeps it from being claimed: the claim and the look that precedes it are, to the byte, the statements they were, on the index they used, and a waiting job sorts after everything due. A 1.x process sharing the table during a rolling deploy does not know `waiting` and still never takes one. `waiting` is what says why, for `Counts`, `List` and `Get`, and the claim of 2.0 checks it as well (`and waiting = 0`, on rows it has already fetched), so a row whose `run_at` was changed by hand is still not run.
- **`borgo_job_deps` holds what is still waited for**: one row per dependency that has not ended well. A row is deleted when its dependency is done (or, for `RunAnyway`, over). A waiting job with no row left is released: `waiting = 0, run_at = now()`. The rows of a cancelled dependant stay, so that `Get` can say what it waited for and `Retry` knows it must wait again.
- **`awaited = 1` on a job says that some job was enqueued after it.** It is set by the enqueue, and it is the only thing a queue with no workflows reads: `finish` and `die` return it (`returning awaited`), and only when it is 1 is anything more sent.

Rejected: a `waiting` state (not additive on SQLite); a counter of unmet dependencies on the dependant, decremented by `finish` (a counter is a second copy of the truth and can drift from it; the rows of `borgo_job_deps` are deleted only by a statement that reads the dependency's own state); a foreign key with `on delete cascade` (SQLite enforces none unless the app turned them on); `waiting = 1` alone with `and waiting = 0` in the due index (a new index to build on a table that may be large, and a 1.x process would run waiting jobs).

### Settling, and why a crash cannot run a job early

There is one routine, **settle a waiting job**, and everything else calls it. In one transaction, for one job:

1. lock the job's row (`select … for update` on Postgres; on SQLite the first statement writes, which takes the file's lock);
2. delete its rows of `borgo_job_deps` whose dependency is `done`, and those marked `run_anyway` whose dependency is `dead` or gone;
3. if a row is left whose dependency is `dead` or gone: make the job dead with the reason, where it is still `ready` and `waiting = 1`;
4. otherwise, if no row is left: release it, where it is still `ready` and `waiting = 1`.

Every step reads the dependency's own row at that moment; none trusts a message that "A has finished". So:

- **Never early.** A job is released only by step 4, and step 4 requires that no row of `borgo_job_deps` is left for it, and step 2 deletes a row only having read `state = 'done'` on the dependency (or `RunAnyway` and over). `done` is final: nothing in the package takes a job out of it. The rows are written in the transaction that writes the job. There is no path from "a dependency has not succeeded" to "released", in any order of crashes.
- **Late by at most a `Reap` after a crash.** `finish` is one statement and settling the dependants is a transaction after it. A process that dies between the two leaves the dependant waiting, and correct. Any instance's reaper - at `Start`, and every `Reap`, a minute unless set - asks for the waiting jobs that could move and settles each. The same pass is what settles the dependants of a job the reaper itself declared dead, of a job a 1.x process finished, and of a job the sweep deleted.
- **Two dependencies ending at once** (the bottom of a diamond): each settles the dependant in its own transaction, and the lock of step 1 puts one after the other, so the second reads the first's deletion. Without it, under read committed, both would see the other's row still there and neither would release.
- **A dependency ending while its dependant is being enqueued**: the enqueue's first statement is `update borgo_jobs set awaited = 1 where id in (…)`, which locks each dependency's row until the commit. The `finish` of one waits for it, then returns `awaited = 1` and finds the dependant. The enqueue itself ends by settling the new job inside its transaction, so a dependency that was already done is not waited for, and one already dead cancels the dependant at birth.

Rejected: making `finish` and the release one transaction. It would make "late after a crash" impossible rather than bounded, at the price of a transaction around the end of every run of every app, or of two code paths chosen by a flag read at claim time that an enqueue can change afterwards. The reaper is needed in any case, for the reaped, the swept and the 1.x-finished.

### No cycle

`EnqueueAfter` names jobs by id, and a job has no id before it is written, so it can wait only for jobs older than itself; no statement adds a row to `borgo_job_deps` for a job that exists. The graph is a DAG by construction. `EnqueueGraph` names steps before they exist, so it sorts them first and refuses a cycle, a name used twice, and a name nobody has, with `ErrCycle` or a plain error, before anything is written. An id that is no job is refused with `ErrNoSuchJob`: it may have succeeded and been swept, or never existed, and the two cannot be told apart.

### Keys

A step whose key is already in the table writes nothing, as `Enqueue` writes nothing, and the job that has the key stands in for it: what comes after waits for that one. Enqueueing the same graph twice is therefore enqueueing it once.

### The statements, and their indexes

| When | Statement | Found by |
| --- | --- | --- |
| every `Poll` | `dueQuery`, unchanged | `borgo_jobs_due` |
| a claim | as before, plus `and waiting = 0` | `borgo_jobs_due`; the new condition is read from rows already fetched |
| the end of a run | `finish`/`die`, plus `returning awaited` | primary key |
| only if `awaited`: | `select job_id from borgo_job_deps where after_id = $1` | `borgo_job_deps_after` |
| settle, per dependant | lock by id; delete by `job_id` with a look-up of each dependency by id; one `update` by id | primary keys |
| every `Reap` | the waiting jobs that could move: `waiting = 1` and (no row left, or a row whose dependency is `done`, `dead` or gone), 500 at a time | `borgo_jobs_waiting`, then primary keys |
| every `Reap` | delete the rows of `borgo_job_deps` whose `job_id` is no job | a read of `borgo_job_deps`, which holds only what is unmet |

An app that never enqueues after anything: the poll is the same statement; `finish` returns one integer more; the reaper sends two statements a minute more, one on an empty partial index and one on an empty table. The reaper's pass on an app that does use them reads every waiting job once a minute, a few look-ups each; it is not on the path of a poll.

### What an admin sees

`Counts` has a `waiting` state. `List` takes `state=waiting`, and each waiting job of a page carries `waitsFor`, the ids, read by one more statement for the page and none when no job of the page waits. `Get` carries `after`: each job still waited for with its kind, key and state, or with no state when it is gone. `RunNow` refuses a waiting job: it is not a job waiting for its time. `Cancel` deletes one, and its own rows with it.

## What it is not

Not a workflow engine, and not the start of one:

- **No results passed downstream.** The package stores none; a store of results would be a second thing to seal, scrub, keep and sweep. A step reads what the step before wrote to the app's tables.
- **No loops and no conditions.** The graph is fixed when it is enqueued. A `Run` that wants more work enqueues it.
- **No timers** but `EnqueueAt` and `EnqueueIn`, and not on a dependant: a job that waits for others runs when the last of them ends. `run_at` is what holds it back, so it cannot also hold a time. A step that must wait an hour after another enqueues the next with `EnqueueIn` from its `Run`.
- **No signals**, no waiting for a person or an event.
- **No versions of a running workflow**: a job is a kind, a key and a payload, and the code that runs it is whatever is deployed when it is claimed.
- **No compensation**, no saga: `RunAnyway` is a step that runs after a failure, and what it undoes is the app's to write.
- **No adding a dependency to a job that exists**, which is what keeps cycles impossible.
- **No bringing back cancelled dependants** when their dependency is retried.

Limits: 64 jobs in `After.Jobs`, 256 steps in a graph. A graph is small.
