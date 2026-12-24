package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The states a job is shown in, by Counts, List and Get. Four are the
// table's own. The other two are a ready job whose time has not come:
// scheduled when it never ran - EnqueueAt, EnqueueIn - and retrying when a
// run of it failed and the next one waits.
const (
	StateReady     = "ready"
	StateScheduled = "scheduled"
	StateRetrying  = "retrying"
	StateRunning   = "running"
	StateDone      = "done"
	StateDead      = "dead"
)

// ErrUnknownState is List's refusal of a state that is none of the six.
var ErrUnknownState = errors.New("jobs: no state of that name")

const diedMidRun = "the process running it stopped before it finished"

// Attempt is one run of a job that did not finish it.
type Attempt struct {
	// the run's number, from 1; a job retried by an admin counts from 1 again
	Attempt int `json:"attempt"`
	// when it ended, on the clock of the process that ran it
	At time.Time `json:"at"`
	// what went wrong, scrubbed
	Error string `json:"error"`
}

// the history column is a line of JSON per failed run, each added by the
// statement that writes the failure: one column, no second table, and no
// read before the write
func attemptLine(attempt int, at time.Time, said string) string {
	raw, _ := json.Marshal(Attempt{Attempt: attempt, At: at.UTC().Truncate(time.Millisecond), Error: said})
	return string(raw) + "\n"
}

// a run whose process died is written by the reaper, for many jobs in one
// statement: the database puts each job's own attempt between these two
func reapPrefix(at time.Time) string {
	line := attemptLine(0, at, diedMidRun)
	return strings.Replace(strings.TrimSuffix(line, "}\n"), `"attempt":0,`, "", 1) + `,"attempt":`
}

const reapSuffix = "}\n"

// the most runs of one job that Get returns: the latest
const historyKept = 100

func readHistory(text string) []Attempt {
	out := []Attempt{}
	for _, line := range strings.Split(text, "\n") {
		var a Attempt
		if line == "" || json.Unmarshal([]byte(line), &a) != nil {
			continue
		}
		out = append(out, a)
	}
	if len(out) > historyKept {
		out = out[len(out)-historyKept:]
	}
	return out
}

// Info is a job as an admin page lists it. What it carries is not read: a
// page shows the key and the error.
type Info struct {
	ID   int64  `json:"id"`
	Kind string `json:"kind"`
	Key  string `json:"key"`
	// one of the six states
	State string `json:"state"`
	// runs so far, the one going on included
	Attempts  int    `json:"attempts"`
	LastError string `json:"lastError"`
	// when it may next run: for a job that is done or dead, when it last could
	RunAt     time.Time `json:"runAt"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	// zero until the job is done or dead
	FinishedAt time.Time `json:"finishedAt"`
}

// Detail is one job, with the runs of it that failed.
type Detail struct {
	Info
	// the runs its kind allows, when this process registered the kind; 0
	// when it did not
	MaxAttempts int `json:"maxAttempts"`
	// oldest first, the latest hundred
	History []Attempt `json:"history"`
}

// ListOptions is what List is asked.
type ListOptions struct {
	// one of the six states, or "" for every job
	State string
	// a kind's name, or "" for every kind; it need not be registered here
	Kind string
	// at most this many: 50 when unset, 500 at most
	Limit int
	// only jobs with an id below this one: the Next of the page before. 0
	// for the first page
	Before int64
}

// Page is one page of jobs, the newest first.
type Page struct {
	Jobs []Info `json:"jobs"`
	// what to ask the next page with, as ListOptions.Before; 0 when this
	// is the last
	Next int64 `json:"next"`
}

type scanner interface{ Scan(dest ...any) error }

func scanInfo(sq *queries, row scanner, more ...any) (Info, error) {
	var i Info
	var runAt, created, updated, finished any
	dest := append([]any{&i.ID, &i.Kind, &i.Key, &i.State, &i.Attempts, &i.LastError, &runAt, &created, &updated, &finished}, more...)
	if err := row.Scan(dest...); err != nil {
		return i, err
	}
	i.RunAt, i.CreatedAt, i.UpdatedAt, i.FinishedAt = sq.at(runAt), sq.at(created), sq.at(updated), sq.at(finished)
	return i, nil
}

// List is one page of the jobs in a state, of a kind, or of all, the newest
// first. It reads no payload. On a table of millions, a state few jobs are in
// is found by reading past the others: it is a page for an admin, not a query
// for every request.
func (q *Queue) List(ctx context.Context, o ListOptions) (Page, error) {
	sq, err := q.queries()
	if err != nil {
		return Page{}, err
	}
	limit := o.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	// every word of the statement is this package's: what the caller gives
	// is an argument, never text
	where, args := []string{}, []any{}
	arg := func(v any) string {
		args = append(args, v)
		return sq.mark(len(args))
	}
	switch o.State {
	case "":
	case StateReady:
		where = append(where, "state = 'ready' and run_at <= "+sq.now)
	case StateScheduled:
		where = append(where, "state = 'ready' and attempts = 0 and run_at > "+sq.now)
	case StateRetrying:
		where = append(where, "state = 'ready' and attempts > 0 and run_at > "+sq.now)
	case StateRunning, StateDone, StateDead:
		where = append(where, "state = "+arg(o.State))
	default:
		return Page{}, fmt.Errorf("%w: %q", ErrUnknownState, o.State)
	}
	if o.Kind != "" {
		where = append(where, "kind = "+arg(o.Kind))
	}
	if o.Before > 0 {
		where = append(where, "id < "+arg(o.Before))
	}
	query := "select " + infoColumns(sq.now) + " from borgo_jobs"
	if len(where) > 0 {
		query += " where " + strings.Join(where, " and ")
	}
	// one more than asked, to know whether a page follows
	query += " order by id desc limit " + arg(limit+1)
	rows, err := q.db.QueryContext(ctx, query, args...)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{Jobs: []Info{}}
	for rows.Next() {
		i, err := scanInfo(sq, rows)
		if err != nil {
			return Page{}, err
		}
		page.Jobs = append(page.Jobs, i)
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}
	if len(page.Jobs) > limit {
		page.Jobs = page.Jobs[:limit]
		page.Next = page.Jobs[limit-1].ID
	}
	return page, nil
}

// Get is one job and the runs of it that failed. False when no job has
// that id.
func (q *Queue) Get(ctx context.Context, id int64) (Detail, bool, error) {
	sq, err := q.queries()
	if err != nil {
		return Detail{}, false, err
	}
	var history string
	info, err := scanInfo(sq, q.db.QueryRowContext(ctx, "select "+infoColumns(sq.now)+", history from borgo_jobs where id = "+sq.mark(1), id), &history)
	if errors.Is(err, sql.ErrNoRows) {
		return Detail{}, false, nil
	}
	if err != nil {
		return Detail{}, false, err
	}
	d := Detail{Info: info, History: readHistory(history)}
	q.mu.Lock()
	if w := q.kinds[info.Kind]; w != nil {
		d.MaxAttempts = w.Attempts
	}
	q.mu.Unlock()
	return d, true, nil
}

// RunNow makes a job that waits for its time - scheduled or retrying - due
// at once, its attempts as they are. False when no waiting job has that id.
func (q *Queue) RunNow(ctx context.Context, id int64) (bool, error) {
	done, err := q.one(ctx, func(sq *queries) string { return sq.runNow }, id)
	if done {
		q.Wake()
	}
	return done, err
}

// Cancel deletes a job that no run has in hand - ready, scheduled or
// retrying - and its key with it: the same key can be enqueued again. False
// when no such job has that id; a running job is not cancelled, since its
// run would go on regardless.
func (q *Queue) Cancel(ctx context.Context, id int64) (bool, error) {
	return q.one(ctx, func(sq *queries) string { return sq.cancel }, id)
}

func (q *Queue) one(ctx context.Context, which func(*queries) string, id int64) (bool, error) {
	sq, err := q.queries()
	if err != nil {
		return false, err
	}
	res, err := q.db.ExecContext(ctx, which(sq), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}
