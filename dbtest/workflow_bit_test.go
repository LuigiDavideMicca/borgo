package dbtest

// the fourth review's tests: what a queue that has seen no job that waits
// must not make late, and the sweep with a dead job's dependants never settled

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

func btdb(t *testing.T, b backend) *sql.DB {
	t.Helper()
	db := withJobs(t, b)
	db.SetMaxOpenConns(10)
	return db
}

func btok(context.Context, jobs.Job) error { return nil }

func btstate(db *sql.DB, b backend, kind, key string) string {
	var s string
	var w int
	if err := db.QueryRow(b.q(`select state, waiting from borgo_jobs where kind = $1 and key = $2`), kind, key).Scan(&s, &w); err != nil {
		return "gone"
	}
	if s == "ready" && w == 1 {
		return "waiting"
	}
	return s
}

func btwithin(d time.Duration, ok func() bool) (time.Duration, bool) {
	began := time.Now()
	for time.Since(began) < d {
		if ok() {
			return time.Since(began), true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return time.Since(began), ok()
}

// 1, two Queue values on one database: one only enqueues (a web process, or a
// second Queue of the same process: the bit is the Queue's), the other runs,
// and has seen no job that waits. No Reap comes.
func TestAnotherQueueEndsWhatTheFirstWaitedFor(t *testing.T) {
	reap := time.Hour
	each(t, func(t *testing.T, b backend) {
		db := btdb(t, b)
		runs := quick(db, b)
		runs.Reap = reap
		runs.Register(jobs.Kind{Name: "step", Concurrency: 2, Run: btok})
		start(t, runs)
		time.Sleep(300 * time.Millisecond) // the reap of Start is over, and saw no job that waits
		other := quick(db, b)              // never started: it only enqueues
		other.Register(jobs.Kind{Name: "step", Run: btok})
		if _, err := other.EnqueueGraph(context.Background(), nil, []jobs.Step{
			{Name: "a", Kind: "step", Key: "a"},
			{Name: "b", Kind: "step", Key: "b", After: []string{"a"}},
		}); err != nil {
			t.Fatal(err)
		}
		if _, ok := btwithin(5*time.Second, func() bool { return btstate(db, b, "step", "a") == "done" }); !ok {
			t.Fatalf("a is %s", btstate(db, b, "step", "a"))
		}
		machine, began := stallsOf(t, b, db), time.Now()
		_, ok := btwithin(6*time.Second, func() bool { return btstate(db, b, "step", "b") == "done" })
		took := machine.without(began)
		t.Logf("%s, Reap %v: b after a was done: %s after %v", b.name, reap, btstate(db, b, "step", "b"), took.Round(10*time.Millisecond))
		if !ok {
			t.Errorf("LATE (%s): b still %s %v after the job it waited for was done; nothing lets it go before the next Reap (%v) of the queue that ended a", b.name, btstate(db, b, "step", "b"), took.Round(time.Millisecond), reap)
		} else if took > time.Second {
			t.Errorf("LATE (%s): b ran %v after a was done (Reap %v)", b.name, took.Round(time.Millisecond), reap)
		}
	})
}

// 1, ONE Queue value, its own enqueue: the run of the job waited for ends
// while the transaction that enqueues after it holds the file. The end of the
// run read the bit (unset) before the enqueue set it, and is written by the
// statement that does not ask.
func TestOwnEnqueueWhileTheRunEnds(t *testing.T) {
	b := sqliteBackend
	db := btdb(t, b)
	q := quick(db, b)
	q.Reap = time.Hour
	release := make(chan struct{})
	q.Register(jobs.Kind{Name: "dep", Run: func(context.Context, jobs.Job) error { <-release; return nil }})
	q.Register(jobs.Kind{Name: "w", Run: btok})
	start(t, q)
	time.Sleep(300 * time.Millisecond)
	ctx := context.Background()
	if _, err := q.Enqueue(ctx, db, "dep", "d", ""); err != nil {
		t.Fatal(err)
	}
	if _, ok := btwithin(5*time.Second, func() bool { return btstate(db, b, "dep", "d") == "running" }); !ok {
		t.Fatal("d is not running")
	}
	var d int64
	db.QueryRow(`select id from borgo_jobs where kind = 'dep'`).Scan(&d)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	// the app's own change, written first, as the docs ask on sqlite
	if _, err := tx.Exec(`update borgo_jobs set waiting = waiting where id = 0`); err != nil {
		t.Fatal(err)
	}
	close(release)
	time.Sleep(300 * time.Millisecond) // the end of the run waits for the file
	if _, _, err := q.EnqueueAfter(ctx, tx, "w", "w", "", jobs.After{Jobs: []int64{d}}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	q.Wake()
	took, ok := btwithin(4*time.Second, func() bool { return btstate(db, b, "w", "w") == "done" })
	t.Logf("d: %s; w: %s after %v", btstate(db, b, "dep", "d"), btstate(db, b, "w", "w"), took.Round(10*time.Millisecond))
	if !ok {
		t.Errorf("LATE: one process, one Queue, its own enqueue: w is %s with d %s, and waits for the next Reap (1h)", btstate(db, b, "w", "w"), btstate(db, b, "dep", "d"))
	}
}

// the same with a nil transaction, where the queue looks once more after its
// commit: a race between that look and the end of the run. Counted over rounds.
func TestOwnNilEnqueueWhileTheRunEnds(t *testing.T) {
	b := sqliteBackend
	late, rounds := 0, 25
	for i := 0; i < rounds; i++ {
		func() {
			db := btdb(t, b)
			q := quick(db, b)
			q.Reap = time.Hour
			release := make(chan struct{})
			q.Register(jobs.Kind{Name: "dep", Run: func(context.Context, jobs.Job) error { <-release; return nil }})
			q.Register(jobs.Kind{Name: "w", Run: btok})
			if err := q.Start(context.Background()); err != nil {
				t.Fatal(err)
			}
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				q.Stop(ctx)
				db.Close()
			}()
			time.Sleep(150 * time.Millisecond)
			ctx := context.Background()
			q.Enqueue(ctx, db, "dep", "d", "")
			if _, ok := btwithin(5*time.Second, func() bool { return btstate(db, b, "dep", "d") == "running" }); !ok {
				t.Fatal("d is not running")
			}
			var d int64
			db.QueryRow(`select id from borgo_jobs where kind = 'dep'`).Scan(&d)
			// another writer of the app holds the file for a moment
			tx, err := db.Begin()
			if err != nil {
				t.Fatal(err)
			}
			tx.Exec(`update borgo_jobs set waiting = waiting where id = 0`)
			close(release)
			time.Sleep(100 * time.Millisecond)
			done := make(chan error, 1)
			go func() {
				_, _, err := q.EnqueueAfter(ctx, nil, "w", "w", "", jobs.After{Jobs: []int64{d}})
				done <- err
			}()
			time.Sleep(100 * time.Millisecond)
			tx.Commit()
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if _, ok := btwithin(1500*time.Millisecond, func() bool { return btstate(db, b, "w", "w") == "done" }); !ok {
				late++
				if btstate(db, b, "dep", "d") != "done" {
					t.Errorf("round %d: d is %s", i, btstate(db, b, "dep", "d"))
				}
			}
		}()
	}
	t.Logf("nil enqueue beside the end of the run: w left waiting (for a Reap of 1h) in %d of %d rounds", late, rounds)
	if late > 0 {
		t.Errorf("LATE: in %d of %d rounds a job enqueued with nil by the one Queue that ran what it waits for was left to the next Reap", late, rounds)
	}
}

// 1, a stray: a job made plain ready with its row still there (1.x's Retry of
// a cancelled one), older than the plain jobs of its kind, in front of a queue
// that has seen no job that waits. The claim's limit takes it, the guard
// refuses it, nothing puts it back.
func TestAStrayAtTheHeadHoldsTheKind(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := btdb(t, b)
		q := quick(db, b)
		q.Reap = time.Hour
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "k", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		start(t, q)
		time.Sleep(300 * time.Millisecond)
		tx, _ := db.Begin()
		tx.Exec(`insert into borgo_jobs (kind, key) values ('elsewhere', 'd')`)
		tx.Exec(`insert into borgo_jobs (kind, key) values ('k', 'stray')`)
		if _, err := tx.Exec(`insert into borgo_job_deps (job_id, after_id, run_anyway)
		  select s.id, d.id, 0 from borgo_jobs s, borgo_jobs d where s.key = 'stray' and d.key = 'd'`); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		time.Sleep(50 * time.Millisecond)
		if _, err := q.Enqueue(context.Background(), db, "k", "plain", ""); err != nil {
			t.Fatal(err)
		}
		took, ok := btwithin(4*time.Second, func() bool { return btstate(db, b, "k", "plain") == "done" })
		t.Logf("%s: plain: %s after %v; the stray: %s; runs %d", b.name, btstate(db, b, "k", "plain"), took.Round(10*time.Millisecond), btstate(db, b, "k", "stray"), ran.Load())
		if btstate(db, b, "k", "stray") == "done" {
			t.Errorf("EARLY: the stray ran")
		}
		if !ok {
			t.Errorf("HELD (%s): a plain job of the kind did not run in %v behind a stray; it waits for the next Reap (1h)", b.name, took.Round(time.Millisecond))
		}
	})
}

// 2, KeepDead tiny: a dead job is swept before what waits for it was ever
// settled. The CancelIt dependant must die, the RunAnyway one run once, the
// rows of the swept jobs go, and a graph enqueued meanwhile is not touched.
func TestDeadSweptBeforeItsDependantsAreSettled(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := btdb(t, b)
		q := quick(db, b)
		q.Reap = 100 * time.Millisecond
		q.KeepDead = time.Millisecond
		var ran rvruns
		q.Register(jobs.Kind{Name: "after", Concurrency: 4, Run: ran.run})
		if _, err := db.Exec(b.q(`insert into borgo_jobs (kind, key, state, last_error, finished_at) values ('elsewhere', 'd', 'dead', 'boom', ` + b.ago(time.Minute) + `)`)); err != nil {
			t.Fatal(err)
		}
		d := rvid(t, db, b, "elsewhere", "d")
		for i := 0; i < 50; i++ {
			rvrawWaiting(t, db, b, "after", fmt.Sprint("cancel", i), d, 0)
		}
		rvrawWaiting(t, db, b, "after", "anyway", d, 1)
		start(t, q)
		for i := 0; i < 20; i++ {
			if _, err := q.EnqueueGraph(context.Background(), nil, []jobs.Step{
				{Name: "a", Kind: "after", Key: fmt.Sprint("ga", i)},
				{Name: "b", Kind: "after", Key: fmt.Sprint("gb", i), After: []string{"a"}},
			}); err != nil {
				t.Fatal(err)
			}
			time.Sleep(20 * time.Millisecond)
		}
		_, ok := btwithin(8*time.Second, func() bool {
			return ran.of("anyway") == 1 && count(db, `kind = 'after' and key like 'cancel%'`) == 0 && countDeps(db) == 0 && count(db, `key like 'g%' and state = 'done'`) == 40
		})
		early := 0
		for i := 0; i < 50; i++ {
			early += ran.of(fmt.Sprint("cancel", i))
		}
		t.Logf("%s: anyway ran %d; cancelled ones left %d (swept when dead), ran %d; graphs done %d of 40; rows left %d; d: %s",
			b.name, ran.of("anyway"), count(db, `kind = 'after' and key like 'cancel%'`), early, count(db, `key like 'g%' and state = 'done'`), countDeps(db), btstate(db, b, "elsewhere", "d"))
		if early != 0 {
			t.Errorf("EARLY: %d runs of jobs that waited for a dead job swept before they were settled", early)
		}
		if !ok {
			t.Errorf("not settled within 8s")
		}
		for i := 0; i < 20; i++ {
			if n := ran.of(fmt.Sprint("gb", i)); n != 1 {
				t.Errorf("gb%d ran %d times", i, n)
			}
		}
	})
}

// 5, a graph: a step that waits for a job already there, which goes as the
// row is written. With nil the whole graph must be gone.
func TestAGraphRefusedMidWayLeavesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := btdb(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "after", Run: btok})
		q.Register(jobs.Kind{Name: "elsewhere", Run: btok})
		ctx := context.Background()
		if _, _, err := q.EnqueueAfter(ctx, nil, "elsewhere", "d", "", jobs.After{}); err != nil {
			t.Fatal(err)
		}
		gone := `create trigger gone before insert on borgo_job_deps for each row when new.after_id = (select id from borgo_jobs where key = 'd') begin delete from borgo_jobs where id = new.after_id; end`
		if b.name != "sqlite" {
			if _, err := db.Exec(`create function gone_f() returns trigger language plpgsql as $f$ begin delete from borgo_jobs where id = new.after_id and key = 'd'; return new; end $f$`); err != nil {
				t.Fatal(err)
			}
			gone = `create trigger gone before insert on borgo_job_deps for each row execute function gone_f()`
		}
		if _, err := db.Exec(gone); err != nil {
			t.Fatal(err)
		}
		steps := []jobs.Step{
			{Name: "a", Kind: "after", Key: "a"},
			{Name: "a2", Kind: "after", Key: "a2", After: []string{"a"}},
			{Name: "x", Kind: "elsewhere", Key: "d"},
			{Name: "b", Kind: "after", Key: "b", After: []string{"a2", "x"}},
			{Name: "c", Kind: "after", Key: "c", After: []string{"b"}},
		}
		out, err := q.EnqueueGraph(ctx, nil, steps)
		t.Logf("%s: nil: %v %v; jobs left %d, rows left %d", b.name, out, err, count(db, `kind = 'after'`), countDeps(db))
		if !errors.Is(err, jobs.ErrNoSuchJob) {
			t.Errorf("nil: %v", err)
		}
		if n, r := count(db, `kind = 'after'`), countDeps(db); n != 0 || r != 0 {
			t.Errorf("nil: %d jobs and %d rows left of a graph that was refused", n, r)
		}
		// the caller's transaction, committed all the same
		db.Exec(b.q(`insert into borgo_jobs (kind, key) values ('elsewhere', 'd') on conflict do nothing`))
		tx, _ := db.Begin()
		_, err = q.EnqueueGraph(ctx, tx, steps)
		if !errors.Is(err, jobs.ErrNoSuchJob) {
			t.Errorf("tx: %v", err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		time.Sleep(200 * time.Millisecond)
		var left []string
		rows, _ := db.Query(`select key || ':' || state || ':' || waiting from borgo_jobs where kind = 'after' order by id`)
		for rows.Next() {
			var s string
			rows.Scan(&s)
			left = append(left, s)
		}
		rows.Close()
		t.Logf("%s: caller's transaction committed after the refusal: jobs left %v, rows left %d", b.name, left, countDeps(db))
	})
}

// 1, nothing constructed: one process, one Queue, sqlite, Reap 1h. A job is
// enqueued, and a second one after it by the next call - the chain as
// EnqueueAfter's own doc shows it. Each round is a process that has seen no
// job that waits. Counted: the rounds in which the second is left waiting.
func TestTheFirstChainOfAProcess(t *testing.T) {
	b := sqliteBackend
	late, rounds := 0, 40
	for i := 0; i < rounds; i++ {
		func() {
			db := btdb(t, b)
			q := quick(db, b)
			q.Reap = time.Hour
			q.Register(jobs.Kind{Name: "dep", Run: btok})
			q.Register(jobs.Kind{Name: "w", Run: btok})
			if err := q.Start(context.Background()); err != nil {
				t.Fatal(err)
			}
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				q.Stop(ctx)
				db.Close()
			}()
			time.Sleep(60 * time.Millisecond)
			ctx := context.Background()
			d, _, err := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := q.EnqueueAfter(ctx, nil, "w", "w", "", jobs.After{Jobs: []int64{d}}); err != nil {
				t.Fatal(err)
			}
			if _, ok := btwithin(time.Second, func() bool { return btstate(db, b, "w", "w") == "done" }); !ok {
				late++
				if s := btstate(db, b, "dep", "d"); s != "done" {
					t.Errorf("round %d: d is %s", i, s)
				}
			}
		}()
	}
	t.Logf("the first chain of a process: the second job left waiting, with the first done, in %d of %d rounds", late, rounds)
	if late > 0 {
		t.Errorf("LATE: %d of %d", late, rounds)
	}
}
