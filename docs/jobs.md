# Background jobs

What this covers: work done after the request that caused it - a letter, a push, a post to somebody's webhook - kept in Postgres, or in SQLite for an app without one, until it is done, retried with a growing wait when it fails, run by whichever instance claims it first, and stopped with the server. It is package `github.com/LuigiDavideMicca/borgo/jobs`, new in 1.3, [stable](api-stability.md) since 1.4, when it learned SQLite. For work on a schedule - at three every night, every five minutes - see [scheduled jobs](cron.md).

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
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    finished_at  timestamptz,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
```

Copy it into a file of `db/migrations/`, `0007_jobs.sql` or whatever number comes next. A copy and not a call, for the reason every migration is a file: what ran against the database is history, and it stays what it was when a later borgo changes `jobs.Schema`. If one does, its [upgrade notes](upgrading.md) give the migration to write. CI runs it on Postgres 17.

`Start` reads the table once and refuses to start, naming `jobs.Schema`, if it is not there.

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
    created_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    updated_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    finished_at  integer,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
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

## Running jobs

The queue looks at the table every `Poll` (a second), and at once when woken. For each kind with a worker free it claims due jobs - with `FOR UPDATE SKIP LOCKED` on Postgres, under the file's write lock on SQLite - so two instances on one database never take the same job, and each instance runs at most `Concurrency` jobs of a kind at once.

**A job runs at least once, not exactly once.** A process that dies in the middle of a run cannot say it did not finish, and one whose database is away as a run ends cannot say it did: it tries three times in a few seconds, and lets go. Its jobs are held for the kind's `Visibility` - the visibility timeout, the `Timeout` and thirty seconds unless set - and the next sweep of any instance after that - every `Reap`, a minute - gives them back, counting the run that did not finish: a job on its last attempt is dead, with `the process running it stopped before it finished`. So `Run` has to be safe to run twice for one job: a webhook carries the job's key for the receiver to drop a second delivery, a row is written with `on conflict do nothing`. A run that outlives its hold - one that ignores its context - may be taken by another instance while it still runs: honour `ctx`.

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

borgo draws no admin page; the queue answers the four questions one asks, and the routes and the page are yours, behind your own check of who is an admin:

```go
type jobsOverview struct {
	Counts []jobs.Count `json:"counts"`
	Dead   []jobs.Dead  `json:"dead"`
}

// a PLACEHOLDER: who may see and change the queue is the app's decision
func isAdmin(r *http.Request) bool { return false }

//borgo:route GET /api/admin/jobs
func listJobs(w http.ResponseWriter, r *http.Request) {
	if !isAdmin(r) {
		borgo.Error(w, http.StatusForbidden, map[string]string{"error": "admins only"})
		return
	}
	counts, err := queue.Counts(r.Context())
	var dead []jobs.Dead
	if err == nil {
		dead, err = queue.Dead(r.Context(), 100)
	}
	if err != nil {
		borgo.Log(r).Error("admin jobs", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not read the queue"})
		return
	}
	borgo.JSON(w, http.StatusOK, jobsOverview{Counts: counts, Dead: dead})
}

//borgo:route POST /api/admin/jobs/{id}/retry
func retryJob(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if !isAdmin(r) || err != nil {
		borgo.Error(w, http.StatusNotFound, map[string]string{"error": "no such job"})
		return
	}
	found, err := queue.Retry(r.Context(), id)
	switch {
	case err != nil:
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not retry it"})
	case !found:
		borgo.Error(w, http.StatusNotFound, map[string]string{"error": "no dead job has that id"})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
```

- **`Counts`** is how many jobs each kind has in each state: `ready`, `running`, `done`, `dead`.
- **`Dead(ctx, limit)`** is the dead jobs, the latest first, with their key, attempts, and the last error. Not the payload: an admin page has no business reading letters.
- **`Retry(ctx, id)`** gives a dead job all its attempts again, from now. **`Discard(ctx, id)`** deletes it, and its key with it. Both answer `false` for an id that is not a dead job, so neither can touch a job that is running or done.

The last error is scrubbed before it is written: `jobs.Scrub` cuts an address to its scheme and host - a webhook's path is often its secret - a mailbox to its domain, and any run of 24 letters and digits, which is what a token, a key or a hash looks like; then folds whitespace and keeps 500 characters. It is a filter for the errors such work produces, not a guarantee: an error that spells a secret some other way keeps it, so do not build errors out of the payload.

Done jobs are deleted after `KeepDone` (a week) and dead ones after `KeepDead` (thirty days), by whichever instance's queue sweeps first; both are fields of the queue.

## What it is not

- **Not a scheduler.** There is no "run at nine" and no delay on `Enqueue`: that is [`borgo.Cron`](cron.md), whose job can enqueue one here with a key that names the time, `report-2026-12-07`, and the key does the rest.
- **Not ordered.** Jobs of a kind are claimed oldest first, and run in parallel up to `Concurrency` per instance, on as many instances as run the kind. Nothing waits for the job before it.
- **Not a priority queue**, and not a rate limiter towards whoever the jobs call: `Concurrency` is the one knob, and it is per instance.
- **Not woken by `NOTIFY`.** An instance learns of a job another instance wrote at its next look, up to `Poll` later. Every statement the queue sends stands alone, so a pooler in transaction mode is no obstacle.
