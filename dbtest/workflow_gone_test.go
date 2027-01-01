package dbtest

// the third review's tests of the jobs that wait: never early when the job
// waited for is missing, the sweep, and the bound with tens of thousands
// waiting. Every pool is capped at 15.

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

func rvdb(t *testing.T, b backend) *sql.DB {
	t.Helper()
	db := withJobs(t, b)
	db.SetMaxOpenConns(15)
	return db
}

func rvok(context.Context, jobs.Job) error { return nil }

func rvnever(b backend) string {
	if b.name == "sqlite" {
		return "253370764800000"
	}
	return "'9999-01-01 00:00:00+00'::timestamptz"
}

func rvid(t *testing.T, db *sql.DB, b backend, kind, key string) int64 {
	t.Helper()
	var id int64
	if err := db.QueryRow(b.q(`select id from borgo_jobs where kind = $1 and key = $2`), kind, key).Scan(&id); err != nil {
		t.Fatalf("id of %s %s: %v", kind, key, err)
	}
	return id
}

// the state as shown, "gone" when there is no row, and the error
func rvstate(db *sql.DB, b backend, id int64) (string, string) {
	var s, e string
	var w int
	if err := db.QueryRow(b.q(`select state, waiting, last_error from borgo_jobs where id = $1`), id).Scan(&s, &w, &e); err != nil {
		return "gone", ""
	}
	if s == "ready" && w == 1 {
		s = "waiting"
	}
	return s, e
}

// a waiting job and its row, written as an enqueue leaves them, and never
// looked at by a settle
func rvrawWaiting(t *testing.T, db *sql.DB, b backend, kind, key string, dep int64, anyway int) int64 {
	t.Helper()
	if _, err := db.Exec(b.q(`insert into borgo_jobs (kind, key, waiting, run_at) values ($1, $2, 1, `+rvnever(b)+`)`), kind, key); err != nil {
		t.Fatal(err)
	}
	id := rvid(t, db, b, kind, key)
	if _, err := db.Exec(b.q(`insert into borgo_job_deps (job_id, after_id, run_anyway) values ($1, $2, $3)`), id, dep, anyway); err != nil {
		t.Fatal(err)
	}
	return id
}

type rvruns struct {
	mu sync.Mutex
	m  map[string]int
}

func (r *rvruns) run(_ context.Context, j jobs.Job) error {
	r.mu.Lock()
	if r.m == nil {
		r.m = map[string]int{}
	}
	r.m[j.Key]++
	r.mu.Unlock()
	return nil
}

func (r *rvruns) of(key string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.m[key]
}

// 1: a job waited for that is MISSING without having ended well never lets
// its CancelIt dependant run, whoever sees it first
func TestNeverEarlyMissing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := rvdb(t, b)
		q := quick(db, b)
		var ran rvruns
		q.Register(jobs.Kind{Name: "after", Concurrency: 4, Run: ran.run})
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		ctx := context.Background()
		dep := func(key string) int64 {
			id, _, err := other.EnqueueAfter(ctx, nil, "elsewhere", key, "", jobs.After{})
			if err != nil {
				t.Fatal(err)
			}
			return id
		}
		after := func(key string, d int64, f jobs.IfFailed) int64 {
			id, _, err := q.EnqueueAfter(ctx, nil, "after", key, "", jobs.After{Jobs: []int64{d}, IfFailed: f})
			if err != nil {
				t.Fatal(err)
			}
			return id
		}
		d1 := dep("d1")
		w1 := after("w1", d1, jobs.CancelIt)
		d2 := dep("d2")
		w2 := after("w2", d2, jobs.CancelIt)
		w2a := after("w2a", d2, jobs.RunAnyway)
		// dead and old enough to be swept, its dependant never settled: the
		// sweep runs beside the pass
		d3 := dep("d3")
		db.Exec(b.q(`update borgo_jobs set state = 'dead', last_error = 'boom', finished_at = `+b.ago(40*24*time.Hour)+` where id = $1`), d3)
		w3 := rvrawWaiting(t, db, b, "after", "w3", d3, 0)
		// a row that names an id no job ever had
		w4 := rvrawWaiting(t, db, b, "after", "w4", 987654321, 0)
		start(t, q)
		time.Sleep(300 * time.Millisecond)
		if ok, err := other.Cancel(ctx, d1); !ok || err != nil {
			t.Fatalf("cancel: %v %v", ok, err)
		}
		// as a 1.x process or a hand deletes it: nobody is told
		db.Exec(b.q(`delete from borgo_jobs where id = $1`), d2)
		eventually(t, "the four are dead and the one that runs anyway is done", func() bool {
			for _, id := range []int64{w1, w2, w3, w4} {
				if s, _ := rvstate(db, b, id); s != "dead" {
					return false
				}
			}
			s, _ := rvstate(db, b, w2a)
			return s == "done"
		})
		for _, k := range []string{"w1", "w2", "w3", "w4"} {
			if n := ran.of(k); n != 0 {
				t.Errorf("EARLY: %s ran %d times", k, n)
			}
		}
		for _, id := range []int64{w1, w2, w3, w4} {
			_, e := rvstate(db, b, id)
			t.Logf("job %d: %s", id, e)
		}
		if s, _ := rvstate(db, b, d3); s != "gone" {
			t.Logf("d3 was not swept: %s", s)
		}
		// an id that is no job: never, cancelled, uncommitted, rolled back
		for name, id := range map[string]int64{"never": 987654321, "cancelled": d1} {
			if _, _, err := q.EnqueueAfter(ctx, nil, "after", "x-"+name, "", jobs.After{Jobs: []int64{id}}); !errors.Is(err, jobs.ErrNoSuchJob) {
				t.Errorf("after an id that is no job (%s): %v", name, err)
			}
		}
		if b.name != "sqlite" {
			tx, _ := db.Begin()
			u, _, err := other.EnqueueAfter(ctx, tx, "elsewhere", "u", "", jobs.After{})
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := q.EnqueueAfter(ctx, nil, "after", "x-open", "", jobs.After{Jobs: []int64{u}}); !errors.Is(err, jobs.ErrNoSuchJob) {
				t.Errorf("after a job of a transaction still open: %v", err)
			}
			tx.Rollback()
			if _, _, err := q.EnqueueAfter(ctx, nil, "after", "x-rolled", "", jobs.After{Jobs: []int64{u}}); !errors.Is(err, jobs.ErrNoSuchJob) {
				t.Errorf("after a job rolled back: %v", err)
			}
		}
		// Retry of one whose job is gone: cancelled anew, not run
		for _, id := range []int64{w1, w3, w4} {
			if _, err := q.Retry(ctx, id); err != nil {
				t.Errorf("retry: %v", err)
			}
		}
		time.Sleep(400 * time.Millisecond)
		for _, k := range []string{"w1", "w3", "w4"} {
			if n := ran.of(k); n != 0 {
				t.Errorf("EARLY after Retry: %s ran %d times", k, n)
			}
		}
		if n := ran.of("x-never") + ran.of("x-cancelled") + ran.of("x-open") + ran.of("x-rolled"); n != 0 {
			t.Errorf("a refused enqueue ran %d times", n)
		}
	})
}

// 1, the sweep: the rows of a dead job go in one statement and the job in the
// next. A Retry between the two finds a dead job with no row of what it
// waited for, and makes it plain ready.
func TestRetryBetweenTheTwoStatementsOfTheSweep(t *testing.T) {
	b := postgresBackend
	db := rvdb(t, b)
	q := quick(db, b)
	q.Reap = 100 * time.Millisecond
	var ran rvruns
	q.Register(jobs.Kind{Name: "after", Run: ran.run})
	other := quick(db, b)
	other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
	ctx := context.Background()
	d, _, _ := other.EnqueueAfter(ctx, nil, "elsewhere", "d", "", jobs.After{})
	old := b.ago(40 * 24 * time.Hour)
	db.Exec(`update borgo_jobs set state = 'dead', last_error = 'boom', finished_at = `+old+` where id = $1`, d)
	w, _, err := q.EnqueueAfter(ctx, nil, "after", "w", "", jobs.After{Jobs: []int64{d}})
	if err != nil {
		t.Fatal(err)
	}
	if s, e := rvstate(db, b, w); s != "dead" {
		t.Fatalf("not cancelled at its enqueue: %s %s", s, e)
	}
	db.Exec(`update borgo_jobs set finished_at = `+old+` where id = $1`, w)
	// the pause: the statement that deletes jobs waits a second and a half
	// before it looks at a row
	if _, err := db.Exec(`create function rv_slow() returns trigger language plpgsql as $f$ begin perform pg_sleep(1.5); return null; end $f$`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`create trigger rv_slow_t before delete on borgo_jobs for each statement execute function rv_slow()`); err != nil {
		t.Fatal(err)
	}
	start(t, q)
	// the sweep is at its statement that deletes jobs, held by the trigger: a
	// Retry now is one that falls inside the sweep, whatever the sweep is made of
	time.Sleep(600 * time.Millisecond)
	ok, err := q.Retry(ctx, w)
	t.Logf("Retry: %v %v", ok, err)
	time.Sleep(2500 * time.Millisecond)
	s, e := rvstate(db, b, w)
	ds, _ := rvstate(db, b, d)
	t.Logf("the dependant: %s %q, ran %d; the job it waited for: %s", s, e, ran.of("w"), ds)
	if n := ran.of("w"); n != 0 {
		t.Errorf("EARLY: a job cancelled for a dead one ran %d times after a Retry that fell between the two statements of the sweep", n)
	}
	if s == "ready" || s == "running" || s == "done" {
		t.Errorf("the job cancelled for a dead one is %s after a Retry inside the sweep", s)
	}
}

// 1, the other side: a job that SUCCEEDED and was swept while the enqueue
// that names it was open. No sweep can see a row not yet committed: the
// dependant is cancelled, as the docs say of a transaction left open longer
// than KeepDone, and its error says what is known - the job is no longer
// there - and not that it did not succeed
func TestDoneAndSweptInsideAnOpenEnqueue(t *testing.T) {
	b := postgresBackend
	db := rvdb(t, b)
	q := quick(db, b)
	q.KeepDone = time.Millisecond
	var ran rvruns
	q.Register(jobs.Kind{Name: "dep", Run: rvok})
	q.Register(jobs.Kind{Name: "after", Run: ran.run})
	ctx := context.Background()
	d, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
	tx, _ := db.Begin()
	w, _, err := q.EnqueueAfter(ctx, tx, "after", "w", "", jobs.After{Jobs: []int64{d}})
	if err != nil {
		t.Fatal(err)
	}
	start(t, q)
	eventually(t, "the job waited for is done and swept", func() bool { s, _ := rvstate(db, b, d); return s == "gone" })
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the dependant ends", func() bool { s, _ := rvstate(db, b, w); return s == "dead" || s == "done" || s == "gone" })
	s, e := rvstate(db, b, w)
	t.Logf("the dependant: %s %q, ran %d", s, e, ran.of("w"))
	if s != "dead" || ran.of("w") != 0 {
		t.Errorf("the dependant of a job swept while the enqueue was open: %s, ran %d", s, ran.of("w"))
	}
	if !strings.Contains(e, "no longer there to be checked") || strings.Contains(e, "before it succeeded") {
		t.Errorf("its error says more than is known: %q", e)
	}
}

// what the queue's goroutines are at
func rvstacks(t *testing.T) {
	buf := make([]byte, 1<<20)
	n := 0
	for _, g := range strings.Split(string(buf[:runtime.Stack(buf, true)]), "\n\n") {
		if !strings.Contains(g, "borgo/jobs.(*Queue)") || n >= 6 {
			continue
		}
		n++
		var keep []string
		for _, l := range strings.Split(g, "\n") {
			if strings.Contains(l, "borgo/jobs") || strings.Contains(l, "database/sql.") || strings.HasPrefix(l, "goroutine") || strings.Contains(l, "sqlite.(") {
				keep = append(keep, strings.TrimSpace(l))
			}
		}
		t.Logf("STACK %s", strings.Join(keep, " | "))
	}
}

// rvfill writes n waiting jobs of kind after, keys w1..wn in the order of
// their ids, each waiting for the job given
func rvfill(t *testing.T, db *sql.DB, b backend, n int, blocker int64) {
	t.Helper()
	var err error
	if b.name == "sqlite" {
		_, err = db.Exec(`with recursive c(g) as (select 1 union all select g + 1 from c where g < ?1)
		  insert into borgo_jobs (kind, key, waiting, run_at) select 'after', 'w' || g, 1, `+rvnever(b)+` from c`, n)
	} else {
		_, err = db.Exec(`insert into borgo_jobs (kind, key, waiting, run_at) select 'after', 'w' || g, 1, `+rvnever(b)+` from generate_series(1, $1) g`, n)
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(b.q(`insert into borgo_job_deps (job_id, after_id) select id, $1 from borgo_jobs where waiting = 1`), blocker); err != nil {
		t.Fatal(err)
	}
}

// a job this process does not run, held as running elsewhere for an hour
func rvheld(t *testing.T, db *sql.DB, b backend, other *jobs.Queue, key string) int64 {
	t.Helper()
	id, _, err := other.EnqueueAfter(context.Background(), nil, "elsewhere", key, "", jobs.After{})
	if err != nil {
		t.Fatal(err)
	}
	db.Exec(b.q(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = `+b.ago(-time.Hour)+` where id = $1`), id)
	return id
}

const rvdone = `update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null where id = $1 and claim = 'theirs'`

// 2: 25,000 jobs wait and cannot move; one of them can, from a moment nobody
// was told of: the docs say three Reaps and the pass.
func TestTheBoundWith25000Waiting(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if b.name == "sqlite" && raceOn {
			t.Skip("sqlite under the race detector reads tens of thousands of waiting jobs in ten seconds and more: the bound is held to without it")
		}
		db := rvdb(t, b)
		q := quick(db, b)
		// of a second, and not less: a pass that reads a tenth of what it says
		// takes up to twenty-five of them, and that must show past the time a
		// loaded machine is given below
		q.Reap = time.Second
		var ran rvruns
		q.Register(jobs.Kind{Name: "after", Concurrency: 4, Run: ran.run})
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		blocker := rvheld(t, db, b, other, "blocker")
		rvfill(t, db, b, 25000, blocker)
		at := []int{24990, 12000, 100, 20500, 9990}
		deps := make([]int64, len(at))
		for i, pos := range at {
			deps[i] = rvheld(t, db, b, other, fmt.Sprintf("d%d", i))
			db.Exec(b.q(`update borgo_job_deps set after_id = $1 where job_id = (select id from borgo_jobs where kind = 'after' and key = $2)`), deps[i], fmt.Sprintf("w%d", pos))
		}
		machine := stallsOf(t, b, db)
		start(t, q)
		worst := time.Duration(0)
		dumped := false
		for i, pos := range at {
			time.Sleep(time.Duration(300+i*70) * time.Millisecond)
			key := fmt.Sprintf("w%d", pos)
			t0 := time.Now()
			db.Exec(b.q(rvdone), deps[i])
			for ran.of(key) == 0 && machine.without(t0) < 40*time.Second {
				time.Sleep(5 * time.Millisecond)
				if i == 0 && !dumped && time.Since(t0) > 4*time.Second {
					dumped = true
					rvstacks(t)
				}
			}
			all, late := time.Since(t0), machine.without(t0)
			t.Logf("the job at place %d of 25,000 ran %v after the job it waited for was done, %v less the machine's (Reap %v)", pos, all.Round(time.Millisecond), late.Round(time.Millisecond), q.Reap)
			worst = max(worst, late)
		}
		if worst > 3*q.Reap+2*time.Second {
			t.Errorf("late by %v: more than three Reaps and a pass", worst)
		}
		if n := ran.of("w1") + ran.of("w5000") + ran.of("w24000"); n != 0 {
			t.Errorf("EARLY: jobs whose job is still running ran")
		}
	})
}

// 2: the cursor is one, and oweFrom moves it. 35,000 wait; one job at place
// 25,000 can move; a job at the top is made ready with its row still there
// (what 1.x's Retry leaves) every 60 ms: each rewait begins the next pass
// at the top, which reads to 10,000 and stops; the Reap's pass then reads to
// 20,000; the next begins at the top again.
func TestTheCursorMovedByOweFromStarvesARegion(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if b.name == "sqlite" && raceOn {
			t.Skip("sqlite under the race detector reads tens of thousands of waiting jobs in ten seconds and more: the bound is held to without it")
		}
		db := rvdb(t, b)
		q := quick(db, b)
		q.Reap = 200 * time.Millisecond
		var ran rvruns
		q.Register(jobs.Kind{Name: "after", Concurrency: 4, Run: ran.run})
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		blocker := rvheld(t, db, b, other, "blocker")
		rvfill(t, db, b, 35000, blocker)
		d := rvheld(t, db, b, other, "d")
		db.Exec(b.q(`update borgo_job_deps set after_id = $1 where job_id = (select id from borgo_jobs where kind = 'after' and key = 'w25000')`), d)
		machine := stallsOf(t, b, db)
		start(t, q)
		stop := make(chan struct{})
		var toggled int
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				case <-time.After(60 * time.Millisecond):
				}
				res, err := db.Exec(`update borgo_jobs set waiting = 0, run_at = ` + b.ago(0) + ` where kind = 'after' and key = 'w35000' and waiting = 1`)
				if err == nil {
					if n, _ := res.RowsAffected(); n == 1 {
						toggled++
					}
				}
			}
		}()
		time.Sleep(500 * time.Millisecond)
		t0 := time.Now()
		db.Exec(b.q(rvdone), d)
		for ran.of("w25000") == 0 && machine.without(t0) < 20*time.Second {
			time.Sleep(5 * time.Millisecond)
		}
		late := machine.without(t0)
		starved := ran.of("w25000") == 0
		close(stop)
		wg.Wait()
		t.Logf("the job made ready %d times; the job at place 25,000 of 35,000: ran=%v after %v (Reap %v, the docs' bound: 4 Reaps and the pass)", toggled, !starved, late.Round(time.Millisecond), q.Reap)
		t1 := time.Now()
		for ran.of("w25000") == 0 && time.Since(t1) < 10*time.Second {
			time.Sleep(5 * time.Millisecond)
		}
		t.Logf("once nothing moved the cursor any more it ran after %v more", time.Since(t1).Round(time.Millisecond))
		if n := ran.of("w35000"); n != 0 {
			t.Errorf("EARLY: the job made ready with its row still there ran %d times", n)
		}
		if starved {
			t.Errorf("STARVED for %v = %d Reaps while the cursor was moved once per Reap", late.Round(time.Millisecond), int(late/q.Reap))
		}
		// 35,000 wait: one Reap and the pass, and one Reap more for each
		// 10,000 beyond the first - four Reaps, and the pass
		if bound := 4*q.Reap + 5*time.Second; late > bound {
			t.Errorf("late by %v: more than four Reaps and a pass (%v)", late.Round(time.Millisecond), bound)
		}
	})
}

// 2: "It does not wait for the reaper": the pass of every Reap is begun by
// the end of the reaper. A reap statement held by a row lock holds the pass.
func TestThePassOfEveryReapWaitsForTheReaper(t *testing.T) {
	b := postgresBackend
	db := rvdb(t, b)
	q := quick(db, b)
	q.Reap = 100 * time.Millisecond
	var ran rvruns
	q.Register(jobs.Kind{Name: "after", Run: ran.run})
	other := quick(db, b)
	other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
	ctx := context.Background()
	d := rvheld(t, db, b, other, "d")
	if _, _, err := q.EnqueueAfter(ctx, nil, "after", "m", "", jobs.After{Jobs: []int64{d}}); err != nil {
		t.Fatal(err)
	}
	r, _, _ := q.EnqueueAfter(ctx, nil, "after", "r", "", jobs.After{})
	db.Exec(`update borgo_jobs set state = 'running', attempts = 1, claim = 'gone', locked_until = now() + interval '500 milliseconds' where id = $1`, r)
	tx, _ := db.Begin()
	defer tx.Rollback()
	if _, err := tx.Exec(`select id from borgo_jobs where id = $1 for update`, r); err != nil {
		t.Fatal(err)
	}
	machine := stallsOf(t, b, db)
	start(t, q)
	time.Sleep(900 * time.Millisecond)
	t0 := time.Now()
	db.Exec(rvdone, d)
	go func() { time.Sleep(3 * time.Second); tx.Commit() }()
	for ran.of("m") == 0 && time.Since(t0) < 12*time.Second {
		time.Sleep(5 * time.Millisecond)
	}
	late := machine.without(t0)
	t.Logf("with the reaper held for 3 s by a row lock, the waiting job ran %v after the job it waited for was done (Reap %v)", late.Round(time.Millisecond), q.Reap)
	// (the row is let go of after three seconds)
	if late > 2500*time.Millisecond {
		t.Errorf("late by %v with Reap %v: the pass waited for the reaper", late.Round(time.Millisecond), q.Reap)
	}
}

// Discard deletes the job's own rows of what it waited for with it
func TestDiscardLeavesNoRowOfTheJob(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := rvdb(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "after", Run: rvok})
		q.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		ctx := context.Background()
		dead, _, err := q.EnqueueAfter(ctx, nil, "elsewhere", "dead", "", jobs.After{})
		if err != nil {
			t.Fatal(err)
		}
		held := rvheld(t, db, b, q, "held")
		db.Exec(b.q(`update borgo_jobs set state = 'dead', last_error = 'boom', finished_at = `+b.ago(time.Minute)+` where id = $1`), dead)
		// cancelled for the dead one, with its row of the one still running
		w, _, err := q.EnqueueAfter(ctx, nil, "after", "w", "", jobs.After{Jobs: []int64{dead, held}})
		if err != nil {
			t.Fatal(err)
		}
		if s, _ := rvstate(db, b, w); s != "dead" {
			t.Fatalf("not cancelled at its enqueue: %s", s)
		}
		if countDeps(db) == 0 {
			t.Fatal("a cancelled job with no row: the test holds nothing")
		}
		if ok, err := q.Discard(ctx, w); !ok || err != nil {
			t.Fatalf("discard: %v %v", ok, err)
		}
		if n := countDeps(db); n != 0 {
			t.Errorf("%d row(s) of a discarded job left", n)
		}
	})
}

// a job that is there when the enqueue checks and gone when it settles - a
// done job swept in that instant - is no job to wait for: the enqueue says
// so and writes nothing, and does not hand back a job born dead
func TestAJobGoneWhileItIsEnqueuedAfterIsNoSuchJob(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := rvdb(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "after", Run: rvok})
		q.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		ctx := context.Background()
		d, _, err := q.EnqueueAfter(ctx, nil, "elsewhere", "d", "", jobs.After{})
		if err != nil {
			t.Fatal(err)
		}
		// the instant: the job goes as the row that names it is written
		gone := `create trigger gone before insert on borgo_job_deps for each row begin delete from borgo_jobs where id = new.after_id; end`
		if b.name != "sqlite" {
			if _, err := db.Exec(`create function gone_f() returns trigger language plpgsql as $f$ begin delete from borgo_jobs where id = new.after_id; return new; end $f$`); err != nil {
				t.Fatal(err)
			}
			gone = `create trigger gone before insert on borgo_job_deps for each row execute function gone_f()`
		}
		if _, err := db.Exec(gone); err != nil {
			t.Fatal(err)
		}
		for _, mine := range []bool{false, true} {
			var tx *sql.Tx
			if mine {
				if tx, err = db.Begin(); err != nil {
					t.Fatal(err)
				}
			}
			id, fresh, err := q.EnqueueAfter(ctx, tx, "after", fmt.Sprint("w", mine), "", jobs.After{Jobs: []int64{d}})
			if !errors.Is(err, jobs.ErrNoSuchJob) {
				t.Errorf("after a job that went meanwhile (caller's transaction: %v): job %d, fresh %v, %v", mine, id, fresh, err)
			}
			if mine {
				// what the caller commits all the same holds nothing of it
				if err := tx.Commit(); err != nil {
					t.Fatal(err)
				}
			}
			if n := count(db, `kind = 'after'`); n != 0 {
				t.Errorf("%d job(s) written by an enqueue that was refused (caller's transaction: %v)", n, mine)
			}
			if n := countDeps(db); n != 0 {
				t.Errorf("%d row(s) written by an enqueue that was refused (caller's transaction: %v)", n, mine)
			}
			// there again for the second round
			if _, err := db.Exec(b.q(`insert into borgo_jobs (id, kind, key) `+overriding(b)+` values ($1, 'elsewhere', 'd') on conflict do nothing`), d); err != nil {
				t.Fatal(err)
			}
		}
	})
}

func overriding(b backend) string {
	if b.name == "sqlite" {
		return ""
	}
	return "overriding system value"
}
