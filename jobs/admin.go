package jobs

import (
	"context"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Count is how many jobs of a kind are in a state: ready, running, done or
// dead.
type Count struct {
	Kind  string `json:"kind"`
	State string `json:"state"`
	N     int    `json:"n"`
}

// Counts is every kind and state there is a job in, in that order.
func (q *Queue) Counts(ctx context.Context) ([]Count, error) {
	rows, err := q.db.QueryContext(ctx, `select kind, state, count(*) from borgo_jobs group by kind, state order by kind, state`)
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
	Attempts  int       `json:"attempts"`
	LastError string    `json:"lastError"`
	CreatedAt time.Time `json:"createdAt"`
	DiedAt    time.Time `json:"diedAt"`
}

// Dead is at most limit dead jobs, the latest to die first.
func (q *Queue) Dead(ctx context.Context, limit int) ([]Dead, error) {
	rows, err := q.db.QueryContext(ctx,
		`select id, kind, key, attempts, last_error, created_at, coalesce(finished_at, updated_at)
		   from borgo_jobs where state = 'dead' order by finished_at desc nulls last, id desc limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Dead{}
	for rows.Next() {
		var d Dead
		if err := rows.Scan(&d.ID, &d.Kind, &d.Key, &d.Attempts, &d.LastError, &d.CreatedAt, &d.DiedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// Retry gives a dead job all its attempts again, from now. False when no
// dead job has that id.
func (q *Queue) Retry(ctx context.Context, id int64) (bool, error) {
	res, err := q.db.ExecContext(ctx,
		`update borgo_jobs set state = 'ready', attempts = 0, run_at = now(), finished_at = null, updated_at = now()
		  where id = $1 and state = 'dead'`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if n == 1 {
		q.Wake()
	}
	return n == 1, nil
}

// Discard deletes a dead job, its key with it: the same key can be enqueued
// again. False when no dead job has that id.
func (q *Queue) Discard(ctx context.Context, id int64) (bool, error) {
	res, err := q.db.ExecContext(ctx, `delete from borgo_jobs where id = $1 and state = 'dead'`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n == 1, nil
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
