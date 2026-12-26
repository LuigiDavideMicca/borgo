package jobs

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"
	"time"
)

func TestEnqueueAtWritesTheTimeInItsBackendsSpelling(t *testing.T) {
	at := time.Date(2027, 1, 2, 3, 4, 5, 0, time.FixedZone("x", 3600))
	for backend, want := range map[Backend]any{Postgres: at.UTC(), SQLite: at.UnixMilli()} {
		q := New(nil)
		q.Backend = backend
		q.Register(Kind{Name: "mail", Run: noop})
		ex := &recorder{n: 1}
		fresh, err := q.EnqueueAt(context.Background(), ex, "mail", "k", "p", at)
		if err != nil || !fresh || len(ex.args) != 1 || len(ex.args[0]) != 4 {
			t.Fatalf("%s: %v %v %v", backend, fresh, err, ex.args)
		}
		if ex.args[0][3] != want {
			t.Errorf("%s: the time was written as %#v, want %#v", backend, ex.args[0][3], want)
		}
		if !strings.Contains(ex.queries[0], "run_at") {
			t.Errorf("%s: %s", backend, ex.queries[0])
		}
	}
}

func TestEnqueueAtRefusesWhatEnqueueRefusesAndATimeNobodySet(t *testing.T) {
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	ex := &recorder{n: 1}
	ctx := context.Background()
	if _, err := q.EnqueueAt(ctx, ex, "mial", "k", "", time.Now()); !errors.Is(err, ErrUnknownKind) {
		t.Errorf("a kind nobody registered: %v", err)
	}
	if _, err := q.EnqueueAt(ctx, ex, "mail", "", "", time.Now()); err == nil {
		t.Error("a job with no key was enqueued")
	}
	if _, err := q.EnqueueAt(ctx, ex, "mail", "k", "", time.Time{}); err == nil {
		t.Error("a time nobody set was taken for a time")
	}
	if len(ex.queries) != 0 {
		t.Errorf("a refused job was written: %q", ex.queries)
	}
}

func TestEnqueueInCountsOnTheDatabasesClock(t *testing.T) {
	for backend, want := range map[Backend]any{Postgres: 90.0, SQLite: int64(90000)} {
		q := New(nil)
		q.Backend = backend
		q.Register(Kind{Name: "mail", Run: noop})
		ex := &recorder{n: 1}
		if _, err := q.EnqueueIn(context.Background(), ex, "mail", "k", "p", 90*time.Second); err != nil {
			t.Fatal(err)
		}
		if ex.args[0][3] != want {
			t.Errorf("%s: the wait was written as %#v, want %#v", backend, ex.args[0][3], want)
		}
	}
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	ex := &recorder{n: 1}
	if _, err := q.EnqueueIn(context.Background(), ex, "mail", "k", "p", -time.Hour); err != nil || ex.args[0][3] != 0.0 {
		t.Errorf("a wait of less than nothing is no wait: %v %v", err, ex.args)
	}
}

// a job for later does not wake the queue: there is nothing to run yet
func TestAJobForLaterDoesNotWakeTheQueue(t *testing.T) {
	db := fakeDB(t, nil, 1)
	q := New(db)
	q.Register(Kind{Name: "mail", Run: noop})
	if _, err := q.EnqueueIn(context.Background(), db, "mail", "a", "", time.Hour); err != nil {
		t.Fatal(err)
	}
	select {
	case <-q.wake:
		t.Error("woken for a job an hour away")
	default:
	}
}

// a table 1.x made has no history column: Start says which migration adds it
func TestStartOnA1xTableNamesTheUpgrade(t *testing.T) {
	for backend, want := range map[Backend]string{Postgres: "jobs.SchemaUpgrade ", SQLite: "jobs.SchemaUpgradeSQLite "} {
		db := sql.OpenDB(pickyDriver{refuse: "history"})
		q := New(db)
		q.Backend = backend
		q.Register(Kind{Name: "mail", Run: noop})
		err := q.Start(context.Background())
		if err == nil || !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), "1.x") {
			t.Errorf("%s: %v", backend, err)
		}
		if q.started {
			t.Errorf("%s: started on a table it cannot write", backend)
		}
		db.Close()
	}
}

func TestTheUpgradeAddsWhatTheSchemaHasMore(t *testing.T) {
	for name, pair := range map[string][2]string{"postgres": {Schema, SchemaUpgrade}, "sqlite": {SchemaSQLite, SchemaUpgradeSQLite}} {
		if !strings.Contains(pair[0], "history ") || !strings.Contains(pair[1], "add column history ") {
			t.Errorf("%s: the schema and its upgrade do not agree on history", name)
		}
		// what a job that waits for others needs is in both, to the letter
		for _, column := range []string{"waiting", "awaited"} {
			if !strings.Contains(pair[0], "    "+column+"      integer not null default 0,\n") || !strings.Contains(pair[1], "add column "+column+" integer not null default 0;\n") {
				t.Errorf("%s: the schema and its upgrade do not agree on %s", name, column)
			}
		}
		rest := pair[0][strings.Index(pair[0], "create index borgo_jobs_waiting"):]
		if !strings.HasSuffix(pair[1], rest) || !strings.Contains(rest, "create table borgo_job_deps") {
			t.Errorf("%s: the upgrade does not end as the schema does:\n%s", name, rest)
		}
	}
}

func TestAttemptLinesAreReadBack(t *testing.T) {
	at := time.Date(2027, 1, 2, 3, 4, 5, 0, time.UTC)
	text := attemptLine(1, at, "first \"quoted\"\nline") + attemptLine(2, at.Add(time.Minute), "second")
	got := readHistory(text + "not json\n" + reapPrefix(at) + "3" + reapSuffix)
	if len(got) != 3 || got[0].Attempt != 1 || got[0].Error != "first \"quoted\"\nline" || !got[0].At.Equal(at) ||
		got[1].Attempt != 2 || got[2].Attempt != 3 || got[2].Error != diedMidRun {
		t.Errorf("%+v", got)
	}
	if h := readHistory(""); len(h) != 0 || h == nil {
		t.Errorf("no history: %#v", h)
	}
}

// a driver that refuses any statement holding a word, and answers nothing to
// the rest
type pickyDriver struct{ refuse string }

func (d pickyDriver) Connect(context.Context) (driver.Conn, error) { return pickyConn{d}, nil }
func (d pickyDriver) Driver() driver.Driver                        { return nil }

type pickyConn struct{ d pickyDriver }

func (c pickyConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c pickyConn) Close() error                        { return nil }
func (c pickyConn) Begin() (driver.Tx, error)           { return fakeTx{}, nil }
func (c pickyConn) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	if strings.Contains(query, c.d.refuse) {
		return nil, errors.New(`column "` + c.d.refuse + `" does not exist`)
	}
	return driver.RowsAffected(0), nil
}
func (c pickyConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	if strings.Contains(query, c.d.refuse) {
		return nil, errors.New(`column "` + c.d.refuse + `" does not exist`)
	}
	return oneNumber{}, nil
}

// the rows of a query the driver lets through: none. Start stops at the
// refusal before it reads sqlite's busy_timeout, so nothing here is read
type oneNumber struct{}

func (oneNumber) Columns() []string { return []string{"n"} }
func (oneNumber) Close() error      { return nil }
func (r oneNumber) Next(dest []driver.Value) error {
	return io.EOF
}
