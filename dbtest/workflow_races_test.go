package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// Jobs that wait for other jobs, against what an independent review tried:
// 1.7's statements on the same table, two connections in a stated order, a
// process killed, chains and random graphs under an admin that retries,
// cancels and discards. Several of these tests are that review's.

// 1.7's Retry, as `git show v1.7.0:jobs/backend.go` has it
func retry17(b backend) string {
	if b.name == "sqlite" {
		return `update borgo_jobs set state = 'ready', attempts = 0, run_at = cast((julianday('now') - 2440587.5) * 86400000 as integer), finished_at = null where id = ?1 and state = 'dead'`
	}
	return `update borgo_jobs set state = 'ready', attempts = 0, run_at = now(), finished_at = null, updated_at = now() where id = $1 and state = 'dead'`
}

// a 1.x admin page retries a dependant that 2.0 cancelled: it runs while
// the job it waits for is still dead
func TestARetryBy17OfACancelledDependantDoesNotRunIt(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var ranAfter atomic.Int32
		var depState atomic.Value
		q.Register(jobs.Kind{Name: "dep", Attempts: 1, Run: func(context.Context, jobs.Job) error { return errors.New("no") }})
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error {
			var s string
			db.QueryRow(`select state from borgo_jobs where kind = 'dep'`).Scan(&s)
			depState.Store(s)
			ranAfter.Add(1)
			return nil
		}})
		ctx := context.Background()
		dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
		after, _, err := q.EnqueueAfter(ctx, nil, "after", "a", "", jobs.After{Jobs: []int64{dep}})
		if err != nil {
			t.Fatal(err)
		}
		start(t, q)
		eventually(t, "the dependant is cancelled", func() bool { return stateOf(t, q, after) == jobs.StateDead })
		d, _, _ := q.Get(ctx, after)
		t.Logf("cancelled dependant: runAt=%v lastError=%q after=%+v", d.RunAt, d.LastError, d.After)
		if _, err := db.Exec(retry17(b), after); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		if ranAfter.Load() != 0 {
			t.Fatalf("the dependant ran %d time(s) after 1.7's Retry, while the job it waits for was %q; deps rows left: %d", ranAfter.Load(), depState.Load(), countDeps(db))
		}
	})
}

// diamonds with no reaper: a release lost between two settles would
// leave a job waiting for ever
func TestDiamondsWithNoReaperAreAllRun(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		db.SetMaxOpenConns(20)
		const graphs = 150
		var early, unread atomic.Int32
		run := func(_ context.Context, j jobs.Job) error {
			var deps []string
			switch j.Key[len(j.Key)-1] {
			case 'b', 'c':
				deps = []string{"a"}
			case 'd':
				deps = []string{"b", "c"}
			}
			for _, dep := range deps {
				var state string
				key := j.Key[:len(j.Key)-1] + dep
				// a read that failed says nothing of the order: it is not an
				// early run, and it is not passed over either
				if err := db.QueryRow(b.q(`select state from borgo_jobs where kind = 'step' and key = $1`), key).Scan(&state); err != nil {
					unread.Add(1)
					t.Errorf("%s: the state of %s could not be read: %v", j.Key, key, err)
				} else if state != "done" {
					early.Add(1)
					t.Errorf("%s ran while %s was %q", j.Key, key, state)
				}
			}
			return nil
		}
		var queues []*jobs.Queue
		for i := 0; i < 3; i++ {
			q := quick(db, b)
			q.Reap = time.Hour
			q.Register(jobs.Kind{Name: "step", Concurrency: 8, Run: run})
			start(t, q)
			queues = append(queues, q)
		}
		time.Sleep(200 * time.Millisecond) // the reap of Start is over
		// no queue has seen a job that waits, and no Reap comes: what lets a
		// job go at the end of the one before it hangs on neither
		const first = 0
		var wg sync.WaitGroup
		for g := 0; g < graphs; g++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				// the same graph from two instances at once
				for i := 0; i < 2; i++ {
					if _, err := queues[(g+i)%3].EnqueueGraph(context.Background(), nil, diamond("g"+strconv.Itoa(g))); err != nil {
						t.Logf("graph %d: %v", g, err)
					}
				}
			}()
		}
		wg.Wait()
		deadline := time.Now().Add(60 * time.Second)
		for time.Now().Before(deadline) && count(db, "state = 'done'") != graphs*4+first {
			time.Sleep(50 * time.Millisecond)
		}
		if n := count(db, "state = 'done'"); n != graphs*4+first {
			t.Fatalf("%d of %d done with no reaper; waiting=%d deps rows=%d", n, graphs*4+first, count(db, "waiting = 1"), countDeps(db))
		}
		if unread.Load() != 0 {
			t.Fatalf("%d reads of a dependency's state failed: the order of those runs is not known", unread.Load())
		}
		if early.Load() != 0 {
			t.Fatalf("%d early runs", early.Load())
		}
		if n := countDeps(db); n != 0 {
			t.Fatalf("%d rows left", n)
		}
	})
}

// the same graph from two connections at once, nothing running: what is
// in the table is one whole graph
func TestTheSameGraphTwiceAtOnceIsOneGraph(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q1, q2 := quick(db, b), quick(db, b)
		q1.Register(jobs.Kind{Name: "step", Run: ok})
		q2.Register(jobs.Kind{Name: "step", Run: ok})
		for g := 0; g < 60; g++ {
			var wg sync.WaitGroup
			errs := make([]error, 2)
			for i, q := range []*jobs.Queue{q1, q2} {
				wg.Add(1)
				go func() {
					defer wg.Done()
					steps := diamond("g" + strconv.Itoa(g))
					if i == 1 { // the other order of steps
						steps[0], steps[3] = steps[3], steps[0]
					}
					_, errs[i] = q.EnqueueGraph(context.Background(), nil, steps)
				}()
			}
			wg.Wait()
			if errs[0] != nil && errs[1] != nil {
				t.Fatalf("graph %d: both failed: %v / %v", g, errs[0], errs[1])
			}
			if errs[0] != nil || errs[1] != nil {
				t.Logf("graph %d: one failed: %v %v", g, errs[0], errs[1])
			}
		}
		if n, w, d := count(db, "true"), count(db, "waiting = 1"), countDeps(db); n != 240 || w != 180 || d != 240 {
			t.Fatalf("jobs=%d waiting=%d deps=%d, want 240 180 240", n, w, d)
		}
	})
}

// chaos. Random chains and fans, jobs that fail, an admin that retries,
// cancels and discards at random, three queues. No run of a CancelIt job
// begins unless every job it was enqueued after is done; at the end nothing
// that could move is left waiting
func TestNothingRunsEarlyUnderRetriesCancelsAndDiscards(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		db.SetMaxOpenConns(20)
		var deps sync.Map // id -> []int64
		var early atomic.Int32
		var firstEarly atomic.Value
		run := func(_ context.Context, j jobs.Job) error {
			if v, ok := deps.Load(j.ID); ok {
				for _, d := range v.([]int64) {
					var s string
					err := db.QueryRow(b.q(`select state from borgo_jobs where id = $1`), d).Scan(&s)
					if err != nil || s != "done" {
						early.Add(1)
						firstEarly.CompareAndSwap(nil, fmt.Sprintf("job %d ran with %d %q %v", j.ID, d, s, err))
					}
				}
			}
			if mrand.IntN(4) == 0 {
				return errors.New("no")
			}
			return nil
		}
		var queues []*jobs.Queue
		for i := 0; i < 3; i++ {
			q := quick(db, b)
			q.Register(jobs.Kind{Name: "step", Concurrency: 4, Attempts: 2, Backoff: time.Millisecond, MaxBackoff: 2 * time.Millisecond, Run: run})
			start(t, q)
			queues = append(queues, q)
		}
		ctx := context.Background()
		var maxID atomic.Int64
		stop := make(chan struct{})
		var wg sync.WaitGroup
		// the admin
		for a := 0; a < 2; a++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for {
					select {
					case <-stop:
						return
					default:
					}
					if m := maxID.Load(); m > 0 {
						id := mrand.Int64N(m) + 1
						switch mrand.IntN(4) {
						case 0:
							queues[0].Cancel(ctx, id)
						case 1, 2:
							queues[1].Retry(ctx, id)
						case 3:
							queues[2].Discard(ctx, id)
						}
					}
					time.Sleep(time.Millisecond)
				}
			}()
		}
		for e := 0; e < 4; e++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				var mine []int64
				for i := 0; i < 150; i++ {
					var after []int64
					for n := mrand.IntN(4); n > 0 && len(mine) > 0; n-- {
						after = append(after, mine[mrand.IntN(len(mine))])
					}
					// decided before the write: the run may come before the store otherwise
					tx, err := db.Begin()
					if err != nil {
						continue
					}
					id, _, err := queues[e%3].EnqueueAfter(ctx, tx, "step", fmt.Sprintf("e%d-%d", e, i), "", jobs.After{Jobs: after})
					if err != nil {
						tx.Rollback()
						continue
					}
					deps.Store(id, after)
					tx.Commit()
					mine = append(mine, id)
					for {
						m := maxID.Load()
						if id <= m || maxID.CompareAndSwap(m, id) {
							break
						}
					}
				}
			}()
		}
		time.Sleep(6 * time.Second)
		close(stop)
		wg.Wait()
		// quiet: nothing running, nothing due, and nothing waiting that a settle would move
		// - within twenty seconds of the last thing that moved: three queues over
		// one file on a loaded disk are at what is left for longer than that, and
		// a job that is forgotten moves nothing
		var last, moved string
		began := time.Now()
		deadline := began.Add(20 * time.Second)
		quiet := false
		for time.Now().Before(deadline) && time.Since(began) < 3*time.Minute {
			var now string
			db.QueryRow(`select cast(count(*) as text) || ' ' || cast(sum(attempts) as text) || ' ' || cast(max(updated_at) as text) from borgo_jobs`).Scan(&now)
			if now != moved {
				moved, deadline = now, time.Now().Add(20*time.Second)
			}
			var run, due, stuck int
			// in one statement: asked one after the other, a job claimed between the
			// first and the second is in neither, and ends before the third is acted on
			if err := db.QueryRow(`select
			  (select count(*) from borgo_jobs where state = 'running'),
			  (select count(*) from borgo_jobs where state = 'ready' and waiting = 0),
			  (select count(*) from borgo_jobs j where j.waiting = 1 and j.state = 'ready' and (
			     not exists (select 1 from borgo_job_deps d where d.job_id = j.id)
			  or exists (select 1 from borgo_job_deps d left join borgo_jobs a on a.id = d.after_id
			              where d.job_id = j.id and (a.id is null or a.state in ('done', 'dead')))))`).Scan(&run, &due, &stuck); err != nil {
				last = err.Error()
				continue
			}
			last = fmt.Sprintf("running=%d due=%d stuck=%d", run, due, stuck)
			if run == 0 && due == 0 && stuck == 0 {
				quiet = true
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Logf("jobs=%d done=%d dead=%d waiting=%d deps=%d; %s", count(db, "true"), count(db, "state='done'"), count(db, "state='dead'"), count(db, "waiting=1"), countDeps(db), last)
		if early.Load() != 0 {
			t.Fatalf("%d early runs; first: %v", early.Load(), firstEarly.Load())
		}
		if !quiet {
			t.Fatalf("not quiet: %s", last)
		}
		// a waiting job whose every dependency has ended
		var forever int
		db.QueryRow(`select count(*) from borgo_jobs j where j.waiting = 1 and not exists (
		    select 1 from borgo_job_deps d join borgo_jobs a on a.id = d.after_id where d.job_id = j.id and a.state in ('ready', 'running'))`).Scan(&forever)
		if forever != 0 {
			t.Fatalf("%d jobs wait for nothing that can still end", forever)
		}
		// a non-waiting ready/running/done job with rows left = ran or can run with unmet deps
		var wrong int
		db.QueryRow(`select count(*) from borgo_jobs j where j.waiting = 0 and j.state <> 'dead' and exists (select 1 from borgo_job_deps d where d.job_id = j.id)`).Scan(&wrong)
		if wrong != 0 {
			t.Fatalf("%d jobs not waiting and not dead still have rows of what they wait for", wrong)
		}
	})
}

// the row of a job that is waited for is not held by whoever enqueues after
// it: with that transaction open, the job ends when its run does, other kinds
// are claimed, and at the commit the dependant runs - with no reaper to help
func TestAnOpenEnqueueHoldsUpOnlyItsOwnJob(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Reap = time.Second
		inRun, goOn := make(chan struct{}), make(chan struct{})
		var once sync.Once
		release := func() { once.Do(func() { close(goOn) }) }
		var early, others atomic.Int32
		q.Register(jobs.Kind{Name: "dep", Attempts: 1, Run: func(context.Context, jobs.Job) error { close(inRun); <-goOn; return nil }})
		q.Register(jobs.Kind{Name: "other", Run: func(context.Context, jobs.Job) error { others.Add(1); return nil }})
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error {
			var s string
			db.QueryRow(`select state from borgo_jobs where kind = 'dep'`).Scan(&s)
			if s != "done" {
				early.Add(1)
			}
			return nil
		}})
		ctx := context.Background()
		dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
		start(t, q)
		t.Cleanup(release)
		<-inRun
		if b.name == "sqlite" {
			// one writer: an open transaction that has written holds every
			// other write, the end of a run included, whatever this package
			// does. What is held to here is the order, and that nothing is lost
			tx, _ := db.Begin()
			after, _, err := q.EnqueueAfter(ctx, tx, "after", "a", "", jobs.After{Jobs: []int64{dep}})
			if err != nil {
				t.Fatal(err)
			}
			release()
			time.Sleep(200 * time.Millisecond)
			tx.Commit()
			eventually(t, "the dependant runs with no reaper", func() bool { return stateOf(t, q, after) == jobs.StateDone })
			if early.Load() != 0 || stateOf(t, q, dep) != jobs.StateDone {
				t.Fatal("early, or the dependency is not done")
			}
			return
		}
		tx, _ := db.Begin()
		after, _, err := q.EnqueueAfter(ctx, tx, "after", "a", "", jobs.After{Jobs: []int64{dep}})
		if err != nil {
			t.Fatal(err)
		}
		release()
		// the run has succeeded: it is written, the enqueuer's transaction open or not
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			var s string
			db.QueryRow(`select state from borgo_jobs where id = $1`, dep).Scan(&s)
			if s == "done" {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("the dependency is %s ten seconds after its run succeeded: the open enqueue holds it", s)
			}
		}
		q.Enqueue(ctx, db, "other", "o", "")
		eventually(t, "another kind is run meanwhile", func() bool { return others.Load() == 1 })
		var visible int
		db.QueryRow(`select count(*) from borgo_jobs where id = $1`, after).Scan(&visible)
		if visible != 0 {
			t.Fatal("the dependant is seen before its transaction commits")
		}
		tx.Commit()
		// the end of the dependency and the commit saw nothing of each other:
		// the next pass over the jobs that wait does
		eventually(t, "the dependant runs at the next pass", func() bool { return stateOf(t, q, after) == jobs.StateDone })
		if early.Load() != 0 {
			t.Fatal("early")
		}
	})
}

// the other order, held open on two connections: the dependency dies while
// the enqueue after it is open, and the dependant is cancelled by the pass
// that follows the commit, a Reap away at most
func TestADependencyThatDiesDuringAnOpenEnqueueCancelsAtTheNextPass(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if b.name == "sqlite" {
			t.Skip("one writer: the two cannot be open together")
		}
		db := withJobs(t, b)
		q := quick(db, b)
		q.Reap = time.Second
		inRun, goOn := make(chan struct{}), make(chan struct{})
		var once sync.Once
		release := func() { once.Do(func() { close(goOn) }) }
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "dep", Attempts: 1, Run: func(context.Context, jobs.Job) error { close(inRun); <-goOn; return errors.New("no") }})
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		ctx := context.Background()
		dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
		start(t, q)
		t.Cleanup(release)
		<-inRun
		tx, _ := db.Begin()
		after, _, err := q.EnqueueAfter(ctx, tx, "after", "a", "", jobs.After{Jobs: []int64{dep}})
		if err != nil {
			t.Fatal(err)
		}
		release()
		eventually(t, "the dependency is dead", func() bool { return stateOf(t, q, dep) == jobs.StateDead })
		tx.Commit()
		eventually(t, "the dependant is cancelled by the next pass", func() bool { return stateOf(t, q, after) == jobs.StateDead })
		if ran.Load() != 0 {
			t.Fatal("it ran")
		}
	})
}

// a row another transaction holds stops the reaper's statement, not the queue:
// the other kinds go on being claimed
func TestALockedRowDoesNotStopTheClaims(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	q := quick(db, b)
	var others atomic.Int32
	q.Register(jobs.Kind{Name: "held", Run: ok})
	q.Register(jobs.Kind{Name: "other", Run: func(context.Context, jobs.Job) error { others.Add(1); return nil }})
	ctx := context.Background()
	// what a dead process left running, its hold run out: the reaper's to give back
	if _, err := db.Exec(`insert into borgo_jobs (kind, key, state, attempts, claim, locked_until) values ('held', 'h', 'running', 1, 'theirs', now() - interval '1 minute')`); err != nil {
		t.Fatal(err)
	}
	tx, _ := db.Begin()
	defer tx.Rollback()
	if _, err := tx.Exec(`select id from borgo_jobs where kind = 'held' for update`); err != nil {
		t.Fatal(err)
	}
	start(t, q)
	time.Sleep(300 * time.Millisecond)
	for i := 0; i < 5; i++ {
		q.Enqueue(ctx, db, "other", strconv.Itoa(i), "")
		time.Sleep(100 * time.Millisecond)
	}
	for deadline := time.Now().Add(30 * time.Second); others.Load() != 5; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%d of 5 jobs of another kind ran while a row the reaper wants was held: the loop is stopped", others.Load())
		}
	}
	tx.Rollback()
	eventually(t, "the held job is given back and run", func() bool { return read(t, b, db, "held", "h").state == "done" })
}

// a long chain cancelled at its head: the call returns, the queue goes on
// claiming, and the chain is cancelled to its end by later passes
func TestALongCascadeDoesNotHoldUpTheQueue(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var others atomic.Int32
		q.Register(jobs.Kind{Name: "step", Run: ok})
		q.Register(jobs.Kind{Name: "other", Run: func(context.Context, jobs.Job) error { others.Add(1); return nil }})
		ctx := context.Background()
		const n = 1500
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
		// the head is another process's, running: nothing here moves the chain yet
		tx.Exec(b.q(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = `+b.ago(-time.Hour)+` where id = $1`), head)
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		machine := stallsOf(t, b, db)
		start(t, q)
		// ready, and due in an hour: due now, the queue at times had claimed it
		// before the Cancel below, which then has nothing to cancel
		db.Exec(b.q(`update borgo_jobs set state = 'ready', claim = null, locked_until = null, run_at = `+b.ago(-time.Hour)+` where id = $1`), head)
		t0 := time.Now()
		if done, err := q.Cancel(ctx, head); !done || err != nil {
			t.Fatal(done, err)
		}
		// a second down the chain and the settle it is at; under the race
		// detector that one alone was seen to take most of another
		atMost := 2 * time.Second
		if b.name == "sqlite" {
			atMost = 5 * time.Second // nothing says there when the disk stood still
		}
		if raceOn {
			atMost = 10 * time.Second
		}
		if took := machine.without(t0); took > atMost {
			t.Fatalf("Cancel of the head of a chain of %d returned after %v", n, took)
		}
		// while the cascade goes on, a job of another kind is run as at any other
		// time. On SQLite it takes its turn at the file between two settles:
		// 237 ms was the longest of 1,600 waits measured. The race detector makes
		// a settle some thirty times slower, and the turn as much rarer: what is
		// held to there is that the job is run, and long before the chain is over
		patience := time.Second
		if b.name == "sqlite" {
			patience = 5 * time.Second // the disk may stand still for a second or two
		}
		if raceOn {
			patience = 10 * time.Second
		}
		for i := 0; i < 5 && count(db, "state = 'dead'") < n-1; i++ {
			before := others.Load()
			t1 := time.Now()
			q.Enqueue(ctx, db, "other", strconv.Itoa(i), "")
			for others.Load() == before {
				if machine.without(t1) > patience {
					t.Fatalf("a job of another kind waited more than %v during the cascade (%d dead of %d)", patience, count(db, "state = 'dead'"), n-1)
				}
				time.Sleep(5 * time.Millisecond)
			}
		}
		// how long the whole chain takes is not what is held to: under the race
		// detector on postgres it is some ten milliseconds a job, and on sqlite
		// with the machine at other work a hundred. That it goes on is
		dead, moved := count(db, "state = 'dead'"), time.Now()
		for dead != n-1 {
			time.Sleep(50 * time.Millisecond)
			if now := count(db, "state = 'dead'"); now != dead {
				dead, moved = now, time.Now()
			}
			if time.Since(moved) > 30*time.Second {
				t.Fatalf("the chain is not cancelled to its end: %d dead of %d, and none in thirty seconds", dead, n-1)
			}
		}
		if w := count(db, "waiting = 1"); w != 0 {
			t.Fatalf("%d left waiting", w)
		}
	})
}

// the time that does not come is the table's business: no answer shows it
func TestNoAnswerShowsTheYear9999(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Run: ok})
		ctx := context.Background()
		long := strings.Repeat("k", 300) + "\x07\n\tend"
		dep, _, _ := q.EnqueueAfter(ctx, nil, "step", long, "", jobs.After{})
		after, _, _ := q.EnqueueAfter(ctx, nil, "step", "after", "", jobs.After{Jobs: []int64{dep}})
		waits, _, _ := q.EnqueueAfter(ctx, nil, "step", "waits", "", jobs.After{Jobs: []int64{after}})
		db.Exec(b.q(`update borgo_jobs set state = 'dead', finished_at = `+b.ago(0)+` where id = $1`), dep)
		if done, err := q.Retry(ctx, dep); !done || err != nil {
			t.Fatal(done, err)
		}
		if done, err := q.Cancel(ctx, dep); !done || err != nil {
			t.Fatal(done, err)
		}
		for _, id := range []int64{after, waits} {
			d, _, err := q.Get(ctx, id)
			if err != nil || d.State != jobs.StateDead {
				t.Fatalf("job %d: %+v %v", id, d, err)
			}
			if d.RunAt.Year() > 3000 {
				t.Errorf("job %d, cancelled, is shown due in %d", id, d.RunAt.Year())
			}
		}
		page, _ := q.List(ctx, jobs.ListOptions{})
		for _, j := range page.Jobs {
			if j.RunAt.Year() > 3000 {
				t.Errorf("job %d (%s) is listed due in %d", j.ID, j.State, j.RunAt.Year())
			}
		}
		// the reason says what the operator can do, and is no longer than an error is
		gone, _, _ := q.EnqueueAfter(ctx, nil, "step", "g", "", jobs.After{})
		last, _, _ := q.EnqueueAfter(ctx, nil, "step", "last", "", jobs.After{Jobs: []int64{gone}})
		db.Exec(b.q(`update borgo_jobs set state = 'dead', key = $2 where id = $1`), gone, long)
		q.Retry(ctx, last)
		db.Exec(b.q(`update borgo_jobs set state = 'dead' where id = $1`), last)
		q.Retry(ctx, last)
		r := read(t, b, db, "step", "last")
		if r.state != "dead" || len(r.lastError) > 400 || strings.ContainsAny(r.lastError, "\x07\n\t") || !strings.Contains(r.lastError, "kkkk") {
			t.Errorf("cancelled for a job with a long key: %d bytes: %q", len(r.lastError), r.lastError)
		}
		q.Discard(ctx, gone)
		q.Retry(ctx, last)
		if r := read(t, b, db, "step", "last"); r.state != "dead" || !strings.Contains(r.lastError, "discard it and enqueue it again") {
			t.Errorf("cancelled for a job that is gone: %+v", r)
		}
	})
}

func TestAStepOfAGraphWaitsForSixtyFourAtMost(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Run: ok})
		steps := []jobs.Step{{Name: "last", Kind: "step", Key: "last"}}
		for i := 0; i < 65; i++ {
			name := strconv.Itoa(i)
			steps = append(steps, jobs.Step{Name: name, Kind: "step", Key: name})
			steps[0].After = append(steps[0].After, name)
		}
		if _, err := q.EnqueueGraph(context.Background(), nil, steps); err == nil || !strings.Contains(err.Error(), "64") {
			t.Fatalf("a step after 65 others: %v", err)
		}
		if n := count(db, "1 = 1"); n != 0 {
			t.Fatalf("%d rows written", n)
		}
		steps[0].After = steps[0].After[:64]
		if _, err := q.EnqueueGraph(context.Background(), nil, steps); err != nil {
			t.Fatal(err)
		}
		// a key already taken: the job that has it does not come to wait for these
		first, _, _ := q.EnqueueAfter(context.Background(), nil, "step", "first", "", jobs.After{})
		id, fresh, err := q.EnqueueAfter(context.Background(), nil, "step", "0", "", jobs.After{Jobs: []int64{first}})
		if err != nil || fresh || stateOf(t, q, id) != jobs.StateReady {
			t.Fatalf("%d %v %v", id, fresh, err)
		}
	})
}

// a process is killed after it wrote that a job was done and before what
// waited for it was let go; a queue in another process lets it go
func TestAProcessKilledBeforeTheReleaseLosesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "dep", Run: ok})
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		ctx := context.Background()
		dep, _, _ := q.EnqueueAfter(ctx, nil, "dep", "d", "", jobs.After{})
		after, _, err := q.EnqueueAfter(ctx, nil, "after", "a", "", jobs.After{Jobs: []int64{dep}})
		if err != nil {
			t.Fatal(err)
		}
		var where string
		var release func()
		if b.name == "sqlite" {
			var seq int
			var name string
			if err := db.QueryRow(`pragma database_list`).Scan(&seq, &name, &where); err != nil {
				t.Fatal(err)
			}
			// sqlite has no row to hold: the statement that begins the settle of
			// the dependant is refused instead, so the process is killed with the
			// dependency done and the dependant not let go
			if _, err := db.Exec(fmt.Sprintf(`create trigger hold before update on borgo_jobs when old.id = %d and old.waiting = 1 begin select raise(abort, 'held by the test'); end`, after)); err != nil {
				t.Fatal(err)
			}
			release = func() { db.Exec(`drop trigger hold`) }
		} else {
			var schema string
			if err := db.QueryRow(`select current_schema()`).Scan(&schema); err != nil {
				t.Fatal(err)
			}
			u, _ := url.Parse(os.Getenv("DATABASE_URL"))
			query := u.Query()
			query.Set("search_path", schema)
			u.RawQuery = query.Encode()
			where = u.String()
			// the dependant's row is held: the settle of the other process
			// stops in the middle, its transaction open
			tx, _ := db.Begin()
			if _, err := tx.Exec(`select id from borgo_jobs where id = $1 for update`, after); err != nil {
				t.Fatal(err)
			}
			release = func() { tx.Rollback() }
		}
		child := exec.Command(os.Args[0], "-test.run=^TestTheProcessThatIsKilled$")
		child.Env = append(os.Environ(), "BORGO_KILLED_BACKEND="+b.name, "BORGO_KILLED_DB="+where)
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		killed := false
		defer func() {
			if !killed {
				child.Process.Kill()
				child.Wait()
			}
		}()
		eventually(t, "the other process ends the dependency", func() bool { return read(t, b, db, "dep", "d").state == "done" })
		// long enough for it to have begun to settle what waits
		time.Sleep(400 * time.Millisecond)
		if s := stateOf(t, q, after); s != jobs.StateWaiting {
			t.Fatalf("the dependant is %s while its settle is held", s)
		}
		child.Process.Kill()
		child.Wait()
		killed = true
		release()
		time.Sleep(200 * time.Millisecond)
		if s := stateOf(t, q, after); s != jobs.StateWaiting || ran.Load() != 0 {
			t.Fatalf("after the kill the dependant is %s, ran %d", s, ran.Load())
		}
		start(t, q)
		eventually(t, "a queue of another process lets the dependant go", func() bool { return stateOf(t, q, after) == jobs.StateDone })
		if ran.Load() != 1 {
			t.Fatalf("ran %d times", ran.Load())
		}
	})
}

// not a test: the process TestAProcessKilledBeforeTheReleaseLosesNothing
// starts and kills. It runs the dependency and nothing else, with a reaper
// that never passes
func TestTheProcessThatIsKilled(t *testing.T) {
	where := os.Getenv("BORGO_KILLED_DB")
	if where == "" {
		t.Skip("started by another test only")
	}
	b, driver := sqliteBackend, "sqlite"
	if os.Getenv("BORGO_KILLED_BACKEND") == "postgres" {
		b, driver = postgresBackend, "pgx"
	} else {
		where = "file:" + where + "?_pragma=busy_timeout(10000)"
	}
	db, err := sql.Open(driver, where)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(5)
	q := quick(db, b)
	q.Reap = time.Hour
	q.Register(jobs.Kind{Name: "dep", Run: ok})
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Minute)
}

// what the claim's refusal of a job with a row of what it waits for costs:
// the jobs are still found by the index of the due, and each is looked up in
// borgo_job_deps by its primary key - no read of either table
func TestTheClaimLooksUpWhatIsWaitedForByItsKey(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		for i := 0; i < 2000; i++ {
			if _, err := db.Exec(b.q(`insert into borgo_jobs (kind, key) values ('mail', $1)`), strconv.Itoa(i)); err != nil {
				t.Fatal(err)
			}
		}
		db.Exec(`insert into borgo_job_deps (job_id, after_id) select id, id + 1 from borgo_jobs where id % 2 = 0`)
		db.Exec(`analyze`)
		// the claim as package jobs sends it, but for what it sets
		inner := `update borgo_jobs set claim = 'c' where id in (select id from borgo_jobs where state = 'ready' and kind = 'mail'
		        and run_at <= ` + b.ago(0) + ` and waiting = 0 order by run_at, id limit 4)
		    and not exists (select 1 from borgo_job_deps d where d.job_id = borgo_jobs.id)`
		explain := `explain `
		if b.name == "sqlite" {
			explain = `explain query plan `
		}
		rows, err := db.Query(explain + inner)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var plan []string
		for rows.Next() {
			cols, _ := rows.Columns()
			vals := make([]any, len(cols))
			for i := range vals {
				vals[i] = new(any)
			}
			rows.Scan(vals...)
			plan = append(plan, fmt.Sprint(*(vals[len(vals)-1].(*any))))
		}
		whole := strings.Join(plan, "\n")
		t.Logf("%s:\n%s", b.name, whole)
		byKey := "borgo_job_deps_pkey"
		if b.name == "sqlite" {
			byKey = "sqlite_autoindex_borgo_job_deps_1 (job_id=?)"
		}
		if !strings.Contains(whole, "borgo_jobs_due") || !strings.Contains(whole, byKey) || strings.Contains(whole, "Seq Scan on borgo_job_deps") || strings.Contains(whole, "SCAN d") {
			t.Errorf("the claim does not go by the index of the due and the key of borgo_job_deps:\n%s", whole)
		}
	})
}
