# Scheduled jobs

What this covers: work that runs on a schedule - a report at three in the morning, a sweep every five minutes - started with the server and stopped with it, run by one instance of the app at a time when they share a database, and counted on `/metrics`. It is `borgo.Cron` and package `github.com/LuigiDavideMicca/borgo/v2/cron`, new in 1.4 and [stable](api-stability.md).

A scheduled job is a function and a schedule. It runs in the process that serves the app: no second process, no crontab, no server of its own. Work that has to survive a failure and be tried again belongs in a [background job](jobs.md); a scheduled job can enqueue one.

## A job

Register it before `borgo.Serve`, in `init` or `main`, as you register a route:

```go
// a PLACEHOLDER for the app's own work
func sendDailyReport(ctx context.Context, day time.Time) error { return nil }

func init() {
	borgo.Cron("0 3 * * *", "daily-report", func(ctx context.Context) error {
		// the time this run is for: 03:00 of today, whenever the run began
		day := cron.Scheduled(ctx).AddDate(0, 0, -1)
		return sendDailyReport(ctx, day)
	})
}
```

`Serve` and `ServeContext` start every job registered once the port is bound, and stop them with the shutdown. The name says which job a log line, a series of `/metrics` or a row of the [store](#one-run-across-every-instance) is about: letters, digits and `_ . : -`, at most 100, one job per name.

`borgo.Cron` panics on a schedule it cannot read, a name taken, a `Run` that is nil, and a call made once serving has begun: a job registered then would never run, and a typo is cheapest at boot.

What `Run` returns is logged when it is an error, and counted; a panic is an error, `it panicked: …`, and the process goes on. A scheduled job is not retried: the next time of the schedule is the next try. When a failed time has to be made up, enqueue a [job](jobs.md) whose key names the time, and let the queue retry it:

```go
var (
	conn  *sql.DB
	queue *jobs.Queue
)

func init() {
	borgo.Cron("@hourly", "sync-invoices", func(ctx context.Context) error {
		key := "sync-" + cron.Scheduled(ctx).Format("2006-01-02T15")
		_, err := queue.Enqueue(ctx, conn, "sync", key, "")
		return err
	})
}
```

`cron.Scheduled(ctx)` is the time of the schedule the run was started for, not the moment it began: the same in every instance, so it names the period the run is about, and makes a key that a second run of the same time leaves alone.

## The schedule

Five fields, as cron reads them: minute, hour, day of the month, month, day of the week.

| Spec | When |
| --- | --- |
| `0 3 * * *` | at 03:00 every day |
| `*/15 * * * *` | every quarter of an hour |
| `30 8-18/2 * * MON-FRI` | at half past every other hour from 8 to 18, on weekdays |
| `0 0 1,15 * *` | at midnight on the 1st and the 15th |
| `0 9 * JAN,JUL SUN` | at nine on every Sunday of January and July |

Each field takes a value, `*`, a list (`1,15`), a range (`1-5`), a step (`*/10`, `8-18/2`, and `5/20`, which is `5-59/20`), and in the last two the names of the months and days, `JAN`-`DEC` and `SUN`-`SAT`, in any case; Sunday is `0` or `7`. When both day fields are restricted, a day that matches either runs - `0 0 1 * MON` is the 1st of the month and every Monday, as in cron; when one of them starts with `*`, the other alone decides.

The shorthands: `@hourly`, `@daily` (or `@midnight`), `@weekly` (Sunday at midnight), `@monthly`, `@yearly` (or `@annually`), and `@every` with a duration of a second or more - `@every 5m`, `@every 90s`. The times of `@every` are counted from 1970, not from the boot: `@every 5m` runs at :00, :05, :10, in every instance alike, whenever each started.

A schedule that never comes - `0 0 30 2 *`, the 30th of February - is refused, like a field out of range.

## Time zones

The times are UTC unless the job says otherwise. UTC is the default because it is the same on every machine: a container's zone is whatever its image set, and a job that runs at three on one instance and at four on another is a job that runs twice. A job in a zone names it, either as a field or at the head of the spec:

```go
func init() {
	rome, err := time.LoadLocation("Europe/Rome")
	if err != nil {
		panic(err)
	}
	digest := borgo.Cron("0 8 * * MON-FRI", "morning-digest", func(ctx context.Context) error { return nil })
	digest.Location = rome
	// the same, in the spec: CRON_TZ= or TZ= and a space
	borgo.Cron("CRON_TZ=Europe/Rome 0 20 * * *", "evening-digest", func(ctx context.Context) error { return nil })
}
```

The zone's rules come from the system's time zone database, which a `scratch` or `distroless/static` image does not have: import `time/tzdata` in `main` to compile one into the binary, 450 kB.

On the nights the clocks change, a time that does not exist - 02:30 on the night the clock jumps from 02:00 to 03:00 - runs at 03:00, the end of the gap, once; a time that happens twice - 02:30 on the night the clock goes back - runs at its first, once. A schedule whose hour field is `*` is read on the clock that never jumps instead: `30 * * * *` runs every hour of a real day, the hour that is skipped skipped and the hour that is repeated twice.

**A clock put right.** A clock set forward passes over times, which are [missed](#missed-times). One set back comes to times it has passed: they are not run again when it went back by a minute at most, or when the only one to come again is the one that ran last - the seconds a clock is corrected by, or a few hours to a daily job. Set back over more than that, the clock was wrong, and the schedule goes on from the new time: a machine that booted in the wrong year does not wait for that year, and the times it ran on the wrong clock run again as they come. A job whose runs must not repeat takes `cron.Scheduled` as its key.

## Turning it off in a process

`BORGO_CRON=0` makes a process serve as before and start none of the jobs registered: an instance kept out of the schedule, where a store is not wanted. `borgo export` sets it on the api it runs for the pages' loaders, so that an export never runs the app's schedule. Any other value that is not a boolean refuses the boot.

## Overlap

A time comes while the run before it is still going. What happens is the job's `Overlap`:

- **`cron.Skip`**, the default: the time is skipped, logged, and counted on `/metrics` as `reason="overlap"`.
- **`cron.Queue`**: the time waits for the run before it, and runs as soon as it ends. One time waits at most: a third that comes meanwhile is skipped. A queue with no bound behind a job that has grown slower than its schedule only grows.

```go
func init() {
	j := borgo.Cron("*/5 * * * *", "reindex", func(ctx context.Context) error { return nil })
	j.Overlap = cron.Queue
	// one run's context ends then; zero is no limit
	j.Timeout = 4 * time.Minute
}
```

With a store, a run going in another instance is a run going: the overlap is across the app, not per process.

## Missed times

A time that passed while nothing could run it - the process was down, or the machine was asleep, or so late to a time that later ones came too - is missed. A time reached up to a minute late is not missed: it runs late. What happens to the rest is the job's `Missed`:

- **`cron.Forget`**, the default: they are logged, counted on `/metrics` as `reason="missed"`, and not run. The next run is the next time of the schedule.
- **`cron.RunOnce`**: one run is made at once for all of them, as the latest. `cron.Scheduled` says which.

Without a store, the times that passed while the process was down are not known - nothing was written down - and a fresh process starts from now. With one, the store remembers the last time any instance took, so the first instance up after an outage knows what it missed.

## One run across every instance

Each process that registers a job runs it, so three instances of an app run a job three times. A **store** makes it once: a table in the database the instances share, where each time of the schedule is taken by one of them only, and where a run going in one holds a lease the others see.

```go
// registerJobs is called from main, once the database is open
func registerJobs(db *sql.DB) {
	j := borgo.Cron("0 3 * * *", "nightly-report", func(ctx context.Context) error { return nil })
	j.Store = cron.NewStore(db, cron.Postgres)
}
```

```go no-check
func main() {
	db, err := sql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	registerJobs(db)
	borgo.Serve()
}
```

A job with a store is registered from `main`, after the pool is open and before `borgo.Serve`: `NewStore` keeps the `*sql.DB` it is handed, and in `init()` nothing is open yet. Since 1.5.0 `NewStore(nil, …)` panics there and then, naming this; before, the nil was kept and `Serve` refused to start with "a Store with no database". A job without a store can stay in `init()`. The table is a migration of yours, as [the jobs table](jobs.md#the-table) is: `cron.SchemaPostgres`, or `cron.SchemaSQLite` for an app on SQLite.

```sql
create table borgo_cron (
    name       text primary key,
    slot       bigint not null default 0,
    holder     text,
    held_until bigint
);
```

`Serve` refuses to start, naming the two schemas, when the table is not there.

- **Each time is run once.** The instances race for it, and one statement decides: the time is taken by the instance whose update moves the job's row forward to it, and by no other.
- **A database away for a moment loses no time.** A time that comes while the database does not answer is asked for again, for up to a minute, or until the next time of the schedule if that is sooner; with `cron.RunOnce`, until the next time however far it is. Then it is missed, logged and counted as `reason="missed"` by each instance that gave up on it. A claim that was written and whose answer was lost is recognised, and not run twice.
- **A run holds a lease** of thirty seconds, renewed every ten while it runs. Another instance whose time comes meanwhile sees the job running - skipped or queued, by `Overlap`. A process that dies mid-run lets its lease lapse within thirty seconds, and the job is free again. A run that finds its lease lost - the database was out of reach for longer than that, and another instance took the job meanwhile - has its context cancelled: honour `ctx`.
- **The times are the database's.** Every statement stands alone and compares with the database's clock, so the instances need not agree on theirs to the second: up to ten minutes apart, each time is still run once. A time taken more than ten minutes ahead of the database's clock is held to be a wrong clock's, and does not keep the job from its times until then; a pooler in transaction mode is no obstacle.
- **A store on SQLite** is shared by the processes on the one machine that opens the file, which is what SQLite is: open it with a busy timeout, as [the jobs queue](jobs.md#on-sqlite) does.

A store is per job: jobs that must run everywhere - a sweep of each process's own memory - have none.

## Shutdown

The scheduler stops with the server, as [the job queue](jobs.md#shutdown) does: through `BORGO_SHUTDOWN_DELAY` it goes on, and then it starts nothing more, and a run going is given `BORGO_SHUTDOWN_TIMEOUT` to finish, the same grace as the requests in flight. A run still going then has its context cancelled, is waited for two seconds more, and its lease is given back. A `Queue`d time that has not started is dropped; one that waited for a run in another instance is left for the instances that go on.

## Metrics

With `BORGO_METRICS=1`, `/metrics` writes, for every job registered, labelled by `name`:

- `borgo_cron_runs_total{result="ok"|"error"}` — counter: runs, by how they ended
- `borgo_cron_skipped_total{reason="overlap"|"missed"}` — counter: times not run
- `borgo_cron_running` — gauge: runs going in this process
- `borgo_cron_last_success_timestamp_seconds` — gauge: when a run last ended well here, `0` for never
- `borgo_cron_last_duration_seconds` — gauge: how long the last run here took
- `borgo_cron_next_run_timestamp_seconds` — gauge: the next time of the schedule

The counters are per process, like every series of `/metrics`: with a store, a time run by one instance is counted there, and the others count nothing for it. An alert on `time() - borgo_cron_last_success_timestamp_seconds` summed over the instances - `max by (name)` - says a job has not succeeded anywhere for too long.

## Without borgo.Serve

A program that does not serve - a worker binary, a test - makes a scheduler of its own:

```go
func runSchedules(ctx context.Context) error {
	s := cron.New()
	if err := s.Add(cron.Job{Name: "sweep", Spec: "@every 10m", Run: func(ctx context.Context) error { return nil }}); err != nil {
		return err
	}
	if err := s.Start(ctx); err != nil {
		return err
	}
	<-ctx.Done()
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	s.Stop(stop)
	return nil
}
```

`Add` returns the refusals `borgo.Cron` panics with, and refuses a job after `Start`. A scheduler started in a process that does run `Serve` is stopped by its shutdown too. `cron.Parse(spec, loc)` reads a schedule on its own, and its `Next(t)` is the first time after `t`: what a test that wants to know when a job runs next asks.

## What it is not

- **Not a queue.** A scheduled job keeps nothing and retries no run that failed; the next time is the next try. For work that must happen, enqueue a [job](jobs.md) from it.
- **Not exactly once.** With a store each time is taken by one instance, but a process that dies mid-run does not finish it, and nothing runs it again unless `Missed` or a job queue does.
- **Not a seconds-precise clock.** The five fields are minutes; `@every` takes seconds, and a run starts when its goroutine is scheduled - milliseconds late on a quiet machine, more on a busy one.
- **Not a way to run something on another machine.** A job runs in the processes that register it.
