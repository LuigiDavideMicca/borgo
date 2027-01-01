package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// sent is every statement a queue sends, through a driver that tells them
type sent struct {
	mu  sync.Mutex
	all []string
}

func (s *sent) add(query string) {
	s.mu.Lock()
	s.all = append(s.all, strings.Join(strings.Fields(query), " "))
	s.mu.Unlock()
}

// with is the statements sent so far that hold every one of the pieces
func (s *sent) with(pieces ...string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var found []string
next:
	for _, query := range s.all {
		for _, piece := range pieces {
			if !strings.Contains(query, piece) {
				continue next
			}
		}
		found = append(found, query)
	}
	return found
}

func (s *sent) forget() {
	s.mu.Lock()
	s.all = nil
	s.mu.Unlock()
}

func told(t *testing.T, b backend, db *sql.DB) (*sent, *sql.DB) {
	t.Helper()
	f, over := flakyOver(t, b, db)
	over.SetMaxOpenConns(20)
	s := &sent{}
	f.mu.Lock()
	f.asked = s.add
	f.mu.Unlock()
	f.set(func(query string) error { s.add(query); return nil }, nil)
	return s, over
}

// the statements that are there for the jobs that wait for others, by a
// piece of each: the one that puts a job back to waiting, the two that delete
// rows of borgo_job_deps, the pass over the waiting jobs, and the end of a run
// that asks whether another job waits for it
var (
	rewaitPiece   = "set waiting = 1, run_at ="
	depsGoPiece   = "delete from borgo_job_deps"
	passPiece     = "where waiting = 1 and id >"
	awaitedPiece  = "returning exists (select 1 from borgo_job_deps"
	anyWaitsPiece = "select exists (select 1 from borgo_job_deps)"
)

// an app no job of which waits for another sends what 1.x sent, and reads:
// nothing that writes for the jobs that wait, at the claim that took
// nothing, in the reaper, or at the start. On sqlite the end of a run is
// 1.x's statement, and the read that follows it
func TestAQueueWithNoJobThatWaitsSendsNothingForThem(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		s, over := told(t, b, db)
		var ran atomic.Int32
		queues := make([]*jobs.Queue, 2)
		for i := range queues {
			q := quick(over, b)
			q.Poll = 5 * time.Millisecond
			q.Reap = 30 * time.Millisecond
			q.Register(jobs.Kind{Name: "plain", Concurrency: 4, Attempts: 1, Run: func(_ context.Context, j jobs.Job) error {
				ran.Add(1)
				if j.Key == "7" {
					return errors.New("no")
				}
				return nil
			}})
			queues[i] = q
		}
		const n = 60
		for i := range n {
			if _, err := queues[i%2].Enqueue(context.Background(), over, "plain", fmt.Sprint(i), ""); err != nil {
				t.Fatal(err)
			}
		}
		for _, q := range queues {
			start(t, q)
		}
		eventually(t, "every job is over", func() bool { return count(db, `state in ('done', 'dead')`) == n })
		time.Sleep(200 * time.Millisecond) // some Reaps
		for _, piece := range []string{rewaitPiece, depsGoPiece, passPiece} {
			if found := s.with(piece); len(found) > 0 {
				t.Errorf("%d statement(s) for the jobs that wait, with none: %s", len(found), found[0])
			}
		}
		// postgres asks in the statement that ends the run, which is no other
		// statement; on sqlite the asking is what costs, and is not done
		if found := s.with(awaitedPiece); len(found) > 0 && b.name == "sqlite" {
			t.Errorf("%d end(s) of a run that ask who waits, with none: %s", len(found), found[0])
		}
		if len(s.with(anyWaitsPiece)) == 0 {
			t.Error("the reaper never asked whether a job waits")
		}
		if n := len(s.with("select exists (select 1 from borgo_job_deps d where d.after_id =")); b.name == "sqlite" && n != 60 {
			t.Errorf("%d reads of who waits for a job whose run ended, for 60 jobs", n)
		}
		if int(ran.Load()) != n {
			t.Errorf("%d runs of %d jobs", ran.Load(), n)
		}
	})
}

// on sqlite the statement that puts jobs back to waiting takes the file's
// write lock even when it finds none: with jobs that wait, it is sent only
// when a read found one to put back
func TestOnSQLiteNoJobIsPutBackToWaitingWhenAReadFindsNone(t *testing.T) {
	b := sqliteBackend
	db := withJobs(t, b)
	s, over := told(t, b, db)
	q := quick(over, b)
	q.Poll = 5 * time.Millisecond
	q.Reap = 30 * time.Millisecond
	hold := make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(hold) }) }
	t.Cleanup(release)
	q.Register(jobs.Kind{Name: "step", Concurrency: 2, Run: func(_ context.Context, j jobs.Job) error {
		if strings.HasSuffix(j.Key, "-a") {
			<-hold
		}
		return nil
	}})
	start(t, q)
	if _, err := q.EnqueueGraph(context.Background(), nil, diamond("g")); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the first runs", func() bool { return count(db, `state = 'running'`) == 1 })
	time.Sleep(300 * time.Millisecond) // some Reaps, with three jobs that wait
	if len(s.with(passPiece)) == 0 {
		t.Fatal("no pass over the jobs that wait, with three of them")
	}
	if found := s.with(rewaitPiece); len(found) > 0 {
		t.Errorf("%d statement(s) that take the write lock to put back no job: %s", len(found), found[0])
	}
	// a job made ready while it still waits - 1.x's Retry does it - is found
	// by the read, and put back
	if _, err := db.Exec(`update borgo_jobs set waiting = 0, run_at = 0 where key = 'g-d'`); err != nil {
		t.Fatal(err)
	}
	eventually(t, "it waits again", func() bool { return count(db, `key = 'g-d' and waiting = 1`) == 1 })
	if len(s.with(rewaitPiece)) == 0 {
		t.Error("it waits again, and the statement that does it was not seen")
	}
	release()
	eventually(t, "all four are done", func() bool { return count(db, `state = 'done'`) == 4 })
}

// a queue that has seen no job that waits learns of the first another
// process enqueues at its next Reap, and of its own at once
func TestTheFirstJobThatWaitsIsSeenByAQueueThatSawNone(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		ok := func(context.Context, jobs.Job) error { return nil }
		runs := quick(db, b)
		runs.Reap = 400 * time.Millisecond
		runs.Register(jobs.Kind{Name: "step", Concurrency: 4, Run: ok})
		start(t, runs)
		time.Sleep(100 * time.Millisecond) // the reap of Start is over: no job waits
		// another process's, which only enqueues
		other := quick(db, b)
		other.Register(jobs.Kind{Name: "step", Run: ok})
		machine := stallsOf(t, b, db)
		began := time.Now()
		if _, err := other.EnqueueGraph(context.Background(), nil, diamond("far")); err != nil {
			t.Fatal(err)
		}
		eventually(t, "another process's graph is run", func() bool { return count(db, `state = 'done'`) == 4 })
		if took := machine.without(began); took > 10*time.Second {
			t.Errorf("another process's graph took %v with a Reap of 400ms", took)
		}
		// its own, with no Reap to come
		own := quick(db, b)
		own.Reap = time.Hour
		own.Register(jobs.Kind{Name: "mine", Concurrency: 4, Run: ok})
		start(t, own)
		time.Sleep(100 * time.Millisecond)
		steps := diamond("near")
		for i := range steps {
			steps[i].Kind = "mine"
		}
		if _, err := own.EnqueueGraph(context.Background(), nil, steps); err != nil {
			t.Fatal(err)
		}
		eventually(t, "its own graph is run with no Reap", func() bool { return count(db, `state = 'done'`) == 8 })
	})
}
