package jobs

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"
)

// The queue against Postgres and SQLite is tested in dbtest, a module of its own so
// that its drivers are no requirement of borgo's. What needs no database is
// here: what Enqueue and Start refuse before a query is sent.

func TestScrubCutsWhatMayBeASecret(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{`Post "https://hooks.example.com/services/T0001/B0002/abcdefghijklmnopqrstuvwx": dial tcp: refused`,
			`Post "https://hooks.example.com/…": dial tcp: refused`},
		{`Post "https://user:pw@example.com/x?token=s3cret": EOF`, `Post "https://example.com/…": EOF`},
		{`GET HTTPS://Example.com/ failed`, `GET https://Example.com failed`},
		{`550 5.1.1 <ada.lovelace@example.org>: mailbox unavailable`, `550 5.1.1 <…@example.org>: mailbox unavailable`},
		{`key 0123456789abcdef0123456789abcdef refused`, `key … refused`},
		{`the address answered 503`, `the address answered 503`},
		{"two\n  lines\tand a tab", "two lines and a tab"},
		{"", ""},
	} {
		if got := Scrub(c.in); got != c.want {
			t.Errorf("Scrub(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	if got := Scrub(strings.Repeat("ab ", 400)); len([]rune(got)) != 501 || !strings.HasSuffix(got, "…") {
		t.Errorf("a long error is not cut at 500: %d", len([]rune(got)))
	}
	if got := Scrub(strings.Repeat("é", 500)); got != strings.Repeat("é", 500) {
		t.Errorf("500 characters, not bytes, are kept whole: %d runes", len([]rune(got)))
	}
}

func TestBackoffDoublesWithinItsBounds(t *testing.T) {
	base, max := 10*time.Second, 5*time.Minute
	for attempt, want := range map[int]time.Duration{-1: 10 * time.Second, 0: 10 * time.Second, 1: 10 * time.Second, 2: 20 * time.Second, 3: 40 * time.Second, 9: max, 400: max, 1 << 30: max} {
		for range 50 {
			got := Backoff(base, max, attempt)
			if got < want/2 || got > want {
				t.Fatalf("attempt %d waited %v, want between %v and %v", attempt, got, want/2, want)
			}
		}
	}
}

func noop(context.Context, Job) error { return nil }

func TestRegisterFillsTheDefaults(t *testing.T) {
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	q.Register(Kind{Name: "push", Run: noop, Backoff: 2 * time.Hour})
	mail, push := q.kinds["mail"].Kind, q.kinds["push"].Kind
	if mail.Concurrency != 1 || mail.Attempts != 5 || mail.Backoff != 10*time.Second || mail.MaxBackoff != time.Hour || mail.Timeout != time.Minute {
		t.Errorf("defaults: %+v", mail)
	}
	if push.MaxBackoff != 2*time.Hour {
		t.Errorf("a ceiling below the base: %v", push.MaxBackoff)
	}
}

func TestRegisterRefusesAKindThatCannotRun(t *testing.T) {
	refuses := func(what string, register func(q *Queue)) {
		t.Helper()
		defer func() {
			if recover() == nil {
				t.Errorf("%s was registered", what)
			}
		}()
		register(New(nil))
	}
	refuses("a kind with no name", func(q *Queue) { q.Register(Kind{Run: noop}) })
	refuses("a kind with no run", func(q *Queue) { q.Register(Kind{Name: "mail"}) })
	refuses("a name twice", func(q *Queue) {
		q.Register(Kind{Name: "mail", Run: noop})
		q.Register(Kind{Name: "mail", Run: noop})
	})
}

// an executor that records what it is asked, and is never a *sql.DB
type recorder struct {
	queries []string
	args    [][]any
	n       int64
	err     error
}

func (r *recorder) ExecContext(_ context.Context, query string, args ...any) (sql.Result, error) {
	r.queries = append(r.queries, query)
	r.args = append(r.args, args)
	if r.err != nil {
		return nil, r.err
	}
	return driver.RowsAffected(r.n), nil
}

func TestEnqueueRefusesBeforeItWrites(t *testing.T) {
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	ex := &recorder{n: 1}
	if _, err := q.Enqueue(context.Background(), ex, "mial", "letter-1", "x"); !errors.Is(err, ErrUnknownKind) || !strings.Contains(err.Error(), `"mial"`) {
		t.Errorf("a kind nobody registered: %v", err)
	}
	if _, err := q.Enqueue(context.Background(), ex, "", "letter-1", "x"); !errors.Is(err, ErrUnknownKind) {
		t.Errorf("no kind: %v", err)
	}
	if _, err := q.Enqueue(context.Background(), ex, "mail", "", "x"); err == nil {
		t.Error("a job with no key was enqueued")
	}
	if len(ex.queries) != 0 {
		t.Errorf("a refused job was written: %q", ex.queries)
	}
	fresh, err := q.Enqueue(context.Background(), ex, "mail", "letter-1", "the words")
	if err != nil || !fresh || len(ex.args) != 1 || ex.args[0][0] != "mail" || ex.args[0][1] != "letter-1" || ex.args[0][2] != "the words" {
		t.Errorf("enqueued %v %v with %v", fresh, err, ex.args)
	}
	ex.n = 0
	if fresh, err := q.Enqueue(context.Background(), ex, "mail", "letter-1", "again"); err != nil || fresh {
		t.Errorf("a key already there: %v %v", fresh, err)
	}
	ex.err = errors.New("the database is gone")
	if _, err := q.Enqueue(context.Background(), ex, "mail", "letter-2", "x"); err == nil {
		t.Error("an error of the executor was not returned")
	}
}

func TestEnqueueStoresWhatSealReturns(t *testing.T) {
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	q.Seal = func(kind, key, payload string) (string, error) {
		if payload == "unsealable" {
			return "", errors.New("no key")
		}
		return "sealed(" + kind + "," + key + "," + payload + ")", nil
	}
	ex := &recorder{n: 1}
	if _, err := q.Enqueue(context.Background(), ex, "mail", "k", "plain"); err != nil || ex.args[0][2] != "sealed(mail,k,plain)" {
		t.Errorf("stored %v (%v)", ex.args, err)
	}
	if _, err := q.Enqueue(context.Background(), ex, "mail", "k2", "unsealable"); err == nil || len(ex.queries) != 1 {
		t.Errorf("a payload that would not seal was written plain: %v, %d writes", err, len(ex.queries))
	}
}

func TestEnqueueWakesTheQueueOnlyForARowThatExists(t *testing.T) {
	db := fakeDB(t, nil, 1)
	q := New(db)
	q.Register(Kind{Name: "mail", Run: noop})
	woken := func() bool {
		select {
		case <-q.wake:
			return true
		default:
			return false
		}
	}
	if _, err := q.Enqueue(context.Background(), db, "mail", "a", ""); err != nil || !woken() {
		t.Errorf("a job written on the database did not wake the queue: %v", err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Enqueue(context.Background(), tx, "mail", "b", ""); err != nil || woken() {
		t.Errorf("a job in a transaction woke the queue before the commit: %v", err)
	}
	tx.Rollback()
	if _, err := q.Enqueue(context.Background(), &recorder{n: 1}, "mail", "c", ""); err != nil || woken() {
		t.Errorf("an executor that is not the database woke the queue: %v", err)
	}
	none := New(fakeDB(t, nil, 0))
	none.Register(Kind{Name: "mail", Run: noop})
	if _, err := none.Enqueue(context.Background(), none.db, "mail", "a", ""); err != nil {
		t.Fatal(err)
	}
	select {
	case <-none.wake:
		t.Error("a key already there woke the queue")
	default:
	}
}

func TestStartRefusesAQueueThatCannotWork(t *testing.T) {
	ctx := context.Background()
	if err := New(fakeDB(t, nil, 0)).Start(ctx); err == nil || !strings.Contains(err.Error(), "no kind") {
		t.Errorf("no kind: %v", err)
	}
	half := New(fakeDB(t, nil, 0))
	half.Register(Kind{Name: "mail", Run: noop})
	half.Seal = func(_, _, p string) (string, error) { return p, nil }
	if err := half.Start(ctx); err == nil || !strings.Contains(err.Error(), "Seal and Open") {
		t.Errorf("a Seal with no Open: %v", err)
	}
	half.Seal, half.Open = nil, func(_, _, p string) (string, error) { return p, nil }
	if err := half.Start(ctx); err == nil || !strings.Contains(err.Error(), "Seal and Open") {
		t.Errorf("an Open with no Seal: %v", err)
	}
	missing := New(fakeDB(t, errors.New(`relation "borgo_jobs" does not exist`), 0))
	missing.Register(Kind{Name: "mail", Run: noop})
	if err := missing.Start(ctx); err == nil || !strings.Contains(err.Error(), "jobs.Schema") || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("no table: %v", err)
	}
	if missing.started {
		t.Error("a queue that refused to start is started")
	}
}

func TestStartAndStopAreOnceEach(t *testing.T) {
	q := New(fakeDB(t, nil, 0))
	q.Poll = 10 * time.Millisecond
	q.Logf = func(string, ...any) {}
	q.Stop(context.Background())
	q.Register(Kind{Name: "mail", Run: noop})
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := q.Start(context.Background()); err == nil {
		t.Error("Start twice")
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("a kind was registered after Start")
			}
		}()
		q.Register(Kind{Name: "push", Run: noop})
	}()
	done := make(chan struct{})
	go func() {
		q.Stop(context.Background())
		q.Stop(context.Background())
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Stop did not return")
	}
}

func TestOpenFailingIsPermanent(t *testing.T) {
	q := New(nil)
	q.Open = func(_, _, s string) (string, error) {
		if s == "bad" {
			return "", errors.New("the key that sealed it is gone")
		}
		return "opened " + s, nil
	}
	j := Job{Kind: "mail", Key: "k", Payload: "bad"}
	if err := q.open(&j); !IsPermanent(err) {
		t.Errorf("a payload that will not open: %v", err)
	}
	j.Payload = "good"
	if err := q.open(&j); err != nil || j.Payload != "opened good" {
		t.Errorf("%v %q", err, j.Payload)
	}
	if IsPermanent(errors.New("x")) || Permanent(nil) != nil {
		t.Error("Permanent marks what it was not given")
	}
	if wrapped := Permanent(io.EOF); !errors.Is(wrapped, io.EOF) || wrapped.Error() != io.EOF.Error() {
		t.Error("Permanent hides the error it marks")
	}
}

func TestSafelyTurnsAPanicIntoAnError(t *testing.T) {
	err := safely(context.Background(), func(context.Context, Job) error { panic("boom") }, Job{})
	if err == nil || err.Error() != "it panicked: boom" {
		t.Errorf("%v", err)
	}
}

// a database/sql driver whose every statement answers err, or affects n rows
// and returns none
type fakeDriver struct {
	err error
	n   int64
}

var (
	fakeMu    sync.Mutex
	fakeCount int
)

func fakeDB(t *testing.T, err error, n int64) *sql.DB {
	t.Helper()
	fakeMu.Lock()
	fakeCount++
	name := "borgo-jobs-fake-" + strings.Repeat("x", fakeCount)
	fakeMu.Unlock()
	sql.Register(name, &fakeDriver{err: err, n: n})
	db, openErr := sql.Open(name, "")
	if openErr != nil {
		t.Fatal(openErr)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func (d *fakeDriver) Open(string) (driver.Conn, error) { return &fakeConn{d}, nil }

type fakeConn struct{ d *fakeDriver }

func (c *fakeConn) Prepare(string) (driver.Stmt, error) { return &fakeStmt{c.d}, nil }
func (c *fakeConn) Close() error                        { return nil }
func (c *fakeConn) Begin() (driver.Tx, error)           { return fakeTx{}, nil }

type fakeTx struct{}

func (fakeTx) Commit() error   { return nil }
func (fakeTx) Rollback() error { return nil }

type fakeStmt struct{ d *fakeDriver }

func (s *fakeStmt) Close() error  { return nil }
func (s *fakeStmt) NumInput() int { return -1 }
func (s *fakeStmt) Exec([]driver.Value) (driver.Result, error) {
	if s.d.err != nil {
		return nil, s.d.err
	}
	return driver.RowsAffected(s.d.n), nil
}
func (s *fakeStmt) Query([]driver.Value) (driver.Rows, error) {
	if s.d.err != nil {
		return nil, s.d.err
	}
	return fakeRows{}, nil
}

type fakeRows struct{}

func (fakeRows) Columns() []string         { return []string{"kind"} }
func (fakeRows) Close() error              { return nil }
func (fakeRows) Next([]driver.Value) error { return io.EOF }

// the docs show the table a migration creates: the copy a reader takes is
// the one Start expects
func TestTheDocsShowTheSchema(t *testing.T) {
	raw, err := os.ReadFile("../docs/jobs.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := strings.ReplaceAll(string(raw), "\r\n", "\n")
	if !strings.Contains(doc, "```sql\n"+Schema+"```\n") {
		t.Error("docs/jobs.md does not show jobs.Schema as it is")
	}
}

// postgres refuses NUL and invalid UTF-8 in text: an error that held either
// was never written, and the job sat running until its hold ran out
func TestScrubWritesTextPostgresTakes(t *testing.T) {
	for _, in := range []string{
		"upstream said " + string(rune(0)) + " and stopped",
		"bad body: " + string([]byte{0xff, 0xfe, 0x41}),
		string(rune(0)),
	} {
		got := Scrub(in)
		if !utf8.ValidString(got) || strings.ContainsRune(got, 0) {
			t.Errorf("Scrub(%q) = %q", in, got)
		}
	}
	if got := Scrub("bad body: " + string([]byte{0xff}) + "x"); got != "bad body: "+string(utf8.RuneError)+"x" {
		t.Errorf("an invalid byte: %q", got)
	}
}

// a Poll of nothing panicked in the loop's own goroutine, after Start had
// said all was well, and a nil Logf at the first thing to say
func TestAQueueWithNoPollAndNoLogfStarts(t *testing.T) {
	q := New(fakeDB(t, nil, 0))
	q.Poll, q.Logf = 0, nil
	q.Register(Kind{Name: "mail", Run: noop})
	if err := q.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	q.Stop(context.Background())
}

// a database that restarts as a run ends: its end is written once it is back,
// or the job, done, is held until its time runs out and run again
func TestTheEndOfARunIsWrittenOnceTheDatabaseIsBack(t *testing.T) {
	defer func(d []time.Duration) { writeAgain = d }(writeAgain)
	writeAgain = []time.Duration{time.Millisecond, time.Millisecond}
	// on a clock that moves only when everybody waits for it: how many tries
	// fit in a hold is the queue's to say, and not the machine's
	synctest.Test(t, func(t *testing.T) {
		d := &flakyDriver{fail: 2}
		db := sql.OpenDB(d)
		defer db.Close()
		q := New(db)
		var said atomic.Int32
		q.Logf = func(string, ...any) { said.Add(1) }
		q.runs, q.cancelRuns = context.WithCancel(context.Background())
		q.sq, _ = q.queries()
		q.finish(1, "c", time.Now().Add(time.Hour))
		if d.execs != 3 || said.Load() != 0 {
			t.Errorf("written at try %d, %d lines logged", d.execs, said.Load())
		}
		// a database that stays away is given up on when the job is no longer
		// this run's, and not before: three tries were not what a run that
		// succeeded is owed
		d.execs, d.fail = 0, 1<<30
		q.finish(1, "c", time.Now().Add(60*time.Millisecond))
		if d.execs < 59 || d.execs > 61 || said.Load() != 1 {
			t.Errorf("tried %d times in sixty milliseconds a millisecond apart, %d lines logged", d.execs, said.Load())
		}
		// and a shutdown past its grace does not wait
		d.execs, writeAgain = 0, []time.Duration{time.Hour}
		q.cancelRuns()
		q.finish(1, "c", time.Now().Add(time.Hour))
		if d.execs != 1 {
			t.Errorf("tried %d times after the grace", d.execs)
		}
	})
}

type flakyDriver struct{ fail, execs int }

func (d *flakyDriver) Connect(context.Context) (driver.Conn, error) { return flakyConn{d}, nil }
func (d *flakyDriver) Driver() driver.Driver                        { return nil }

type flakyConn struct{ d *flakyDriver }

func (c flakyConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c flakyConn) Close() error                        { return nil }
func (c flakyConn) Begin() (driver.Tx, error)           { return fakeTx{}, nil }
func (c flakyConn) ExecContext(context.Context, string, []driver.NamedValue) (driver.Result, error) {
	c.d.execs++
	if c.d.execs <= c.d.fail {
		return nil, errors.New("the database is restarting")
	}
	return driver.RowsAffected(1), nil
}

// the statement that ends a run answers a row, whether a job waits for this
// one: it is a write all the same, and counted as one
func (c flakyConn) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	c.d.execs++
	if c.d.execs <= c.d.fail {
		return nil, errors.New("the database is restarting")
	}
	return &awaitedRow{}, nil
}

// the read of the due kinds cut short by the database: the tick says so, and
// still works the kinds it did read
func TestADueReadCutShortIsSaid(t *testing.T) {
	d := &cutDriver{}
	db := sql.OpenDB(d)
	defer db.Close()
	q := New(db)
	var mu sync.Mutex
	var said []string
	q.Logf = func(format string, args ...any) {
		mu.Lock()
		defer mu.Unlock()
		said = append(said, fmt.Sprintf(format, args...))
	}
	q.Register(Kind{Name: "mail", Run: func(context.Context, Job) error { return nil }})
	q.sq, _ = q.queries()
	d.due = q.sq.due(1)
	q.claimDue(context.Background())
	mu.Lock()
	defer mu.Unlock()
	if len(said) != 1 || !strings.Contains(said[0], "what is due") || !strings.Contains(said[0], "the connection was cut") {
		t.Errorf("logged %q, want one line that says the read of what is due was cut", said)
	}
	if d.claims != 1 {
		t.Errorf("%d claims sent for the kind that was read, want 1", d.claims)
	}
}

// a database that answers the due query with one kind and then an error, and
// every other query with no rows
type cutDriver struct {
	due    string
	claims int
}

func (d *cutDriver) Connect(context.Context) (driver.Conn, error) { return cutConn{d}, nil }
func (d *cutDriver) Driver() driver.Driver                        { return nil }

type cutConn struct{ d *cutDriver }

func (c cutConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c cutConn) Close() error                        { return nil }
func (c cutConn) Begin() (driver.Tx, error)           { return fakeTx{}, nil }
func (c cutConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	if query == c.d.due {
		return &cutRows{}, nil
	}
	// the claim itself: what follows one that took nothing is not one
	if strings.Contains(query, "set state = 'running'") {
		c.d.claims++
	}
	return fakeRows{}, nil
}

type cutRows struct{ read int }

func (*cutRows) Columns() []string { return []string{"kind"} }
func (*cutRows) Close() error      { return nil }
func (r *cutRows) Next(dest []driver.Value) error {
	r.read++
	if r.read == 1 {
		dest[0] = "mail"
		return nil
	}
	return errors.New("the connection was cut")
}
