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

- **`CancelIt`** (default). When a job it waits for is dead - out of attempts, `Permanent`, or its process died on the last attempt - or is no longer there - deleted by `Cancel`, `Discard` or the sweep - the dependant becomes **dead**, without having run, its `last_error` naming the job: `not run: the job it waited for, resize upload-7 (job 12), failed`. It is in the dead list like any dead job, and what waited for *it* is treated the same way, one level per transaction, to the end of the graph. Nothing is left waiting for ever.
- **`RunAnyway`**. A dependency that is dead or gone counts as over: the dependant runs once each of its dependencies is done, dead or gone. This is the one for a step that tidies up.

A dead job can be retried by an admin. `Retry` of a job that still waits for something puts it back to **waiting**, not ready, and it is looked at again at once: so retrying the dependency first and its dependants after it works, and retrying a dependant alone cancels it again with the same reason. `Retry` of a dependency does not bring back the dependants that were cancelled for it; that is said in the docs, and is a line of an admin page to write if an app wants it.

`Cancel` of a job others wait for deletes it, as before, and the dependants it can see are settled in the same call: cancelled, or released if they said `RunAnyway`. A chain is followed by the call for a second and by the queue's passes after it. A dependant whose enqueue is still open when `Cancel` returns is not one it can see: it never runs, and is cancelled by the first pass after its commit - or by its own enqueue, when that was made with a nil transaction, which looks again after its commit. A dependant cancelled for a job that is then discarded or swept cannot be retried - every `Retry` finds the job gone - and its error says what to do: discard it and enqueue it again.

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
- **Late by a `Reap`, or one more for each 10,000 waiting jobs beyond the first.** `finish` is one statement and settling the dependants is a transaction after it. A process that dies between the two leaves the dependant waiting, and correct; a test kills a real process there, on both engines. Any instance's pass over the waiting jobs - at `Start`, and after every `Reap` - asks of each whether it can move, and settles it ([the pass](#the-pass-over-the-waiting-jobs)).
- **Two dependencies ending at once** (the bottom of a diamond): the lock of step 1 puts their settles one after the other, so the second reads the first's deletion.

### The lock that was taken out

The first build began every enqueue-after with `update borgo_jobs set awaited = 1 where id in (…)`. It marked the dependency, and it locked its row until the enqueuer committed, which closed the race between an enqueue and the dependency's end. The review showed its price (F2): with the caller's transaction open, the dependency could not be claimed, and the end of its run could not be written; after three tries, 33 seconds, `finish` gave up, the job was reaped - run again though it had succeeded, or buried on its last attempt and its dependants cancelled - and the reaper's own statement waited on the same row inside the loop that claims, so the instance claimed nothing of any kind.

Three designs were weighed:

- **Keep the lock and bound it**: deadlines on the reaper, `finish` trying until the hold runs out, a line in the docs. A slow enqueuer still stops a job that is not its own from being claimed or ended for as long as it is slow.
- **Lock nothing, and repair** (chosen): the dependant and its rows are written without touching the dependency. Nothing of another job is held, so a slow enqueuer delays its own job and nothing else. What the lock closed is reopened: a dependency that ends while the enqueue is open is seen by neither side - its `finish` finds no committed row, and the enqueue's own settle, inside its transaction, finds it still running. It is closed again in two places. When the transaction was the queue's own, the job is settled once more after the commit, before the call returns; and `Cancel` and `Discard` read what waits for the job they deleted after the delete is committed, not inside it, so of a `Cancel` and an enqueue with nil that cross, one always sees the other. When the transaction was the caller's there is no moment of the queue's to look at, and what is left - that, and a `finish` whose statement straddles the commit and the look after it - is the pass's: late by a `Reap`, never early, because it is the same settle that reads the table. The second build also had the enqueuing queue remember each id and look for it four times a second for two minutes; the second review counted 130,000 transactions for 3,000 enqueues that had been rolled back, and that list is gone.
- **A share lock** (`for key share`) on the dependency: `finish` is an update of non-key columns and does not conflict with it, so it would not close the race at all.

Independently of the lock: every statement of the reaper, of the sweep and of a settle has a deadline of thirty seconds, and none of them runs in the loop that claims - they are passes in goroutines of their own, the reaper's and the one over the waiting jobs, each one at a time, so a row another transaction holds, or a chain of ten thousand to cancel, delays no claim. And the statement that ends a run is tried until the job is no longer the run's (`Visibility`), not three times: a run that succeeded is not run again because the database was away for half a minute.

Proved by tests on Postgres with two connections in a stated order (`dbtest/workflow_races_test.go`): with the enqueue's transaction open the dependency is `done` within two seconds of its run, another kind is claimed, the dependant is invisible, and after the commit it runs at the next pass; the same with a dependency that dies; a row held `for update` under the reaper while five jobs of another kind are run. On SQLite an open transaction that has written holds every writer of the file, whatever this package does; the order and the outcome are tested there.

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
| after every `Reap`, and when owed | the next thousand waiting jobs by id, and of each whether it can move: `select count(*) = 0 or max(…) = 1` over its rows, the job each names read by its id; 10,000 to a pass | `borgo_jobs_waiting` (index only), then `borgo_job_deps_pkey` once per waiting job and `borgo_jobs_pkey` once per row: 7 to 14 ms a thousand, **0.85 s for all 100,000**, 0.07 ms with no job waiting; 8 ms a thousand on tables never analyzed. SQLite: `SEARCH borgo_jobs USING COVERING INDEX borgo_jobs_waiting (id>?)`, `SEARCH d USING COVERING INDEX sqlite_autoindex_borgo_job_deps_1 (job_id=?)`, `SEARCH a USING INTEGER PRIMARY KEY (rowid=?)`: 0.44 s for all 100,000, 0.1 ms with none. |
| every `Reap`, per kind | due jobs that have a row of what they wait for, put back to waiting; on Postgres the job's row is locked and then its rows, as a settle takes them | `borgo_jobs_due`, then `borgo_job_deps_pkey` per due job |
| every thirtieth `Reap`, and at `Start` | delete the rows of `borgo_job_deps` whose `job_id` is no job | a hash join that reads **both tables whole**: about a second here. Rows are left so by the sweep of a dead job that waited - they go here, after the job and never before it (below) - by a `Cancel` or a `Discard` cut short between its two statements, and by a 1.x process; they cost their room and nothing else, and no pass can find them by an index, so this one is kept and kept rare. |

The first version of this table said "`borgo_jobs_waiting`, then primary keys" of the reaper's statement; the plans did not, and it is what the first review measured (F3). The second version asked for what waits for a job that ended lately, with a whole scan every thirtieth `Reap` behind it, and the second review found what falls between the two (below). What is true now is above: nothing that runs every `Poll`, every claim or every `Reap` reads a table whole; one statement does, once in thirty `Reap`s.

An app that never enqueues after anything sends none of the statements of this table: see the next section.

### A queue that has seen no job that waits

The rule was "an app that never uses this pays nothing", and an independent run measured that it paid: the test with two queues and 300 plain jobs on one SQLite file took 0.46 s before the feature and 0.54 s with it on Windows, 0.21 s and 0.27 s on Linux. Each suspect was switched off alone in a scratch build and the drain of 1,500 plain jobs by two queues on one SQLite file timed, base and variants in turn (Linux, the machine in use by others, least and median of seven to nine runs):

| | least | median |
|---|---|---|
| before the feature | 0.81 to 0.96 s | 0.96 to 1.17 s |
| with it, before this change | 1.12 to 1.28 s | 1.27 to 1.70 s |
| the end of a run without `returning exists (...)`, alone | 1.13 s | 1.28 s |
| the reaper in the loop that claims and not beside it, alone | 1.07 s | 1.21 s |
| both | 1.00 s | 1.40 s |
| those two, and the reaper's three statements, the statement after an empty claim and the claim's two conditions | 0.99 s | 1.02 s |
| now | 0.81 s | 0.97 s |

Two things cost in that test. The statement that ends a run returned whether another job waits for it, and on SQLite a statement that returns is slower beside other writers than one that does not, by about a tenth of a millisecond a job here. And the reaper, moved off the loop that claims, had become one more writer for the file's one lock: each meeting of two writers on SQLite is a sleep of a millisecond or more for one of them. The claim's `waiting = 0` and `not exists`, switched off, moved nothing that could be told from the noise.

What is done: a `Queue` keeps one bit, **has this queue seen a job that waits for another**. It is set, for the life of the `Queue`, when it enqueues one (before the first row is written), settles one, ends a run that one waited for, or reads that there is one; and that read - `select exists (select 1 from borgo_job_deps) or exists (select 1 from borgo_jobs where waiting = 1)`, the first row of a table and of the index of the waiting - is made once a `Reap` for as long as the bit is not set, and after a claim that took nothing where the look had said a job was due (once a `Poll` at most), and never once it is set. While it is not set:

| | SQLite | Postgres |
|---|---|---|
| each look | the poll, as in 1.7 | the same |
| each claim | 1.x's statement with `and waiting = 0` and `and not exists (a row of borgo_job_deps)`; after one that took no job, the read above at the next turn of the loop | the same |
| each end of a run | 1.x's statement, to the letter, and then one read: `select exists (select 1 from borgo_job_deps d where d.after_id = ?)` | 1.x's statement with `returning exists (...)`: no other statement |
| each `Reap` | the read above; 1.x's reap per kind; 1.x's sweep with `not exists (a row of borgo_job_deps)` for the done - in the loop that claims, where 1.x ran them | the same three statements, the read in the loop and the other two beside it: on Postgres a row the reaper wants can be locked by another transaction, and must hold the reaper and not the claims (the first review's F-finding, and a test); SQLite has no such lock, only the file's, for which the claim waits as well |
| `Start` | two reads of no row, that the column and the table are there | the same |

Once it is set the queue does what the table of the section above says, the reaper beside the loop; the end of a run is the same statements either way. On SQLite, then, the statement that puts a stray back to waiting is sent only after a read found one: as an `update` it took the file's lock, and visited every due job of the kind under it, to find none.

**Why nothing can run early for it.** What keeps a waiting job from running is not in this bit: it is the row, `waiting = 1` and due at a time that does not come, and the claim's `not exists`, which every claim carries whatever the queue has seen. The bit decides only whether three things are done, and each of them, left undone, makes a job later and none sooner: putting a stray back to waiting; deleting rows of `borgo_job_deps` that belong to no job; and the pass.

**What the bit made late, and no longer does.** The first version let the bit choose, on SQLite, the statement that ends a run: unset, 1.x's, which does not ask who waits. The fourth review found what that cost. A `Queue` that had seen none ended a job another `Queue` had enqueued something after - the process that serves the site enqueues, the worker runs: the ordinary shape - and the dependant waited for the worker's next `Reap`, an hour with `Reap` at an hour, once after each start of the worker. And inside one `Queue`: the end of a run read the bit, unset, and waited for the file; the enqueue set the bit, wrote its job, read the other as running; the end was then written without asking (21 to 24 of 25 rounds in the review's test with another writer on the file). Both are closed by not asking the bit: on SQLite the end of a run is always 1.x's statement followed by one read by the index of `borgo_job_deps`. It is whole because SQLite writes one at a time: an enqueue after this job that committed before the end was written has its row there for the read, and one that writes after it reads the job as done itself; none can be open across the end, holding the file. A read that fails owes a round. And a stray at the head of its kind in front of a queue with the bit unset - the claim's limit takes it, the guard refuses it, nothing put it back - held every plain job of the kind behind it until the next `Reap`: a claim that takes nothing where the look said a job was due now has the bit's read made at the next turn of the loop, once a `Poll` at most, and with the bit set the stray is put back at the claim after.

Measured before it was taken (Linux, SQLite, no race detector, each in turn with the others; the drain of 1,500 plain jobs by two queues, least / median of nine; the test with 300, median of ten):

| | 1,500 jobs | 300 jobs |
|---|---|---|
| before the feature | 0.77 / 0.95 s | 0.16 s |
| the bit choosing the end of the run (`bea025f0`) | 0.64 / 0.93 s | 0.16 s |
| the read after the end only once the bit is set (the review's fix of the second case alone) | 0.64 / 0.89 s | 0.16 s |
| the read after every end | 0.62 / 0.84 s | 0.16 s |
| that, and the read after an empty claim: what is built | 0.66 / 0.81 s | 0.16 s |
| `PRAGMA data_version` read after every end in place of the read by index (its cost only) | 0.60 / 0.80 s | 0.16 s |

None can be told from another, or from before the feature. The pragma would have said only that some other connection had written something, and is a value per connection of a pool: no cheaper here, and more to get right; not taken.

Rejected: reading the bit's truth at every look (a statement per `Poll` is not nothing); clearing the bit when the tables empty (an app that enqueues after others does it again).

On Postgres the same drain, 600 jobs, two queues: least of twelve runs in turn 0.95 s before the feature and 0.94 s now, medians 1.47 and 1.63, the runs of each differing among themselves from 0.9 to 3.3 s on a machine in use by others: no difference that could be told. The claim's statement is the one the plans above were made of, unchanged.

### The pass over the waiting jobs

The second review (N2 to N5) found the bound "late by a `Reap`" false in three ways, and each was a mechanism too many:

- **The windowed statement** asked for what waits for a job that *ended in the last three `Reap`s and a minute*. A dependency that ended, or was deleted by `Cancel`, while the enqueue naming it stayed open for longer than that was in no window, and its dependant waited for the whole scan: thirty `Reap`s. Deleted, with the whole scan (`ended`, `moved`, `bare`).
- **The remembered ids**: 4,096 of them, each looked for every 250 ms for two minutes in a transaction of its own, rolled back or not. Deleted (`unsettled`, `lookAgain`, `lookFor`).
- **One pass for everything**: a `Reap` that came due while a pass was settling was not made by the pass that followed, so a long cascade put the plain reaper off for minutes - for apps that enqueue nothing after anything, too, had one job of theirs ever waited.

What replaced them is one statement and two goroutines.

The statement is driven from the waiting side: the next thousand waiting jobs after an id, in the index `borgo_jobs_waiting`, and for each one count over its rows of `borgo_job_deps`, the job each row names read by its id - it can move when it has no row, or a row that names a job that is done, dead or gone. That is exactly what a settle acts on, so a job the statement names is always moved by the settle that follows. It has no window: a dependency that ended an hour before the commit, one that was deleted, a job with no row at all are the same to it. It took three writings. With `exists` and no limit, Postgres hashed both tables whole for every statement: 0.7 to 1.1 s at the sizes above. With the limit, it still hashed `borgo_job_deps` whole: 66 to 174 ms a thousand, 12 to 19 s for the 100,000. As a count over a join, it was right on analyzed tables (6 to 12 ms a thousand) and read `borgo_jobs` whole for every waiting job on tables with no statistics yet - a table just filled, as in every test - 434 ms a thousand of 4,000. So it is a count with no join in it, a thousand at a time, and a unit test holds the three.

A pass reads 10,000 waiting jobs at most, round to where it began, and the next begins where it stopped; the place is kept in memory, per instance. So: **with no more than 10,000 jobs waiting every pass asks of them all, and a job that can move is moved by the first pass after the fact - one `Reap` and the pass itself; beyond that the passes take them in turn, one `Reap` more for each 10,000.** A pass that moved something and has not come round goes on at once; a call that leaves a chain off (`Cancel`, the end of a run, a pass out of its ten seconds) says where - the oldest job whose dependants are not settled, a dependant being always newer than what it waits for - and the next pass begins there.

The reaper with the sweep is one goroutine and the pass over the waiting jobs another, each one at a time. A `Reap` due while the reaper is still at the one before is remembered and begins when that one ends; the pass over the waiting jobs is owed after every reap. Neither waits for the other: a test cancels a chain of thousands and holds the reaper to its `Reap` meanwhile, on both engines, and the review's own test - a job left by a dead process, reaped 2 min 6 s late with `Reap` at 12 s - passes in 3 s.

A pass settles a job per transaction, so per commit: 2 to 4 ms each on Postgres and 0.25 to 0.4 ms on SQLite (WSL, without the race detector; the second review saw 7.6 ms and 27 ms with it). A cancel of 10,000 levels is over in twenty to forty seconds on Postgres and under five on SQLite; no claim and no reap waits for it.

Nothing in a pass is the app's code but `Logf`. A panic there used to end the process, the goroutine having no `recover`; now it ends the pass, is said through `Logf` where that does not panic in its turn, and the next pass goes on - the policy `Run` has, whose panic is the job's failure and not the process's. The loop that claims is as it was.

`rewait` on Postgres: the statement that puts a stray back to waiting evaluated "has a row" on its snapshot, so a settle that had just deleted the row and committed could be followed by a `rewait` that made the job wait for nothing. It now locks the job's row (`skip locked`: a job a settle has in hand is the settle's) and then the rows of `borgo_job_deps`, in the order a settle takes them; a row deleted meanwhile is no row to lock, and the job is left alone. One statement; a test holds it with two connections and a trigger that records a job set to wait with no row.

SQLite, `database is locked`: an enqueue after others read (do the jobs exist) before it wrote, in a deferred transaction, and SQLite does not wait `busy_timeout` for a transaction that already reads: 363 of 400 calls failed beside two writers in the review's test. With a nil transaction the queue now begins with a statement that writes nothing (`update … where id = 0`), which takes the write lock and waits for it; 0 of 400. In the caller's transaction the same statement is sent first, which helps when the enqueue is the first thing in it and cannot help when the caller has read before: documented, with the remedy (`_txlock=immediate`, or write first). Every other path this feature added was read again for the shape: a settle begins with its lock statement, which is a write on SQLite; `Cancel`, `Retry`, `Discard`, `rewait` and the reaper's statements are single statements; the lists of ids are read outside any transaction.

### What the third review found

**A job is deleted before its rows, never after them.** The sweep sent two statements: the rows of the dead jobs old enough, then the jobs. A `Retry` between the two found a dead job with no row of what it waited for and made it plain `ready`: a job cancelled for one that failed, run. A transaction round the two would not have closed it on Postgres - `Retry` would read the rows, set the job waiting, and the settle after the commit find none and let it go. The first statement is gone. The sweep is 1.x's one statement again; the rows of a swept job are rows of a job that is gone, which hold nothing, name an id that is never used again, and go at the statement kept for them, every thirtieth `Reap`. Until then they keep a done job they name from being swept, thirty `Reap`s at most. Chosen over one statement that deletes both (`with gone as (delete … returning id, state) delete …`) because it is one statement fewer each `Reap` and no order of two is left to get wrong, and SQLite would have needed a transaction of its own for the same. `Discard` now deletes the job's rows after the job, as `Cancel` did: it left them. Read again for the same shape - rows removed while their job can still be retried - every statement that deletes from `borgo_job_deps`: `dropMet` (inside a settle, under the job's lock, only rows of jobs read as done or, for `RunAnyway`, over: a `Retry` meanwhile waits for the lock), `dropDeps` (after `Cancel`'s and `Discard`'s delete of the job, and of a job an enqueue takes back, in its transaction), and the rare one (rows of no job).

**A done job swept while the enqueue that names it is open.** The sweep keeps a done job while a row names it, and cannot see a row not yet committed. A transaction that enqueues after a job and stays open for `KeepDone` past that job's end finds it gone, and its job is cancelled. Nothing short of holding the rows of every job named can close it, and that lock was taken out for cause (above); it is documented, and the error no longer says the job "was cancelled or deleted before it succeeded", which nothing knows: it says it was no longer there to be checked. The instant version of the same - the ids read as jobs, one of them swept before the new job is settled in the same transaction - used to hand back a job born dead; the enqueue now takes back what it wrote and answers `ErrNoSuchJob`, as it would an instant later.

**Two cursors.** The round over the waiting jobs and the pass from where a call left off shared one cursor, and whatever asked for a place once a `Reap` (a job a 1.x process keeps making ready, chains cut every time) kept the round from everything past its second ten thousand: 40 `Reap`s and counting in the review's test, where the bound says 4. The round has its own cursor again, moved by nothing else; a place asked for is read by a pass of its own, to the last waiting job and not round, which goes on at once while it moves jobs.

**The round begins when the `Reap` falls due.** It was owed by the end of the reaper, so a reaper held for three seconds by a row lock held every waiting job for three seconds. It is owed when the `Reap` falls due, and once more when the reaper ends, for what the reaper buried: two rounds a `Reap`, each 10,000 jobs at most, so the bound stands with room.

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
