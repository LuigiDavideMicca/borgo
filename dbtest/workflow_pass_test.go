package dbtest

import (
	"context"
	"database/sql"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// a pass that takes twenty-five Reaps: thirty seconds of it on each engine.
// One pass at a time, whatever falls due meanwhile; no goroutine and no
// memory kept for the Reaps that came due during it; and Stop does not wait
// for more than the statement in hand
func TestAPassLongerThanAReapPilesNothingUp(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := rvdb(t, b)
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		rvfill(t, db, b, 50, rvheld(t, db, b, other, "blocker"))
		f, over := flakyOver(t, b, db)
		over.SetMaxOpenConns(15)
		var passes, inPass, most atomic.Int32
		var busy atomic.Int64 // what the passes took, in all
		f.mu.Lock()
		f.asked = func(query string) {
			if !strings.Contains(query, "waiting = 1 and id >") {
				return
			}
			passes.Add(1)
			if n := inPass.Add(1); n > most.Load() {
				most.Store(n)
			}
			at := time.Now()
			time.Sleep(500 * time.Millisecond)
			busy.Add(int64(time.Since(at)))
			inPass.Add(-1)
		}
		f.mu.Unlock()
		q := quick(over, b)
		q.Poll = 5 * time.Millisecond
		q.Reap = 20 * time.Millisecond
		q.Register(jobs.Kind{Name: "after", Run: rvok})
		if err := q.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		stopped := false
		t.Cleanup(func() {
			if !stopped {
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				q.Stop(ctx)
			}
		})
		heap := func() uint64 {
			runtime.GC()
			var m runtime.MemStats
			runtime.ReadMemStats(&m)
			return m.HeapAlloc
		}
		time.Sleep(3 * time.Second)
		g0, h0, p0, b0 := runtime.NumGoroutine(), heap(), passes.Load(), busy.Load()
		from := time.Now()
		const long = 30 * time.Second
		time.Sleep(long)
		p1, inPasses, whole := passes.Load(), time.Duration(busy.Load()-b0), time.Since(from)
		// what is on its way out at the moment of the count is not left behind
		g1, h1 := runtime.NumGoroutine(), heap()
		for range 50 {
			if g1 <= g0+20 && h1 <= h0+8<<20 {
				break
			}
			time.Sleep(100 * time.Millisecond)
			g1, h1 = runtime.NumGoroutine(), heap()
		}
		began := time.Now()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		q.Stop(ctx)
		cancel()
		stopped = true
		took := time.Since(began)
		t.Logf("%s: %d passes of 500 ms in %v with a Reap of 20 ms; goroutines %d then %d; heap %d KiB then %d KiB; Stop in %v",
			b.name, p1-p0, long, g0, g1, h0/1024, h1/1024, took.Round(time.Millisecond))
		if most.Load() > 1 {
			t.Errorf("%d passes at once", most.Load())
		}
		// one after the other with nothing between, and none for each Reap
		// (by the time there was a pass, which a slow machine stretches with the rest)
		if n := int(p1 - p0); inPasses < whole*2/3 || n > 62 {
			t.Errorf("%d passes of half a second, %v of %v", n, inPasses, whole)
		}
		// a connection of the pool may bring one of its own, and there are 15 at most:
		// one left by each Reap would be fifteen hundred
		if g1 > g0+20 {
			t.Errorf("goroutines went from %d to %d", g0, g1)
		}
		if h1 > h0+8<<20 {
			t.Errorf("the heap went from %d KiB to %d KiB", h0/1024, h1/1024)
		}
		if took > 8*time.Second {
			t.Errorf("Stop took %v with a pass of half a second in hand", took)
		}
	})
}

// a chain that leaves off every time - each settle of it is slow, and the
// pass that follows it up spends its ten seconds whole, pass after pass -
// does not keep the round from a job elsewhere that can run: the round has
// its own time, and its turn first
func TestAChainLeftOffDoesNotHoldTheRoundBack(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := rvdb(t, b)
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
		ctx := context.Background()
		// a job that will be able to run, older than the chain
		dx := rvheld(t, db, b, other, "dx")
		rvrawWaiting(t, db, b, "after", "older", dx, 0)
		// a chain of 1,500, each waiting for the one before, and its head
		head := rvheld(t, db, b, other, "head")
		const n = 1500
		var err error
		if b.name == "sqlite" {
			_, err = db.Exec(`with recursive c(g) as (select 1 union all select g + 1 from c where g < ?1)
			  insert into borgo_jobs (kind, key, waiting, run_at) select 'chain', 'c' || g, 1, `+rvnever(b)+` from c`, n)
		} else {
			_, err = db.Exec(`insert into borgo_jobs (kind, key, waiting, run_at) select 'chain', 'c' || g, 1, `+rvnever(b)+` from generate_series(1, $1) g`, n)
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`insert into borgo_job_deps (job_id, after_id) select id, id - 1 from borgo_jobs where kind = 'chain'`); err != nil {
			t.Fatal(err)
		}
		var first int64
		if err := db.QueryRow(`select min(id) from borgo_jobs where kind = 'chain'`).Scan(&first); err != nil || first != head+1 {
			t.Fatalf("the chain does not begin after its head: %d after %d, %v", first, head, err)
		}
		// and one newer than it: the round comes to the chain first
		dy := rvheld(t, db, b, other, "dy")
		rvrawWaiting(t, db, b, "after", "newer", dy, 0)
		f, over := flakyOver(t, b, db)
		over.SetMaxOpenConns(15)
		// the statement a settle begins with, forty milliseconds late
		f.set(func(query string) error {
			q := strings.Join(strings.Fields(query), " ")
			if strings.HasSuffix(q, "where id = $1 for update") || strings.HasSuffix(q, "set waiting = waiting where id = ?1") {
				time.Sleep(40 * time.Millisecond)
			}
			return nil
		}, nil)
		q := quick(over, b)
		q.Reap = 200 * time.Millisecond
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		q.Register(jobs.Kind{Name: "chain", Run: rvok})
		start(t, q)
		time.Sleep(300 * time.Millisecond)
		// the head dies with nobody told: sixty seconds of chain to cancel
		if _, err := db.Exec(b.q(`update borgo_jobs set state = 'dead', claim = null, locked_until = null, last_error = 'boom', finished_at = `+b.ago(0)+` where id = $1`), head); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the chain is being cancelled", func() bool { return count(db, `kind = 'chain' and state = 'dead'`) > 5 })
		began := time.Now()
		for _, id := range []int64{dx, dy} {
			if _, err := db.Exec(b.q(rvdone), id); err != nil {
				t.Fatal(err)
			}
		}
		// the pass in hand has ten seconds at most; the round is next
		for ran.Load() < 2 && time.Since(began) < 25*time.Second {
			time.Sleep(20 * time.Millisecond)
		}
		late, left := time.Since(began), count(db, `kind = 'chain' and waiting = 1`)
		t.Logf("%s: %d of the two jobs that could run ran within %v of the jobs they waited for being done, with %d of the chain still to cancel", b.name, ran.Load(), late.Round(10*time.Millisecond), left)
		if left == 0 {
			t.Fatal("the chain was over before the jobs ran: the test held nothing")
		}
		if ran.Load() < 2 || late > 14*time.Second {
			t.Errorf("held back %v by a chain that leaves off: more than the pass in hand and a Reap (older: %s, newer: %s)", late.Round(10*time.Millisecond),
				btstate(db, b, "after", "older"), btstate(db, b, "after", "newer"))
		}
		_ = ctx
	})
}

// a 1.x table upgraded, a 2.0 process that wrote a job after another and
// was stopped, the first of the two done since with nobody told: the process
// that starts next reads that a job waits before its first claim, and lets
// it go at Start, with no Reap to come
func TestAStartOnAnUpgradedTableWithJobsThatWaitLetsThemGo(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		db.SetMaxOpenConns(15)
		old := strings.Replace(b.jobsSchema, "    history      text not null default '',\n    waiting      integer not null default 0,\n", "", 1)
		if old == b.jobsSchema {
			t.Fatal("the schema has no history line to take out: this test no longer builds a 1.x table")
		}
		old = old[:strings.Index(old, "create index borgo_jobs_waiting")]
		if _, err := db.Exec(old); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`insert into borgo_jobs (kind, key, payload) values ('step', 'from-1x', 'x')`); err != nil {
			t.Fatal(err)
		}
		upgrade := jobs.SchemaUpgrade
		if b.name == "sqlite" {
			upgrade = jobs.SchemaUpgradeSQLite
		}
		if _, err := db.Exec(upgrade); err != nil {
			t.Fatal(err)
		}
		before := quick(db, b) // the 2.0 process before the restart: it enqueues, and is gone
		before.Register(jobs.Kind{Name: "step", Run: rvok})
		if _, err := before.EnqueueGraph(context.Background(), nil, []jobs.Step{
			{Name: "a", Kind: "step", Key: "a"},
			{Name: "b", Kind: "step", Key: "b", After: []string{"a"}},
			{Name: "c", Kind: "step", Key: "c", After: []string{"b"}},
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`update borgo_jobs set state = 'done', payload = '' where key = 'a'`); err != nil {
			t.Fatal(err)
		}
		q := quick(db, b)
		q.Reap = time.Hour
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "step", Concurrency: 2, Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		began := time.Now()
		start(t, q)
		for count(db, `state = 'done'`) != 4 && time.Since(began) < 30*time.Second {
			time.Sleep(10 * time.Millisecond)
		}
		t.Logf("%s: %d of 4 done %v after Start, %d runs", b.name, count(db, `state = 'done'`), time.Since(began).Round(10*time.Millisecond), ran.Load())
		if n := count(db, `state = 'done'`); n != 4 || ran.Load() != 3 {
			t.Errorf("%d of 4 done and %d runs of 3 thirty seconds after Start with a Reap of an hour: waiting=%d", n, ran.Load(), count(db, `waiting = 1`))
		}
	})
}

var _ *sql.DB
