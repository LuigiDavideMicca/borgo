package dbtest

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// Jobs that wait for other jobs, on both backends.

func ok(context.Context, jobs.Job) error { return nil }

func stateOf(t *testing.T, q *jobs.Queue, id int64) string {
	t.Helper()
	d, found, err := q.Get(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if !found {
		return "gone"
	}
	return d.State
}

func ids(steps []jobs.Enqueued) map[string]int64 {
	out := map[string]int64{}
	for _, s := range steps {
		out[s.Name] = s.ID
	}
	return out
}

// a diamond over three levels: a, then b and c, then d
func diamond(key string) []jobs.Step {
	return []jobs.Step{
		{Name: "d", Kind: "step", Key: key + "-d", After: []string{"b", "c"}},
		{Name: "b", Kind: "step", Key: key + "-b", After: []string{"a"}},
		{Name: "c", Kind: "step", Key: key + "-c", After: []string{"a"}},
		{Name: "a", Kind: "step", Key: key + "-a"},
	}
}

func TestAJobRunsOnlyAfterTheJobsItWaitsFor(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var mu sync.Mutex
		var order []string
		q.Register(jobs.Kind{Name: "step", Concurrency: 4, Run: func(_ context.Context, j jobs.Job) error {
			time.Sleep(10 * time.Millisecond)
			mu.Lock()
			order = append(order, strings.TrimPrefix(j.Key, "x-"))
			mu.Unlock()
			return nil
		}})
		ctx := context.Background()
		steps, err := q.EnqueueGraph(ctx, nil, diamond("x"))
		if err != nil {
			t.Fatal(err)
		}
		id := ids(steps)
		if len(steps) != 4 || steps[0].Name != "d" || !steps[0].Fresh || id["a"] == 0 || id["d"] == 0 {
			t.Fatalf("what was enqueued: %+v", steps)
		}
		// before anything runs: three wait, and say for what
		if got := counted(t, q); got["step/waiting"] != 3 || got["step/ready"] != 1 {
			t.Fatalf("counts: %v", got)
		}
		page, err := q.List(ctx, jobs.ListOptions{State: jobs.StateWaiting})
		if err != nil || len(page.Jobs) != 3 {
			t.Fatalf("the waiting: %+v %v", page, err)
		}
		for _, j := range page.Jobs {
			if j.ID == id["d"] && (len(j.WaitsFor) != 2 || j.WaitsFor[0] != id["b"] || j.WaitsFor[1] != id["c"]) {
				t.Fatalf("d waits for %v", j.WaitsFor)
			}
			if j.State != jobs.StateWaiting || len(j.WaitsFor) == 0 {
				t.Fatalf("a waiting job: %+v", j)
			}
		}
		// a job that waits is not one whose time has not come
		for _, state := range []string{jobs.StateScheduled, jobs.StateReady} {
			if p, _ := q.List(ctx, jobs.ListOptions{State: state}); len(p.Jobs) != map[string]int{jobs.StateScheduled: 0, jobs.StateReady: 1}[state] {
				t.Fatalf("%s: %+v", state, p.Jobs)
			}
		}
		d, _, err := q.Get(ctx, id["d"])
		if err != nil || len(d.After) != 2 || d.After[0].ID != id["b"] || d.After[0].Key != "x-b" || d.After[0].State != jobs.StateWaiting || d.State != jobs.StateWaiting {
			t.Fatalf("d: %+v %v", d, err)
		}
		if moved, err := q.RunNow(ctx, id["d"]); moved || err != nil {
			t.Fatalf("a waiting job was made due: %v %v", moved, err)
		}
		start(t, q)
		eventually(t, "the four are done", func() bool { return count(db, "state = 'done'") == 4 })
		mu.Lock()
		got := strings.Join(order, " ")
		mu.Unlock()
		if got != "a b c d" && got != "a c b d" {
			t.Fatalf("ran in the order %s", got)
		}
		if n := countDeps(db); n != 0 {
			t.Fatalf("%d rows of what is waited for are left", n)
		}
		if d, _, _ := q.Get(ctx, id["d"]); len(d.After) != 0 || d.State != jobs.StateDone {
			t.Fatalf("d when done: %+v", d)
		}
	})
}

func countDeps(db *sql.DB) int {
	var n int
	db.QueryRow(`select count(*) from borgo_job_deps`).Scan(&n)
	return n
}

// a settle reads the table more than once, and what a job waits for can die
// in between. Here the first of those statements is held a while after it has
// read, so that it does: a job that runs anyway is let go all the same
func TestAJobThatRunsAnywayIsNotCancelledForOneThatDiesWhileItIsSettled(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if b.name != "postgres" {
			t.Skip("sqlite writes one transaction at a time: nothing dies inside another")
		}
		db := withJobs(t, b)
		for _, s := range []string{
			`create function held() returns trigger language plpgsql as 'begin perform pg_sleep(0.6); return null; end'`,
			`create trigger held after delete on borgo_job_deps for each statement execute function held()`,
		} {
			if _, err := db.Exec(s); err != nil {
				t.Fatal(err)
			}
		}
		q := quick(db, b)
		first := make(chan struct{})
		q.Register(jobs.Kind{Name: "step", Concurrency: 4, Attempts: 1, Run: func(_ context.Context, j jobs.Job) error {
			switch j.Key {
			case "resize":
				close(first)
			case "scan":
				// dies while tidy is settled for the first
				<-first
				time.Sleep(200 * time.Millisecond)
			default:
				return nil
			}
			return errors.New("no such file")
		}})
		if _, err := q.EnqueueGraph(context.Background(), nil, []jobs.Step{
			{Name: "resize", Kind: "step", Key: "resize"},
			{Name: "scan", Kind: "step", Key: "scan"},
			{Name: "tidy", Kind: "step", Key: "tidy", After: []string{"resize", "scan"}, IfFailed: jobs.RunAnyway},
		}); err != nil {
			t.Fatal(err)
		}
		start(t, q)
		eventually(t, "tidy is over", func() bool { s := read(t, b, db, "step", "tidy").state; return s == "done" || s == "dead" })
		if r := read(t, b, db, "step", "tidy"); r.state != "done" {
			t.Errorf("tidy: %+v", r)
		}
	})
}

func TestTheDependantsOfAJobThatDiesAreCancelledAndSayWhy(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var ran sync.Map
		q.Register(jobs.Kind{Name: "step", Concurrency: 4, Attempts: 2, Backoff: time.Millisecond, MaxBackoff: time.Millisecond, Run: func(_ context.Context, j jobs.Job) error {
			ran.Store(j.Key, true)
			if j.Key == "resize" {
				return errors.New("no such file")
			}
			return nil
		}})
		ctx := context.Background()
		steps, err := q.EnqueueGraph(ctx, nil, []jobs.Step{
			{Name: "resize", Kind: "step", Key: "resize"},
			{Name: "scan", Kind: "step", Key: "scan"},
			{Name: "publish", Kind: "step", Key: "publish", After: []string{"resize", "scan"}},
			{Name: "announce", Kind: "step", Key: "announce", After: []string{"publish"}},
			{Name: "tidy", Kind: "step", Key: "tidy", After: []string{"announce", "resize"}, IfFailed: jobs.RunAnyway},
		})
		if err != nil {
			t.Fatal(err)
		}
		id := ids(steps)
		start(t, q)
		eventually(t, "tidy has run", func() bool {
			return read(t, b, db, "step", "tidy").state == "done" && read(t, b, db, "step", "scan").state == "done"
		})
		for _, key := range []string{"publish", "announce"} {
			if _, did := ran.Load(key); did {
				t.Errorf("%s ran after a job it waited for had failed", key)
			}
		}
		publish := read(t, b, db, "step", "publish")
		want := fmt.Sprintf("not run: the job it waited for, step resize (job %d), failed", id["resize"])
		if publish.state != "dead" || publish.lastError != want || publish.attempts != 0 {
			t.Fatalf("publish: %+v", publish)
		}
		announce := read(t, b, db, "step", "announce")
		if announce.state != "dead" || !strings.Contains(announce.lastError, fmt.Sprintf("step publish (job %d)", id["publish"])) {
			t.Fatalf("announce: %+v", announce)
		}
		if got := counted(t, q); got["step/waiting"] != 0 || got["step/dead"] != 3 || got["step/done"] != 2 {
			t.Fatalf("counts: %v", got)
		}
		// what a cancelled job waited for is still said
		d, _, _ := q.Get(ctx, id["publish"])
		if len(d.After) != 1 || d.After[0].ID != id["resize"] || d.After[0].State != jobs.StateDead {
			t.Fatalf("publish waited for: %+v", d.After)
		}

		// retried alone, the dependant is cancelled again: it still waits for a dead job
		if done, err := q.Retry(ctx, id["publish"]); !done || err != nil {
			t.Fatalf("retry: %v %v", done, err)
		}
		if s := stateOf(t, q, id["publish"]); s != jobs.StateDead {
			t.Fatalf("publish retried alone is %s", s)
		}
		if _, did := ran.Load("publish"); did {
			t.Fatal("publish ran on a retry, its dependency still dead")
		}
		// the dependency first, made to work, and then the dependants: each runs
		db.Exec(`update borgo_jobs set key = 'resize-fixed' where key = 'resize'`)
		if done, err := q.Retry(ctx, id["resize"]); !done || err != nil {
			t.Fatalf("retry of the dependency: %v %v", done, err)
		}
		eventually(t, "resize is done", func() bool { return stateOf(t, q, id["resize"]) == jobs.StateDone })
		if s := stateOf(t, q, id["publish"]); s != jobs.StateDead {
			t.Fatalf("publish came back by itself: %s", s)
		}
		q.Retry(ctx, id["publish"])
		eventually(t, "publish is done", func() bool { return stateOf(t, q, id["publish"]) == jobs.StateDone })
		if s := stateOf(t, q, id["announce"]); s != jobs.StateDead {
			t.Fatalf("announce: %s", s)
		}
		q.Retry(ctx, id["announce"])
		eventually(t, "announce is done", func() bool { return stateOf(t, q, id["announce"]) == jobs.StateDone })
	})
}

func TestCancelOfAJobOthersWaitForSettlesThem(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Run: ok})
		ctx := context.Background()
		first, fresh, err := q.EnqueueAfter(ctx, nil, "step", "first", "", jobs.After{})
		if err != nil || !fresh || first == 0 {
			t.Fatalf("%d %v %v", first, fresh, err)
		}
		strict, _, err := q.EnqueueAfter(ctx, nil, "step", "strict", "", jobs.After{Jobs: []int64{first}})
		if err != nil {
			t.Fatal(err)
		}
		lenient, _, err := q.EnqueueAfter(ctx, nil, "step", "lenient", "", jobs.After{Jobs: []int64{first, first}, IfFailed: jobs.RunAnyway})
		if err != nil {
			t.Fatal(err)
		}
		last, _, _ := q.EnqueueAfter(ctx, nil, "step", "last", "", jobs.After{Jobs: []int64{strict}})
		if s := stateOf(t, q, lenient); s != jobs.StateWaiting {
			t.Fatalf("lenient is %s", s)
		}
		// a waiting job is cancelled like another, and what it waited for goes with it
		gone, _, _ := q.EnqueueAfter(ctx, nil, "step", "gone", "", jobs.After{Jobs: []int64{first}})
		if done, err := q.Cancel(ctx, gone); !done || err != nil {
			t.Fatalf("cancel of a waiting job: %v %v", done, err)
		}
		if n := countDeps(db); n != 3 {
			t.Fatalf("%d rows of what is waited for, of 3", n)
		}
		if done, err := q.Cancel(ctx, first); !done || err != nil {
			t.Fatalf("cancel: %v %v", done, err)
		}
		r := read(t, b, db, "step", "strict")
		if r.state != "dead" || !strings.HasPrefix(r.lastError, fmt.Sprintf("not run: the job it waited for (job %d) was no longer there to be checked - cancelled, deleted, or swept; ", first)) {
			t.Fatalf("strict: %+v", r)
		}
		if s := stateOf(t, q, last); s != jobs.StateDead {
			t.Fatalf("last, which waited for strict, is %s", s)
		}
		if s := stateOf(t, q, lenient); s != jobs.StateReady {
			t.Fatalf("lenient is %s", s)
		}
		// the key of the cancelled job is free again
		if _, fresh, _ := q.EnqueueAfter(ctx, nil, "step", "first", "", jobs.After{}); !fresh {
			t.Fatal("the key of a cancelled job was still taken")
		}
	})
}

// the process that ran the dependency wrote that it was done and died before
// it settled what waited: the dependant is not lost, and was never run early
func TestACrashBetweenDoneAndTheReleaseLosesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "after", Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		// a kind this process does not run: its jobs are another process's
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "elsewhere", Run: ok})
		ctx := context.Background()
		dep, _, err := other.EnqueueAfter(ctx, nil, "elsewhere", "dep", "", jobs.After{})
		if err != nil {
			t.Fatal(err)
		}
		dep2, _, _ := other.EnqueueAfter(ctx, nil, "elsewhere", "dep2", "", jobs.After{})
		tx, _ := db.Begin()
		if _, _, err := q.EnqueueAfter(ctx, tx, "after", "it", "", jobs.After{Jobs: []int64{dep, dep2}}); err != nil {
			t.Fatal(err)
		}
		tx.Commit()
		start(t, q)
		// claimed and running elsewhere: nothing here may run the dependant,
		// however many times the table is looked at and the reaper passes
		db.Exec(b.q(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = `+b.ago(-time.Hour)+` where id in ($1, $2)`), dep, dep2)
		time.Sleep(300 * time.Millisecond)
		if ran.Load() != 0 {
			t.Fatal("ran while what it waited for was running")
		}
		// the statement that ends a run, and then nothing: the process is gone
		done := `update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null where id = $1 and claim = 'theirs'`
		db.Exec(b.q(done), dep)
		time.Sleep(300 * time.Millisecond)
		if ran.Load() != 0 || read(t, b, db, "after", "it").state != "ready" {
			t.Fatal("ran with one of the two it waited for still running")
		}
		db.Exec(b.q(done), dep2)
		eventually(t, "the dependant is run by the next pass of the reaper", func() bool { return read(t, b, db, "after", "it").state == "done" })
		if ran.Load() != 1 {
			t.Fatalf("ran %d times", ran.Load())
		}
	})
}

// a process that died on the last attempt of a job others wait for: the
// reaper declares it dead, and settles what waited
func TestTheDependantsOfAJobTheReaperBuriesAreCancelled(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Attempts: 1, Run: ok})
		ctx := context.Background()
		dep, _, _ := q.EnqueueAfter(ctx, nil, "step", "dep", "", jobs.After{})
		after, _, _ := q.EnqueueAfter(ctx, nil, "step", "after", "", jobs.After{Jobs: []int64{dep}})
		db.Exec(b.q(`update borgo_jobs set state = 'running', attempts = 1, claim = 'theirs', locked_until = `+b.ago(time.Minute)+` where id = $1`), dep)
		start(t, q)
		eventually(t, "the dependant is dead", func() bool { return stateOf(t, q, after) == jobs.StateDead })
		if r := read(t, b, db, "step", "after"); !strings.Contains(r.lastError, "step dep") || r.attempts != 0 {
			t.Fatalf("%+v", r)
		}
	})
}

// several processes, several workers each, runs that fail and are retried:
// every run of a dependant reads the table and finds what it waited for done
func TestSeveralQueuesNeverRunADependantEarly(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		const graphs = 12
		var early, runs atomic.Int32
		var failed sync.Map
		run := func(_ context.Context, j jobs.Job) error {
			runs.Add(1)
			var deps []string
			switch j.Key[len(j.Key)-1] {
			case 'b', 'c':
				deps = []string{"a"}
			case 'd':
				deps = []string{"b", "c"}
			}
			for _, dep := range deps {
				var state string
				if err := db.QueryRow(b.q(`select state from borgo_jobs where kind = 'step' and key = $1`), j.Key[:len(j.Key)-1]+dep).Scan(&state); err != nil || state != "done" {
					early.Add(1)
				}
			}
			// each job fails its first run
			if _, did := failed.LoadOrStore(j.Key, true); !did {
				return errors.New("not yet")
			}
			return nil
		}
		var queues []*jobs.Queue
		for i := 0; i < 3; i++ {
			q := quick(db, b)
			q.Register(jobs.Kind{Name: "step", Concurrency: 4, Attempts: 3, Backoff: time.Millisecond, MaxBackoff: 2 * time.Millisecond, Run: run})
			start(t, q)
			queues = append(queues, q)
		}
		var wg sync.WaitGroup
		for g := 0; g < graphs; g++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := queues[g%3].EnqueueGraph(context.Background(), nil, diamond("g"+strconv.Itoa(g))); err != nil {
					t.Errorf("graph %d: %v", g, err)
				}
			}()
		}
		wg.Wait()
		eventually(t, "every job is done", func() bool { return count(db, "state = 'done'") == graphs*4 })
		if early.Load() != 0 {
			t.Fatalf("%d runs began before what they waited for was done", early.Load())
		}
		if runs.Load() != graphs*4*2 {
			t.Fatalf("%d runs of %d", runs.Load(), graphs*4*2)
		}
		if n := countDeps(db); n != 0 {
			t.Fatalf("%d rows of what is waited for are left", n)
		}
	})
}

func TestAGraphIsWrittenWholeOrNotAtAllAndNoCycleIsTaken(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Run: ok})
		ctx := context.Background()
		refused := map[string][]jobs.Step{
			"a cycle": {
				{Name: "a", Kind: "step", Key: "a", After: []string{"c"}},
				{Name: "b", Kind: "step", Key: "b", After: []string{"a"}},
				{Name: "c", Kind: "step", Key: "c", After: []string{"b"}},
			},
			"a step after itself":  {{Name: "a", Kind: "step", Key: "a", After: []string{"a"}}},
			"a name nobody has":    {{Name: "a", Kind: "step", Key: "a", After: []string{"z"}}},
			"a name twice":         {{Name: "a", Kind: "step", Key: "a"}, {Name: "a", Kind: "step", Key: "a2"}},
			"a kind nobody runs":   {{Name: "a", Kind: "step", Key: "a"}, {Name: "b", Kind: "nobody", Key: "b", After: []string{"a"}}},
			"a step with no key":   {{Name: "a", Kind: "step", Key: "a"}, {Name: "b", Kind: "step", After: []string{"a"}}},
			"a step with no name":  {{Kind: "step", Key: "a"}},
			"one key for two jobs": {{Name: "a", Kind: "step", Key: "a"}, {Name: "b", Kind: "step", Key: "a", After: []string{"a"}}},
		}
		for what, steps := range refused {
			if _, err := q.EnqueueGraph(ctx, nil, steps); err == nil {
				t.Errorf("%s was taken", what)
			} else if strings.Contains(what, "itself") || what == "a cycle" {
				if !errors.Is(err, jobs.ErrCycle) {
					t.Errorf("%s: %v", what, err)
				}
			}
		}
		if _, err := q.EnqueueGraph(ctx, nil, []jobs.Step{{Name: "b", Kind: "nobody", Key: "b"}}); !errors.Is(err, jobs.ErrUnknownKind) {
			t.Errorf("an unknown kind: %v", err)
		}
		if _, _, err := q.EnqueueAfter(ctx, nil, "step", "orphan", "", jobs.After{Jobs: []int64{4242}}); !errors.Is(err, jobs.ErrNoSuchJob) {
			t.Errorf("after a job that does not exist: %v", err)
		}
		if _, _, err := q.EnqueueAfter(ctx, nil, "step", "orphan", "", jobs.After{Jobs: []int64{0}}); !errors.Is(err, jobs.ErrNoSuchJob) {
			t.Errorf("after job 0: %v", err)
		}
		if n := count(db, "1 = 1") + countDeps(db); n != 0 {
			t.Fatalf("%d rows were written by what was refused", n)
		}
		// the caller's transaction, rolled back: nothing
		tx, _ := db.Begin()
		if _, err := q.EnqueueGraph(ctx, tx, diamond("x")); err != nil {
			t.Fatal(err)
		}
		tx.Rollback()
		if n := count(db, "1 = 1") + countDeps(db); n != 0 {
			t.Fatalf("%d rows were left by a transaction rolled back", n)
		}
		// the same graph twice is the graph once
		first, err := q.EnqueueGraph(ctx, nil, diamond("x"))
		if err != nil {
			t.Fatal(err)
		}
		second, err := q.EnqueueGraph(ctx, nil, diamond("x"))
		if err != nil {
			t.Fatal(err)
		}
		for i := range first {
			if !first[i].Fresh || second[i].Fresh || first[i].ID != second[i].ID {
				t.Fatalf("step %d: %+v then %+v", i, first[i], second[i])
			}
		}
		if count(db, "1 = 1") != 4 || countDeps(db) != 4 {
			t.Fatalf("%d jobs and %d rows of what is waited for", count(db, "1 = 1"), countDeps(db))
		}
	})
}

func TestAJobEnqueuedAfterOneThatIsOverIsSettledAtOnce(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var lateRan atomic.Int32
		q.Register(jobs.Kind{Name: "step", Run: func(_ context.Context, j jobs.Job) error {
			if j.Key == "late" {
				lateRan.Add(1)
			}
			return nil
		}})
		ctx := context.Background()
		done, _, _ := q.EnqueueAfter(ctx, nil, "step", "done", "", jobs.After{})
		dead, _, _ := q.EnqueueAfter(ctx, nil, "step", "dead", "", jobs.After{})
		db.Exec(b.q(`update borgo_jobs set state = 'done' where id = $1`), done)
		db.Exec(b.q(`update borgo_jobs set state = 'dead' where id = $1`), dead)
		a, _, _ := q.EnqueueAfter(ctx, nil, "step", "after-done", "", jobs.After{Jobs: []int64{done}})
		c, _, _ := q.EnqueueAfter(ctx, nil, "step", "after-dead", "", jobs.After{Jobs: []int64{done, dead}})
		d, _, _ := q.EnqueueAfter(ctx, nil, "step", "after-dead-anyway", "", jobs.After{Jobs: []int64{done, dead}, IfFailed: jobs.RunAnyway})
		for id, want := range map[int64]string{a: jobs.StateReady, c: jobs.StateDead, d: jobs.StateReady} {
			if s := stateOf(t, q, id); s != want {
				t.Errorf("job %d is %s, not %s", id, s, want)
			}
		}
		// a job that is done and still waited for by a row is not swept from under it
		q.KeepDone = time.Nanosecond
		w, _, _ := q.EnqueueAfter(ctx, nil, "step", "w", "", jobs.After{})
		late, _, _ := q.EnqueueAfter(ctx, nil, "step", "late", "", jobs.After{Jobs: []int64{w}})
		db.Exec(b.q(`update borgo_jobs set state = 'done', finished_at = `+b.ago(time.Hour)+` where id = $1`), w)
		start(t, q)
		// that it ran, and not that it is seen done: done, it is swept in its
		// turn within a Reap, KeepDone being nothing here
		_ = late
		eventually(t, "late is run", func() bool { return lateRan.Load() == 1 })
	})
}

func TestTheAdminHandlersShowWhatWaits(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "step", Run: ok})
		steps, err := q.EnqueueGraph(context.Background(), nil, diamond("x"))
		if err != nil {
			t.Fatal(err)
		}
		id := ids(steps)
		admin := &jobs.Admin{Queue: q, Allow: func(*http.Request) bool { return true }}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /jobs", admin.List)
		mux.HandleFunc("GET /jobs/counts", admin.Counts)
		mux.HandleFunc("GET /jobs/{id}", admin.Job)
		mux.HandleFunc("POST /jobs/{id}/cancel", admin.Cancel)
		mux.HandleFunc("POST /jobs/{id}/run-now", admin.RunNow)
		call := func(method, path string) *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, httptest.NewRequest(method, path, nil))
			return w
		}
		if got := call("GET", "/jobs/counts").Body.String(); got != `{"counts":[{"kind":"step","state":"ready","n":1},{"kind":"step","state":"waiting","n":3}]}` {
			t.Errorf("counts: %s", got)
		}
		var page struct {
			Jobs []struct {
				ID       int64   `json:"id"`
				State    string  `json:"state"`
				WaitsFor []int64 `json:"waitsFor"`
			} `json:"jobs"`
		}
		w := call("GET", "/jobs?state=waiting")
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 || len(page.Jobs) != 3 {
			t.Fatalf("list: %d %s", w.Code, w.Body)
		}
		if j := page.Jobs[0]; j.ID != id["d"] || j.State != "waiting" || len(j.WaitsFor) != 2 {
			t.Errorf("the first of the waiting: %+v", j)
		}
		// a job that does not wait has no such field
		if body := call("GET", "/jobs?state=ready").Body.String(); strings.Contains(body, "waitsFor") {
			t.Errorf("a ready job: %s", body)
		}
		var detail struct {
			State string `json:"state"`
			After []struct {
				ID               int64 `json:"id"`
				Kind, Key, State string
			} `json:"after"`
		}
		w = call("GET", "/jobs/"+strconv.FormatInt(id["b"], 10))
		if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.State != "waiting" || len(detail.After) != 1 || detail.After[0].ID != id["a"] || detail.After[0].Key != "x-a" || detail.After[0].State != "ready" {
			t.Fatalf("job: %s", w.Body)
		}
		if w := call("POST", "/jobs/"+strconv.FormatInt(id["d"], 10)+"/run-now"); w.Code != 404 {
			t.Errorf("run-now of a waiting job: %d", w.Code)
		}
		if w := call("POST", "/jobs/"+strconv.FormatInt(id["a"], 10)+"/cancel"); w.Code != 204 {
			t.Errorf("cancel: %d", w.Code)
		}
		if got := call("GET", "/jobs/counts").Body.String(); got != `{"counts":[{"kind":"step","state":"dead","n":3}]}` {
			t.Errorf("counts after the cancel: %s", got)
		}
		if w := call("GET", "/jobs?state=nothing"); w.Code != 400 {
			t.Errorf("a state that is none: %d", w.Code)
		}
	})
}

// what the poll costs beside jobs that wait: the look at the table every Poll,
// as the queue sends it for one kind, on a table of 100,000 rows. Run with
//
//	go test -run '^$' -bench ThePollBeside -benchtime 2000x
func BenchmarkThePollBesideWaitingJobs(bm *testing.B) {
	// dueQuery of package jobs for one kind, in sqlite's spelling: the same
	// text in 1.x and now, which a test of the package holds it to
	const now = `cast((julianday('now') - 2440587.5) * 86400000 as integer)`
	const due = `with asked (kind) as (values (?1)) select kind from asked where (select j.id from borgo_jobs j
	    where j.kind = asked.kind and j.state = 'ready' and j.run_at <= ` + now + ` order by j.run_at limit 1) is not null`
	old := strings.Replace(jobs.SchemaSQLite[:strings.Index(jobs.SchemaSQLite, "create table borgo_job_deps")], "    waiting      integer not null default 0,\n", "", 1)
	old = old[:strings.Index(old, "create index borgo_jobs_waiting")]
	if strings.Contains(old, "wait") {
		bm.Fatal("the table before is not the table before")
	}
	fill := func(bm *testing.B, schema string, waiting, later int) *sql.DB {
		path := filepath.Join(bm.TempDir(), "bench.db")
		db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)")
		if err != nil {
			bm.Fatal(err)
		}
		bm.Cleanup(func() { db.Close() })
		if _, err := db.Exec(schema); err != nil {
			bm.Fatal(err)
		}
		// 100,000 rows: most done, a thousand for later, and the waiting
		tx, _ := db.Begin()
		for i := 0; i < 100_000-waiting; i++ {
			state, at := "done", "0"
			if i%100 == 0 || i < later {
				state, at = "ready", now+" + 3600000"
			}
			if _, err := tx.Exec(`insert into borgo_jobs (kind, key, state, run_at) values ('mail', ?1, ?2, `+at+`)`, "k"+strconv.Itoa(i), state); err != nil {
				bm.Fatal(err)
			}
		}
		for i := 0; i < waiting; i++ {
			if _, err := tx.Exec(`insert into borgo_jobs (kind, key, waiting, run_at) values ('mail', ?1, 1, 253370764800000)`, "w"+strconv.Itoa(i)); err != nil {
				bm.Fatal(err)
			}
			if _, err := tx.Exec(`insert into borgo_job_deps (job_id, after_id) values (last_insert_rowid(), 1)`); err != nil {
				bm.Fatal(err)
			}
		}
		if err := tx.Commit(); err != nil {
			bm.Fatal(err)
		}
		db.Exec(`analyze`)
		return db
	}
	// the fourth is what the third is to be read against: as many jobs that
	// are not due, in 1.x's table, where they can only be jobs for later
	for _, c := range []struct {
		name           string
		schema         string
		waiting, later int
	}{
		{"table-before", old, 0, 0}, {"table-now-nothing-waits", jobs.SchemaSQLite, 0, 0},
		{"table-now-20000-wait", jobs.SchemaSQLite, 20_000, 0}, {"table-before-20000-for-later", old, 0, 20_000},
	} {
		bm.Run(c.name, func(bm *testing.B) {
			db := fill(bm, c.schema, c.waiting, c.later)
			plan, _ := db.Query(`explain query plan `+due, "mail")
			for plan.Next() {
				var a, b, c int
				var line string
				plan.Scan(&a, &b, &c, &line)
				if strings.Contains(line, "borgo_jobs") && !strings.Contains(line, "INDEX borgo_jobs_due (kind=? AND run_at<?)") {
					bm.Fatalf("the look does not go by the index of the due: %s", line)
				}
			}
			plan.Close()
			bm.ResetTimer()
			for i := 0; i < bm.N; i++ {
				rows, err := db.Query(due, "mail")
				if err != nil {
					bm.Fatal(err)
				}
				for rows.Next() {
					bm.Fatal("a job was due")
				}
				rows.Close()
			}
		})
	}
}
