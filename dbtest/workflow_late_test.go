package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// How late a job that waits may be, and what else the passes must not put
// off. Most of these tests are a second independent review's, each written
// to fail while the fault it names was there: a dependency that ended, or was
// cancelled, while the enqueue that names it was open, found thirty Reaps
// later; a Reap lost to a pass that was going; an enqueue refused by sqlite
// beside any other writer.

func r2state(db *sql.DB, id int64) (state string, waiting int) {
	db.QueryRow(`select state, waiting from borgo_jobs where id = $1`, id).Scan(&state, &waiting)
	return
}

// N1. The dependency ends while the enqueue's transaction is open, in a
// process that only enqueues; the transaction commits when the end is older
// than the reaper's window (3 Reaps and a minute). Who lets the dependant go?
func r2window(t *testing.T, ago string, bound int) {
	b := postgresBackend
	db := withJobs(t, b)
	run := quick(db, b)
	run.Reap = time.Second
	var ran atomic.Int32
	run.Register(jobs.Kind{Name: "dep", Run: ok})
	run.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
	enq := quick(db, b) // never started: a process that only enqueues
	enq.Register(jobs.Kind{Name: "dep", Run: ok})
	enq.Register(jobs.Kind{Name: "after", Run: ok})
	ctx := context.Background()
	dep, _, err := enq.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	if err != nil {
		t.Fatal(err)
	}
	// the dependency is running in another process
	db.Exec(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = now() + interval '1 hour' where id = $1`, dep)
	machine := stallsOf(t, b, db)
	start(t, run)
	time.Sleep(500 * time.Millisecond) // the pass of Start, a whole one, is over
	tx, _ := db.Begin()
	after, _, err := enq.EnqueueAfter(ctx, tx, "after", "a", "", jobs.After{Jobs: []int64{dep}})
	if err != nil {
		t.Fatal(err)
	}
	// its run ends, written as finish writes it; the enqueuer's transaction stays open for `ago`
	var awaited bool
	if err := db.QueryRow(`update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null, finished_at = now() - interval '`+ago+`', updated_at = now()
	    where id = $1 and claim = 'theirs' returning exists (select 1 from borgo_job_deps d where d.after_id = borgo_jobs.id)`, dep).Scan(&awaited); err != nil || awaited {
		t.Fatalf("finish: awaited=%v err=%v (the row must be invisible to it)", awaited, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	t0 := time.Now()
	for {
		if s, _ := r2state(db, after); s == "done" {
			break
		}
		if time.Since(t0) > 50*time.Second {
			t.Fatalf("the dependant still waits 50 s (50 Reaps) after the commit")
		}
		time.Sleep(50 * time.Millisecond)
	}
	late := machine.without(t0)
	t.Logf("dependency ended %s before the commit: dependant run %v after the commit, Reap = 1s", ago, late.Round(10*time.Millisecond))
	if late > time.Duration(bound)*time.Second {
		t.Errorf("late by %v with Reap = 1s: the documented bound is one Reap", late.Round(10*time.Millisecond))
	}
}

func TestEndedInsideTheWindowIsOneReapLate(t *testing.T) { r2window(t, "0 seconds", 10) }
func TestEndedOutsideTheWindowIsThirtyReapsLate(t *testing.T) {
	r2window(t, "5 minutes", 10)
}

// N2. Cancel of the dependency while the enqueue is open, the enqueuer a
// process that only enqueues. The dependency is deleted: no pass that asks for
// "jobs that ended lately" can find what waits for it.
func TestCancelDuringAnOpenEnqueueByAProcessThatOnlyEnqueues(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	run := quick(db, b)
	run.Reap = time.Second
	var ran atomic.Int32
	run.Register(jobs.Kind{Name: "dep", Run: ok})
	run.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
	enq := quick(db, b)
	enq.Register(jobs.Kind{Name: "dep", Run: ok})
	enq.Register(jobs.Kind{Name: "after", Run: ok})
	ctx := context.Background()
	dep, _, _ := enq.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	db.Exec(`update borgo_jobs set run_at = now() + interval '1 hour' where id = $1`, dep)
	machine := stallsOf(t, b, db)
	start(t, run)
	time.Sleep(500 * time.Millisecond)
	tx, _ := db.Begin()
	after, _, err := enq.EnqueueAfter(ctx, tx, "after", "a", "", jobs.After{Jobs: []int64{dep}})
	if err != nil {
		t.Fatal(err)
	}
	if done, err := run.Cancel(ctx, dep); !done || err != nil {
		t.Fatal(done, err)
	}
	tx.Commit()
	t0 := time.Now()
	for {
		if s, _ := r2state(db, after); s == "dead" {
			break
		}
		if time.Since(t0) > 50*time.Second {
			t.Fatalf("the dependant of a cancelled job still waits 50 Reaps after the commit")
		}
		time.Sleep(50 * time.Millisecond)
	}
	late := machine.without(t0)
	t.Logf("dependant of the cancelled job cancelled %v after the commit, Reap = 1s; ran %d", late.Round(10*time.Millisecond), ran.Load())
	if ran.Load() != 0 {
		t.Errorf("PROPERTY 1: the dependant ran, its dependency cancelled")
	}
	if late > 10*time.Second {
		t.Errorf("settled %v after the commit with Reap = 1s: not 'by the next pass'", late.Round(10*time.Millisecond))
	}
}

// F-replacement. Cancel racing EnqueueAfter, the true guarantee: the
// dependant never runs; with the enqueuer's queue started it is dead within
// a few seconds of both calls returning, with no reaper (Reap an hour).
func TestCancelRacingEnqueueAfterTheTrueGuarantee(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		db.SetMaxOpenConns(20)
		q := quick(db, b)
		q.Reap = time.Hour
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "dep", Run: ok})
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		ctx := context.Background()
		start(t, q)
		time.Sleep(300 * time.Millisecond)
		const n = 150
		var written, refused, leftWaiting, busy atomic.Int32
		for i := 0; i < n; i++ {
			// written not due, in one transaction: it is cancelled before its time
			dtx, _ := db.Begin()
			dep, _, err := q.EnqueueAfter(ctx, dtx, "dep", strconv.Itoa(i), "", jobs.After{})
			if err != nil {
				t.Fatal(err)
			}
			dtx.Exec(b.q(`update borgo_jobs set run_at = `+b.ago(-time.Hour)+` where id = $1`), dep)
			if err := dtx.Commit(); err != nil {
				t.Fatal(err)
			}
			var wg sync.WaitGroup
			wg.Add(2)
			var after int64
			var eerr error
			go func() { defer wg.Done(); q.Cancel(ctx, dep) }()
			go func() {
				defer wg.Done()
				for {
					after, _, eerr = q.EnqueueAfter(ctx, nil, "after", strconv.Itoa(i), "", jobs.After{Jobs: []int64{dep}})
					if eerr == nil || !strings.Contains(eerr.Error(), "database is locked") {
						return
					}
					busy.Add(1)
				}
			}()
			wg.Wait()
			switch {
			case errors.Is(eerr, jobs.ErrNoSuchJob):
				refused.Add(1)
			case eerr != nil:
				t.Fatalf("enqueue %d: %v", i, eerr)
			default:
				written.Add(1)
				if s, _ := r2state(db, after); s != "dead" {
					leftWaiting.Add(1)
				}
			}
		}
		t.Logf("%d written, %d refused, %d times database is locked; %d not dead when both calls had returned", written.Load(), refused.Load(), busy.Load(), leftWaiting.Load())
		t0 := time.Now()
		for count(db, "kind = 'after' and state <> 'dead'") != 0 {
			if time.Since(t0) > 30*time.Second {
				t.Fatalf("%d dependants of cancelled jobs not dead 30 s after, no reaper: %d waiting", count(db, "kind = 'after' and state <> 'dead'"), count(db, "waiting = 1"))
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Logf("all dead %v after the last call", time.Since(t0).Round(time.Millisecond))
		if ran.Load() != 0 {
			t.Fatalf("PROPERTY 1: %d dependants of cancelled jobs ran", ran.Load())
		}
	})
}

// C. Strays at the head of a kind (1.7's Retry of cancelled dependants) and
// real jobs behind them: how long do the real ones wait, with no reaper
func r2strays(t *testing.T, b backend, strays int) {
	db := withJobs(t, b)
	db.SetMaxOpenConns(20)
	q := quick(db, b)
	q.Reap = time.Hour
	var ran, strayRan atomic.Int32
	q.Register(jobs.Kind{Name: "dep", Attempts: 1, Run: func(context.Context, jobs.Job) error { return errors.New("no") }})
	q.Register(jobs.Kind{Name: "work", Concurrency: 4, Run: func(_ context.Context, j jobs.Job) error {
		if j.Key[0] == 's' {
			strayRan.Add(1)
		}
		time.Sleep(20 * time.Millisecond)
		ran.Add(1)
		return nil
	}})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	var ids []int64
	for i := 0; i < strays; i++ {
		id, _, err := q.EnqueueAfter(ctx, nil, "work", "s"+strconv.Itoa(i), "", jobs.After{Jobs: []int64{dep}})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	start(t, q)
	eventually(t, "the dependants are cancelled", func() bool { return count(db, "kind = 'work' and state = 'dead'") == strays })
	for _, id := range ids {
		db.Exec(retry17(b), id)
	}
	const real = 40
	machine := stallsOf(t, b, db)
	t0 := time.Now()
	for i := 0; i < real; i++ {
		q.Enqueue(ctx, db, "work", "r"+strconv.Itoa(i), "")
	}
	for ran.Load() < real {
		if time.Since(t0) > 20*time.Second {
			t.Fatalf("%d strays: %d of %d real jobs run in 20 s", strays, ran.Load(), real)
		}
		time.Sleep(5 * time.Millisecond)
	}
	took, all := machine.without(t0), time.Since(t0)
	time.Sleep(1500 * time.Millisecond)
	t.Logf("%d strays at the head, 40 real jobs of 20 ms on 4 workers: %v, %v less the machine's; strays run: %d; strays now: dead=%d waiting=%d plain ready=%d",
		strays, all.Round(time.Millisecond), took.Round(time.Millisecond), strayRan.Load(), count(db, "kind = 'work' and state = 'dead'"), count(db, "kind = 'work' and waiting = 1"), count(db, "kind = 'work' and state = 'ready' and waiting = 0"))
	if strayRan.Load() != 0 {
		t.Errorf("PROPERTY 1: %d strays ran", strayRan.Load())
	}
	bound := 3 * time.Second
	if b.name == "sqlite" {
		// one writer at a time: on a loaded machine the real jobs wait for the
		// strays to be put back, which is the pass in hand and its ten seconds.
		// Strays that held the head held it for good
		bound = 10 * time.Second
	}
	if took > bound {
		t.Errorf("the real jobs took %v, of %v in all", took, all)
	}
}

func TestStraysAtTheHead(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, n := range []int{0, 3, 4, 200} {
			t.Run(strconv.Itoa(n), func(t *testing.T) { r2strays(t, b, n) })
		}
	})
}

// D1. A Reap that comes due while a pass is going is remembered as "owed",
// and the pass that follows is not the reaper's: no reap, no sweep. With
// passes one after the other - here ids of enqueues that were rolled back,
// looked for four times a second for two minutes - the reaper does not run.
func TestAReapThatMeetsAPassIsNotLost(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	db.SetMaxOpenConns(20)
	q := quick(db, b)
	q.Reap = 12 * time.Second
	var others atomic.Int32
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	q.Register(jobs.Kind{Name: "after", Run: ok})
	q.Register(jobs.Kind{Name: "held", Run: ok})
	q.Register(jobs.Kind{Name: "other", Run: func(context.Context, jobs.Job) error { others.Add(1); return nil }})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	db.Exec(`update borgo_jobs set run_at = now() + interval '1 hour' where id = $1`, dep)
	start(t, q)
	time.Sleep(500 * time.Millisecond)
	// an import that fails: 3000 jobs enqueued after another in one transaction, rolled back
	tx, _ := db.Begin()
	for i := 0; i < 3000; i++ {
		if _, _, err := q.EnqueueAfter(ctx, tx, "after", strconv.Itoa(i), "", jobs.After{Jobs: []int64{dep}}); err != nil {
			t.Fatal(err)
		}
	}
	tx.Rollback()
	var x0 int64
	db.QueryRow(`select xact_commit + xact_rollback from pg_stat_database where datname = current_database()`).Scan(&x0)
	// what a dead process left running, its hold run out
	db.Exec(`insert into borgo_jobs (kind, key, state, attempts, claim, locked_until) values ('held', 'h', 'running', 1, 'theirs', now() - interval '1 minute')`)
	t0 := time.Now()
	slowest := time.Duration(0)
	reapedAt := time.Duration(0)
	for i := 0; time.Since(t0) < 150*time.Second; i++ {
		if read(t, b, db, "held", "h").state != "running" {
			reapedAt = time.Since(t0)
			break
		}
		if i%10 == 0 {
			before, t1 := others.Load(), time.Now()
			q.Enqueue(ctx, db, "other", strconv.Itoa(i), "")
			for others.Load() == before && time.Since(t1) < 5*time.Second {
				time.Sleep(2 * time.Millisecond)
			}
			if d := time.Since(t1); d > slowest {
				slowest = d
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	var x1 int64
	time.Sleep(600 * time.Millisecond)
	db.QueryRow(`select xact_commit + xact_rollback from pg_stat_database where datname = current_database()`).Scan(&x1)
	t.Logf("held job reaped %v after its hold ran out (Reap = 12s); a job of another kind waited %v at most meanwhile; %d transactions in the database meanwhile", reapedAt.Round(100*time.Millisecond), slowest.Round(time.Millisecond), x1-x0)
	if reapedAt == 0 {
		t.Fatalf("not reaped in 150 s, Reap = 12 s")
	}
	if reapedAt > 3*q.Reap {
		t.Errorf("reaped %v after, more than 3 Reaps: the Reaps that met a pass were lost", reapedAt.Round(100*time.Millisecond))
	}
}

// D2. Stop with a pass in flight whose statement waits on a row another
// transaction holds; goroutines after Stop
func TestStopWithAPassBlockedOnALock(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	q := quick(db, b)
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	q.Register(jobs.Kind{Name: "after", Run: ok})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	db.Exec(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = now() + interval '1 hour' where id = $1`, dep)
	after, _, _ := q.EnqueueAfter(ctx, nil, "after", "a", "", jobs.After{Jobs: []int64{dep}})
	db.Exec(`update borgo_jobs set state = 'done', claim = null, locked_until = null, finished_at = now() where id = $1`, dep)
	tx, _ := db.Begin()
	defer tx.Rollback()
	tx.Exec(`select id from borgo_jobs where id = $1 for update`, after)
	time.Sleep(200 * time.Millisecond)
	runtime.GC()
	g0 := runtime.NumGoroutine()
	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	if err := q.Start(ctx); err == nil {
		t.Error("Start twice is not refused")
	}
	time.Sleep(time.Second) // the pass is at the locked row
	var blocked int
	db.QueryRow(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`).Scan(&blocked)
	t0 := time.Now()
	stop, cancel := context.WithTimeout(ctx, 3*time.Second)
	q.Stop(stop)
	cancel()
	took := time.Since(t0)
	g1 := 0
	for range 100 { // what ends after Stop has ten seconds to
		time.Sleep(100 * time.Millisecond)
		runtime.GC()
		if g1 = runtime.NumGoroutine(); g1 <= g0+2 {
			break
		}
	}
	t.Logf("statements waiting on a lock when Stop was called: %d; Stop returned in %v; goroutines %d before Start, %d after Stop", blocked, took.Round(time.Millisecond), g0, g1)
	if blocked == 0 {
		t.Log("no statement was blocked: the test did not catch the pass at the row")
	}
	if took > 10*time.Second {
		t.Errorf("Stop took %v with a pass blocked on a lock", took)
	}
	if g1 > g0+2 {
		buf := make([]byte, 1<<16)
		t.Errorf("goroutines left after Stop: %d -> %d\n%s", g0, g1, buf[:runtime.Stack(buf, true)])
	}
	tx.Rollback()
	if s, w := r2state(db, after); s != "ready" || w != 1 {
		t.Logf("after Stop the dependant is state=%s waiting=%d", s, w)
	}
}

// An enqueue that is rolled back is remembered by nobody: the queue does
// nothing more for it than it does for an idle table
func TestARolledBackEnqueueCostsNothingAfter(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	q := quick(db, b)
	q.Reap = time.Hour
	q.Poll = time.Second
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	q.Register(jobs.Kind{Name: "after", Run: ok})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	db.Exec(`update borgo_jobs set run_at = now() + interval '1 hour' where id = $1`, dep)
	start(t, q)
	time.Sleep(500 * time.Millisecond)
	xacts := func() (n int64) {
		time.Sleep(700 * time.Millisecond) // the statistics are sent late
		db.QueryRow(`select xact_commit + xact_rollback from pg_stat_database where datname = current_database()`).Scan(&n)
		return
	}
	base0 := xacts()
	time.Sleep(4 * time.Second)
	base1 := xacts()
	tx, _ := db.Begin()
	for i := 0; i < 50; i++ {
		q.EnqueueAfter(ctx, tx, "after", strconv.Itoa(i), "", jobs.After{Jobs: []int64{dep}})
	}
	tx.Rollback()
	x0 := xacts()
	time.Sleep(4 * time.Second)
	x1 := xacts()
	t.Logf("transactions in 4 s: %d idle, %d after 50 enqueues rolled back", base1-base0, x1-x0)
	// the counts are sent late, and a connection of the pool sends with its
	// next statement what the lines above did on it: tens, where the list of
	// remembered ids made hundreds (231 here, four looks a second for each)
	if x1-x0 > base1-base0+60 {
		t.Errorf("%d transactions in 4 s after 50 enqueues were rolled back, %d on the idle table: they are looked for", x1-x0, base1-base0)
	}
}

// N-sqlite. On SQLite, EnqueueAfter reads (do the jobs exist) before it
// writes, inside a transaction that began deferred: a write lock held by any
// other connection at that moment is "database is locked" at once - sqlite
// does not wait busy_timeout for a transaction that already reads.
func TestEnqueueAfterOnSQLiteBesideAWriter(t *testing.T) {
	b := sqliteBackend
	db := withJobs(t, b)
	db.SetMaxOpenConns(8)
	q := quick(db, b)
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	q.Register(jobs.Kind{Name: "after", Run: ok})
	q.Register(jobs.Kind{Name: "noise", Run: ok})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	stop := make(chan struct{})
	var wg sync.WaitGroup
	var plainErr atomic.Int32
	for w := 0; w < 2; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
				}
				if _, err := q.Enqueue(ctx, db, "noise", strconv.Itoa(w)+"-"+strconv.Itoa(i), ""); err != nil {
					plainErr.Add(1)
				}
			}
		}()
	}
	var failed, okd int
	var first error
	for i := 0; i < 400; i++ {
		began := time.Now()
		if _, _, err := q.EnqueueAfter(ctx, nil, "after", strconv.Itoa(i), "", jobs.After{Jobs: []int64{dep}}); err != nil {
			if waited := time.Since(began); waited > 9*time.Second {
				// it stood in line for the whole of busy_timeout, which is
				// not fair to anybody: the fault is one refused at once
				t.Logf("enqueue %d waited %v: %v", i, waited, err)
				continue
			}
			failed++
			if first == nil {
				first = err
			}
		} else {
			okd++
		}
	}
	close(stop)
	wg.Wait()
	t.Logf("beside two writers: plain Enqueue failed %d times; EnqueueAfter(nil tx) failed %d of 400; first: %v", plainErr.Load(), failed, first)
	if failed != 0 {
		t.Errorf("EnqueueAfter failed %d of 400 times with busy_timeout at 10 s: %v", failed, first)
	}
}

// The reaper of the jobs dead processes held keeps its time whatever the
// passes over the waiting jobs are doing: here a chain of thousands is being
// cancelled, pass after pass, and a job whose hold has run out is given back
// within the Reap, as on a table where no job waits for another
func TestTheReaperKeepsItsTimeBesideALongCascade(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Reap = time.Second
		q.Register(jobs.Kind{Name: "step", Run: ok})
		q.Register(jobs.Kind{Name: "held", Run: ok})
		ctx := context.Background()
		// long enough to be at it for seconds: sqlite settles a job in a
		// tenth of the time postgres does, and under the race detector in a
		// hundred times its own
		n := 4000
		if b.name == "sqlite" && !raceOn {
			n = 20000
		}
		tx, _ := db.Begin()
		var prev, head int64
		for i := 0; i < n; i++ {
			var a jobs.After
			if prev != 0 {
				a.Jobs = []int64{prev}
			}
			id, _, err := q.EnqueueAfter(ctx, tx, "step", strconv.Itoa(i), "", a)
			if err != nil {
				t.Fatal(err)
			}
			if prev == 0 {
				head = id
			}
			prev = id
		}
		tx.Exec(b.q(`update borgo_jobs set run_at = `+b.ago(-time.Hour)+` where id = $1`), head)
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		machine := stallsOf(t, b, db)
		start(t, q)
		time.Sleep(300 * time.Millisecond)
		if done, err := q.Cancel(ctx, head); !done || err != nil {
			t.Fatal(done, err)
		}
		// the passes are at the chain now, one after the other
		time.Sleep(1500 * time.Millisecond)
		if _, err := db.Exec(`insert into borgo_jobs (kind, key, state, attempts, claim, locked_until) values ('held', 'h', 'running', 1, 'theirs', ` + b.ago(time.Minute) + `)`); err != nil {
			t.Fatal(err)
		}
		t0, left := time.Now(), count(db, "waiting = 1")
		if left < n/10 {
			t.Skipf("the chain of %d was all but cancelled before the reaper was due, %d left: nothing is held to", n, left)
		}
		for read(t, b, db, "held", "h").state == "running" {
			if time.Since(t0) > 90*time.Second {
				t.Fatalf("what a dead process held is not given back in ninety seconds, Reap = 1s; %d of the chain still wait", count(db, "waiting = 1"))
			}
			time.Sleep(20 * time.Millisecond)
		}
		late := machine.without(t0)
		t.Logf("given back %v after its hold had run out, Reap = 1s; %d of %d were still to be cancelled then, %d now", late.Round(10*time.Millisecond), left, n, count(db, "waiting = 1"))
		atMost := 3 * time.Second
		if b.name == "sqlite" {
			// nothing says there when the disk stood still; what is left of
			// the chain takes nine
			atMost = 6 * time.Second
		}
		if late > atMost {
			t.Errorf("given back %v after, Reap = 1s: the reaper waited for the passes over the chain", late.Round(10*time.Millisecond))
		}
	})
}

// A pass that panics - nothing in one is the app's but Logf - is not the end
// of the process, and the pass after it goes on
func TestAPassThatPanicsIsNotTheEndOfTheProcess(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var panics, ran atomic.Int32
		var healed atomic.Bool
		q.Logf = func(format string, args ...any) {
			if !healed.Load() {
				panics.Add(1)
				panic("the app's Logf: " + fmt.Sprintf(format, args...))
			}
		}
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		start(t, q)
		time.Sleep(200 * time.Millisecond)
		// every statement of a pass that reads this table fails, and says so
		if _, err := db.Exec(`alter table borgo_job_deps rename to borgo_job_deps_away`); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the passes fail, and say so through a Logf that panics", func() bool { return panics.Load() >= 3 })
		if _, err := db.Exec(`alter table borgo_job_deps_away rename to borgo_job_deps`); err != nil {
			t.Fatal(err)
		}
		healed.Store(true)
		// a job that waits for nothing any more: only a pass lets it go
		never := "'9999-01-01 00:00:00+00'"
		if b.name == "sqlite" {
			never = "253370764800000"
		}
		if _, err := db.Exec(`insert into borgo_jobs (kind, key, waiting, run_at) values ('after', 'a', 1, ` + never + `)`); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the pass after the ones that panicked lets the job go", func() bool { return ran.Load() == 1 })
	})
}

// A job made ready by 1.x with a row of what it waits for left, and that
// job done since: a settle has its row and has just deleted the row of what
// it waited for when the statement that puts such jobs back to waiting comes
// by. It must not leave the job waiting for nothing
func TestAJobASettleHasJustFreedIsNotPutBackToWaiting(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	db.Exec(`create table wf_bare (id bigint)`)
	t.Cleanup(func() { db.Exec(`drop table if exists wf_bare`) })
	if _, err := db.Exec(`create function wf_bare_f() returns trigger language plpgsql as $f$
	    begin
	      if new.waiting = 1 and old.waiting = 0 and not exists (select 1 from borgo_job_deps d where d.job_id = new.id) then
	        insert into wf_bare values (new.id);
	      end if;
	      return new;
	    end $f$`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`drop function if exists wf_bare_f() cascade`) })
	if _, err := db.Exec(`create trigger wf_bare_t before update on borgo_jobs for each row execute function wf_bare_f()`); err != nil {
		t.Fatal(err)
	}
	q := quick(db, b)
	q.Reap = time.Hour
	var ran atomic.Int32
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
	ctx := context.Background()
	dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	db.Exec(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = now() + interval '1 hour' where id = $1`, dep)
	after, _, err := q.EnqueueAfter(ctx, nil, "after", "a", "", jobs.After{Jobs: []int64{dep}})
	if err != nil {
		t.Fatal(err)
	}
	// the dependency is done, and nobody was told; the dependant is what 1.x's
	// Retry leaves: ready, due, not waiting, its row still there
	db.Exec(`update borgo_jobs set state = 'done', claim = null, locked_until = null, finished_at = now() where id = $1`, dep)
	db.Exec(`update borgo_jobs set waiting = 0, run_at = now() where id = $1`, after)
	// a settle, as far as its delete: the job's row is its own
	tx, _ := db.Begin()
	defer tx.Rollback()
	tx.Exec(`select id from borgo_jobs where id = $1 for update`, after)
	tx.Exec(`delete from borgo_job_deps where job_id = $1`, after)
	start(t, q)
	// the claim refuses the job, and the statement that puts it back comes by
	for t0 := time.Now(); time.Since(t0) < 2*time.Second; time.Sleep(20 * time.Millisecond) {
		var blocked int
		db.QueryRow(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`).Scan(&blocked)
		if blocked > 0 {
			break
		}
	}
	time.Sleep(200 * time.Millisecond)
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job runs, what it waited for being done", func() bool { return ran.Load() == 1 })
	var bare int
	db.QueryRow(`select count(*) from wf_bare`).Scan(&bare)
	if bare != 0 {
		t.Errorf("the job was put back to waiting %d time(s) with no row of what it waits for", bare)
	}
}
