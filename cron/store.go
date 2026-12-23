package cron

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Dialect is the database a Store's table is in.
type Dialect string

const (
	Postgres Dialect = "postgres"
	SQLite   Dialect = "sqlite"
)

// SchemaPostgres is the borgo_cron table of a Store on Postgres, for a
// migration of the app's own. Its times are milliseconds since 1970.
const SchemaPostgres = `create table borgo_cron (
    name       text primary key,
    slot       bigint not null default 0,
    holder     text,
    held_until bigint
);
`

// SchemaSQLite is the borgo_cron table of a Store on SQLite.
const SchemaSQLite = `create table borgo_cron (
    name       text primary key,
    slot       integer not null default 0,
    holder     text,
    held_until integer
);
`

// how long a run's lease lasts without being renewed: a process that dies
// in the middle of a run holds its job this long at most. It is renewed
// every third of it while the run goes on
const leaseFor = 30 * time.Second

// Store is the borgo_cron table, shared by the instances of an app: one row
// per job, with the last time of the schedule an instance took and the
// lease of the run going on, if any. Every statement stands alone and the
// lease is timed by the database, so the instances' clocks may differ a little.
type Store struct {
	db *sql.DB
	q  storeQueries
}

type storeQueries struct {
	probe, add, last, take, skip, back, renew, release string
}

const pgNow = `(extract(epoch from clock_timestamp()) * 1000)::bigint`
const sqliteNow = `cast((julianday('now') - 2440587.5) * 86400000 as integer)`

// A time taken this far ahead of the database's clock, in milliseconds, was
// taken by a clock that was wrong and has been put right since, or it would
// refuse every time until its day came. The clocks of the instances may
// differ by less than this and each time is still run once.
const farAhead = `600000`

// a time, the second argument, that the row says nobody took: a time after it
// far ahead does not count
const pgFree = `(slot < $2 or (slot > $2 and slot > ` + pgNow + ` + ` + farAhead + `))`
const sqliteFree = `(slot < ?2 or (slot > ?2 and slot > ` + sqliteNow + ` + ` + farAhead + `))`

// NewStore is a Store on db, whose borgo_cron table is SchemaPostgres or
// SchemaSQLite. It panics on a dialect that is neither, and on a nil db.
//
// The db is kept as it is given, so it must be open already: a NewStore in
// init() runs before main has opened anything, and would keep a nil that
// only Serve found, far from the line that made it. Set the job's Store
// from main, once the pool is open, and before Serve:
//
//	db := openDB()
//	nightly.Store = cron.NewStore(db, cron.Postgres)
//	borgo.Serve(...)
func NewStore(db *sql.DB, dialect Dialect) *Store {
	if db == nil {
		panic("cron: NewStore was given a nil *sql.DB - called from init(), before main opened the database? Set the job's Store from main, after the pool is open and before borgo.Serve")
	}
	switch dialect {
	case Postgres:
		return &Store{db: db, q: storeQueries{
			probe:   `select name, slot, holder, held_until from borgo_cron limit 0`,
			add:     `insert into borgo_cron (name) values ($1) on conflict (name) do nothing`,
			last:    `select case when slot > ` + pgNow + ` + ` + farAhead + ` then 0 else slot end from borgo_cron where name = $1`,
			take:    `update borgo_cron set slot = $2, holder = $3, held_until = ` + pgNow + ` + $4 where name = $1 and ` + pgFree + ` and (holder is null or held_until < ` + pgNow + `)`,
			skip:    `update borgo_cron set slot = $2 where name = $1 and ` + pgFree,
			back:    `update borgo_cron set slot = $3 where name = $1 and slot = $2`,
			renew:   `update borgo_cron set held_until = ` + pgNow + ` + $3 where name = $1 and holder = $2`,
			release: `update borgo_cron set holder = null, held_until = null where name = $1 and holder = $2`,
		}}
	case SQLite:
		return &Store{db: db, q: storeQueries{
			probe:   `select name, slot, holder, held_until from borgo_cron limit 0`,
			add:     `insert into borgo_cron (name) values (?1) on conflict (name) do nothing`,
			last:    `select case when slot > ` + sqliteNow + ` + ` + farAhead + ` then 0 else slot end from borgo_cron where name = ?1`,
			take:    `update borgo_cron set slot = ?2, holder = ?3, held_until = ` + sqliteNow + ` + ?4 where name = ?1 and ` + sqliteFree + ` and (holder is null or held_until < ` + sqliteNow + `)`,
			skip:    `update borgo_cron set slot = ?2 where name = ?1 and ` + sqliteFree,
			back:    `update borgo_cron set slot = ?3 where name = ?1 and slot = ?2`,
			renew:   `update borgo_cron set held_until = ` + sqliteNow + ` + ?3 where name = ?1 and holder = ?2`,
			release: `update borgo_cron set holder = null, held_until = null where name = ?1 and holder = ?2`,
		}}
	}
	panic(fmt.Sprintf("cron: dialect %q is neither cron.Postgres nor cron.SQLite", dialect))
}

func (st *Store) check(ctx context.Context) error {
	if st == nil || st.db == nil {
		return errors.New("cron: a Store with no database")
	}
	if _, err := st.db.ExecContext(ctx, st.q.probe); err != nil {
		return fmt.Errorf("cron: the borgo_cron table cannot be read - apply cron.SchemaPostgres or cron.SchemaSQLite in a migration first: %w", err)
	}
	return nil
}

func (st *Store) add(ctx context.Context, name string) error {
	if _, err := st.db.ExecContext(ctx, st.q.add, name); err != nil {
		return fmt.Errorf("cron: %s: %w", name, err)
	}
	return nil
}

// last is the latest time any instance took for the job; zero for none, and
// for one far ahead
func (st *Store) last(ctx context.Context, name string) (time.Time, error) {
	var ms int64
	if err := st.db.QueryRowContext(ctx, st.q.last, name).Scan(&ms); err != nil {
		return time.Time{}, err
	}
	if ms == 0 {
		return time.Time{}, nil
	}
	return time.UnixMilli(ms), nil
}

// whose a time of the schedule is
type turn int

const (
	taken turn = iota // another instance took it, or a later one
	ours
	busy // nobody's yet, and a run holds the job in another instance
)

// how long the database has for one answer: past it the statement is asked
// again, as one that failed is
const answerIn = 10 * time.Second

// take makes the time slot and the lease of its run holder's, in one
// statement: whoever has the time has the lease, and nobody's time is spent
// without a run. again is a take whose answer was lost before this one: it
// may have been carried out, and then the lease is in holder's name, which no
// other run has, and the time is not run twice for being asked for twice.
// Where another run holds the job, skip spends the time.
func (st *Store) take(ctx context.Context, name string, slot time.Time, holder string, skip, again bool) (turn, error) {
	ctx, cancel := context.WithTimeout(ctx, answerIn)
	defer cancel()
	if again {
		if held, err := st.affected(ctx, st.q.renew, name, holder, leaseFor.Milliseconds()); err != nil || held {
			return ours, err
		}
	}
	if got, err := st.affected(ctx, st.q.take, name, slot.UnixMilli(), holder, leaseFor.Milliseconds()); err != nil || got {
		return ours, err
	}
	if skip {
		// not taken by anyone, so it was the lease that was in the way
		if spent, err := st.affected(ctx, st.q.skip, name, slot.UnixMilli()); err != nil || spent {
			return busy, err
		}
		return taken, nil
	}
	last, err := st.last(ctx, name)
	if err != nil {
		return taken, err
	}
	if last.Before(slot) {
		return busy, nil
	}
	return taken, nil
}

// back moves the row from the time took, which this process took by a clock
// since set back, to where its schedule goes on from; a row another instance
// has moved on is left alone
func (st *Store) back(name string, took, from time.Time) error {
	ctx, cancel := context.WithTimeout(context.Background(), answerIn)
	defer cancel()
	_, err := st.affected(ctx, st.q.back, name, took.UnixMilli(), from.UnixMilli())
	return err
}

func (st *Store) renew(name, holder string) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return st.affected(ctx, st.q.renew, name, holder, leaseFor.Milliseconds())
}

// release gives the lease back; written even once the shutdown has begun,
// on a context of its own
func (st *Store) release(name, holder string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	st.db.ExecContext(ctx, st.q.release, name, holder)
}

func (st *Store) affected(ctx context.Context, query string, args ...any) (bool, error) {
	res, err := st.db.ExecContext(ctx, query, args...)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}
