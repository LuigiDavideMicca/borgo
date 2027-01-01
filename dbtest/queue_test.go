package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// The queue, on both backends: what was jobs/pgtest, with every test run on
// SQLite as well. A test that holds Postgres's own SQL says so.

func quick(db *sql.DB, b backend) *jobs.Queue {
	q := jobs.New(db)
	q.Backend = b.jobs
	q.Poll = 20 * time.Millisecond
	q.Reap = 50 * time.Millisecond
	q.Logf = func(string, ...any) {}
	return q
}

func start(t *testing.T, q *jobs.Queue) {
	t.Helper()
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	// with a deadline: a test that fails with a run parked would wait for it
	// for ever, and the binary with it
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		q.Stop(ctx)
	})
}

type row struct {
	state, payload, lastError string
	attempts                  int
}

func read(t *testing.T, b backend, db *sql.DB, kind, key string) row {
	t.Helper()
	var r row
	err := db.QueryRow(b.q(`select state, payload, last_error, attempts from borgo_jobs where kind = $1 and key = $2`), kind, key).Scan(&r.state, &r.payload, &r.lastError, &r.attempts)
	if err != nil {
		t.Fatalf("%s %s: %v", kind, key, err)
	}
	return r
}

func count(db *sql.DB, where string) int {
	var n int
	db.QueryRow(`select count(*) from borgo_jobs where ` + where).Scan(&n)
	return n
}

func TestAJobIsRunOnceAndItsPayloadNotKept(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var got sync.Map
		var runs atomic.Int32
		q.Register(jobs.Kind{Name: "mail", Concurrency: 2, Attempts: 3, Run: func(_ context.Context, j jobs.Job) error {
			runs.Add(1)
			got.Store(j.Key, j.Payload)
			return nil
		}})
		q.Register(jobs.Kind{Name: "push", Run: func(context.Context, jobs.Job) error { return nil }})
		ctx := context.Background()
		if fresh, err := q.Enqueue(ctx, db, "mail", "letter-1", "the words"); err != nil || !fresh {
			t.Fatalf("enqueue: %v %v", fresh, err)
		}
		if fresh, err := q.Enqueue(ctx, db, "mail", "letter-1", "the words again"); err != nil || fresh {
			t.Fatalf("enqueue twice: %v %v", fresh, err)
		}
		// the key is the kind's: another kind may use it
		if fresh, err := q.Enqueue(ctx, db, "push", "letter-1", ""); err != nil || !fresh {
			t.Fatalf("the same key, another kind: %v %v", fresh, err)
		}
		start(t, q)
		eventually(t, "the job is done", func() bool { return read(t, b, db, "mail", "letter-1").state == "done" })
		if payload, _ := got.Load("letter-1"); payload != "the words" || runs.Load() != 1 {
			t.Fatalf("ran %d times with %v", runs.Load(), payload)
		}
		if r := read(t, b, db, "mail", "letter-1"); r.payload != "" || r.attempts != 1 {
			t.Fatalf("done, it keeps %+v", r)
		}
		if fresh, _ := q.Enqueue(ctx, db, "mail", "letter-1", "late"); fresh {
			t.Fatal("a done job's key was taken again")
		}
		time.Sleep(100 * time.Millisecond)
		if runs.Load() != 1 {
			t.Fatalf("ran %d times", runs.Load())
		}
	})
}

// the outbox: a job enqueued in the transaction of the change that causes it
// is there when the change is, and not otherwise
func TestAJobInATransactionIsKeptWithItsChangeOrNotAtAll(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		if _, err := db.Exec(`create table messages (id int primary key)`); err != nil {
			t.Fatal(err)
		}
		q := quick(db, b)
		var ran sync.Map
		q.Register(jobs.Kind{Name: "mail", Run: func(_ context.Context, j jobs.Job) error { ran.Store(j.Key, true); return nil }})
		start(t, q)
		ctx := context.Background()

		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		tx.Exec(`insert into messages values (1)`)
		if _, err := q.Enqueue(ctx, tx, "mail", "message-1", ""); err != nil {
			t.Fatal(err)
		}
		// not yet committed: no worker can see it
		time.Sleep(150 * time.Millisecond)
		if _, seen := ran.Load("message-1"); seen {
			t.Fatal("a job ran before its transaction committed")
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		q.Wake()
		eventually(t, "the committed job runs", func() bool { _, ok := ran.Load("message-1"); return ok })

		tx, err = db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		tx.Exec(`insert into messages values (2)`)
		if _, err := q.Enqueue(ctx, tx, "mail", "message-2", ""); err != nil {
			t.Fatal(err)
		}
		tx.Rollback()
		time.Sleep(150 * time.Millisecond)
		if n := count(db, `key = 'message-2'`); n != 0 {
			t.Fatalf("a job of a rolled-back transaction is in the table: %d", n)
		}
		if _, seen := ran.Load("message-2"); seen {
			t.Fatal("a job of a rolled-back transaction ran")
		}
	})
}

func TestAFailedJobIsTriedAgainLaterUntilItWorks(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var tries atomic.Int32
		var at []time.Time
		var mu sync.Mutex
		q.Register(jobs.Kind{Name: "webhook", Attempts: 5, Backoff: 200 * time.Millisecond, MaxBackoff: time.Second, Run: func(_ context.Context, j jobs.Job) error {
			mu.Lock()
			at = append(at, time.Now())
			mu.Unlock()
			if n := tries.Add(1); int(n) != j.Attempt {
				return jobs.Permanent(fmt.Errorf("attempt %d said it was %d", n, j.Attempt))
			}
			if j.Attempt < 3 {
				return errors.New("the address answered 503")
			}
			return nil
		}})
		q.Enqueue(context.Background(), db, "webhook", "post-1", "{}")
		start(t, q)
		eventually(t, "the job is done", func() bool { return read(t, b, db, "webhook", "post-1").state == "done" })
		if r := read(t, b, db, "webhook", "post-1"); r.attempts != 3 || tries.Load() != 3 || r.lastError != "" {
			t.Fatalf("done after %d tries: %+v", tries.Load(), r)
		}
		mu.Lock()
		defer mu.Unlock()
		if gap := at[1].Sub(at[0]); gap < 100*time.Millisecond {
			t.Errorf("the second try came %v after the first", gap)
		}
		if gap := at[2].Sub(at[1]); gap < 200*time.Millisecond {
			t.Errorf("the third try came %v after the second", gap)
		}
	})
}

func TestAJobThatKeepsFailingDiesWithItsErrorScrubbed(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var tries, final atomic.Int32
		q.Register(jobs.Kind{Name: "push", Attempts: 3, Backoff: 10 * time.Millisecond, Run: func(_ context.Context, j jobs.Job) error {
			tries.Add(1)
			if j.Final {
				final.Add(1)
			}
			return errors.New(`Post "https://push.example.net/send/abcdefghijklmnopqrstuvwxyz0123": the push service answered 500`)
		}})
		q.Register(jobs.Kind{Name: "refused", Attempts: 9, Backoff: 10 * time.Millisecond, Run: func(context.Context, jobs.Job) error {
			return jobs.Permanent(errors.New("the address answered 410"))
		}})
		ctx := context.Background()
		q.Enqueue(ctx, db, "push", "p", "{}")
		q.Enqueue(ctx, db, "refused", "r", "{}")
		start(t, q)
		eventually(t, "the job dies", func() bool { return read(t, b, db, "push", "p").state == "dead" })
		r := read(t, b, db, "push", "p")
		if r.attempts != 3 || tries.Load() != 3 || final.Load() != 1 {
			t.Fatalf("dead after %d tries, %d counted, %d said final", tries.Load(), r.attempts, final.Load())
		}
		if r.lastError != `Post "https://push.example.net/…": the push service answered 500` || r.payload == "" {
			t.Fatalf("dead, it keeps %+v", r)
		}
		eventually(t, "a permanent failure dies at once", func() bool { return read(t, b, db, "refused", "r").state == "dead" })
		if r := read(t, b, db, "refused", "r"); r.attempts != 1 || r.lastError != "the address answered 410" {
			t.Fatalf("refused: %+v", r)
		}

		dead, err := q.Dead(ctx, 10)
		if err != nil || len(dead) != 2 {
			t.Fatalf("dead jobs: %v %+v", err, dead)
		}
		if limited, _ := q.Dead(ctx, 1); len(limited) != 1 {
			t.Fatalf("a limit of one listed %d", len(limited))
		}
		var push int64
		for _, d := range dead {
			if d.Kind == "push" {
				push = d.ID
				if d.Key != "p" || d.Attempts != 3 || d.DiedAt.Before(d.CreatedAt) || !strings.Contains(d.LastError, "answered 500") {
					t.Fatalf("listed as %+v", d)
				}
			}
		}
		counts, _ := q.Counts(ctx)
		if len(counts) != 2 || counts[0] != (jobs.Count{Kind: "push", State: "dead", N: 1}) {
			t.Fatalf("counts: %+v", counts)
		}
		if ok, err := q.Retry(ctx, push); !ok || err != nil {
			t.Fatalf("retry: %v %v", ok, err)
		}
		eventually(t, "retried, it dies again after all its attempts", func() bool {
			return read(t, b, db, "push", "p").state == "dead" && tries.Load() == 6
		})
		if ok, _ := q.Retry(ctx, push+1000); ok {
			t.Fatal("a job nobody has was retried")
		}
		if ok, err := q.Discard(ctx, push); !ok || err != nil {
			t.Fatalf("discard: %v %v", ok, err)
		}
		if ok, _ := q.Discard(ctx, push); ok {
			t.Fatal("discarded twice")
		}
		// discarded, its key is free again
		if fresh, _ := q.Enqueue(ctx, db, "push", "p", "{}"); !fresh {
			t.Fatal("a discarded job's key is still taken")
		}
	})
}

func TestRetryAndDiscardTouchOnlyDeadJobs(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		_, err := db.Exec(`insert into borgo_jobs (kind, key, state, attempts) values
			('mail', 'ready', 'ready', 0), ('mail', 'running', 'running', 1), ('mail', 'done', 'done', 1)`)
		if err != nil {
			t.Fatal(err)
		}
		q := quick(db, b)
		var ids []int64
		rows, _ := db.Query(`select id from borgo_jobs`)
		for rows.Next() {
			var id int64
			rows.Scan(&id)
			ids = append(ids, id)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		rows.Close()
		for _, id := range ids {
			if ok, err := q.Retry(context.Background(), id); ok || err != nil {
				t.Errorf("job %d retried: %v %v", id, ok, err)
			}
			if ok, err := q.Discard(context.Background(), id); ok || err != nil {
				t.Errorf("job %d discarded: %v %v", id, ok, err)
			}
		}
		if n := count(db, "1 = 1"); n != 3 {
			t.Fatalf("%d left of 3", n)
		}
	})
}

// the point of SKIP LOCKED: two processes on one table
func TestTwoQueuesNeverTakeTheSameJob(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		const n = 300
		var runs sync.Map
		var total atomic.Int32
		var by [2]atomic.Int32
		queues := make([]*jobs.Queue, 2)
		for w := range queues {
			q := quick(db, b)
			q.Poll = 5 * time.Millisecond
			q.Register(jobs.Kind{Name: "webhook", Concurrency: 6, Attempts: 1, Run: func(_ context.Context, j jobs.Job) error {
				if _, again := runs.LoadOrStore(j.Key, w); again {
					t.Errorf("job %s ran twice", j.Key)
				}
				total.Add(1)
				by[w].Add(1)
				time.Sleep(time.Millisecond)
				return nil
			}})
			queues[w] = q
		}
		ctx := context.Background()
		for i := range n {
			if _, err := queues[i%2].Enqueue(ctx, db, "webhook", fmt.Sprint(i), ""); err != nil {
				t.Fatal(err)
			}
		}
		for _, q := range queues {
			start(t, q)
		}
		eventually(t, "every job is done", func() bool { return count(db, `state = 'done'`) == n })
		if total.Load() != n {
			t.Fatalf("%d runs for %d jobs", total.Load(), n)
		}
		if by[0].Load() == 0 || by[1].Load() == 0 {
			t.Logf("one queue took all of it (%d, %d): the test still holds, but proved less", by[0].Load(), by[1].Load())
		}
	})
}

func TestAKindRunsNoMoreAtOnceThanItsConcurrency(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		ctx := context.Background()
		var now, most atomic.Int32
		three := make(chan struct{})
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "preview", Concurrency: 3, Run: func(context.Context, jobs.Job) error {
			n := now.Add(1)
			for {
				m := most.Load()
				if n <= m || most.CompareAndSwap(m, n) {
					if n == 3 && m < 3 {
						close(three)
					}
					break
				}
			}
			// held until three are in, however long a claim takes, and then a
			// moment for a fourth
			select {
			case <-three:
			case <-time.After(10 * time.Second):
			}
			time.Sleep(20 * time.Millisecond)
			now.Add(-1)
			return nil
		}})
		for i := range 20 {
			q.Enqueue(ctx, db, "preview", fmt.Sprint(i), "")
		}
		start(t, q)
		eventually(t, "every job is done", func() bool { return count(db, `state = 'done'`) == 20 })
		if most.Load() != 3 {
			t.Fatalf("%d ran at once, with a concurrency of three", most.Load())
		}
	})
}

func TestAStopLetsRunsFinishAndGivesBackTheRest(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		ctx := context.Background()
		started := make(chan string, 2)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "slow", Attempts: 3, Run: func(context.Context, jobs.Job) error {
			started <- "slow"
			time.Sleep(300 * time.Millisecond)
			return nil
		}})
		q.Register(jobs.Kind{Name: "stuck", Attempts: 3, Run: func(ctx context.Context, _ jobs.Job) error {
			started <- "stuck"
			<-ctx.Done()
			return ctx.Err()
		}})
		q.Enqueue(ctx, db, "slow", "finishes", "")
		q.Enqueue(ctx, db, "stuck", "is-given-back", "")
		if err := q.Start(ctx); err != nil {
			t.Fatal(err)
		}
		<-started
		<-started
		stop, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		go func() {
			// the grace lasts until the slow one is written, for as long as
			// that takes, and ends for the one that is stuck
			for stop.Err() == nil && count(db, `kind = 'slow' and state = 'done'`) != 1 {
				time.Sleep(20 * time.Millisecond)
			}
			cancel()
		}()
		q.Stop(stop)
		if r := read(t, b, db, "slow", "finishes"); r.state != "done" {
			t.Fatalf("the slow one: %+v", r)
		}
		if r := read(t, b, db, "stuck", "is-given-back"); r.state != "ready" || r.attempts != 0 {
			t.Fatalf("the stuck one: %+v", r)
		}

		var ran atomic.Bool
		next := quick(db, b)
		next.Register(jobs.Kind{Name: "stuck", Attempts: 3, Run: func(context.Context, jobs.Job) error { ran.Store(true); return nil }})
		next.Register(jobs.Kind{Name: "slow", Run: func(context.Context, jobs.Job) error { t.Error("a done job ran again"); return nil }})
		start(t, next)
		eventually(t, "the next process runs it", func() bool { return read(t, b, db, "stuck", "is-given-back").state == "done" })
		if r := read(t, b, db, "stuck", "is-given-back"); !ran.Load() || r.attempts != 1 {
			t.Fatalf("after: %+v", r)
		}
	})
}

// a run that does not return when told to is let go: its job is given back,
// and what it writes when it does return is refused
func TestARunThatWillNotStopIsLetGo(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		ctx := context.Background()
		started := make(chan struct{})
		release := make(chan struct{})
		returned := make(chan struct{})
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "deaf", Attempts: 3, Run: func(context.Context, jobs.Job) error {
			close(started)
			<-release
			defer close(returned)
			return nil
		}})
		q.Enqueue(ctx, db, "deaf", "x", "")
		if err := q.Start(ctx); err != nil {
			t.Fatal(err)
		}
		<-started
		stop, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
		defer cancel()
		began := time.Now()
		q.Stop(stop)
		if took := time.Since(began); took > 20*time.Second {
			t.Fatalf("Stop waited %v for a run that would not stop", took)
		}
		if r := read(t, b, db, "deaf", "x"); r.state != "ready" || r.attempts != 0 {
			t.Fatalf("given back as %+v", r)
		}
		close(release)
		<-returned
		time.Sleep(100 * time.Millisecond)
		if r := read(t, b, db, "deaf", "x"); r.state != "ready" {
			t.Fatalf("a run let go wrote its end anyway: %+v", r)
		}
	})
}

func TestWhatADeadProcessHeldIsTakenWhenItsHoldRunsOut(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		_, err := db.Exec(`insert into borgo_jobs (kind, key, state, attempts, claim, locked_until) values
			('mail', 'held', 'running', 1, 'gone', ` + b.ago(time.Second) + `),
			('mail', 'last', 'running', 2, 'gone', ` + b.ago(time.Second) + `),
			('mail', 'still-held', 'running', 1, 'other', ` + b.ago(-time.Hour) + `)`)
		if err != nil {
			t.Fatal(err)
		}
		var ran sync.Map
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Attempts: 2, Run: func(_ context.Context, j jobs.Job) error { ran.Store(j.Key, j.Attempt); return nil }})
		start(t, q)
		eventually(t, "the held job runs", func() bool { return read(t, b, db, "mail", "held").state == "done" })
		if attempt, _ := ran.Load("held"); attempt != 2 {
			t.Fatalf("run as attempt %v", attempt)
		}
		if r := read(t, b, db, "mail", "last"); r.state != "dead" || !strings.Contains(r.lastError, "stopped before it finished") {
			t.Fatalf("the one on its last attempt: %+v", r)
		}
		if r := read(t, b, db, "mail", "still-held"); r.state != "running" {
			t.Fatalf("a job another process holds was taken: %+v", r)
		}
		if _, ok := ran.Load("still-held"); ok {
			t.Fatal("a job another process holds ran")
		}
	})
}

func TestAPanicIsAFailure(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Attempts: 1, Run: func(context.Context, jobs.Job) error { panic("boom") }})
		q.Enqueue(context.Background(), db, "mail", "x", "")
		start(t, q)
		eventually(t, "it dies", func() bool { return read(t, b, db, "mail", "x").state == "dead" })
		if r := read(t, b, db, "mail", "x"); r.lastError != "it panicked: boom" {
			t.Fatalf("%+v", r)
		}
	})
}

// Open is the app's own code, on a payload that may be anything: its panic
// is that job's failure, like one in Run, and not the process's end
func TestAPanicInOpenIsAFailure(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Seal = func(_, _, plain string) (string, error) { return plain, nil }
		q.Open = func(_, _, stored string) (string, error) { return stored[12:], nil } // a nonce cut off
		var ran atomic.Int32
		q.Register(jobs.Kind{Name: "k", Attempts: 2, Backoff: time.Millisecond, Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
		start(t, q)
		for key, payload := range map[string]string{"short": "short", "whole": "123456789012 and the rest"} {
			if _, err := q.Enqueue(context.Background(), db, "k", key, payload); err != nil {
				t.Fatal(err)
			}
		}
		eventually(t, "the job dies", func() bool { return read(t, b, db, "k", "short").state == "dead" })
		if r := read(t, b, db, "k", "short"); r.attempts != 2 || !strings.Contains(r.lastError, "it panicked") {
			t.Errorf("%+v", r)
		}
		eventually(t, "the one beside it is done", func() bool { return read(t, b, db, "k", "whole").state == "done" })
		if ran.Load() != 1 {
			t.Errorf("Run was called %d times", ran.Load())
		}
	})
}

func TestARunPastItsTimeoutIsCancelled(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "slow", Attempts: 1, Timeout: 50 * time.Millisecond, Run: func(ctx context.Context, _ jobs.Job) error {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(5 * time.Second):
				return nil
			}
		}})
		q.Enqueue(context.Background(), db, "slow", "x", "")
		start(t, q)
		eventually(t, "it dies", func() bool { return read(t, b, db, "slow", "x").state == "dead" })
		if r := read(t, b, db, "slow", "x"); r.lastError != context.DeadlineExceeded.Error() {
			t.Fatalf("%+v", r)
		}
	})
}

// the payload is the app's to seal: what is stored is what Seal returned,
// what Run sees is what Open made of it, and what will not open is dead
func TestSealAndOpenAreAppliedAroundTheTable(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Seal = func(kind, key, p string) (string, error) { return "sealed:" + kind + ":" + key + ":" + p, nil }
		q.Open = func(kind, key, s string) (string, error) {
			plain, ok := strings.CutPrefix(s, "sealed:"+kind+":"+key+":")
			if !ok {
				return "", errors.New("not sealed for this job")
			}
			return plain, nil
		}
		var seen sync.Map
		var runs atomic.Int32
		q.Register(jobs.Kind{Name: "mail", Attempts: 5, Run: func(_ context.Context, j jobs.Job) error {
			runs.Add(1)
			seen.Store(j.Key, j.Payload)
			return nil
		}})
		ctx := context.Background()
		q.Enqueue(ctx, db, "mail", "a", "the words")
		if r := read(t, b, db, "mail", "a"); r.payload != "sealed:mail:a:the words" {
			t.Fatalf("stored %q", r.payload)
		}
		// a row whose payload was sealed for another job, or tampered with
		db.Exec(`insert into borgo_jobs (kind, key, payload) values ('mail', 'b', 'sealed:mail:a:the words')`)
		start(t, q)
		eventually(t, "both end", func() bool {
			return read(t, b, db, "mail", "a").state == "done" && read(t, b, db, "mail", "b").state == "dead"
		})
		if p, _ := seen.Load("a"); p != "the words" {
			t.Fatalf("Run saw %v", p)
		}
		if r := read(t, b, db, "mail", "b"); r.attempts != 1 || !strings.Contains(r.lastError, "cannot be opened") || runs.Load() != 1 {
			t.Fatalf("a payload that would not open: %+v, %d runs", r, runs.Load())
		}
	})
}

func TestOldJobsAreSwept(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		_, err := db.Exec(`insert into borgo_jobs (kind, key, state, finished_at) values
			('mail', 'old-done', 'done', ` + b.ago(8*24*time.Hour) + `),
			('mail', 'new-done', 'done', ` + b.ago(24*time.Hour) + `),
			('mail', 'old-dead', 'dead', ` + b.ago(31*24*time.Hour) + `),
			('mail', 'new-dead', 'dead', ` + b.ago(29*24*time.Hour) + `)`)
		if err != nil {
			t.Fatal(err)
		}
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { return nil }})
		start(t, q)
		eventually(t, "the old ones go", func() bool {
			var keys []string
			rows, err := db.Query(`select key from borgo_jobs`)
			if err != nil {
				return false
			}
			for rows.Next() {
				var k string
				rows.Scan(&k)
				keys = append(keys, k)
			}
			if rows.Err() != nil {
				rows.Close()
				return false
			}
			rows.Close()
			sort.Strings(keys)
			return strings.Join(keys, ",") == "new-dead,new-done"
		})
	})
}

// an error Postgres would refuse as text is written, and the job retried
func TestAnErrorWithANulIsWrittenAndRetried(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var tries atomic.Int32
		q.Register(jobs.Kind{Name: "fetch", Attempts: 2, Backoff: 10 * time.Millisecond, Run: func(context.Context, jobs.Job) error {
			tries.Add(1)
			return errors.New("upstream said " + string(rune(0)) + string([]byte{0xff}) + " and stopped")
		}})
		q.Enqueue(context.Background(), db, "fetch", "x", "")
		start(t, q)
		eventually(t, "it dies after its two attempts", func() bool { return read(t, b, db, "fetch", "x").state == "dead" })
		if r := read(t, b, db, "fetch", "x"); tries.Load() != 2 || !strings.HasPrefix(r.lastError, "upstream said") {
			t.Fatalf("%d tries: %+v", tries.Load(), r)
		}
	})
}

// a claim the database is still answering when Stop is called: what it
// claimed is given back uncounted, and nothing of it runs
func TestAClaimInFlightWhenStoppedIsGivenBack(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	if _, err := db.Exec(`create function slow_claim() returns trigger language plpgsql as $$
		begin if new.state = 'running' and old.state = 'ready' then perform pg_sleep(1); end if; return new; end $$;
		create trigger slow_claim before update on borgo_jobs for each row execute function slow_claim()`); err != nil {
		t.Fatal(err)
	}
	q := quick(db, b)
	var ran atomic.Int32
	q.Register(jobs.Kind{Name: "mail", Attempts: 3, Run: func(context.Context, jobs.Job) error { ran.Add(1); return nil }})
	q.Enqueue(context.Background(), db, "mail", "x", "")
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the claim is under way", func() bool {
		var n int
		db.QueryRow(`select count(*) from pg_stat_activity where query like '%update borgo_jobs j set state%' and state = 'active' and pid <> pg_backend_pid()`).Scan(&n)
		return n > 0
	})
	stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	q.Stop(stop)
	if r := read(t, b, db, "mail", "x"); r.state != "ready" || r.attempts != 0 || ran.Load() != 0 {
		t.Fatalf("after Stop: %+v, run %d times", r, ran.Load())
	}
}

// a second Stop while the first waits for the runs waits too
func TestASecondStopWaitsForTheFirst(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		started := make(chan struct{})
		var finished atomic.Bool
		q.Register(jobs.Kind{Name: "slow", Run: func(context.Context, jobs.Job) error {
			close(started)
			time.Sleep(500 * time.Millisecond)
			finished.Store(true)
			return nil
		}})
		q.Enqueue(context.Background(), db, "slow", "x", "")
		if err := q.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		<-started
		done := make(chan bool, 2)
		for range 2 {
			go func() { q.Stop(context.Background()); done <- finished.Load() }()
		}
		for range 2 {
			if !<-done {
				t.Fatal("a Stop returned before the run it waited on had finished")
			}
		}
	})
}

// a run deaf to its timeout loses its job to a second run in the same process;
// the first one ending must not make the queue forget it holds the second
func TestAJobTakenBackAndRunAgainIsStillHeld(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		var runs atomic.Int32
		first, second := make(chan struct{}), make(chan struct{})
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "deaf", Concurrency: 2, Attempts: 9, Timeout: 50 * time.Millisecond, Visibility: 300 * time.Millisecond, Run: func(context.Context, jobs.Job) error {
			if runs.Add(1) == 1 {
				<-first
			} else {
				<-second
			}
			return nil
		}})
		q.Enqueue(context.Background(), db, "deaf", "x", "")
		if err := q.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		eventually(t, "it is run again", func() bool { return runs.Load() == 2 })
		// no third run while this is looked at
		if _, err := db.Exec(`update borgo_jobs set locked_until = ` + b.ago(-time.Hour)); err != nil {
			t.Fatal(err)
		}
		close(first)
		time.Sleep(100 * time.Millisecond)
		stop, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()
		q.Stop(stop)
		if r := read(t, b, db, "deaf", "x"); r.state != "ready" {
			t.Errorf("the second run's job was not given back: %+v", r)
		}
		close(second)
	})
}

// looking for what is due reads an index and not the backlog: one kind's
// thousands waiting for a worker cost the others nothing
func BenchmarkAJobBesideABacklog(bm *testing.B) {
	path := filepath.Join(bm.TempDir(), "b.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(OFF)")
	if err != nil {
		bm.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(jobs.SchemaSQLite); err != nil {
		bm.Fatal(err)
	}
	if _, err := db.Exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < 50000)
		insert into borgo_jobs (kind, key) select 'slow', 'k' || i from n`); err != nil {
		bm.Fatal(err)
	}
	hold := make(chan struct{})
	done := make(chan struct{}, 1)
	q := quick(db, sqliteBackend)
	q.Poll, q.Reap = time.Second, time.Minute
	q.Register(jobs.Kind{Name: "slow", Timeout: time.Hour, Run: func(ctx context.Context, _ jobs.Job) error { <-hold; return nil }})
	q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { done <- struct{}{}; return nil }})
	if err := q.Start(context.Background()); err != nil {
		bm.Fatal(err)
	}
	i := 0
	for bm.Loop() {
		i++
		if _, err := q.Enqueue(context.Background(), db, "mail", fmt.Sprint(i), ""); err != nil {
			bm.Fatal(err)
		}
		<-done
	}
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	close(hold)
	q.Stop(stop)
}

// a claim takes what there are workers for. On postgres, a table last analyzed
// when it held one row and then given a backlog had the select inside the claim
// run again for every row, each time past the ones it had locked itself: all of
// the backlog was claimed, whatever the limit, and run at once
func TestAClaimTakesNoMoreThanItsWorkers(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		ctx := context.Background()
		q := quick(db, b)
		hold := make(chan struct{})
		var running atomic.Int32
		q.Register(jobs.Kind{Name: "slow", Concurrency: 2, Timeout: time.Minute, Run: func(context.Context, jobs.Job) error {
			running.Add(1)
			<-hold
			return nil
		}})
		for i := range 21 {
			if _, err := q.Enqueue(ctx, db, "slow", fmt.Sprint(i), ""); err != nil {
				t.Fatal(err)
			}
			if i == 0 {
				if _, err := db.Exec(`analyze borgo_jobs`); err != nil {
					t.Fatal(err)
				}
			}
		}
		start(t, q)
		defer close(hold)
		eventually(t, "two run", func() bool { return running.Load() >= 2 })
		time.Sleep(200 * time.Millisecond)
		var held int
		if err := db.QueryRow(`select count(*) from borgo_jobs where state = 'running'`).Scan(&held); err != nil {
			t.Fatal(err)
		}
		if held != 2 || running.Load() != 2 {
			t.Errorf("%d jobs claimed and %d running with two workers", held, running.Load())
		}
	})
}
