package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// IfFailed is what becomes of a job when one it waits for does not succeed:
// it died, or it was cancelled, discarded or swept before it was done.
type IfFailed int

const (
	// CancelIt, the zero value: the job is dead without having run, and its
	// error names the job it waited for. What waits for it is treated alike
	CancelIt IfFailed = iota
	// RunAnyway: a job that died or is gone counts as over, and the job runs
	// once every job it waits for is done, dead or gone. For a step that
	// tidies up
	RunAnyway
)

// After is what a job waits for. Provisional, new in 2.0.
type After struct {
	// the ids of jobs that exist, 64 at most; with none the job waits for
	// nothing
	Jobs     []int64
	IfFailed IfFailed
}

// Step is one job of a graph. Provisional, new in 2.0.
type Step struct {
	// what the other steps of the graph call it, in their After
	Name string
	// as Enqueue takes them
	Kind, Key, Payload string
	// the names of the steps this one runs after
	After    []string
	IfFailed IfFailed
}

// Enqueued is a step as EnqueueGraph wrote it, or found it.
type Enqueued struct {
	Name string
	ID   int64
	// false when the key was already in the table: nothing was written, and
	// ID is the job that has it
	Fresh bool
}

var (
	// ErrNoSuchJob is EnqueueAfter's refusal of an id that is no job: it may
	// have succeeded and been swept, or never have existed, and nothing tells
	// which.
	ErrNoSuchJob = errors.New("jobs: no job has that id")
	// ErrCycle is EnqueueGraph's refusal of steps that wait for each other.
	ErrCycle = errors.New("jobs: the steps wait for each other")
)

const (
	maxAfter = 64
	maxSteps = 256
)

// afterQueries is every statement of a job that waits for others, in one
// backend's spelling
type afterQueries struct {
	enqueueID, enqueueWaiting, idOf, addDep string
	dependants, lock, dropMet, failedDep    string
	cancelIt, letGo, orphans, rewait        string
	// the rows of the dead jobs the sweep is about to delete
	swept               string
	dropDeps, waitedFor string
	// the waiting jobs a settle would move, 500 at a time, by three roads
	ended, moved, bare string
	// how many of n ids are jobs; what n jobs of a page wait for
	exist, waitsFor func(n int) string
}

var dollarRe = regexp.MustCompile(`\$(\d+)`)

func sqliteSpelling(s string) string {
	return strings.ReplaceAll(dollarRe.ReplaceAllString(s, "?$1"), "now()", sqliteNow)
}

// afterIn spells the statements, written once in postgres's way
func afterIn(spell func(string) string) *afterQueries {
	lite := spell("now()") != "now()"
	never, lock, since := postgresNever, `select id from borgo_jobs where id = $1 for update`, `now() - make_interval(secs => $1)`
	if lite {
		// sqlite has one lock, the file's, taken by the first statement that
		// writes: this one writes nothing new, to be that statement
		never, lock, since = sqliteNever, `update borgo_jobs set waiting = waiting where id = $1`, `now() - $1`
	}
	marks := func(n int) string {
		var b strings.Builder
		for i := 1; i <= n; i++ {
			if i > 1 {
				b.WriteString(", ")
			}
			b.WriteString("$" + strconv.Itoa(i))
		}
		return b.String()
	}
	return &afterQueries{
		enqueueID: spell(`insert into borgo_jobs (kind, key, payload) values ($1, $2, $3) on conflict (kind, key) do nothing returning id`),
		enqueueWaiting: spell(`insert into borgo_jobs (kind, key, payload, waiting, run_at) values ($1, $2, $3, 1, ` + never + `)
		    on conflict (kind, key) do nothing returning id`),
		idOf: spell(`select id from borgo_jobs where kind = $1 and key = $2`),
		// read and not locked: whoever enqueues after a job holds nothing of it
		exist: func(n int) string {
			return spell(`select count(*) from borgo_jobs where id in (` + marks(n) + `)`)
		},
		addDep:     spell(`insert into borgo_job_deps (job_id, after_id, run_anyway) values ($1, $2, $3)`),
		dependants: spell(`select job_id from borgo_job_deps where after_id = $1 order by job_id`),
		lock:       spell(lock),
		// a row goes when what it names is done - or, for a job that runs
		// anyway, is neither waiting nor running: dead, or no longer there
		dropMet: spell(`delete from borgo_job_deps where job_id = $1 and (
		        exists (select 1 from borgo_jobs a where a.id = borgo_job_deps.after_id and a.state = 'done')
		     or (run_anyway = 1 and not exists (select 1 from borgo_jobs a
		             where a.id = borgo_job_deps.after_id and a.state in ('ready', 'running'))))`),
		failedDep: spell(`select d.after_id, coalesce(a.kind, ''), coalesce(a.key, ''), a.id is null
		   from borgo_job_deps d left join borgo_jobs a on a.id = d.after_id
		  where d.job_id = $1 and (a.id is null or a.state = 'dead') order by d.after_id limit 1`),
		cancelIt: spell(`update borgo_jobs set state = 'dead', waiting = 0, run_at = now(), last_error = $2, finished_at = now(), updated_at = now()
		  where id = $1 and state = 'ready' and waiting = 1
		  returning exists (select 1 from borgo_job_deps d where d.after_id = borgo_jobs.id)`),
		letGo: spell(`update borgo_jobs set waiting = 0, run_at = now(), updated_at = now()
		  where id = $1 and state = 'ready' and waiting = 1
		    and not exists (select 1 from borgo_job_deps d where d.job_id = borgo_jobs.id)`),
		// what waits for a job that ended a short while ago: from the index of
		// the finished, a few rows, to the rows that name them. Every Reap
		ended: spell(`select distinct d.job_id from borgo_jobs a
		    join borgo_job_deps d on d.after_id = a.id join borgo_jobs j on j.id = d.job_id
		  where a.state in ('done', 'dead') and a.finished_at > ` + since + ` and j.waiting = 1 and j.state = 'ready' and d.job_id > $2
		  order by d.job_id limit 500`),
		// every waiting job that names a job that is over or gone: from
		// borgo_job_deps, all of it. At the start and now and then
		moved: spell(`select distinct d.job_id from borgo_job_deps d
		    join borgo_jobs j on j.id = d.job_id left join borgo_jobs a on a.id = d.after_id
		  where j.waiting = 1 and j.state = 'ready' and (a.id is null or a.state in ('done', 'dead')) and d.job_id > $1
		  order by d.job_id limit 500`),
		// and every waiting job that names none: by the index of the waiting
		bare: spell(`select j.id from borgo_jobs j where j.waiting = 1 and j.state = 'ready' and j.id > $1
		    and not exists (select 1 from borgo_job_deps d where d.job_id = j.id) order by j.id limit 500`),
		// a job that is ready and due and still has a row of what it waits
		// for - 1.x's Retry of a cancelled one makes it so - waits again
		rewait: spell(`update borgo_jobs set waiting = 1, run_at = ` + never + `, updated_at = now()
		  where state = 'ready' and waiting = 0 and kind = $1 and run_at <= now()
		    and exists (select 1 from borgo_job_deps d where d.job_id = borgo_jobs.id) returning id`),
		swept: spell(`delete from borgo_job_deps where job_id in
		    (select id from borgo_jobs where state = 'dead' and finished_at < ` + since + `)`),
		orphans:  spell(`delete from borgo_job_deps where not exists (select 1 from borgo_jobs j where j.id = borgo_job_deps.job_id)`),
		dropDeps: spell(`delete from borgo_job_deps where job_id = $1`),
		waitedFor: spell(`select d.after_id, coalesce(a.kind, ''), coalesce(a.key, ''), coalesce(` + shownState("now()") + `, '')
		   from borgo_job_deps d left join borgo_jobs a on a.id = d.after_id where d.job_id = $1 order by d.after_id`),
		waitsFor: func(n int) string {
			return spell(`select job_id, after_id from borgo_job_deps where job_id in (` + marks(n) + `) order by job_id, after_id`)
		},
	}
}

// querier is a *sql.Tx, as the statements here use it
type querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// EnqueueAfter writes a job that no process runs before every job of
// after.Jobs is done, and returns its id, for a later job to wait for in its
// turn. With no job to wait for it is Enqueue that returns the id.
//
// The job and what it waits for are written in tx, or not at all; with a nil
// tx, in a transaction of the queue's own, committed before this returns, and
// the queue is woken. A key already enqueued for the kind writes nothing,
// false says so, and the id is the job that has the key.
//
// A job waited for that is already done is not waited for. One that is
// already dead is, by after.IfFailed, the end of this one or nothing to it.
// An id that is no job is refused with ErrNoSuchJob. A key already taken
// changes nothing at all: the job that has it does not come to wait for
// after.Jobs.
//
// Nothing of the jobs waited for is locked: a transaction left open holds up
// the job it writes and no other. A job waited for that ends while it is open
// is seen at the commit by this process, when its queue is started - call Wake
// after the commit - and otherwise by the next pass of any process's reaper.
// Provisional, new in 2.0.
func (q *Queue) EnqueueAfter(ctx context.Context, tx *sql.Tx, kind, key, payload string, after After) (int64, bool, error) {
	if len(after.Jobs) > maxAfter {
		return 0, false, fmt.Errorf("jobs: a job waits for %d others at most, not %d", maxAfter, len(after.Jobs))
	}
	for _, id := range after.Jobs {
		if id <= 0 {
			return 0, false, fmt.Errorf("%w: %d", ErrNoSuchJob, id)
		}
	}
	w := writing{kind: kind, key: key, payload: payload, after: after.Jobs, runAnyway: after.IfFailed == RunAnyway, settle: true}
	if err := q.sealed(&w); err != nil {
		return 0, false, err
	}
	err := q.inTx(ctx, tx, func(sq *queries, tx querier) error { return q.writeJob(ctx, sq, tx, &w) })
	if err != nil {
		return 0, false, err
	}
	q.written(ctx, tx == nil, []*writing{&w})
	return w.id, w.fresh, nil
}

// EnqueueGraph writes a small graph of jobs, all of it or none: each step is
// a job that runs after the steps its After names are done. The steps may be
// given in any order; a name used twice, a name no step has, a kind and key
// used twice and steps that wait for each other are refused before anything
// is written, the last with ErrCycle. 256 steps at most.
//
// A step whose key is already in the table writes nothing, and the job that
// has the key stands for it: what comes after waits for that one. The same
// graph enqueued twice is enqueued once. The transaction is EnqueueAfter's.
// The answer has the steps in the order they were given. Provisional, new in
// 2.0.
func (q *Queue) EnqueueGraph(ctx context.Context, tx *sql.Tx, steps []Step) ([]Enqueued, error) {
	if len(steps) > maxSteps {
		return nil, fmt.Errorf("jobs: a graph has %d steps at most, not %d", maxSteps, len(steps))
	}
	order, err := sorted(steps)
	if err != nil {
		return nil, err
	}
	jobs := make([]writing, len(steps))
	keys := map[[2]string]bool{}
	for i, s := range steps {
		if len(s.After) > maxAfter {
			return nil, fmt.Errorf("jobs: a job waits for %d others at most, and the step %q for %d", maxAfter, s.Name, len(s.After))
		}
		if keys[[2]string{s.Kind, s.Key}] {
			return nil, fmt.Errorf("jobs: two steps are %s %s: they would be one job", s.Kind, s.Key)
		}
		keys[[2]string{s.Kind, s.Key}] = true
		jobs[i] = writing{kind: s.Kind, key: s.Key, payload: s.Payload, runAnyway: s.IfFailed == RunAnyway}
		if err := q.sealed(&jobs[i]); err != nil {
			return nil, err
		}
	}
	at := map[string]int{}
	for i, s := range steps {
		at[s.Name] = i
	}
	err = q.inTx(ctx, tx, func(sq *queries, tx querier) error {
		for _, i := range order {
			w := &jobs[i]
			for _, name := range steps[i].After {
				dep := &jobs[at[name]]
				w.after = append(w.after, dep.id)
				// a job that was already there may be over: one this call
				// wrote is not
				if !dep.fresh {
					w.settle = true
				}
			}
			if err := q.writeJob(ctx, sq, tx, w); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	all := make([]*writing, len(jobs))
	for i := range jobs {
		all[i] = &jobs[i]
	}
	q.written(ctx, tx == nil, all)
	out := make([]Enqueued, len(steps))
	for i, s := range steps {
		out[i] = Enqueued{Name: s.Name, ID: jobs[i].id, Fresh: jobs[i].fresh}
	}
	return out, nil
}

// sorted is the steps' places in an order in which each comes after what it
// waits for, or the reason there is none
func sorted(steps []Step) ([]int, error) {
	at := map[string]int{}
	for i, s := range steps {
		if s.Name == "" {
			return nil, errors.New("jobs: a step needs a Name")
		}
		if _, twice := at[s.Name]; twice {
			return nil, fmt.Errorf("jobs: two steps are named %q", s.Name)
		}
		at[s.Name] = i
	}
	left := make([]int, len(steps))
	next := make([][]int, len(steps))
	for i, s := range steps {
		seen := map[string]bool{}
		for _, name := range s.After {
			j, known := at[name]
			if !known {
				return nil, fmt.Errorf("jobs: the step %q runs after %q, and no step has that name", s.Name, name)
			}
			if j == i {
				return nil, fmt.Errorf("%w: %q runs after itself", ErrCycle, s.Name)
			}
			if seen[name] {
				continue
			}
			seen[name] = true
			left[i]++
			next[j] = append(next[j], i)
		}
	}
	order := make([]int, 0, len(steps))
	for i := range steps {
		if left[i] == 0 {
			order = append(order, i)
		}
	}
	for n := 0; n < len(order); n++ {
		for _, i := range next[order[n]] {
			if left[i]--; left[i] == 0 {
				order = append(order, i)
			}
		}
	}
	if len(order) != len(steps) {
		var in []string
		for i, s := range steps {
			if left[i] > 0 {
				in = append(in, s.Name)
			}
		}
		return nil, fmt.Errorf("%w: %s", ErrCycle, strings.Join(in, ", "))
	}
	return order, nil
}

// writing is one job on its way into the table
type writing struct {
	kind, key, payload string
	after              []int64
	runAnyway          bool
	// whether what it waits for may already be over, and must be looked at
	settle bool
	id     int64
	fresh  bool
}

// sealed refuses what Enqueue refuses, before anything is written, and seals
// what the job carries
func (q *Queue) sealed(w *writing) error {
	q.mu.Lock()
	_, known := q.kinds[w.kind]
	q.mu.Unlock()
	if !known {
		return fmt.Errorf("%w: %q", ErrUnknownKind, w.kind)
	}
	if w.key == "" {
		return errors.New("jobs: a job needs a key: two jobs with none would be one")
	}
	if q.Seal != nil {
		sealed, err := q.Seal(w.kind, w.key, w.payload)
		if err != nil {
			return fmt.Errorf("jobs: %s %s was not sealed, and not enqueued: %w", w.kind, w.key, err)
		}
		w.payload = sealed
	}
	return nil
}

// inTx runs do in the caller's transaction, or in one of the queue's own
// that is committed when do returns no error, the queue then woken
func (q *Queue) inTx(ctx context.Context, tx *sql.Tx, do func(*queries, querier) error) error {
	sq, err := q.queries()
	if err != nil {
		return err
	}
	if tx != nil {
		return do(sq, tx)
	}
	own, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := do(sq, own); err != nil {
		own.Rollback()
		return err
	}
	if err := own.Commit(); err != nil {
		return err
	}
	q.Wake()
	return nil
}

// written is told of the jobs a call wrote, once they are written: a job
// waited for may have ended while the transaction was open, seen by neither
// side - the one that ended it found no row of this job, and this job's own
// look inside the transaction found it still going. So each job that waits is
// looked at again after the commit: now, when the transaction was the
// queue's; when it was the caller's, by this queue at its next look at the
// table, as soon as the job is there. What that misses - a process that only
// enqueues, a job that ends in the very moment - is the reaper's.
func (q *Queue) written(ctx context.Context, committed bool, jobs []*writing) {
	sq, err := q.queries()
	if err != nil {
		return
	}
	for _, w := range jobs {
		if !w.fresh || len(w.after) == 0 {
			continue
		}
		due := time.Now()
		if committed {
			s, err := q.settle(ctx, sq, w.id)
			if err != nil {
				q.logf("borgo jobs: settle job %d: %v", w.id, err)
			} else if s.died && s.awaited {
				q.settleAfter(ctx, sq, w.id, time.Now().Add(inlineBudget))
			}
			if err == nil && !s.waits {
				continue
			}
			// still waiting: once more in a moment, for the job that was ending
			due = due.Add(lookAgain)
		}
		q.unsettle(w.id, due, committed)
	}
}

func (q *Queue) writeJob(ctx context.Context, sq *queries, tx querier, w *writing) error {
	after := unique(w.after)
	insert := sq.after.enqueueID
	if len(after) > 0 {
		insert = sq.after.enqueueWaiting
		args := make([]any, len(after))
		for i, id := range after {
			args[i] = id
		}
		var n int
		if err := tx.QueryRowContext(ctx, sq.after.exist(len(after)), args...).Scan(&n); err != nil {
			return err
		}
		if n != len(after) {
			return fmt.Errorf("%w: %s %s was to run after %v, and %d of them are jobs", ErrNoSuchJob, w.kind, w.key, after, n)
		}
	}
	w.after = after
	for try := 0; ; try++ {
		err := tx.QueryRowContext(ctx, insert, w.kind, w.key, w.payload).Scan(&w.id)
		if err == nil {
			w.fresh = true
			break
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		// the key was taken: the job that has it is left as it is
		err = tx.QueryRowContext(ctx, sq.after.idOf, w.kind, w.key).Scan(&w.id)
		if err == nil {
			w.fresh = false
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		// taken and then not found: the job that had the key went between the
		// two statements, or this transaction reads a table of before it. Once more
		if try == 1 {
			return fmt.Errorf("jobs: %s %s was not written, its key being taken, and the job that has the key cannot be read from this transaction - one that reads the table as it was when it began (repeatable read) does not see it: enqueue in a transaction that reads what is committed", w.kind, w.key)
		}
	}
	if len(after) == 0 {
		return nil
	}
	anyway := 0
	if w.runAnyway {
		anyway = 1
	}
	for _, id := range after {
		if _, err := tx.ExecContext(ctx, sq.after.addDep, w.id, id, anyway); err != nil {
			return err
		}
	}
	if !w.settle {
		return nil
	}
	_, err := settleIn(ctx, sq, tx, w.id)
	return err
}

func unique(ids []int64) []int64 {
	if len(ids) == 0 {
		return nil
	}
	out := append([]int64(nil), ids...)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	n := 1
	for _, id := range out[1:] {
		if id != out[n-1] {
			out[n] = id
			n++
		}
	}
	return out[:n]
}
