package jobs

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Backend is the database a Queue keeps its jobs in.
type Backend string

const (
	// Postgres: any number of processes on one database, claims with FOR
	// UPDATE SKIP LOCKED. The table is Schema. The zero Backend is Postgres
	Postgres Backend = "postgres"
	// SQLite: a database file on one machine, for an app with no Postgres.
	// Every write takes the file's one write lock, so the processes that
	// share it never take the same job. The table is SchemaSQLite
	SQLite Backend = "sqlite"
)

// ParseBackend reads a Backend from configuration: "postgres" or "sqlite";
// "" is Postgres.
func ParseBackend(s string) (Backend, error) {
	switch Backend(s) {
	case "", Postgres:
		return Postgres, nil
	case SQLite:
		return SQLite, nil
	}
	return "", fmt.Errorf("jobs: backend %q is neither postgres nor sqlite", s)
}

// sqliteNow is the time in sqlite, as the table keeps it: milliseconds since
// 1970, UTC, an integer. julianday and not unixepoch: the latter is 3.38's,
// and a driver may carry an older sqlite
const sqliteNow = `cast((julianday('now') - 2440587.5) * 86400000 as integer)`

// queries is every statement the queue sends, in one backend's spelling.
// The arguments are the same for both; a duration is what dur makes of it
type queries struct {
	enqueue, probe, claim, giveBack, finish, die, later, release, reap, sweep string
	counts, dead, retry, discard                                              string
	// a job for a time, and for a wait from now on the database's clock
	enqueueAt, enqueueIn string
	// what 2.0 added to the table, read alone: a 1.x table fails it
	probe2         string
	runNow, cancel string
	// the time now, and the n-th argument, as the backend spells them
	now  string
	mark func(n int) string
	// a time as the table takes it
	when func(time.Time) any
	// which of n kinds, given as arguments, have a job due
	due func(n int) string
	// a duration as the statements take it: seconds on postgres, as
	// make_interval reads them, milliseconds on sqlite
	dur func(time.Duration) any
	// a time as the table keeps it, read back
	at func(v any) time.Time
}

// dueQuery asks of each kind for its first job, by the index on kind and
// run_at: a select distinct reads every job that is waiting, after every job
// that ends, and a backlog of thousands made each of them slower. The order is
// what holds the database to the index
func dueQuery(n int, mark, cast, now string) string {
	var b strings.Builder
	b.WriteString("with asked (kind) as (values ")
	for i := 1; i <= n; i++ {
		if i > 1 {
			b.WriteString(", ")
		}
		b.WriteString("(" + mark + strconv.Itoa(i) + cast + ")")
	}
	b.WriteString(`) select kind from asked where (select j.id from borgo_jobs j
	    where j.kind = asked.kind and j.state = 'ready' and j.run_at <= ` + now + ` order by j.run_at limit 1) is not null`)
	return b.String()
}

// shownState is the state a job is shown in: the table's own, but for a job
// that waits for its time - scheduled when it never ran, retrying when it did
func shownState(now string) string {
	return `case when state = 'ready' and run_at > ` + now + ` then
	        (case when attempts > 0 then 'retrying' else 'scheduled' end) else state end`
}

// the columns of a job as an admin reads it, in the order scanInfo takes them
func infoColumns(now string) string {
	return `id, kind, key, ` + shownState(now) + `, attempts, last_error, run_at, created_at, updated_at, finished_at`
}

var postgresQueries = queries{
	enqueueAt: `insert into borgo_jobs (kind, key, payload, run_at) values ($1, $2, $3, $4) on conflict (kind, key) do nothing`,
	enqueueIn: `insert into borgo_jobs (kind, key, payload, run_at) values ($1, $2, $3, now() + make_interval(secs => $4)) on conflict (kind, key) do nothing`,
	probe2:    `select history from borgo_jobs limit 0`,
	runNow:    `update borgo_jobs set run_at = now(), updated_at = now() where id = $1 and state = 'ready' and run_at > now()`,
	cancel:    `delete from borgo_jobs where id = $1 and state = 'ready'`,
	now:       "now()",
	mark:      func(n int) string { return "$" + strconv.Itoa(n) },
	when:      func(t time.Time) any { return t.UTC() },
	enqueue:   `insert into borgo_jobs (kind, key, payload) values ($1, $2, $3) on conflict (kind, key) do nothing`,
	probe: `select id, kind, key, payload, state, attempts, run_at, claim, locked_until,
	        last_error, created_at, updated_at, finished_at from borgo_jobs limit 0`,
	due: func(n int) string { return dueQuery(n, "$", "::text", "now()") },
	// a with that locks is read once, whatever the plan. As a select inside
	// the in, a planner that took the table for empty ran it again for every row, and
	// each time it skipped the jobs it had just locked and took the next ones
	claim: `with due as (select id from borgo_jobs where state = 'ready' and kind = $1 and run_at <= now()
	                  order by run_at, id limit $2 for update skip locked)
	 update borgo_jobs j set state = 'running', attempts = j.attempts + 1, claim = $3,
	        locked_until = now() + make_interval(secs => $4), updated_at = now()
	  where j.id in (select id from due)
	 returning j.id, j.key, j.payload, j.attempts`,
	giveBack: `update borgo_jobs set state = 'ready', attempts = greatest(attempts - 1, 0), claim = null, locked_until = null,
	                updated_at = now() where claim = $1 and state = 'running'`,
	finish: `update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null, last_error = '',
	                finished_at = now(), updated_at = now() where id = $1 and claim = $2`,
	die: `update borgo_jobs set state = 'dead', claim = null, locked_until = null, last_error = $3,
	                history = history || $4, finished_at = now(), updated_at = now() where id = $1 and claim = $2`,
	later: `update borgo_jobs set state = 'ready', claim = null, locked_until = null, last_error = $3,
	                history = history || $5, run_at = now() + make_interval(secs => $4), updated_at = now() where id = $1 and claim = $2`,
	release: `update borgo_jobs set state = 'ready', attempts = greatest(attempts - 1, 0), claim = null, locked_until = null,
	                run_at = now(), updated_at = now() where id = $1 and claim = $2`,
	reap: `update borgo_jobs set state = case when attempts >= $2 then 'dead' else 'ready' end,
	        finished_at = case when attempts >= $2 then now() end,
	        last_error = '` + diedMidRun + `',
	        history = history || $3 || cast(attempts as text) || $4,
	        claim = null, locked_until = null, run_at = now(), updated_at = now()
	  where kind = $1 and state = 'running' and locked_until < now()`,
	sweep: `delete from borgo_jobs where (state = 'done' and finished_at < now() - make_interval(secs => $1))
	                           or (state = 'dead' and finished_at < now() - make_interval(secs => $2))`,
	counts: `select kind, ` + shownState("now()") + ` as shown, count(*) from borgo_jobs group by 1, 2 order by 1, 2`,
	dead: `select id, kind, key, attempts, last_error, created_at, coalesce(finished_at, updated_at)
	   from borgo_jobs where state = 'dead' order by finished_at desc nulls last, id desc limit $1`,
	retry: `update borgo_jobs set state = 'ready', attempts = 0, run_at = now(), finished_at = null, updated_at = now()
	  where id = $1 and state = 'dead'`,
	discard: `delete from borgo_jobs where id = $1 and state = 'dead'`,
	dur:     func(d time.Duration) any { return d.Seconds() },
	at: func(v any) time.Time {
		t, _ := v.(time.Time)
		return t
	},
}

// sqlite numbers its parameters ?1, ?2; it has no SKIP LOCKED and needs
// none: a statement that writes holds the file's write lock from its first
// row to its last, so two claims are one after the other
var sqliteQueries = queries{
	enqueueAt: `insert into borgo_jobs (kind, key, payload, run_at) values (?1, ?2, ?3, ?4) on conflict (kind, key) do nothing`,
	enqueueIn: `insert into borgo_jobs (kind, key, payload, run_at) values (?1, ?2, ?3, ` + sqliteNow + ` + ?4) on conflict (kind, key) do nothing`,
	probe2:    postgresQueries.probe2,
	runNow: `update borgo_jobs set run_at = ` + sqliteNow + `, updated_at = ` + sqliteNow + `
	  where id = ?1 and state = 'ready' and run_at > ` + sqliteNow,
	cancel:  `delete from borgo_jobs where id = ?1 and state = 'ready'`,
	now:     sqliteNow,
	mark:    func(n int) string { return "?" + strconv.Itoa(n) },
	when:    func(t time.Time) any { return t.UnixMilli() },
	enqueue: `insert into borgo_jobs (kind, key, payload) values (?1, ?2, ?3) on conflict (kind, key) do nothing`,
	probe:   postgresQueries.probe,
	due:     func(n int) string { return dueQuery(n, "?", "", sqliteNow) },
	claim: `update borgo_jobs set state = 'running', attempts = attempts + 1, claim = ?3,
	        locked_until = ` + sqliteNow + ` + ?4, updated_at = ` + sqliteNow + `
	  where id in (select id from borgo_jobs where state = 'ready' and kind = ?1 and run_at <= ` + sqliteNow + `
	               order by run_at, id limit ?2)
	 returning id, key, payload, attempts`,
	giveBack: `update borgo_jobs set state = 'ready', attempts = max(attempts - 1, 0), claim = null, locked_until = null,
	                updated_at = ` + sqliteNow + ` where claim = ?1 and state = 'running'`,
	finish: `update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null, last_error = '',
	                finished_at = ` + sqliteNow + `, updated_at = ` + sqliteNow + ` where id = ?1 and claim = ?2`,
	die: `update borgo_jobs set state = 'dead', claim = null, locked_until = null, last_error = ?3,
	                history = history || ?4, finished_at = ` + sqliteNow + `, updated_at = ` + sqliteNow + ` where id = ?1 and claim = ?2`,
	later: `update borgo_jobs set state = 'ready', claim = null, locked_until = null, last_error = ?3,
	                history = history || ?5, run_at = ` + sqliteNow + ` + ?4, updated_at = ` + sqliteNow + ` where id = ?1 and claim = ?2`,
	release: `update borgo_jobs set state = 'ready', attempts = max(attempts - 1, 0), claim = null, locked_until = null,
	                run_at = ` + sqliteNow + `, updated_at = ` + sqliteNow + ` where id = ?1 and claim = ?2`,
	reap: `update borgo_jobs set state = case when attempts >= ?2 then 'dead' else 'ready' end,
	        finished_at = case when attempts >= ?2 then ` + sqliteNow + ` end,
	        last_error = '` + diedMidRun + `',
	        history = history || ?3 || cast(attempts as text) || ?4,
	        claim = null, locked_until = null, run_at = ` + sqliteNow + `, updated_at = ` + sqliteNow + `
	  where kind = ?1 and state = 'running' and locked_until < ` + sqliteNow,
	sweep: `delete from borgo_jobs where (state = 'done' and finished_at < ` + sqliteNow + ` - ?1)
	                           or (state = 'dead' and finished_at < ` + sqliteNow + ` - ?2)`,
	counts: `select kind, ` + shownState(sqliteNow) + ` as shown, count(*) from borgo_jobs group by 1, 2 order by 1, 2`,
	dead: `select id, kind, key, attempts, last_error, created_at, coalesce(finished_at, updated_at)
	   from borgo_jobs where state = 'dead' order by finished_at desc nulls last, id desc limit ?1`,
	retry: `update borgo_jobs set state = 'ready', attempts = 0, run_at = ` + sqliteNow + `, finished_at = null, updated_at = ` + sqliteNow + `
	  where id = ?1 and state = 'dead'`,
	discard: `delete from borgo_jobs where id = ?1 and state = 'dead'`,
	dur:     func(d time.Duration) any { return d.Milliseconds() },
	at: func(v any) time.Time {
		if ms, ok := v.(int64); ok {
			return time.UnixMilli(ms).UTC()
		}
		return time.Time{}
	},
}

func (q *Queue) queries() (*queries, error) {
	switch q.Backend {
	case "", Postgres:
		return &postgresQueries, nil
	case SQLite:
		return &sqliteQueries, nil
	}
	return nil, fmt.Errorf("jobs: backend %q is neither jobs.Postgres nor jobs.SQLite", q.Backend)
}
