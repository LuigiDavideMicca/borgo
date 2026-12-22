// Package limitpg keeps the counts of borgo.LimitWith in Postgres, so that
// every instance of an app on one database counts a client once: a limit of
// five a minute is five a minute behind a balancer of any size, where the
// memory of each process would have let five through each.
//
// A count is a row of the borgo_limits table, written and read in one
// statement, so two instances cannot both take the last request of a
// window. The clock is the database's: instances whose clocks disagree
// still agree on when a window ends.
//
//	db, _ := sql.Open("pgx", os.Getenv("DATABASE_URL"))
//	// once, with the app's other migrations
//	db.Exec(limitpg.Schema)
//	limits := limitpg.New(db)
//	borgo.Handle("POST /api/contact", borgo.LimitWith(borgo.LimitOptions{
//		Most: 5, Per: time.Minute, Store: limits, Name: "contact",
//	})(sendContact))
//
// Like package jobs it is database/sql alone: the app opens the database
// with the driver it chose. A row whose window is over is deleted by the
// next Take that comes at least a minute after the last sweep, in the
// background, or by Sweep.
package limitpg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"math"
	"sync"
	"time"
)

// Schema makes the table the counts are kept in. Run it with the app's
// migrations; it can be run again without harm.
const Schema = `create table if not exists borgo_limits (
	key text primary key,
	until timestamptz not null,
	count integer not null
);
create index if not exists borgo_limits_until on borgo_limits (until);
`

// Store is a borgo.LimitStore on the borgo_limits table.
type Store struct {
	db *sql.DB
	// how often a Take sweeps the rows that are over: a minute when unset
	SweepEvery time.Duration
	// where a failed sweep is told: log.Printf when unset
	Logf func(format string, args ...any)

	mu    sync.Mutex
	swept time.Time
}

// New is a store on db, which must have Schema applied.
func New(db *sql.DB) *Store {
	return &Store{db: db}
}

// a key is the limit's name and what LimitWith counts by; past this it is
// somebody's mistake, and a primary key of any length is a cost to every
// write
const maxKey = 512

// take is the one statement: a new window for a key that has none or whose
// window is over, one more in the one it is in otherwise. Past most nothing
// is written and no row comes back: a refusal that was counted kept the
// place Forgive gives back
const take = `insert into borgo_limits as l (key, until, count)
values ($1::text, now() + $2::double precision * interval '1 microsecond', 1)
on conflict (key) do update set
	count = case when l.until <= now() then 1 else l.count + 1 end,
	until = case when l.until <= now() then excluded.until else l.until end
where l.until <= now() or l.count < $3::integer
returning count`

// left is how long a refused key has to wait
const left = `select greatest(extract(epoch from (until - now())), 0) from borgo_limits where key = $1`

// Take is borgo.LimitStore's.
func (s *Store) Take(ctx context.Context, key string, most int, per time.Duration) (time.Duration, error) {
	if most <= 0 || per <= 0 {
		return 0, fmt.Errorf("limitpg: a limit is a positive count in a positive duration, not %d in %s", most, per)
	}
	if key == "" || len(key) > maxKey {
		return 0, errors.New("limitpg: a key is between 1 and 512 bytes")
	}
	if per < time.Microsecond {
		per = time.Microsecond
	}
	// the column's largest: a limit past it is one nobody meets
	most = min(most, math.MaxInt32)
	var count int
	err := s.db.QueryRowContext(ctx, take, key, float64(per.Microseconds()), most).Scan(&count)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("limitpg: %w", err)
	}
	s.maybeSweep()
	if err == nil {
		return 0, nil
	}
	var seconds float64
	// no row here either: the window ended and was swept since
	if err := s.db.QueryRowContext(ctx, left, key).Scan(&seconds); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("limitpg: %w", err)
	}
	wait := time.Duration(seconds * float64(time.Second))
	if wait <= 0 {
		// the window ended between the refusal and the answer: the next try
		// opens a new one
		wait = time.Millisecond
	}
	return wait, nil
}

// Forgive is borgo.LimitForgiver's: one count of the key given back in
// the window it is in, never below zero. Auth.LimitStore calls it for a
// sign-in that was not a failure.
func (s *Store) Forgive(ctx context.Context, key string) error {
	if _, err := s.db.ExecContext(ctx, `update borgo_limits set count = count - 1 where key = $1 and count > 0 and until > now()`, key); err != nil {
		return fmt.Errorf("limitpg: %w", err)
	}
	return nil
}

// Sweep deletes the rows whose window is over, and says how many it did.
func (s *Store) Sweep(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `delete from borgo_limits where until < now()`)
	if err != nil {
		return 0, fmt.Errorf("limitpg: %w", err)
	}
	return res.RowsAffected()
}

func (s *Store) maybeSweep() {
	every := s.SweepEvery
	if every <= 0 {
		every = time.Minute
	}
	s.mu.Lock()
	due := time.Since(s.swept) >= every
	if due {
		s.swept = time.Now()
	}
	s.mu.Unlock()
	if !due {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if _, err := s.Sweep(ctx); err != nil {
			logf := s.Logf
			if logf == nil {
				logf = log.Printf
			}
			logf("limitpg: sweep: %v", err)
		}
	}()
}
