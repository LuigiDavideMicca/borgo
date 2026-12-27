# Design note: jobs that wait for other jobs

Status: **built**, for 2.0, provisional, and changed once by an independent review, whose findings are named where they changed something (`jobs/after.go`, `jobs/settle.go`; documented in [background jobs](../jobs.md#a-job-that-waits-for-others)). The plan's line is "jobs that depend on other jobs, on top of the `jobs` package". This note is what that was taken to mean, what it was taken not to mean, and why each statement is the one it is.

## What the package does today, and what follows from it

- **A job is a row of `borgo_jobs`**, in one of four states the table itself checks: `ready`, `running`, `done`, `dead` (`jobs/schema.go`). SQLite cannot change a `check` without rebuilding the table, so a fifth state is not an additive change. Whatever "waiting" is, it is not a new value of `state`.
- **Claiming is one statement by one index**: `state = 'ready' and kind = $1 and run_at <= now()`, on `borgo_jobs_due (kind, run_at) where state = 'ready'`, with `for update skip locked` on Postgres and the file's write lock on SQLite. The look that precedes it (`dueQuery`) asks the same index for one row per kind.
- **The end of a run is one statement** that names the claim (`finish`, `die`, `later`), sent outside any transaction and tried again when it fails. A process that dies mid-run leaves the row `running` until `locked_until`, and the reaper of any instance gives it back. That is the whole of "at least once".
- **`Enqueue` returns no id**, only whether the key was new; the id is the database's.
- **No result is stored.** `finish` empties even the payload. There is nothing of a job for a later one to read but what the job wrote to the app's own tables.
- **`Cancel` and `Discard` delete the row**; the sweep deletes `done` rows after `KeepDone` and `dead` ones after `KeepDead`. A job that others wait for can therefore stop existing.
- **A 1.x process may share the table with 2.0** for the length of a rolling deploy (`docs/upgrading.md`). It claims by `state` and `run_at` and knows no other column; its `Retry` and its sweep know none either.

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
// Info gains WaitsFor []int64, Detail gains After []Waited; RunAt is zero for a job that waits
var ErrNoSuchJob, ErrCycle error
```

A `nil` transaction means one of the queue's own, committed before the call returns. With the caller's, nothing exists until the caller commits, as with `Enqueue`.

### What happens when a dependency does not succeed

The caller chooses, per dependant, and the default is the safe one:

- **`CancelIt`** (default). When a job it waits for is dead - out of attempts, `Permanent`, or its process died on the last attempt - or is deleted by `Cancel`, `Discard` or the sweep before it succeeded, the dependant becomes **dead**, without having run, its `last_error` naming the job: `not run: the job it waited for, resize upload-7 (job 12), failed`. It is in the dead list like any dead job, and what waited for *it* is treated the same way, one level per transaction, to the end of the graph. Nothing is left waiting for ever.
- **`RunAnyway`**. A dependency that is dead or gone counts as over: the dependant runs once each of its dependencies is done, dead or gone. This is the one for a step that tidies up.

A dead job can be retried by an admin. `Retry` of a job that still waits for something puts it back to **waiting**, not ready, and it is looked at again at once: so retrying the dependency first and its dependants after it works, and retrying a dependant alone cancels it again with the same reason. `Retry` of a dependency does not bring back the dependants that were cancelled for it; that is said in the docs, and is a line of an admin page to write if an app wants it.

`Cancel` of a job others wait for deletes it, as before, and its dependants are settled in the same call: cancelled, or released if they said `RunAnyway`. A chain is followed by the call for a second and by the queue's passes after it. A dependant cancelled for a job that is then discarded or swept cannot be retried - every `Retry` finds the job gone - and its error says what to do: discard it and enqueue it again.

### How "waiting" is stored

One column on `borgo_jobs`, one index and one table. All of it is additive and is in `SchemaUpgrade` with `history`.

```sql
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

- **A waiting job is a `ready` row with `waiting = 1` and `run_at` at a time that does not come** (the first second of the year 9999). The `run_at` is what keeps it from being claimed: the look that precedes a claim is, to the byte, the statement it was, on the index it used, and a waiting job sorts after everything due. `waiting` is what says why, for `Counts`, `List` and `Get`. No answer shows the year 9999: `RunAt` is the zero time for such a row, and a cancelled job's `run_at` is set to the moment it was cancelled.
- **`borgo_job_deps` holds what is still waited for**: one row per dependency that has not ended well. A row is deleted when its dependency is done (or, for `RunAnyway`, over). A waiting job with no row left is released: `waiting = 0, run_at = now()`. The rows of a cancelled dependant stay, so that `Get` can say what it waited for and `Retry` knows it must wait again.
- **The claim takes no job that has a row there**, whatever its `waiting` and `run_at` say: of the few jobs its limit let through, each is looked up by the primary key of `borgo_job_deps`. This is what a 1.x process on the same table made necessary (below). A job found so is put back to waiting by the queue and settled.
- **Whether a job is waited for is asked of `borgo_job_deps`**, by `finish`, `die`, `Cancel` and `Discard`, inside the statement they send anyway: `returning exists (select 1 from borgo_job_deps where after_id = id)`. Only when it is true is anything more sent.

Rejected: a `waiting` state (not additive on SQLite); a counter of unmet dependencies on the dependant, decremented by `finish` (a second copy of the truth that can drift from it); a foreign key with `on delete cascade` (SQLite enforces none unless the app turned them on); `waiting = 1` alone with `and waiting = 0` in the due index (a new index to build on a table that may be large); and the `awaited` column of the first build, a mark written on the dependency by whoever enqueued after it - see the lock, below.

### A 1.x process on the same table

The first version of this note said that a 1.x process sharing the table during a rolling deploy could never run a waiting job. That is true of its claim and false of the process: 1.7's `Retry` sets a dead job `ready, run_at = now()` and knows nothing of `waiting` or of `borgo_job_deps`, so a dependant that 2.0 cancelled becomes runnable by any process, with the job it waited for still dead; and 1.7's sweep has no guard for a finished job that is still waited for. An independent review confirmed the first on both engines.

What was done: 2.0's claim refuses such a job (above), so no 2.0 process runs it, and the queue puts it back to waiting - when a claim that the look said had work takes nothing, and at every pass of the reaper. A second 1.x process would still run it. So the rule is written in the upgrade guide and the jobs page in plain words: **enqueue no job after another until no 1.x process shares the table.** No table can hold a waiting job before 2.0 writes one, so the rule costs a deploy nothing.

Not built: having 2.0 detect a 1.x process and refuse `EnqueueAfter`. The table carries no mark of who works on it; a mark would be a row every process must write and refresh (a heartbeat table), which 1.x does not write - its absence proves nothing.

### Settling, and why a crash cannot run a job early

There is one routine, **settle a waiting job**, and everything else calls it. In one transaction, for one job:

1. lock the job's row (`select … for update` on Postgres; on SQLite the first statement writes, which takes the file's lock);
2. delete its rows of `borgo_job_deps` whose dependency is `done`, and those marked `run_anyway` whose dependency is `dead` or gone;
3. if a row is left whose dependency is `dead` or gone: make the job dead with the reason, where it is still `ready` and `waiting = 1`;
4. otherwise, if no row is left: release it, where it is still `ready` and `waiting = 1`.

Every step reads the dependency's own row at that moment; none trusts a message that "A has finished". So:

- **Never early.** A job is released only by step 4, which requires that no row of `borgo_job_deps` is left for it, and step 2 deletes a row only having read `state = 'done'` on the dependency (or `RunAnyway` and over). `done` is final. The rows are written in the transaction that writes the job, and the claim refuses a job that has one.
- **Late by at most a `Reap` after a crash.** `finish` is one statement and settling the dependants is a transaction after it. A process that dies between the two leaves the dependant waiting, and correct; a test kills a real process there, on both engines. Any instance's pass - at `Start`, and every `Reap` - asks for what waits for a job that ended lately and settles it.
- **Two dependencies ending at once** (the bottom of a diamond): the lock of step 1 puts their settles one after the other, so the second reads the first's deletion.

### The lock that was taken out

The first build began every enqueue-after with `update borgo_jobs set awaited = 1 where id in (…)`. It marked the dependency, and it locked its row until the enqueuer committed, which closed the race between an enqueue and the dependency's end. The review showed its price (F2): with the caller's transaction open, the dependency could not be claimed, and the end of its run could not be written; after three tries, 33 seconds, `finish` gave up, the job was reaped - run again though it had succeeded, or buried on its last attempt and its dependants cancelled - and the reaper's own statement waited on the same row inside the loop that claims, so the instance claimed nothing of any kind.

Three designs were weighed:

- **Keep the lock and bound it**: deadlines on the reaper, `finish` trying until the hold runs out, a line in the docs. A slow enqueuer still stops a job that is not its own from being claimed or ended for as long as it is slow.
- **Lock nothing, and repair** (chosen): the dependant and its rows are written without touching the dependency. Nothing of another job is held, so a slow enqueuer delays its own job and nothing else. What the lock closed is reopened and closed another way: a dependency that ends while the enqueue is open is seen by neither side - its `finish` finds no committed row, and the enqueue's own settle, inside its transaction, finds it still running. So the job is settled again after the commit: at once when the transaction was the queue's, and by the queue of the enqueuing process at its next look when it was the caller's (it keeps the id, looks until the row is there, and once more a second later, for a `finish` that was in flight at that moment). What is left - a process that only enqueues, a `finish` in flight for more than that second - is the reaper's: late by up to a `Reap`, never early, because every one of these is the same settle that reads the table.
- **A share lock** (`for key share`) on the dependency: `finish` is an update of non-key columns and does not conflict with it, so it would not close the race at all.

Independently of the lock: every statement of the reaper, of the sweep and of a settle has a deadline of thirty seconds, and none of them runs in the loop that claims - they are a pass in a goroutine of its own, one at a time, so a row another transaction holds, or a chain of ten thousand to cancel, delays no claim. And the statement that ends a run is tried until the job is no longer the run's (`Visibility`), not three times: a run that succeeded is not run again because the database was away for half a minute.

Proved by tests on Postgres with two connections in a stated order (`dbtest/workflow_races_test.go`): with the enqueue's transaction open the dependency is `done` within two seconds of its run, another kind is claimed, the dependant is invisible, and at the commit it runs with `Reap` set to an hour; the same with a dependency that dies; a row held `for update` under the reaper while five jobs of another kind are run. On SQLite an open transaction that has written holds every writer of the file, whatever this package does; the order and the outcome are tested there.

Rejected: making `finish` and the release one transaction. It would make "late after a crash" impossible rather than bounded, at the price of a transaction around the end of every run of every app. The pass is needed in any case, for the reaped, the swept and the jobs a 1.x process finished.

### No cycle

`EnqueueAfter` names jobs by id, and a job has no id before it is written, so it can wait only for jobs older than itself; no statement adds a row to `borgo_job_deps` for a job that exists. The graph is a DAG by construction. `EnqueueGraph` names steps before they exist, so it sorts them first and refuses a cycle, a name used twice, and a name nobody has, with `ErrCycle` or a plain error, before anything is written. An id that is no job is refused with `ErrNoSuchJob`: it may have succeeded and been swept, or never existed, and the two cannot be told apart.

### Keys

A step whose key is already in the table writes nothing, as `Enqueue` writes nothing, and the job that has the key stands in for it: what comes after waits for that one. Enqueueing the same graph twice is therefore enqueueing it once.

### The statements, and what the plans show

Measured on Postgres 18.7 with 1,000,000 done jobs, 20,000 ready, 100,000 waiting and 200,000 rows of `borgo_job_deps` (`explain analyze`), and read on SQLite with `explain query plan`.

| When | Statement | Plan |
| --- | --- | --- |
| every `Poll` | `dueQuery`, unchanged | `borgo_jobs_due` |
| a claim | as before, plus `waiting = 0` inside the limit and `not exists (borgo_job_deps by job_id)` outside it | `borgo_jobs_due`, then `borgo_job_deps_pkey` once per job taken: 0.004 ms each; 20.5 ms before and 20.8 ms after at this size, all of it the sort of 19,700 due rows that was there. SQLite: `SEARCH … borgo_jobs_due`, `SEARCH d USING COVERING INDEX sqlite_autoindex_borgo_job_deps_1 (job_id=?)`. Asked inside the limit, of every due job, Postgres read all of `borgo_job_deps`: 40 ms. A test holds the plan. |
| the end of a run | `finish`/`die`, plus `returning exists (… where after_id = id)` | primary key, then an index-only look in `borgo_job_deps_after`: 0.18 ms the statement |
| only if waited for | `select job_id from borgo_job_deps where after_id = $1` | `borgo_job_deps_after` |
| settle, per dependant | lock by id; delete by `job_id` with a look-up of each dependency by id; one `update` by id | primary keys |
| every `Reap` | what waits for a job that ended in the last three `Reap`s and a minute, 500 at a time until none | `borgo_jobs_finished` for the jobs that ended (300 rows), `borgo_jobs_waiting` for the dependants, and a **sequential read of `borgo_job_deps`** to join them: 73 ms at this size. It grows with what is waited for, not with the table of jobs. The statement it replaces read `borgo_jobs` whole: 606 ms here. |
| every `Reap` | the rows of the dead jobs the sweep is about to delete | `borgo_jobs_finished`, then `borgo_job_deps_pkey`: 0.15 ms |
| every `Reap`, per kind | due jobs that have a row of what they wait for, put back to waiting | `borgo_jobs_due`, then `borgo_job_deps_pkey` per due job |
| every thirtieth `Reap`, and at `Start` | every waiting job that names a job that is over or gone; every waiting job that names none | `borgo_jobs_waiting` and the two primary keys: 228 ms and 393 ms for 100,000 waiting jobs |
| every thirtieth `Reap` | delete the rows of `borgo_job_deps` whose `job_id` is no job | a hash join that reads **both tables whole**: 935 ms here. Rows are left so only by a `Cancel` cut short between two statements. |

The first version of this table said "`borgo_jobs_waiting`, then primary keys" of the reaper's statement; the plans did not, and it is what the review measured (F3). What is true now is above: nothing that runs every `Poll` or every claim reads a table, the pass of every `Reap` reads `borgo_job_deps` and not `borgo_jobs`, and the two statements that read more run once in thirty passes. A pass settles for ten seconds at most and then gives way to the next, which begins where a chain was left: at the jobs cancelled a moment ago.

An app that never enqueues after anything: the poll is the same statement; a claim and the end of a run each look once into an empty `borgo_job_deps`; the pass of every `Reap` sends one statement that finds nothing, one per kind on the index of the due, and one on the index of the finished.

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

Limits: 64 jobs in `After.Jobs` and in a step's `After`, 256 steps in a graph. A graph is small.
