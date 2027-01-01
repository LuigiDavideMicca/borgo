// Package jobs is work done after the request that caused it, kept in a
// database until it is: a letter, a push, a post to somebody's webhook. No
// other server is needed. A job is a row of the borgo_jobs table, in
// Postgres or, for an app with no Postgres, in SQLite. On Postgres a Queue
// claims rows with FOR UPDATE SKIP LOCKED, so any number of processes on one
// database never take the same one; on SQLite every claim holds the file's
// write lock, to the same end. A run that fails is tried again later,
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
//
// A job can wait for other jobs: EnqueueAfter and EnqueueGraph write one that
// no process runs before every job it waits for is done. It is not a workflow
// engine: the graph is fixed when it is written, and nothing is passed from a
// job to the next.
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
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/stopping"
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
	// the visibility timeout: how long a claimed job is held for the process
	// that claimed it before any process may take it back, as one whose
	// process died. Longer than Timeout, so that a run is stopped by its
	// context before its job can be taken from it; Timeout and thirty
	// seconds when unset
	Visibility time.Duration
	Run        func(ctx context.Context, j Job) error
}

// Job is what a run is given.
type Job struct {
	ID   int64
	Kind string
	Key  string
	// the id of the tenant it was enqueued for, whose context the run has: ""
	// in an app without tenants, "*" for a job of borgo.AcrossTenants
	Tenant string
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
// database. Set its fields before Start, and Backend before Enqueue too.
type Queue struct {
	db *sql.DB
	// the database the table is in: Postgres, the zero value, or SQLite
	Backend Backend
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
	// the statements of Backend, fixed at Start
	sq *queries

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
	// the reaper with the sweep, and the settling of waiting jobs, each one
	// pass at a time: what is asked of one while it is going is remembered,
	// and done by the pass that follows. The settling is always off the loop
	// that claims; the reaper is, but on sqlite while no job waits
	reaping, reapOwed bool
	keeping, owed     bool
	keepers           sync.WaitGroup
	reaps             int
	// the id after which the round over the waiting jobs goes on: moved by
	// the round and by nothing else, or what moved it could keep the round
	// from a part of them
	scanFrom int64
	// what the pass that is owed is to do: go on with the round, and, or,
	// read from the id a call left off at - a pass of its own, which leaves
	// the round where it is
	round, extra bool
	extraFrom    int64
	// this queue has seen a job that waits for another: it enqueued one,
	// settled one, ended a run that one waited for, or read that there is
	// one. Until then it sends what 1.x sent and reads; from then on, for as
	// long as it lives, also what the jobs that wait need. Nothing a job is
	// kept from running by hangs on it, and nothing that lets one go when
	// the job it waits for ends: see seesWaiting
	waits atomic.Bool
	// the loop's own: a claim took nothing, and when the database was last
	// asked whether a job waits
	askSoon bool
	asked   time.Time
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
// Visibility no longer than its Timeout, on a name registered twice, and
// after Start.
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
	if k.Visibility == 0 {
		k.Visibility = k.Timeout + 30*time.Second
	}
	if k.Visibility <= k.Timeout {
		panic("jobs: the Visibility of " + k.Name + " is not longer than its Timeout: its job could be taken from a run still going")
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
	return q.enqueue(ctx, ex, kind, key, payload, func(sq *queries) (string, []any) { return sq.enqueue, nil })
}

// EnqueueAt writes a job that no process runs before at: a reminder the day
// before, a trial's last day. Everything else is Enqueue's - the transaction,
// the key, the refusals - and a time already past is now. The time is compared
// with the database's clock, the one every instance agrees on; the job is run
// at the first look at the table after it, so up to a Poll late. The zero
// time is refused: it is a time nobody set.
func (q *Queue) EnqueueAt(ctx context.Context, ex Executor, kind, key, payload string, at time.Time) (bool, error) {
	if at.IsZero() {
		return false, errors.New("jobs: EnqueueAt was given the zero time: a job for now is Enqueue's")
	}
	return q.enqueue(ctx, ex, kind, key, payload, func(sq *queries) (string, []any) { return sq.enqueueAt, []any{sq.when(at)} })
}

// EnqueueIn writes a job that no process runs before wait has passed, counted
// from now on the database's clock: this machine's is not asked. A wait of
// nothing or less is Enqueue.
func (q *Queue) EnqueueIn(ctx context.Context, ex Executor, kind, key, payload string, wait time.Duration) (bool, error) {
	if wait < 0 {
		wait = 0
	}
	return q.enqueue(ctx, ex, kind, key, payload, func(sq *queries) (string, []any) { return sq.enqueueIn, []any{sq.dur(wait)} })
}

func (q *Queue) enqueue(ctx context.Context, ex Executor, kind, key, payload string, how func(*queries) (string, []any)) (bool, error) {
	q.mu.Lock()
	_, known := q.kinds[kind]
	q.mu.Unlock()
	if !known {
		return false, fmt.Errorf("%w: %q", ErrUnknownKind, kind)
	}
	if key == "" {
		return false, errors.New("jobs: a job needs a key: two jobs with none would be one")
	}
	sq, err := q.queries()
	if err != nil {
		return false, err
	}
	if key, err = rowKey(ctx, key); err != nil {
		return false, err
	}
	if q.Seal != nil {
		sealed, err := q.Seal(kind, key, payload)
		if err != nil {
			return false, fmt.Errorf("jobs: %s %s was not sealed, and not enqueued: %w", kind, key, err)
		}
		payload = sealed
	}
	query, more := how(sq)
	res, err := ex.ExecContext(ctx, query, append([]any{kind, key, payload}, more...)...)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	// a job for later wakes nobody: there is nothing to run yet
	if _, plain := ex.(*sql.DB); plain && n == 1 && more == nil {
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
	sq, err := q.queries()
	if err != nil {
		return err
	}
	q.sq = sq
	// set to nothing by the app: a ticker of nothing has no other way to say it
	// than a panic in a goroutine of its own
	if q.Poll <= 0 {
		q.Poll = time.Second
	}
	if q.Logf == nil {
		q.Logf = func(string, ...any) {}
	}
	schema := "jobs.Schema"
	if q.Backend == SQLite {
		schema = "jobs.SchemaSQLite"
	}
	if _, err := q.db.ExecContext(ctx, sq.probe); err != nil {
		return fmt.Errorf("jobs: the borgo_jobs table cannot be read - apply %s in a migration first: %w", schema, err)
	}
	// the table is there and is 1.x's: every failed run would fail to be
	// written, so this is said before the first job is claimed
	if _, err := q.db.ExecContext(ctx, sq.probe2); err != nil {
		upgrade := strings.Replace(schema, "Schema", "SchemaUpgrade", 1)
		return fmt.Errorf("jobs: the borgo_jobs table is borgo 1.x's, without the history column - apply %s in a migration first, then start this version: %w", upgrade, err)
	}
	// the table is 2.0's of before jobs could wait for others, or 1.x's
	// upgraded by hand with the one statement of history
	upgrade := strings.Replace(schema, "Schema", "SchemaUpgrade", 1)
	if _, err := q.db.ExecContext(ctx, sq.probe3); err != nil {
		return fmt.Errorf("jobs: the borgo_jobs table has the history column and not what a job that waits for others needs, the waiting column and the borgo_job_deps table - apply the statements of %s that follow its first (the first adds history, which is there) in a migration, then start this version: %w", upgrade, err)
	}
	// and one whose upgrade stopped half way: the column is there
	if _, err := q.db.ExecContext(ctx, sq.probe4); err != nil {
		return fmt.Errorf("jobs: the borgo_jobs table has the waiting column and there is no borgo_job_deps table - apply the last two statements of %s, `create table borgo_job_deps` and `create index borgo_job_deps_after`, and `create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1` if that index is not there either, then start this version: %w", upgrade, err)
	}
	if q.Backend == SQLite {
		// without a wait, a write that meets another process's - or another
		// connection's of this pool - fails at once with "database is
		// locked", and the queue would log that every Poll
		var wait int64
		if err := q.db.QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&wait); err != nil {
			return fmt.Errorf("jobs: read sqlite's busy_timeout: %w", err)
		}
		if wait == 0 {
			return errors.New("jobs: the sqlite database was opened with no busy_timeout, and every write that meets another would fail at once - open it with one, as _pragma=busy_timeout(5000) in modernc.org/sqlite's address")
		}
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
	defer q.keepers.Wait()
	q.keep(ctx, true)
	reaped := time.Now()
	poll := time.NewTicker(q.Poll)
	defer poll.Stop()
	for {
		q.claimDue(ctx)
		due := time.Since(reaped) >= q.Reap
		if due {
			reaped = time.Now()
		}
		q.keep(ctx, due)
		select {
		case <-ctx.Done():
			return
		case <-q.wake:
		case <-poll.C:
		}
	}
}

// keep starts what is not claiming, each in a goroutine of its own unless
// one of its kind is going: the reaper with the sweep, when a Reap is due, and
// the pass over the jobs that wait, after each reap and when one is owed. The
// loop that claims waits for neither, so a row another transaction holds, or
// a long chain to cancel, delays no job; and the reaper does not wait for the
// settling, so what a dead process held is given back every Reap whatever
// else is going on. A Reap that comes due while the reaper is still at the
// one before is not lost: it is remembered, and begins when that one ends
func (q *Queue) keep(ctx context.Context, due bool) {
	q.mu.Lock()
	q.reapOwed = q.reapOwed || due
	reap := q.reapOwed && !q.reaping
	if reap {
		q.reapOwed, q.reaping = false, true
		q.reaps++
	}
	rare := q.reaps%orphansEvery == 1
	q.mu.Unlock()
	waits, unread := q.waits.Load(), error(nil)
	// asked at every Reap, and after a claim that took nothing where the look
	// had said a job was due - another queue took it, or it is a job that
	// still waits made ready, which this queue must learn of now: once a Poll
	// at most
	early := !reap && !waits && q.askSoon && time.Since(q.asked) >= q.Poll
	if reap || early {
		waits, unread = q.seesWaiting(ctx)
		q.askSoon, q.asked = false, time.Now()
		if early {
			// nowhere to say it that a Logf which panics would not end the loop
			// from: the read of the next Reap says it
			unread = nil
			due = due || waits
		}
	}
	q.mu.Lock()
	// the round is owed when the Reap falls due, and not when the reaper has
	// ended: a reaper held by a row another transaction has locked, or by a
	// week of rows to sweep, holds no waiting job. The reaper owes one more
	// at its end, for what it buried
	if due && waits {
		q.owed, q.round = true, true
	}
	settle := q.owed && !q.keeping
	if settle {
		q.owed, q.keeping = false, true
	}
	q.mu.Unlock()
	switch {
	// beside the loop: a row of a job the reaper wants, locked by another
	// transaction, holds the reaper and not the claims. On postgres always
	case reap && (waits || q.Backend != SQLite):
		q.keepers.Add(1)
		go func() {
			defer q.keepers.Done()
			// the jobs that wait are looked at after every reap
			defer q.passOver("the reaper", &q.reaping, waits)
			// said here, where a Logf that panics ends a pass and not the process
			if unread != nil && ctx.Err() == nil {
				q.Logf("borgo jobs: whether a job waits for another: %v", unread)
			}
			q.reap(ctx, waits)
			q.sweep(ctx, waits, rare)
		}()
	case reap:
		// sqlite, and no job waits: 1.x's reaper, its two statements, where
		// 1.x ran them. There is no row to lock there, only the file, which
		// the claim waits for as well; and a reaper beside the loop is one
		// more writer for it, each meeting a wait of a millisecond or more
		func() {
			defer q.passOver("the reaper", &q.reaping, false)
			q.reap(ctx, false)
			q.sweep(ctx, false, rare)
		}()
	}
	if settle {
		q.keepers.Add(1)
		go func() {
			defer q.keepers.Done()
			defer q.passOver("the pass over the jobs that wait", &q.keeping, false)
			q.settleWaiting(ctx)
		}()
	}
}

// seesWaiting says whether this queue has seen a job that waits for another,
// asking the database for as long as it has not - once a Reap, and after a
// claim that took nothing: one read, of the first row of borgo_job_deps and
// of the index of the waiting.
//
// What hangs on the answer is only the upkeep of the jobs that wait: the
// statement that puts back to waiting a job made ready too soon, the sweep of
// the rows of borgo_job_deps that belong to no job, and the pass over the
// waiting jobs. What keeps a job from running before the jobs it waits for
// does not: it is in the row, due at a time that does not come, and in the
// claim, which refuses a job with a row of borgo_job_deps whatever this
// says. Nor does what lets a job go when the one it waits for ends: the end
// of a run asks who waits for it, every time, on both engines.
// A read that fails is taken for a yes, that once, and its error is the
// caller's to say
func (q *Queue) seesWaiting(ctx context.Context) (bool, error) {
	if q.waits.Load() {
		return true, nil
	}
	read, cancel := context.WithTimeout(ctx, statementDeadline)
	defer cancel()
	var some bool
	if err := q.db.QueryRowContext(read, q.sq.after.anyWaits).Scan(&some); err != nil {
		return true, err
	}
	if some {
		q.waits.Store(true)
	}
	return some, nil
}

// passOver is the end of a pass, deferred by it: also of one that panicked.
// Nothing in a pass is the app's but Logf; its panic is said, where saying it
// does not panic in its turn, and the next pass goes on as if this one had
// ended - as a job whose Run panics is a job that failed, and not the end of
// the process
func (q *Queue) passOver(what string, going *bool, settle bool) {
	p := recover()
	q.mu.Lock()
	*going = false
	q.owed, q.round = q.owed || settle, q.round || settle
	again := q.owed || q.reapOwed
	q.mu.Unlock()
	if again {
		q.Wake()
	}
	if p != nil {
		defer func() { recover() }()
		q.Logf("borgo jobs: %s panicked, and the next one goes on: %v", what, p)
	}
}

// claimDue takes, for each kind with a worker free, as many due jobs as it
// has workers free; a quiet table costs one query per look, and a queue with
// every worker busy none
func (q *Queue) claimDue(ctx context.Context) {
	q.mu.Lock()
	idle := make([]any, 0, len(q.kinds))
	for name, w := range q.kinds {
		if w.busy < w.Concurrency {
			idle = append(idle, name)
		}
	}
	q.mu.Unlock()
	if len(idle) == 0 {
		return
	}
	rows, err := q.db.QueryContext(ctx, q.sq.due(len(idle)), idle...)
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
	// a read cut short is a tick that saw fewer kinds: said, and the kinds it
	// did read are still worked
	if err := rows.Err(); err != nil && ctx.Err() == nil {
		q.Logf("borgo jobs: what is due: %v", err)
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
	// the job is this run's until then, by this machine's clock and a little
	// less: the end of the run is written for as long
	held := time.Now().Add(w.Visibility - time.Second)
	// held past the run's own deadline: a run is stopped by its context well
	// before another process may take the job from it
	hold := w.Visibility
	// not on the loop's context: Stop cancelling it between the commit and
	// the read left jobs claimed that nothing ran
	claimCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	rows, err := q.db.QueryContext(claimCtx, q.sq.claim, w.Name, n, claim, q.sq.dur(hold))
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
		q.write(q.sq.giveBack, claim)
		return
	}
	// the look said the kind had a job due and none was taken: another process
	// took it, or it is one made ready with what it waits for not over, which
	// the claim refuses. Such a job is put back to waiting, or it would be found
	// due at every look, and with it at the head of its kind every job behind
	// it would wait. A queue that has seen a job that waits puts it back; one
	// that has not asks first whether there is one, at its next turn and not
	// at its next Reap
	if len(got) == 0 {
		if q.waits.Load() {
			q.rewait(claimCtx, w.Name)
		} else {
			q.askSoon = true
		}
	}
	for _, j := range got {
		runCtx, cancel := context.WithTimeout(q.runs, w.Timeout)
		q.mu.Lock()
		w.busy++
		q.running[j.ID] = &run{claim: claim}
		q.mu.Unlock()
		q.wg.Add(1)
		go q.do(runCtx, cancel, w, j, claim, held)
	}
}

func (q *Queue) do(ctx context.Context, cancel context.CancelFunc, w *worker, j Job, claim string, held time.Time) {
	defer q.wg.Done()
	defer cancel()
	// Open is the app's code too, and gets whatever the table holds: its
	// panic is this job's failure, as one in Run is
	err := safely(ctx, func(ctx context.Context, j Job) error {
		if err := q.open(&j); err != nil {
			return err
		}
		j.Tenant, j.Key = ofRow(j.Key)
		ctx, err := j.context(ctx)
		if err != nil {
			return err
		}
		return w.Run(ctx, j)
	}, j)
	// stopped by the shutdown is not failed: it was not let finish
	stopped := q.runs.Err() != nil
	q.mu.Lock()
	w.busy--
	// unless the job was taken back from this run and is another's by now
	if r := q.running[j.ID]; r != nil && r.claim == claim {
		delete(q.running, j.ID)
	}
	q.mu.Unlock()
	switch {
	case stopped && err != nil:
		q.release(j.ID, claim)
	case err == nil:
		q.finish(j.ID, claim, held)
	default:
		q.failed(w, j, claim, held, err)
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

// how long after a write that failed it is tried again: a database that
// restarts is back in seconds
var writeAgain = []time.Duration{250 * time.Millisecond, 3 * time.Second}

// the end of a run is written even once the shutdown has begun: on a
// context of its own, short. A write that fails is tried again, or a job that
// is done would be held until its time runs out, and run again: each of these
// names the claim, so one that was written after all changes nothing twice
func (q *Queue) write(query string, args ...any) {
	for try := 0; ; try++ {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_, err := q.db.ExecContext(ctx, query, args...)
		cancel()
		if err == nil {
			return
		}
		// not past the grace of a shutdown
		if try >= len(writeAgain) || q.runs.Err() != nil {
			q.Logf("borgo jobs: %v", err)
			return
		}
		select {
		case <-time.After(writeAgain[try]):
		case <-q.runs.Done():
		}
	}
}

// end is write for the statement that ends a run for good, and says whether
// another job waits for this one. On postgres the statement looks, in the
// index of borgo_job_deps, and returns it. On sqlite it is 1.x's statement,
// and then one read by that index: whatever this queue has seen - a job
// another Queue made wait for this one, or this one a moment ago while the
// statement waited for the file, is found there and then. Nothing falls
// between the two on sqlite, which writes one at a time: an enqueue after this
// job that committed before the end was written has its row there to be read,
// and one that writes after it reads the job as done itself. A read that
// fails owes a round over the waiting jobs, and is not the end's to try
// again. A write that was made and not heard of is not made twice, the claim
// being gone; what waited is then the reaper's to settle.
//
// It is tried for as long as the job is this run's - until held, when another
// process may take the job back - and not three times: a run that succeeded
// is not run again, or buried on its last attempt, because the database was
// away for half a minute
func (q *Queue) end(held time.Time, query string, args ...any) bool {
	for try := 0; ; try++ {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		var awaited bool
		var err error
		if q.sq.awaited == "" {
			err = q.db.QueryRowContext(ctx, query, args...).Scan(&awaited)
		} else if _, err = q.db.ExecContext(ctx, query, args...); err == nil {
			// a claim that was gone ended nothing, and what waits for the job
			// is settled by whoever ends it: asked all the same, it costs a read
			if q.db.QueryRowContext(ctx, q.sq.awaited, args[0]).Scan(&awaited) != nil {
				cancel()
				q.owe()
				return false
			}
		}
		cancel()
		if err == nil {
			if awaited {
				q.waits.Store(true)
			}
			return awaited
		}
		// the job is no longer this run's: taken back, and another's by now
		if errors.Is(err, sql.ErrNoRows) {
			return false
		}
		wait := writeAgain[len(writeAgain)-1]
		if try < len(writeAgain) {
			wait = writeAgain[try]
		}
		// not past the grace of a shutdown, and not past the hold
		if q.runs.Err() != nil || time.Now().Add(wait).After(held) {
			q.Logf("borgo jobs: the end of a run was not written after %d tries, and the job will be run again: %v", try+1, err)
			return false
		}
		select {
		case <-time.After(wait):
		case <-q.runs.Done():
		}
	}
}

func (q *Queue) finish(id int64, claim string, held time.Time) {
	// what it carried is not kept once it is done
	if q.end(held, q.sq.finish, id, claim) {
		q.ended(id)
	}
}

func (q *Queue) failed(w *worker, j Job, claim string, held time.Time, err error) {
	said := Scrub(err.Error())
	if j.Final || IsPermanent(err) {
		q.Logf("borgo jobs: %s %d given up at attempt %d: %s", j.Kind, j.ID, j.Attempt, said)
		if q.end(held, q.sq.die, j.ID, claim, said, attemptLine(j.Attempt, time.Now(), said)) {
			q.ended(j.ID)
		}
		return
	}
	wait := Backoff(w.Backoff, w.MaxBackoff, j.Attempt)
	q.write(q.sq.later, j.ID, claim, said, q.sq.dur(wait), attemptLine(j.Attempt, time.Now(), said))
}

func (q *Queue) release(id int64, claim string) {
	q.write(q.sq.release, id, claim)
}

// timed is ExecContext with the deadline every statement of the reaper has:
// a row another transaction holds stops the statement, and not for ever
func (q *Queue) timed(ctx context.Context, query string, args ...any) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, statementDeadline)
	defer cancel()
	res, err := q.db.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// reap gives back what a process that died was running, counting the run it
// did not finish
func (q *Queue) reap(ctx context.Context, waits bool) {
	q.mu.Lock()
	kinds := make([]Kind, 0, len(q.kinds))
	for _, w := range q.kinds {
		kinds = append(kinds, w.Kind)
	}
	q.mu.Unlock()
	for _, k := range kinds {
		if _, err := q.timed(ctx, q.sq.reap, k.Name, k.Attempts, reapPrefix(time.Now()), reapSuffix); err != nil && ctx.Err() == nil {
			q.Logf("borgo jobs: reap %s: %v", k.Name, err)
		}
		if waits {
			q.rewait(ctx, k.Name)
		}
	}
}

// sweep deletes what is old enough to go. A job that is done and still
// waited for is not old enough, whatever its age: the statement asks, so what
// waits for it is let go while it is still there to be read. A job's rows of
// borgo_job_deps are never deleted before the job: with the rows gone and
// the job still there, a Retry of a job cancelled for another made it ready
// with nothing to wait for. They are left, rows of a job that is gone, to the
// statement that reads both tables whole for such rows, which is run at the
// start and every thirtieth time by a queue that has seen a job that waits
func (q *Queue) sweep(ctx context.Context, waits, rare bool) {
	if _, err := q.timed(ctx, q.sq.sweep, q.sq.dur(q.KeepDone), q.sq.dur(q.KeepDead)); err != nil && ctx.Err() == nil {
		q.Logf("borgo jobs: sweep: %v", err)
	}
	if !rare || !waits {
		return
	}
	if _, err := q.timed(ctx, q.sq.after.orphans); err != nil && ctx.Err() == nil {
		q.Logf("borgo jobs: the rows of jobs that are gone: %v", err)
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
