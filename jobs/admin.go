package jobs

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Count is how many jobs of a kind are in a state: ready, scheduled,
// retrying, waiting, running, done or dead. Until 2.0 a job that waited for
// its time was counted as ready.
type Count struct {
	Kind  string `json:"kind"`
	State string `json:"state"`
	N     int    `json:"n"`
}

// Counts is every kind and state there is a job in, in that order.
func (q *Queue) Counts(ctx context.Context) ([]Count, error) {
	sq, err := q.queries()
	if err != nil {
		return nil, err
	}
	of, err := mine(ctx)
	if err != nil {
		return nil, err
	}
	counts, args := sq.counts, []any{}
	if of != "" {
		counts = strings.Replace(counts, " group by ", " where key like "+sq.mark(1)+" group by ", 1)
		args = append(args, of+"%")
	}
	rows, err := q.db.QueryContext(ctx, counts, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Count{}
	for rows.Next() {
		var c Count
		if err := rows.Scan(&c.Kind, &c.State, &c.N); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// Dead is a job that will not run again unless an admin retries it. What it
// carries is not read: an admin page shows the key and the error.
type Dead struct {
	ID        int64     `json:"id"`
	Kind      string    `json:"kind"`
	Key       string    `json:"key"`
	Tenant    string    `json:"tenant,omitempty"`
	Attempts  int       `json:"attempts"`
	LastError string    `json:"lastError"`
	CreatedAt time.Time `json:"createdAt"`
	DiedAt    time.Time `json:"diedAt"`
}

// Dead is at most limit dead jobs, the latest to die first.
func (q *Queue) Dead(ctx context.Context, limit int) ([]Dead, error) {
	sq, err := q.queries()
	if err != nil {
		return nil, err
	}
	of, err := mine(ctx)
	if err != nil {
		return nil, err
	}
	dead, args := sq.dead, []any{limit}
	if of != "" {
		dead = strings.Replace(dead, " where state = 'dead'", " where state = 'dead' and key like "+sq.mark(2), 1)
		args = append(args, of+"%")
	}
	rows, err := q.db.QueryContext(ctx, dead, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Dead{}
	for rows.Next() {
		var d Dead
		var created, died any
		if err := rows.Scan(&d.ID, &d.Kind, &d.Key, &d.Attempts, &d.LastError, &created, &died); err != nil {
			return nil, err
		}
		d.Tenant, d.Key = ofRow(d.Key)
		d.CreatedAt, d.DiedAt = sq.at(created), sq.at(died)
		out = append(out, d)
	}
	return out, rows.Err()
}

// Retry gives a dead job all its attempts again, from now. False when no
// dead job has that id.
//
// A job that waits for others still - one that was cancelled because a job
// it waited for failed - waits again, and is looked at before Retry returns:
// it is cancelled anew when that job is still dead or gone, so the job that
// failed is retried first. Retry of a job brings back none of those that
// were cancelled for it. When the job that failed is gone - discarded, or
// swept - no Retry brings this one back: Discard it and enqueue it again.
func (q *Queue) Retry(ctx context.Context, id int64) (bool, error) {
	sq, err := q.queries()
	if err != nil {
		return false, err
	}
	if own, err := q.owns(ctx, sq, id); !own {
		return false, err
	}
	var waiting int
	err = q.db.QueryRowContext(ctx, sq.retry, id).Scan(&waiting)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if waiting == 1 {
		s, err := q.settle(ctx, sq, id)
		if err != nil {
			return true, err
		}
		if s.died && s.awaited {
			q.settleAfter(ctx, sq, id, time.Now().Add(inlineBudget))
		}
		return true, nil
	}
	q.Wake()
	return true, nil
}

// Discard deletes a dead job, its key with it: the same key can be enqueued
// again. False when no dead job has that id. What waited for it was settled
// when it died; a job that has been retried since and waits for it again is
// settled before Discard returns.
func (q *Queue) Discard(ctx context.Context, id int64) (bool, error) {
	sq, err := q.queries()
	if err != nil {
		return false, err
	}
	if own, err := q.owns(ctx, sq, id); !own {
		return false, err
	}
	var awaited bool
	err = q.db.QueryRowContext(ctx, sq.discard, id).Scan(&awaited)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	_ = awaited
	// the job is gone, and its rows of what it waited for after it, never
	// before: a job with no row is one a Retry would make ready
	if _, err := q.db.ExecContext(ctx, sq.after.dropDeps, id); err != nil {
		q.logf("borgo jobs: what the discarded job %d waited for: %v", id, err)
	}
	q.settleAfter(ctx, sq, id, time.Now().Add(inlineBudget))
	return true, nil
}

var (
	// an address with a scheme: what follows its host may be a token, as in
	// a webhook's path or a push service's endpoint
	urlRe = regexp.MustCompile(`(?i)\b([a-z][a-z0-9+.\-]*)://([^\s/?#"'<>@]*@)?([^\s/?#"'<>]+)([^\s"'<>]*)`)
	// a mailbox: its domain is enough to tell which relay refused it
	mailRe = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@([A-Za-z0-9.\-]+\.[A-Za-z]{2,})`)
	// a long run of letters and digits is a key, a token or a hash
	tokenRe = regexp.MustCompile(`[A-Za-z0-9_\-+/=]{24,}`)
)

// Scrub is what of an error may be kept and shown: an address cut to its
// scheme and host, a mailbox to its domain, anything that looks like a token
// taken out, whitespace folded, and 500 characters at most. Every error a
// run returns is scrubbed before it is written.
func Scrub(s string) string {
	s = urlRe.ReplaceAllStringFunc(s, func(m string) string {
		p := urlRe.FindStringSubmatch(m)
		out := strings.ToLower(p[1]) + "://" + p[3]
		if p[4] != "" && p[4] != "/" {
			out += "/…"
		}
		return out
	})
	s = mailRe.ReplaceAllString(s, "…@$1")
	s = tokenRe.ReplaceAllString(s, "…")
	// postgres refuses a NUL and invalid UTF-8 in text: the failure would not
	// be written at all
	s = strings.ReplaceAll(strings.ToValidUTF8(s, string(utf8.RuneError)), string(rune(0)), "")
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > 500 {
		s = string([]rune(s)[:500]) + "…"
	}
	return s
}
