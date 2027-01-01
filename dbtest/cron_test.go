package dbtest

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
)

// The cron Store, on both backends: the instances of an app share one table,
// and each time of a schedule is run by one of them.

func withCron(t *testing.T, b backend) *sql.DB {
	t.Helper()
	db := b.open(t)
	if _, err := db.Exec(b.cronSchema); err != nil {
		t.Fatal(err)
	}
	return db
}

func scheduler(t *testing.T, jobs ...cron.Job) *cron.Scheduler {
	t.Helper()
	s := cron.New()
	s.Logf = func(string, ...any) {}
	for _, j := range jobs {
		if err := s.Add(j); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Stop(context.Background()) })
	return s
}

func TestEachTimeRunsInOneInstanceOnly(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withCron(t, b)
		store := cron.NewStore(db, b.cron)
		var mu sync.Mutex
		seen := map[int64]int{}
		var by [3]atomic.Int32
		for i := range 3 {
			scheduler(t, cron.Job{Name: "tick", Spec: "@every 1s", Store: store, Run: func(ctx context.Context) error {
				mu.Lock()
				seen[cron.Scheduled(ctx).Unix()]++
				mu.Unlock()
				by[i].Add(1)
				return nil
			}})
		}
		eventually(t, "four times come", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return len(seen) >= 4
		})
		mu.Lock()
		defer mu.Unlock()
		total := 0
		for second, n := range seen {
			total += n
			if n > 1 {
				t.Errorf("the time %d ran %d times", second, n)
			}
		}
		if int(by[0].Load()+by[1].Load()+by[2].Load()) != total {
			t.Errorf("runs counted twice")
		}
	})
}

// a run going in one instance is a run going: another's time is skipped
func TestARunInAnotherInstanceIsAnOverlap(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withCron(t, b)
		store := cron.NewStore(db, b.cron)
		var running, most, runs atomic.Int32
		slow := func(context.Context) error {
			n := running.Add(1)
			for {
				m := most.Load()
				if n <= m || most.CompareAndSwap(m, n) {
					break
				}
			}
			runs.Add(1)
			time.Sleep(2500 * time.Millisecond)
			running.Add(-1)
			return nil
		}
		scheduler(t, cron.Job{Name: "slow", Spec: "@every 1s", Store: store, Run: slow})
		scheduler(t, cron.Job{Name: "slow", Spec: "@every 1s", Store: store, Run: slow})
		time.Sleep(5 * time.Second)
		if most.Load() != 1 {
			t.Errorf("%d ran at once across two instances", most.Load())
		}
		if runs.Load() < 1 || runs.Load() > 3 {
			t.Errorf("%d runs in five seconds of a run that takes 2.5", runs.Load())
		}
	})
}

// with a Store, the times that passed while no instance was up are known:
// forgotten, or run once at start
func TestTimesMissedWhileDownAreKnownFromTheStore(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, missed := range []cron.Missed{cron.Forget, cron.RunOnce} {
			db := withCron(t, b)
			// a daily time two hours ago, last run the day before
			due := time.Now().UTC().Add(-2 * time.Hour).Truncate(time.Minute)
			spec := fmt.Sprintf("%d %d * * *", due.Minute(), due.Hour())
			if _, err := db.Exec(b.q(`insert into borgo_cron (name, slot) values ('daily', $1)`), due.Add(-24*time.Hour).UnixMilli()); err != nil {
				t.Fatal(err)
			}
			var runs atomic.Int32
			scheduler(t, cron.Job{Name: "daily", Spec: spec, Missed: missed, Store: cron.NewStore(db, b.cron), Run: func(context.Context) error { runs.Add(1); return nil }})
			if missed == cron.RunOnce {
				eventually(t, "the missed time runs once", func() bool { return runs.Load() == 1 })
				var slot int64
				db.QueryRow(`select slot from borgo_cron where name = 'daily'`).Scan(&slot)
				if slot != due.UnixMilli() {
					t.Errorf("recorded %v, want %v", time.UnixMilli(slot), due)
				}
			}
			time.Sleep(300 * time.Millisecond)
			want := map[cron.Missed]int32{cron.Forget: 0, cron.RunOnce: 1}[missed]
			if runs.Load() != want {
				t.Errorf("missed %v: %d runs", missed, runs.Load())
			}
		}
	})
}

func TestAStoreWithNoTableRefusesToStart(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		s := cron.New()
		s.Add(cron.Job{Name: "x", Spec: "@hourly", Store: cron.NewStore(b.open(t), b.cron), Run: func(context.Context) error { return nil }})
		err := s.Start(context.Background())
		if err == nil || !strings.Contains(err.Error(), "cron.Schema") {
			t.Errorf("%v", err)
		}
	})
}

// a run that ends gives its lease back; one cut by Stop does too
func TestTheLeaseIsGivenBack(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withCron(t, b)
		began := make(chan struct{}, 10)
		s := cron.New()
		s.Logf = func(string, ...any) {}
		s.Add(cron.Job{Name: "stuck", Spec: "@every 1s", Store: cron.NewStore(db, b.cron), Run: func(ctx context.Context) error {
			began <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		}})
		if err := s.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		<-began
		var holder sql.NullString
		db.QueryRow(`select holder from borgo_cron where name = 'stuck'`).Scan(&holder)
		if !holder.Valid {
			t.Error("a run going holds no lease")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()
		s.Stop(ctx)
		db.QueryRow(`select holder from borgo_cron where name = 'stuck'`).Scan(&holder)
		if holder.Valid {
			t.Errorf("stopped, the lease is still %s's", holder.String)
		}
	})
}

// every job of a scheduler is on one Store, as a rule: two runs that would not
// stop both give their lease back, or the next process waits for one of them
func TestEveryRunLetGoGivesItsLeaseBack(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withCron(t, b)
		store := cron.NewStore(db, b.cron)
		release := make(chan struct{})
		defer close(release)
		var going atomic.Int32
		deaf := func(context.Context) error { going.Add(1); <-release; return nil }
		s := scheduler(t,
			cron.Job{Name: "deaf-one", Spec: "@every 1s", Store: store, Run: deaf},
			cron.Job{Name: "deaf-two", Spec: "@every 1s", Store: store, Run: deaf},
		)
		eventually(t, "both run", func() bool { return going.Load() == 2 })
		stop, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()
		s.Stop(stop)
		var held int
		if err := db.QueryRow(`select count(*) from borgo_cron where holder is not null`).Scan(&held); err != nil {
			t.Fatal(err)
		}
		if held != 0 {
			t.Errorf("%d lease(s) kept by a scheduler that stopped", held)
		}
	})
}

// flaky is the database db is on, through a driver whose statements can fail:
// before they are sent, or after they were carried out, only the answer lost
type flaky struct {
	// the longest a statement took, in nanoseconds
	slowest atomic.Int64
	real    driver.Driver
	dsn     string
	mu      sync.Mutex
	// told each statement; an error is what the caller gets
	before, after func(query string) error
	// told each statement that reads, when it is set
	asked func(query string)
	// given the connection each of those is about to be sent on, when it is set
	near func(ctx context.Context, c driver.Conn, query string)
}

func flakyOver(t *testing.T, b backend, db *sql.DB) (*flaky, *sql.DB) {
	t.Helper()
	f := &flaky{real: db.Driver()}
	ok := func(string) error { return nil }
	f.before, f.after = ok, ok
	if b.name == "sqlite" {
		var n int
		var name, file string
		if err := db.QueryRow(`pragma database_list`).Scan(&n, &name, &file); err != nil {
			t.Fatal(err)
		}
		f.dsn = "file:" + file + "?_pragma=busy_timeout(10000)"
	} else {
		var schema string
		if err := db.QueryRow(`select current_schema()`).Scan(&schema); err != nil {
			t.Fatal(err)
		}
		u, err := url.Parse(os.Getenv("DATABASE_URL"))
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		q.Set("search_path", schema)
		u.RawQuery = q.Encode()
		f.dsn = u.String()
	}
	over := sql.OpenDB(f)
	t.Cleanup(func() { over.Close() })
	return f, over
}

func (f *flaky) set(before, after func(query string) error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if before != nil {
		f.before = before
	}
	if after != nil {
		f.after = after
	}
}

func (f *flaky) Driver() driver.Driver { return f.real }
func (f *flaky) Connect(context.Context) (driver.Conn, error) {
	c, err := f.real.Open(f.dsn)
	if err != nil {
		return nil, err
	}
	return flakyConn{c, f}, nil
}

type flakyConn struct {
	driver.Conn
	f *flaky
}

func (c flakyConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.f.mu.Lock()
	asked, near := c.f.asked, c.f.near
	c.f.mu.Unlock()
	if asked != nil {
		asked(query)
	}
	if near != nil {
		near(ctx, c.Conn, query)
	}
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, query, args)
}

func (c flakyConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	began := time.Now()
	defer func() {
		took := int64(time.Since(began))
		for was := c.f.slowest.Load(); took > was && !c.f.slowest.CompareAndSwap(was, took); was = c.f.slowest.Load() {
		}
	}()
	c.f.mu.Lock()
	before, after := c.f.before, c.f.after
	c.f.mu.Unlock()
	if err := before(query); err != nil {
		return nil, err
	}
	res, err := c.Conn.(driver.ExecerContext).ExecContext(ctx, query, args)
	if err != nil {
		return nil, err
	}
	if err := after(query); err != nil {
		return nil, err
	}
	return res, nil
}

// a database away as the time comes - a restart, a moment of network - is
// asked again, and the time runs once however many instances ask; so it does
// when the claim was written and only the answer to it was lost
func TestATimeIsNotLostToADatabaseAwayForAMoment(t *testing.T) {
	for _, lost := range []string{"nothing sent", "answers lost"} {
		t.Run(lost, func(t *testing.T) {
			each(t, func(t *testing.T, b backend) {
				db := withCron(t, b)
				var mu sync.Mutex
				seen := map[int64]int{}
				var away atomic.Bool
				var failed atomic.Int32
				fail := func(query string) error {
					if away.Load() && strings.HasPrefix(query, "update borgo_cron set") {
						failed.Add(1)
						return errors.New("the database is restarting")
					}
					return nil
				}
				var flakies []*flaky
				for range 3 {
					f, over := flakyOver(t, b, db)
					flakies = append(flakies, f)
					scheduler(t, cron.Job{Name: "tick", Spec: "@every 4s", Store: cron.NewStore(over, b.cron), Run: func(ctx context.Context) error {
						mu.Lock()
						seen[cron.Scheduled(ctx).Unix()]++
						mu.Unlock()
						return nil
					}})
					if lost == "nothing sent" {
						f.set(fail, nil)
					} else {
						f.set(nil, fail)
					}
				}
				// a time is missed, and said to be, where the database stands still for as
				// long as the schedule's turn: a disk that did is not what is asked about
				// here, and another time is tried. One missed with every statement answered
				// at once is a time lost
				const still = time.Second
				var slot time.Time
				for try := 1; ; try++ {
					failed.Store(0)
					for _, f := range flakies {
						f.slowest.Store(0)
					}
					now := time.Now()
					slot = now.Truncate(4 * time.Second).Add(4 * time.Second)
					if slot.Sub(now) < 2*time.Second {
						slot = slot.Add(4 * time.Second)
					}
					time.Sleep(time.Until(slot) - 1500*time.Millisecond)
					away.Store(true)
					// away until the time has come and somebody asked for it
					time.Sleep(time.Until(slot))
					eventually(t, "a statement fails: without one the test shows nothing", func() bool { return failed.Load() > 0 })
					away.Store(false)
					// and the next one, with everything as it should be
					both := func() bool {
						mu.Lock()
						defer mu.Unlock()
						return seen[slot.Unix()] > 0 && seen[slot.Unix()+4] > 0
					}
					for end := slot.Add(20 * time.Second); !both() && time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
					}
					if both() {
						break
					}
					var slowest time.Duration
					for _, f := range flakies {
						slowest = max(slowest, time.Duration(f.slowest.Load()))
					}
					if slowest < still || try == 5 {
						t.Fatalf("both times run: not within twenty seconds, at try %d, and the slowest statement took %s", try, slowest)
					}
					t.Logf("try %d: the database stood still for %s; another time is tried", try, slowest)
				}
				// whoever would run a time again has the time to
				time.Sleep(time.Until(slot) + 5*time.Second)
				mu.Lock()
				defer mu.Unlock()
				for _, at := range []time.Time{slot, slot.Add(4 * time.Second)} {
					if seen[at.Unix()] != 1 {
						t.Errorf("the time %s ran %d times, want once", at.Format(time.TimeOnly), seen[at.Unix()])
					}
				}
			})
		})
	}
}

// a time far ahead of the database's clock was taken by a clock that was
// wrong: it does not hold the job until the day comes. One a little ahead is
// another instance's clock, and its times are not run again
func TestATimeTakenByAWrongClockDoesNotHoldTheJob(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for ahead, runs := range map[time.Duration]bool{5 * 365 * 24 * time.Hour: true, time.Hour: true, 5 * time.Minute: false} {
			db := withCron(t, b)
			if _, err := db.Exec(b.q(`insert into borgo_cron (name, slot) values ('tick', $1)`), time.Now().Add(ahead).UnixMilli()); err != nil {
				t.Fatal(err)
			}
			var mu sync.Mutex
			seen := map[int64]int{}
			job := cron.Job{Name: "tick", Spec: "@every 1s", Store: cron.NewStore(db, b.cron), Run: func(ctx context.Context) error {
				mu.Lock()
				defer mu.Unlock()
				seen[cron.Scheduled(ctx).Unix()]++
				return nil
			}}
			one, two := scheduler(t, job), scheduler(t, job)
			if runs {
				eventually(t, "two times run", func() bool { mu.Lock(); defer mu.Unlock(); return len(seen) >= 2 })
			} else {
				time.Sleep(3500 * time.Millisecond)
			}
			one.Stop(context.Background())
			two.Stop(context.Background())
			if (len(seen) >= 2) != runs {
				t.Errorf("%s ahead: %d times ran, want some: %v", ahead, len(seen), runs)
			}
			for at, n := range seen {
				if n != 1 {
					t.Errorf("%s ahead: the time %d ran %d times", ahead, at, n)
				}
			}
		}
	})
}
