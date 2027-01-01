package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Waited is a job another one waits for, or waited for when it was cancelled.
type Waited struct {
	ID   int64  `json:"id"`
	Kind string `json:"kind"`
	Key  string `json:"key"`
	// one of the seven states; "" when the job is gone - cancelled,
	// discarded or swept
	State string `json:"state"`
}

const (
	// how long a call that settles what waits for a job - Cancel, Retry, the
	// end of a run - goes on down a chain before it leaves the rest to the
	// queue's own pass
	inlineBudget = time.Second
	// how long one pass of the queue settles for before the next takes over
	passBudget = 10 * time.Second
	// the deadline of each statement of the reaper and of a settle: a row
	// another transaction holds stops one statement, for this long
	statementDeadline = 30 * time.Second
	// the jobs that wait are read this many at a time, and a pass reads this
	// many of them at most: the next begins where it stopped
	scanBatch = 1000
	scanMost  = 10000
	// every so many passes of the reaper, the rows of jobs that are gone -
	// a Cancel cut short, a 1.x process - are looked for, both tables read whole
	orphansEvery = 30
)

// settled is what a look at one waiting job did to it
type settled struct {
	// there is a job of that id to look at
	found bool
	// it was let go: it is ready
	released bool
	// it was cancelled, and other jobs wait for it in their turn
	died, awaited bool
	// cancelled for a job that is no longer there, and not for one that failed
	gone bool
	// it is there and neither: it waits still, or never did
	waits bool
}

// named is a kind or a key as another job's error may carry it: of a
// length, and with nothing that is not print
func named(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == utf8.RuneError {
			return -1
		}
		return r
	}, s)
	if utf8.RuneCountInString(s) > 80 {
		s = string([]rune(s)[:80]) + "…"
	}
	return s
}

func notRun(id int64, kind, key string, gone bool) string {
	if gone {
		return fmt.Sprintf("not run: the job it waited for (job %d) was no longer there to be checked - cancelled, deleted, or swept; a retry of this job waits for it again and ends here again: discard it and enqueue it again", id)
	}
	_, key = ofRow(key)
	return fmt.Sprintf("not run: the job it waited for, %s %s (job %d), failed", named(kind), named(key), id)
}

// settleIn looks at one job that waits, inside a transaction: the rows of
// what it waits for are deleted where that is over, and then the job is
// cancelled, let go, or left to wait. Every statement reads the table as it
// is - the state of each job waited for, not a word that one of them ended -
// so it can be run at any time, any number of times, by any process: a job is
// let go only when no row is left, and a row is deleted only for a job read
// as done, or as over when the row says to run anyway.
func settleIn(ctx context.Context, sq *queries, tx querier, id int64) (settled, error) {
	var s settled
	// one settle of a job at a time: two jobs it waits for that end together
	// would each see the other's row still there, and neither let it go
	res, err := tx.ExecContext(ctx, sq.after.lock, id)
	if err != nil {
		return s, err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return s, err
	}
	s.found = true
	if _, err := tx.ExecContext(ctx, sq.after.dropMet, id); err != nil {
		return s, err
	}
	var failed int64
	var kind, key string
	var gone bool
	err = tx.QueryRowContext(ctx, sq.after.failedDep, id).Scan(&failed, &kind, &key, &gone)
	switch {
	case err == nil:
		err := tx.QueryRowContext(ctx, sq.after.cancelIt, id, notRun(failed, kind, key, gone)).Scan(&s.awaited)
		if errors.Is(err, sql.ErrNoRows) {
			// not waiting: dead already, or run by now
			return s, nil
		}
		if err != nil {
			return s, err
		}
		s.died, s.gone = true, gone
		return s, nil
	case !errors.Is(err, sql.ErrNoRows):
		return s, err
	}
	res, err = tx.ExecContext(ctx, sq.after.letGo, id)
	if err != nil {
		return s, err
	}
	n, err := res.RowsAffected()
	s.released = n == 1
	s.waits = !s.released
	return s, err
}

// settle is settleIn in a transaction of its own, with a deadline of its own
func (q *Queue) settle(ctx context.Context, sq *queries, id int64) (settled, error) {
	q.waits.Store(true)
	ctx, cancel := context.WithTimeout(ctx, statementDeadline)
	defer cancel()
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return settled{}, err
	}
	s, err := settleIn(ctx, sq, tx, id)
	if err != nil {
		tx.Rollback()
		return settled{}, err
	}
	if err := tx.Commit(); err != nil {
		return settled{}, err
	}
	if s.released {
		q.Wake()
	}
	return s, nil
}

// settleAfter settles what waits for a job that has ended or is gone, and
// what waits for each of those that are cancelled for it, a job at a time,
// each in its own transaction, until the time given. What is left then, and
// what failed, is found by the queue's pass - here, which is told where the
// chain was left, or in another process.
func (q *Queue) settleAfter(ctx context.Context, sq *queries, id int64, until time.Time) {
	ended := []int64{id}
	for len(ended) > 0 {
		if time.Now().After(until) || ctx.Err() != nil {
			// what waits for these is newer than they are: the pass begins there
			from := ended[0]
			for _, id := range ended {
				from = min(from, id)
			}
			q.oweFrom(from)
			return
		}
		id, ended = ended[0], ended[1:]
		waiting, err := q.ids(ctx, sq.after.dependants, id)
		if err != nil {
			q.logf("borgo jobs: what waits for job %d: %v", id, err)
			q.owe()
			continue
		}
		for _, w := range waiting {
			s, err := q.settle(ctx, sq, w)
			if err != nil {
				q.logf("borgo jobs: settle job %d: %v", w, err)
				q.owe()
				continue
			}
			if s.died && s.awaited {
				ended = append(ended, w)
			}
		}
	}
}

func (q *Queue) logf(format string, args ...any) {
	if q.Logf != nil {
		q.Logf(format, args...)
	}
}

func (q *Queue) ids(ctx context.Context, query string, args ...any) ([]int64, error) {
	ctx, cancel := context.WithTimeout(ctx, statementDeadline)
	defer cancel()
	rows, err := q.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ended settles what waits for a job whose run has just been written, on a
// context of its own as the write was: the shutdown has begun, perhaps
func (q *Queue) ended(id int64) {
	ctx, cancel := context.WithTimeout(context.Background(), statementDeadline)
	defer cancel()
	q.settleAfter(ctx, q.sq, id, time.Now().Add(inlineBudget))
}

// owe has the queue make a pass over the jobs that wait at its next look at
// the table, and not at its next Reap
func (q *Queue) owe() {
	q.mu.Lock()
	q.owed, q.round = true, true
	q.mu.Unlock()
	q.Wake()
}

// oweFrom is owe for a pass that begins at the jobs newer than the one given:
// a job that waits is always newer than the jobs it waits for
func (q *Queue) oweFrom(id int64) {
	q.mu.Lock()
	if !q.extra || id < q.extraFrom {
		q.extraFrom = id
	}
	q.owed, q.extra = true, true
	q.mu.Unlock()
	q.Wake()
}

// waitingAfter is the next jobs that wait after the id given, in the order
// of their ids, and of each whether a settle would move it
func (q *Queue) waitingAfter(ctx context.Context, from int64) (ids []int64, moves []bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, statementDeadline)
	defer cancel()
	query := q.db.QueryContext
	if q.Backend != SQLite {
		// Without postgres' compiler. It goes by the cost the planner reckons,
		// and once the tables are analyzed with thousands of jobs waiting for
		// one, that is a hundred times what the statement does: compiled anew
		// each time, a thousand jobs took 300 ms to read and not 15, and a job
		// at the end of 25,000 was seconds late
		tx, err := q.db.BeginTx(ctx, nil)
		if err != nil {
			return nil, nil, err
		}
		defer tx.Rollback()
		if _, err := tx.ExecContext(ctx, `set local jit = off`); err != nil {
			return nil, nil, err
		}
		query = tx.QueryContext
	}
	rows, err := query(ctx, q.sq.after.settleable, from)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var move bool
		if err := rows.Scan(&id, &move); err != nil {
			return nil, nil, err
		}
		ids, moves = append(ids, id), append(moves, move)
	}
	return ids, moves, rows.Err()
}

// settleWaiting is the queue's pass over the jobs that wait, after every
// reap and whenever one is owed. It is what moves the dependants of a job
// whose process died between writing that it was done and settling them, of a
// job the reaper declared dead, of one a 1.x process ended, of one that ended
// or was deleted while the enqueue that names it was open, and the rest of a
// chain a call left off.
//
// It asks of the jobs that wait, in the order of their ids and from where the
// pass before it stopped, whether each can move, and settles those that can.
// A pass reads scanMost of them at most, round to where it began: with no
// more than that waiting, every pass asks of them all, and a job that can
// move is moved by the first pass after the fact. With more, the passes take
// them in turn. A pass that moved something and did not come round goes on at
// once in the next; one that found nothing waits for the next Reap.
//
// The round goes first, and each of the two has passBudget of its own: with
// one time for both and the place left off first, a chain that took the ten
// seconds every time kept the round from every other job for as long as the
// chain lasted
func (q *Queue) settleWaiting(ctx context.Context) {
	q.mu.Lock()
	extra, from, round := q.extra, q.extraFrom, q.round
	q.extra, q.round = false, false
	at := q.scanFrom
	q.mu.Unlock()
	if round {
		q.pass(ctx, time.Now().Add(passBudget), at, true)
	}
	if extra {
		q.pass(ctx, time.Now().Add(passBudget), from, false)
	}
}

// pass reads the waiting jobs after the id given, scanMost of them at most,
// and settles those that can move. The round goes on from the last of them to
// the first and remembers where it stopped; a pass from where a call left off
// ends at the last, and moves nothing of the round's: with one cursor for
// both, a place asked for once a Reap kept the round from the jobs between
// its second ten thousand and the end for as long as it was asked for
func (q *Queue) pass(ctx context.Context, until time.Time, from int64, whole bool) {
	start, wrapped, round := from, false, false
	read, moved := 0, 0
	// where the next begins
	stop := func(at int64, again bool) {
		if !whole {
			if again {
				q.oweFrom(at)
			}
			return
		}
		q.mu.Lock()
		q.scanFrom = at
		q.mu.Unlock()
		if again {
			q.owe()
		}
	}
	for read < scanMost && !round {
		ids, moves, err := q.waitingAfter(ctx, from)
		if err != nil {
			if ctx.Err() == nil {
				q.Logf("borgo jobs: the waiting jobs: %v", err)
			}
			stop(from, false)
			return
		}
		for i, id := range ids {
			if wrapped && id > start {
				round = true
				break
			}
			from = id
			read++
			if !moves[i] {
				continue
			}
			if time.Now().After(until) || ctx.Err() != nil {
				stop(id-1, true)
				return
			}
			s, err := q.settle(ctx, q.sq, id)
			if err != nil {
				if ctx.Err() == nil {
					q.Logf("borgo jobs: settle job %d: %v", id, err)
				}
				continue
			}
			// counted when it did move: a row 1.x left waiting in a state
			// that is not ready is asked of at every round and never moves,
			// and must not keep the passes going
			if s.released || s.died {
				moved++
			}
			if s.died && s.awaited {
				q.settleAfter(ctx, q.sq, id, until)
			}
		}
		if len(ids) < scanBatch && !round {
			// the last of them: round to the first, once
			if !whole || wrapped || start == 0 {
				from, round = 0, true
				break
			}
			from, wrapped = 0, true
		}
	}
	stop(from, !round && moved > 0)
}

// rewait puts back to waiting the due jobs of a kind that still have a row
// of what they wait for, and has them looked at
func (q *Queue) rewait(ctx context.Context, kind string) {
	if q.sq.after.rewaitable != "" {
		var one int
		err := q.db.QueryRowContext(ctx, q.sq.after.rewaitable, kind).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return
		}
		if err != nil {
			if ctx.Err() == nil {
				q.Logf("borgo jobs: the jobs of %s made ready with what they wait for not over: %v", kind, err)
			}
			return
		}
	}
	ids, err := q.ids(ctx, q.sq.after.rewait, kind)
	if err != nil {
		if ctx.Err() == nil {
			q.Logf("borgo jobs: the jobs of %s made ready with what they wait for not over: %v", kind, err)
		}
		return
	}
	if len(ids) > 0 {
		// they wait again, and the pass that looks at them begins at the oldest
		from := ids[0]
		for _, id := range ids {
			from = min(from, id)
		}
		q.oweFrom(from - 1)
	}
}
