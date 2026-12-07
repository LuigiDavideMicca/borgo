// Package jobs is work done after the request that caused it, kept in
// Postgres until it is: a letter, a push, a post to somebody's webhook. No
// other server is needed. A job is a row of the borgo_jobs table; a Queue
// claims rows with FOR UPDATE SKIP LOCKED, so any number of processes on one
// database never take the same one; a run that fails is tried again later,
// each time later than the last, and after the last attempt the job is dead,
// with what went wrong kept, scrubbed, for an admin to read.
//
// Enqueue takes the transaction of the change that causes the job, so the
// change and the job are kept together or not at all, and a key makes the
// job the only one of its kind under that key: enqueued twice, it is written
// once.
//
// A job is run at least once, not exactly once: a process that dies in the
// middle of a run leaves it to be run again. Write Run so that a second run
// of a job that already did its work does no harm.
package jobs

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math"
	mrand "math/rand/v2"
	"sort"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/internal/stopping"
)

// Kind is one kind of work and how it is done.
type Kind struct {
	Name string
	// how many jobs of this kind one process runs at once; 1 when unset
	Concurrency int
	// runs before the job is dead, the first included; 5 when unset
	Attempts int
	// the wait before the second run, doubled for each run after it up to
	// MaxBackoff; 10 seconds and an hour when unset
	Backoff    time.Duration
	MaxBackoff time.Duration
	// how long one run may take before its context is done; a minute when unset
	Timeout time.Duration
	Run     func(ctx context.Context, j Job) error
}

// Job is what a run is given.
type Job struct {
	ID   int64
	Kind string
	Key  string
	// as it was enqueued: opened by Queue.Open first when one is set
	Payload string
	// this run's number, from 1
	Attempt int
	// no run comes after this one if it fails
	Final bool
}

type permanent struct{ err error }

func (p permanent) Error() string { return p.err.Error() }
func (p permanent) Unwrap() error { return p.err }

// Permanent marks a run's error as one that trying again would repeat: the
// job is dead at once, with this error.
func Permanent(err error) error {
	if err == nil {
		return nil
	}
	return permanent{err}
}

// IsPermanent says whether err was marked by Permanent.
func IsPermanent(err error) bool {
	var p permanent
	return errors.As(err, &p)
}

// Executor is a *sql.DB, a *sql.Tx or a *sql.Conn: a job enqueued in a
// transaction is there when the transaction commits, and never otherwise.
type Executor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// Queue runs the kinds registered with it, on the borgo_jobs table of one
// database. Set its fields before Start.
type Queue struct {
	db *sql.DB
	// how often the table is looked at when nothing woke the queue; a second
	Poll time.Duration
	// how often what a process that died was running is taken back, and old
	// rows swept; a minute
	Reap time.Duration
	// how long a finished job is kept, and its key with it: the same event
	// enqueued again in that time is still the same job; a week
	KeepDone time.Duration
	// how long a dead job is kept for an admin to read, retry or discard;
	// thirty days
	KeepDead time.Duration
	// told when a job dies and when the table cannot be read; log.Printf
	Logf func(format string, args ...any)
	// Seal is given what Enqueue is given and returns what is stored; Open
	// turns what is stored back before Run sees it. Both or neither: a payload
	// that holds a secret is sealed by the app, with a key the app holds. An
	// Open that fails makes the job dead at once
	Seal func(kind, key, payload string) (string, error)
	Open func(kind, key, stored string) (string, error)

	kinds map[string]*worker
	wake  chan struct{}

	mu       sync.Mutex
	started  bool
	stopping bool
	// closed when the first Stop has returned, for a second one to wait on
	stopped  chan struct{}
	running  map[int64]*run
	loop     chan struct{}
	stopLoop context.CancelFunc
	// every run's context comes from this one, cancelled when the grace is over
	runs       context.Context
	cancelRuns context.CancelFunc
	unhook     func()
	wg         sync.WaitGroup
}

type worker struct {
	Kind
	busy int
}

type run struct {
	claim string
}

// New is a queue on db, with nothing registered yet.
func New(db *sql.DB) *Queue {
	return &Queue{
		db: db, Poll: time.Second, Reap: time.Minute,
		KeepDone: 7 * 24 * time.Hour, KeepDead: 30 * 24 * time.Hour,
		Logf:  log.Printf,
		kinds: map[string]*worker{}, wake: make(chan struct{}, 1), running: map[int64]*run{},
	}
}

// Register adds a kind. It panics on a kind with no name or no Run, on a
// name registered twice, and after Start.
func (q *Queue) Register(k Kind) {
	if k.Name == "" || k.Run == nil {
		panic("jobs: a kind needs a Name and a Run")
	}
	if k.Concurrency < 1 {
		k.Concurrency = 1
	}
	if k.Attempts < 1 {
		k.Attempts = 5
	}
	if k.Backoff <= 0 {
		k.Backoff = 10 * time.Second
	}
	if k.MaxBackoff <= 0 {
		k.MaxBackoff = time.Hour
	}
	if k.MaxBackoff < k.Backoff {
		k.MaxBackoff = k.Backoff
	}
	if k.Timeout <= 0 {
		k.Timeout = time.Minute
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.started {
		panic("jobs: Register after Start")
	}
	if _, taken := q.kinds[k.Name]; taken {
		panic("jobs: the kind " + k.Name + " is registered twice")
	}
	q.kinds[k.Name] = &worker{Kind: k}
}

// ErrUnknownKind is Enqueue's refusal of a kind nobody registered: a job
// no process can run would wait in the table for ever.
var ErrUnknownKind = errors.New("jobs: no kind of that name is registered")

// Enqueue writes a job of a registered kind, to be run as soon as a process
// has a worker free for it. A key already enqueued for the kind writes
// nothing, and false says so, whatever became of the first: the key is what
// makes enqueueing the same event twice safe. A key is required.
//
// With a *sql.DB the queue is woken at once. In a transaction it cannot be,
// the job not existing until the commit: call Wake after it, or the job waits
// for the next Poll.
func (q *Queue) Enqueue(ctx context.Context, ex Executor, kind, key, payload string) (bool, error) {
	q.mu.Lock()
	_, known := q.kinds[kind]
	q.mu.Unlock()
	if !known {
		return false, fmt.Errorf("%w: %q", ErrUnknownKind, kind)
	}
	if key == "" {
		return false, errors.New("jobs: a job needs a key: two jobs with none would be one")
	}
	if q.Seal != nil {
		sealed, err := q.Seal(kind, key, payload)
		if err != nil {
			return false, fmt.Errorf("jobs: %s %s was not sealed, and not enqueued: %w", kind, key, err)
		}
		payload = sealed
	}
	res, err := ex.ExecContext(ctx,
		`insert into borgo_jobs (kind, key, payload) values ($1, $2, $3) on conflict (kind, key) do nothing`, kind, key, payload)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if _, plain := ex.(*sql.DB); plain && n == 1 {
		q.Wake()
	}
	return n == 1, nil
}

// Wake has the queue look for work now instead of at its next Poll.
func (q *Queue) Wake() {
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

// Start reads the table once, to refuse a queue with no table to work on,
// and then claims and runs jobs until Stop - or until borgo.Serve or
// ServeContext shuts down, which stops the queue with the requests in flight:
// after BORGO_SHUTDOWN_DELAY, within BORGO_SHUTDOWN_TIMEOUT.
func (q *Queue) Start(ctx context.Context) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.started {
		return errors.New("jobs: Start called twice")
	}
	if len(q.kinds) == 0 {
		return errors.New("jobs: Start with no kind registered")
	}
	if (q.Seal == nil) != (q.Open == nil) {
		return errors.New("jobs: Seal and Open are set together or not at all")
	}
	if _, err := q.db.ExecContext(ctx, `select id, kind, key, payload, state, attempts, run_at, claim, locked_until,
	        last_error, created_at, updated_at, finished_at from borgo_jobs limit 0`); err != nil {
		return fmt.Errorf("jobs: the borgo_jobs table cannot be read - apply jobs.Schema in a migration first: %w", err)
	}
	q.started = true
	q.stopped = make(chan struct{})
	loopCtx, cancel := context.WithCancel(context.Background())
	q.stopLoop = cancel
	q.runs, q.cancelRuns = context.WithCancel(context.Background())
	q.loop = make(chan struct{})
	q.unhook = stopping.Add(q.Stop)
	go q.serve(loopCtx)
	return nil
}

// Stop claims nothing more and waits, until ctx is done, for the runs going
// on to finish. A run still going then has its context cancelled, and two
// seconds later its job is given back as if it had never been claimed: the
// next process to look runs it, and the attempt is not counted. Stop after
// Stop, or before Start, does nothing.
func (q *Queue) Stop(ctx context.Context) {
	q.mu.Lock()
	if !q.started {
		q.mu.Unlock()
		return
	}
	if q.stopping {
		q.mu.Unlock()
		select {
		case <-q.stopped:
		case <-ctx.Done():
		}
		return
	}
	defer close(q.stopped)
	q.stopping = true
	q.stopLoop()
	q.unhook()
	q.mu.Unlock()
	<-q.loop

	finished := make(chan struct{})
	go func() { q.wg.Wait(); close(finished) }()
	select {
	case <-finished:
		return
	case <-ctx.Done():
	}
	q.cancelRuns()
	select {
	case <-finished:
		return
	case <-time.After(2 * time.Second):
	}
	// a run that would not stop is let go: what it held is given back, and
	// whatever it writes later is refused, the claim no longer being its own
	q.mu.Lock()
	left := make(map[int64]string, len(q.running))
	for id, r := range q.running {
		left[id] = r.claim
	}
	q.mu.Unlock()
	for id, claim := range left {
		q.release(id, claim)
	}
}

func (q *Queue) serve(ctx context.Context) {
	defer close(q.loop)
	q.reap(ctx)
	reaped := time.Now()
	poll := time.NewTicker(q.Poll)
	defer poll.Stop()
	for {
		q.claimDue(ctx)
		if time.Since(reaped) >= q.Reap {
			q.reap(ctx)
			reaped = time.Now()
		}
		select {
		case <-ctx.Done():
			return
		case <-q.wake:
		case <-poll.C:
		}
	}
}

// claimDue takes, for each kind with a worker free, as many due jobs as it
// has workers free; a quiet table costs one query per look
func (q *Queue) claimDue(ctx context.Context) {
	rows, err := q.db.QueryContext(ctx, `select distinct kind from borgo_jobs where state = 'ready' and run_at <= now()`)
	if err != nil {
		if ctx.Err() == nil {
			q.Logf("borgo jobs: what is due: %v", err)
		}
		return
	}
	var due []string
	for rows.Next() {
		var kind string
		if rows.Scan(&kind) == nil {
			due = append(due, kind)
		}
	}
	rows.Close()
	sort.Strings(due)
	for _, name := range due {
		q.mu.Lock()
		w := q.kinds[name]
		free := 0
		if w != nil {
			free = w.Concurrency - w.busy
		}
		q.mu.Unlock()
		if free > 0 {
			q.claim(ctx, w, free)
		}
	}
}

func (q *Queue) claim(ctx context.Context, w *worker, n int) {
	claim := token()
	// held past the run's own deadline: a run is stopped by its context well
	// before another process may take the job from it
	hold := w.Timeout + 30*time.Second
	// not on the loop's context: Stop cancelling it between the commit and
	// the read left jobs claimed that nothing ran
	claimCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	rows, err := q.db.QueryContext(claimCtx,
		`update borgo_jobs j set state = 'running', attempts = j.attempts + 1, claim = $3,
		        locked_until = now() + make_interval(secs => $4), updated_at = now()
		  where j.id in (select id from borgo_jobs where state = 'ready' and kind = $1 and run_at <= now()
		                  order by run_at, id limit $2 for update skip locked)
		 returning j.id, j.key, j.payload, j.attempts`, w.Name, n, claim, hold.Seconds())
	if err != nil {
		if ctx.Err() == nil {
			q.Logf("borgo jobs: claim %s: %v", w.Name, err)
		}
		return
	}
	var got []Job
	unread := false
	for rows.Next() {
		j := Job{Kind: w.Name}
		if err := rows.Scan(&j.ID, &j.Key, &j.Payload, &j.Attempt); err != nil {
			unread = true
			continue
		}
		j.Final = j.Attempt >= w.Attempts
		got = append(got, j)
	}
	if rows.Err() != nil {
		unread = true
	}
	rows.Close()
	q.mu.Lock()
	stopping := q.stopping
	q.mu.Unlock()
	// claimed while the queue was told to stop, or not all read back: given
	// back whole, uncounted, and none of it run here
	if stopping || unread {
		if unread {
			q.Logf("borgo jobs: claim %s: the claimed rows could not be read; given back", w.Name)
		}
		q.write(`update borgo_jobs set state = 'ready', attempts = greatest(attempts - 1, 0), claim = null, locked_until = null,
		                updated_at = now() where claim = $1 and state = 'running'`, claim)
		return
	}
	for _, j := range got {
		runCtx, cancel := context.WithTimeout(q.runs, w.Timeout)
		q.mu.Lock()
		w.busy++
		q.running[j.ID] = &run{claim: claim}
		q.mu.Unlock()
		q.wg.Add(1)
		go q.do(runCtx, cancel, w, j, claim)
	}
}

func (q *Queue) do(ctx context.Context, cancel context.CancelFunc, w *worker, j Job, claim string) {
	defer q.wg.Done()
	defer cancel()
	err := q.open(&j)
	if err == nil {
		err = safely(ctx, w.Run, j)
	}
	// stopped by the shutdown is not failed: it was not let finish
	stopped := q.runs.Err() != nil
	q.mu.Lock()
	w.busy--
	delete(q.running, j.ID)
	q.mu.Unlock()
	switch {
	case stopped && err != nil:
		q.release(j.ID, claim)
	case err == nil:
		q.finish(j.ID, claim)
	default:
		q.failed(w, j, claim, err)
	}
	q.Wake()
}

func (q *Queue) open(j *Job) error {
	if q.Open == nil {
		return nil
	}
	plain, err := q.Open(j.Kind, j.Key, j.Payload)
	if err != nil {
		return Permanent(fmt.Errorf("what it carries cannot be opened: %w", err))
	}
	j.Payload = plain
	return nil
}

func safely(ctx context.Context, run func(context.Context, Job) error, j Job) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("it panicked: %v", p)
		}
	}()
	return run(ctx, j)
}

// the end of a run is written even once the shutdown has begun: on a
// context of its own, short
func (q *Queue) write(query string, args ...any) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := q.db.ExecContext(ctx, query, args...); err != nil {
		q.Logf("borgo jobs: %v", err)
	}
}

func (q *Queue) finish(id int64, claim string) {
	// what it carried is not kept once it is done
	q.write(`update borgo_jobs set state = 'done', payload = '', claim = null, locked_until = null, last_error = '',
	                finished_at = now(), updated_at = now() where id = $1 and claim = $2`, id, claim)
}

func (q *Queue) failed(w *worker, j Job, claim string, err error) {
	said := Scrub(err.Error())
	if j.Final || IsPermanent(err) {
		q.Logf("borgo jobs: %s %d given up at attempt %d: %s", j.Kind, j.ID, j.Attempt, said)
		q.write(`update borgo_jobs set state = 'dead', claim = null, locked_until = null, last_error = $3,
		                finished_at = now(), updated_at = now() where id = $1 and claim = $2`, j.ID, claim, said)
		return
	}
	wait := Backoff(w.Backoff, w.MaxBackoff, j.Attempt)
	q.write(`update borgo_jobs set state = 'ready', claim = null, locked_until = null, last_error = $3,
	                run_at = now() + make_interval(secs => $4), updated_at = now() where id = $1 and claim = $2`,
		j.ID, claim, said, wait.Seconds())
}

func (q *Queue) release(id int64, claim string) {
	q.write(`update borgo_jobs set state = 'ready', attempts = greatest(attempts - 1, 0), claim = null, locked_until = null,
	                run_at = now(), updated_at = now() where id = $1 and claim = $2`, id, claim)
}

// reap gives back what a process that died was running, counting the run it
// did not finish, and sweeps what is old enough to go
func (q *Queue) reap(ctx context.Context) {
	q.mu.Lock()
	kinds := make([]Kind, 0, len(q.kinds))
	for _, w := range q.kinds {
		kinds = append(kinds, w.Kind)
	}
	q.mu.Unlock()
	for _, k := range kinds {
		if _, err := q.db.ExecContext(ctx,
			`update borgo_jobs set state = case when attempts >= $2 then 'dead' else 'ready' end,
			        finished_at = case when attempts >= $2 then now() end,
			        last_error = 'the process running it stopped before it finished',
			        claim = null, locked_until = null, run_at = now(), updated_at = now()
			  where kind = $1 and state = 'running' and locked_until < now()`, k.Name, k.Attempts); err != nil && ctx.Err() == nil {
			q.Logf("borgo jobs: reap %s: %v", k.Name, err)
		}
	}
	if _, err := q.db.ExecContext(ctx,
		`delete from borgo_jobs where (state = 'done' and finished_at < now() - make_interval(secs => $1))
		                           or (state = 'dead' and finished_at < now() - make_interval(secs => $2))`,
		q.KeepDone.Seconds(), q.KeepDead.Seconds()); err != nil && ctx.Err() == nil {
		q.Logf("borgo jobs: sweep: %v", err)
	}
}

// Backoff is the wait after the given failed attempt: base, doubled for each
// attempt after the first, at most max, and then from half of that to all of
// it at random - a thousand jobs that failed together do not all come back
// together.
func Backoff(base, max time.Duration, attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	d := float64(base) * math.Pow(2, float64(attempt-1))
	if d > float64(max) || math.IsInf(d, 0) {
		d = float64(max)
	}
	half := d / 2
	return time.Duration(half + mrand.Float64()*half)
}

func token() string {
	b := make([]byte, 12)
	rand.Read(b)
	return hex.EncodeToString(b)
}
