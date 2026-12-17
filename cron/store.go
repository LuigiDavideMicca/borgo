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
// times are the database's, so the instances need not agree on the time.
type Store struct {
	db *sql.DB
	q  storeQueries
}

type storeQueries struct {
	probe, add, last, claim, hold, renew, release string
}

const pgNow = `(extract(epoch from clock_timestamp()) * 1000)::bigint`
const sqliteNow = `cast((julianday('now') - 2440587.5) * 86400000 as integer)`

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
			last:    `select slot from borgo_cron where name = $1`,
			claim:   `update borgo_cron set slot = $2 where name = $1 and slot < $2`,
			hold:    `update borgo_cron set holder = $2, held_until = ` + pgNow + ` + $3 where name = $1 and (holder is null or held_until < ` + pgNow + `)`,
			renew:   `update borgo_cron set held_until = ` + pgNow + ` + $3 where name = $1 and holder = $2`,
			release: `update borgo_cron set holder = null, held_until = null where name = $1 and holder = $2`,
		}}
	case SQLite:
		return &Store{db: db, q: storeQueries{
			probe:   `select name, slot, holder, held_until from borgo_cron limit 0`,
			add:     `insert into borgo_cron (name) values (?1) on conflict (name) do nothing`,
			last:    `select slot from borgo_cron where name = ?1`,
			claim:   `update borgo_cron set slot = ?2 where name = ?1 and slot < ?2`,
			hold:    `update borgo_cron set holder = ?2, held_until = ` + sqliteNow + ` + ?3 where name = ?1 and (holder is null or held_until < ` + sqliteNow + `)`,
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

// last is the latest time any instance took for the job; zero for none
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

// claim takes the time slot for this instance: true when no instance took
// it, or a later one, before
func (st *Store) claim(ctx context.Context, name string, slot time.Time) (bool, error) {
	return st.affected(ctx, st.q.claim, name, slot.UnixMilli())
}

// hold takes the lease of the job's run, unless another run holds it
func (st *Store) hold(ctx context.Context, name, holder string) (bool, error) {
	return st.affected(ctx, st.q.hold, name, holder, leaseFor.Milliseconds())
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
