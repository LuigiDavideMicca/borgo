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
	// a job written waiting is looked at once more this long after
	lookAgain = time.Second
	// a job written in the caller's transaction is looked for this long
	lookFor = 2 * time.Minute
	// the jobs a queue remembers to look at: more are the reaper's
	maxUnsettled = 4096
	// every so many passes of the reaper, every waiting job is looked at
	wholeEvery = 30
)

// settled is what a look at one waiting job did to it
type settled struct {
	// there is a job of that id to look at
	found bool
	// it was let go: it is ready
	released bool
	// it was cancelled, and other jobs wait for it in their turn
	died, awaited bool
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
		return fmt.Sprintf("not run: the job it waited for (job %d) was cancelled or deleted before it succeeded; a retry of this job waits for it again and ends here again: discard it and enqueue it again", id)
	}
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
		s.died = true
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
// what failed, is found by the queue's pass - here, which is told, or in
// another process: a job cancelled a moment ago is where that pass begins.
func (q *Queue) settleAfter(ctx context.Context, sq *queries, id int64, until time.Time) {
	ended := []int64{id}
	for len(ended) > 0 {
		if time.Now().After(until) || ctx.Err() != nil {
			q.owe()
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

// unsettled is a job written waiting that is to be looked at
type unsettled struct {
	id int64
	// not before, and given up at
	due, until time.Time
	// it has been seen in the table once: the next look is the last
	seen bool
}

// unsettle has the queue look at a job at its next pass after due. A queue
// that is not started looks at nothing: the job is another process's reaper's
func (q *Queue) unsettle(id int64, due time.Time, seen bool) {
	q.mu.Lock()
	if q.started && !q.stopping && len(q.unsettled) < maxUnsettled {
		q.unsettled = append(q.unsettled, unsettled{id: id, due: due, until: time.Now().Add(lookFor), seen: seen})
	}
	q.mu.Unlock()
	q.Wake()
}

// owe has the queue make a pass over the jobs that ended a short while ago,
// at its next look at the table and not at its next Reap
func (q *Queue) owe() {
	q.mu.Lock()
	q.owed = true
	q.mu.Unlock()
	q.Wake()
}

// settleUnsettled looks at the jobs this process wrote waiting
func (q *Queue) settleUnsettled(ctx context.Context, until time.Time) {
	q.mu.Lock()
	now := time.Now()
	var due, later []unsettled
	for _, u := range q.unsettled {
		if u.due.After(now) {
			later = append(later, u)
		} else {
			due = append(due, u)
		}
	}
	q.unsettled = later
	q.mu.Unlock()
	for i, u := range due {
		if time.Now().After(until) || ctx.Err() != nil {
			q.mu.Lock()
			q.unsettled = append(q.unsettled, due[i:]...)
			q.mu.Unlock()
			return
		}
		s, err := q.settle(ctx, q.sq, u.id)
		switch {
		case err != nil:
			if ctx.Err() == nil {
				q.Logf("borgo jobs: settle job %d: %v", u.id, err)
			}
		case s.died && s.awaited:
			q.settleAfter(ctx, q.sq, u.id, until)
		case !s.found && time.Now().Before(u.until):
			// its transaction has not committed yet
			u.due = time.Now().Add(lookAgain / 4)
			q.mu.Lock()
			q.unsettled = append(q.unsettled, u)
			q.mu.Unlock()
		case s.waits && !u.seen:
			u.seen, u.due = true, time.Now().Add(lookAgain)
			q.mu.Lock()
			q.unsettled = append(q.unsettled, u)
			q.mu.Unlock()
		}
	}
}

// page settles the jobs a statement names, 500 at a time by their ids, until
// it names no more or the time is up
func (q *Queue) page(ctx context.Context, until time.Time, query string, args ...any) {
	var last int64
	for {
		ids, err := q.ids(ctx, query, append(args, last)...)
		if err != nil {
			if ctx.Err() == nil {
				q.Logf("borgo jobs: the waiting jobs: %v", err)
			}
			return
		}
		for _, id := range ids {
			if time.Now().After(until) || ctx.Err() != nil {
				q.owe()
				return
			}
			last = id
			s, err := q.settle(ctx, q.sq, id)
			if err != nil {
				if ctx.Err() == nil {
					q.Logf("borgo jobs: settle job %d: %v", id, err)
				}
				continue
			}
			if s.died && s.awaited {
				q.settleAfter(ctx, q.sq, id, until)
			}
		}
		if len(ids) < 500 {
			return
		}
	}
}

// settleWaiting is the queue's pass over the jobs that wait. It is what
// moves the dependants of a job whose process died between writing that it
// was done and settling them, of a job the reaper declared dead, of one a 1.x
// process ended, of one that was deleted, and the rest of a chain a call left
// off. Every pass asks for what waits for a job that ended in the last three
// Reaps and a minute, by the index of the finished; a whole pass asks of every
// waiting job, by the rows of borgo_job_deps and the index of the waiting.
func (q *Queue) settleWaiting(ctx context.Context, whole bool, until time.Time) {
	q.page(ctx, until, q.sq.after.ended, q.sq.dur(3*q.Reap+time.Minute))
	if whole {
		q.page(ctx, until, q.sq.after.moved)
		q.page(ctx, until, q.sq.after.bare)
	}
}

// rewait puts back to waiting the due jobs of a kind that still have a row
// of what they wait for, and has them looked at
func (q *Queue) rewait(ctx context.Context, kind string) {
	ids, err := q.ids(ctx, q.sq.after.rewait, kind)
	if err != nil {
		if ctx.Err() == nil {
			q.Logf("borgo jobs: the jobs of %s made ready with what they wait for not over: %v", kind, err)
		}
		return
	}
	for _, id := range ids {
		q.unsettle(id, time.Now(), true)
	}
}
