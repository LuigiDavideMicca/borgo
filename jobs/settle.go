package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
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

// settled is what a look at one waiting job did to it
type settled struct {
	// it was let go: it is ready
	released bool
	// it was cancelled, and other jobs wait for it in their turn
	died, awaited bool
}

func notRun(id int64, kind, key string, gone bool) string {
	if gone {
		return fmt.Sprintf("not run: the job it waited for (job %d) was cancelled or deleted before it succeeded", id)
	}
	return fmt.Sprintf("not run: the job it waited for, %s %s (job %d), failed", kind, key, id)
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
	if _, err := tx.ExecContext(ctx, sq.after.lock, id); err != nil {
		return s, err
	}
	if _, err := tx.ExecContext(ctx, sq.after.dropMet, id); err != nil {
		return s, err
	}
	var failed int64
	var kind, key string
	var gone bool
	err := tx.QueryRowContext(ctx, sq.after.failedDep, id).Scan(&failed, &kind, &key, &gone)
	switch {
	case err == nil:
		var awaited int
		err := tx.QueryRowContext(ctx, sq.after.cancelIt, id, notRun(failed, kind, key, gone)).Scan(&awaited)
		if errors.Is(err, sql.ErrNoRows) {
			// not waiting: dead already, or run by now
			return s, nil
		}
		if err != nil {
			return s, err
		}
		s.died, s.awaited = true, awaited == 1
		return s, nil
	case !errors.Is(err, sql.ErrNoRows):
		return s, err
	}
	res, err := tx.ExecContext(ctx, sq.after.letGo, id)
	if err != nil {
		return s, err
	}
	n, err := res.RowsAffected()
	s.released = n == 1
	return s, err
}

// settle is settleIn in a transaction of its own
func (q *Queue) settle(ctx context.Context, sq *queries, id int64) (settled, error) {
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
// each in its own transaction. A failure is said and nothing more: the
// reaper's pass finds what is left, here or in another process.
func (q *Queue) settleAfter(ctx context.Context, sq *queries, id int64) {
	ended := []int64{id}
	for len(ended) > 0 {
		id, ended = ended[0], ended[1:]
		waiting, err := q.dependants(ctx, sq, id)
		if err != nil {
			q.logf("borgo jobs: what waits for job %d: %v", id, err)
			continue
		}
		for _, w := range waiting {
			s, err := q.settle(ctx, sq, w)
			if err != nil {
				q.logf("borgo jobs: settle job %d: %v", w, err)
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

func (q *Queue) dependants(ctx context.Context, sq *queries, id int64) ([]int64, error) {
	return q.ids(ctx, sq.after.dependants, id)
}

func (q *Queue) ids(ctx context.Context, query string, args ...any) ([]int64, error) {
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
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	q.settleAfter(ctx, q.sq, id)
}

// settleWaiting is the reaper's pass: the waiting jobs that a settle would
// move, settled. It is what moves the dependants of a job whose process died
// between writing that it was done and settling them, of a job the reaper
// declared dead, of one a 1.x process ended, and of one that was deleted.
func (q *Queue) settleWaiting(ctx context.Context) {
	stuck, err := q.ids(ctx, q.sq.after.stuck)
	if err != nil {
		if ctx.Err() == nil {
			q.Logf("borgo jobs: the waiting jobs: %v", err)
		}
		return
	}
	for _, id := range stuck {
		s, err := q.settle(ctx, q.sq, id)
		if err != nil {
			if ctx.Err() == nil {
				q.Logf("borgo jobs: settle job %d: %v", id, err)
			}
			continue
		}
		if s.died && s.awaited {
			q.settleAfter(ctx, q.sq, id)
		}
	}
	if _, err := q.db.ExecContext(ctx, q.sq.after.orphans); err != nil && ctx.Err() == nil {
		q.Logf("borgo jobs: the rows of jobs that are gone: %v", err)
	}
}
