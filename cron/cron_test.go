package cron

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// fakeClock is time that moves when the test says so
type fakeClock struct {
	mu      sync.Mutex
	now     time.Time
	waiters []waiter
}

type waiter struct {
	at time.Time
	ch chan time.Time
}

func newClock(start time.Time) *fakeClock { return &fakeClock{now: start} }

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) After(d time.Duration) <-chan time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := make(chan time.Time, 1)
	if d <= 0 {
		ch <- c.now
		return ch
	}
	c.waiters = append(c.waiters, waiter{c.now.Add(d), ch})
	return ch
}

// advance moves the clock by d and wakes whatever was waiting for a time
// it passed
func (c *fakeClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	kept := c.waiters[:0]
	for _, w := range c.waiters {
		if !w.at.After(c.now) {
			w.ch <- c.now
		} else {
			kept = append(kept, w)
		}
	}
	c.waiters = kept
	c.mu.Unlock()
}

// sleep is the machine suspended for d: the clock on the wall moved, and the
// one a timer counts on did not
func (c *fakeClock) sleep(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	for i := range c.waiters {
		c.waiters[i].at = c.waiters[i].at.Add(d)
	}
}

func (c *fakeClock) waiting() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.waiters)
}

// idle says no run of s is going: the moment a run's numbers are written
// comes a little before the job is free to run again
func idle(s *Scheduler) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.entries {
		if e.running {
			return false
		}
	}
	return true
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("%s: not within five seconds", what)
}

var names atomic.Int64

// a job name no other test of this process used: the numbers on /metrics
// are kept by name
func fresh(prefix string) string {
	return prefix + "-" + time.Now().Format("150405") + "-" + string(rune('a'+names.Add(1)%26)) + strings.Repeat("x", int(names.Load()/26))
}

func started(t *testing.T, c *fakeClock, jobs ...Job) *Scheduler {
	t.Helper()
	s := New()
	s.clock = c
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

func TestAJobRunsAtEachTimeOfItsSchedule(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
	var runs atomic.Int32
	var times sync.Map
	name := fresh("tick")
	s := started(t, c, Job{Name: name, Spec: "* * * * *", Run: func(ctx context.Context) error {
		times.Store(runs.Add(1), Scheduled(ctx))
		return nil
	}})
	for i := 1; i <= 3; i++ {
		eventually(t, "the loop waits", func() bool { return c.waiting() == 1 && idle(s) })
		c.advance(time.Minute)
		eventually(t, "it runs", func() bool { return runs.Load() == int32(i) })
	}
	for i := int32(1); i <= 3; i++ {
		if got, _ := times.Load(i); got != time.Date(2026, 12, 8, 10, int(i), 0, 0, time.UTC) {
			t.Errorf("run %d was for %v", i, got)
		}
	}
	if !Scheduled(context.Background()).IsZero() {
		t.Error("a time outside a run")
	}
	st := statsOf(name)
	eventually(t, "its numbers", func() bool {
		st.mu.Lock()
		defer st.mu.Unlock()
		return st.v.ok == 3 && st.v.running == 0
	})
}

func TestAnOverlapIsSkippedOrQueued(t *testing.T) {
	for _, overlap := range []Overlap{Skip, Queue} {
		c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
		release := make(chan struct{})
		var runs atomic.Int32
		name := fresh("overlap")
		started(t, c, Job{Name: name, Spec: "* * * * *", Overlap: overlap, Run: func(context.Context) error {
			runs.Add(1)
			<-release
			return nil
		}})
		eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
		c.advance(time.Minute)
		eventually(t, "the first run starts", func() bool { return runs.Load() == 1 })
		// two more times come while it runs
		for range 2 {
			eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
			c.advance(time.Minute)
		}
		eventually(t, "the loop waits again", func() bool { return c.waiting() == 1 })
		st := statsOf(name)
		skipped := func() int64 { st.mu.Lock(); defer st.mu.Unlock(); return st.v.skipped["overlap"] }
		close(release)
		switch overlap {
		case Skip:
			time.Sleep(50 * time.Millisecond)
			if runs.Load() != 1 || skipped() != 2 {
				t.Errorf("skip: %d runs, %d skipped", runs.Load(), skipped())
			}
		case Queue:
			// one waited and ran after; the third was one too many
			eventually(t, "the queued run", func() bool { return runs.Load() == 2 })
			time.Sleep(50 * time.Millisecond)
			if runs.Load() != 2 || skipped() != 1 {
				t.Errorf("queue: %d runs, %d skipped", runs.Load(), skipped())
			}
		}
	}
}

func TestTimesMissedAreForgottenOrRunOnce(t *testing.T) {
	for _, missed := range []Missed{Forget, RunOnce} {
		c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
		var runs atomic.Int32
		name := fresh("missed")
		started(t, c, Job{Name: name, Spec: "*/5 * * * *", Missed: missed, Run: func(context.Context) error { runs.Add(1); return nil }})
		eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
		// the machine slept for an hour: 10:05 to 11:00 passed, the last of
		// them three minutes ago
		c.advance(time.Hour + 3*time.Minute)
		eventually(t, "the loop waits again", func() bool { return c.waiting() == 1 })
		if missed == RunOnce {
			eventually(t, "the run of the time missed", func() bool { return runs.Load() > 0 })
		}
		time.Sleep(20 * time.Millisecond)
		st := statsOf(name)
		st.mu.Lock()
		skipped := st.v.skipped["missed"]
		st.mu.Unlock()
		switch missed {
		case Forget:
			if runs.Load() != 0 || skipped != 12 {
				t.Errorf("forget: %d runs, %d missed", runs.Load(), skipped)
			}
		case RunOnce:
			if runs.Load() != 1 || skipped != 11 {
				t.Errorf("run once: %d runs, %d missed", runs.Load(), skipped)
			}
		}
		// and the schedule goes on from now: 11:05
		c.advance(2 * time.Minute)
		eventually(t, "the next time runs", func() bool { return runs.Load() == map[Missed]int32{Forget: 1, RunOnce: 2}[missed] })
	}
}

// a time reached a little late - a busy machine - is run, not missed
func TestATimeReachedALittleLateIsRun(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
	var runs atomic.Int32
	started(t, c, Job{Name: fresh("late"), Spec: "0 * * * *", Run: func(context.Context) error { runs.Add(1); return nil }})
	eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
	c.advance(time.Hour + 20*time.Second)
	eventually(t, "it runs", func() bool { return runs.Load() == 1 })
}

func TestStopWaitsForARunAndCancelsOneThatOutlivesTheGrace(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
	began := make(chan struct{})
	var cancelled atomic.Bool
	s := New()
	s.clock = c
	s.Logf = func(string, ...any) {}
	s.Add(Job{Name: fresh("stuck"), Spec: "* * * * *", Run: func(ctx context.Context) error {
		close(began)
		<-ctx.Done()
		cancelled.Store(true)
		return ctx.Err()
	}})
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
	c.advance(time.Minute)
	<-began
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	s.Stop(ctx)
	if !cancelled.Load() {
		t.Error("Stop returned with the run's context not cancelled")
	}
	// again: nothing
	s.Stop(context.Background())
	// and nothing runs after
	c.advance(time.Hour)
}

func TestAddRefusesWhatCannotRun(t *testing.T) {
	s := New()
	run := func(context.Context) error { return nil }
	for _, j := range []Job{
		{Name: "", Spec: "* * * * *", Run: run},
		{Name: "has space", Spec: "* * * * *", Run: run},
		{Name: "x", Spec: "* * * * *"},
		{Name: "x", Spec: "nope", Run: run},
		{Name: "x", Spec: "* * * * *", Run: run, Overlap: 7},
		{Name: "x", Spec: "* * * * *", Run: run, Missed: 7},
		{Name: "x", Spec: "* * * * *", Run: run, Timeout: -time.Second},
	} {
		if err := s.Add(j); err == nil {
			t.Errorf("%+v was added", j)
		}
	}
	if err := s.Add(Job{Name: "x", Spec: "* * * * *", Run: run}); err != nil {
		t.Fatal(err)
	}
	if err := s.Add(Job{Name: "x", Spec: "@hourly", Run: run}); err == nil {
		t.Error("a name twice")
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(context.Background())
	if err := s.Add(Job{Name: "y", Spec: "* * * * *", Run: run}); err == nil {
		t.Error("an Add after Start")
	}
	if err := s.Start(context.Background()); err == nil {
		t.Error("Start twice")
	}
}

func TestAFailureAndAPanicAreCountedAsErrors(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
	var logged sync.Map
	name := fresh("fails")
	s := New()
	s.clock = c
	s.Logf = func(format string, args ...any) {
		line := format
		for _, a := range args {
			if e, ok := a.(error); ok {
				line += " " + e.Error()
			}
		}
		logged.Store(line, true)
	}
	calls := 0
	s.Add(Job{Name: name, Spec: "* * * * *", Run: func(context.Context) error {
		calls++
		if calls == 1 {
			return errors.New("the report server answered 503")
		}
		panic("boom")
	}})
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(context.Background())
	st := statsOf(name)
	for i := 1; i <= 2; i++ {
		eventually(t, "the loop waits", func() bool { return c.waiting() == 1 && idle(s) })
		c.advance(time.Minute)
		eventually(t, "it fails", func() bool { st.mu.Lock(); defer st.mu.Unlock(); return st.v.failed == int64(i) })
	}
	found := false
	logged.Range(func(k, _ any) bool {
		if strings.Contains(k.(string), "it panicked: boom") {
			found = true
		}
		return true
	})
	if !found {
		t.Error("the panic was not logged as a failure")
	}
}

func TestTheMetricsNameEveryJob(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC))
	name := fresh(`quoted"name`)
	name = strings.ReplaceAll(name, `"`, "")
	started(t, c, Job{Name: name, Spec: "@hourly", Run: func(context.Context) error { return nil }})
	eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
	var b strings.Builder
	write(&b)
	out := b.String()
	for _, want := range []string{
		`borgo_cron_runs_total{name="` + name + `",result="ok"} 0`,
		`borgo_cron_runs_total{name="` + name + `",result="error"} 0`,
		`borgo_cron_skipped_total{name="` + name + `",reason="missed"} 0`,
		`borgo_cron_skipped_total{name="` + name + `",reason="overlap"} 0`,
		`borgo_cron_running{name="` + name + `"} 0`,
		`borgo_cron_last_success_timestamp_seconds{name="` + name + `"} 0`,
		`borgo_cron_next_run_timestamp_seconds{name="` + name + `"} 1796727600`,
		"# TYPE borgo_cron_runs_total counter",
	} {
		if !strings.Contains(out, want+"\n") && !strings.Contains(out, want) {
			t.Errorf("no %s in\n%s", want, out)
		}
	}
}

// a store that last ran a minutely job a year ago: the latest time is found
// without walking the year
func TestTheLatestTimeIsFoundAcrossAYear(t *testing.T) {
	spec := mustParse(t, "* * * * *", nil)
	now := time.Date(2026, 12, 8, 10, 0, 30, 0, time.UTC)
	slot, between := latest(spec, now.AddDate(-1, 0, 0), now)
	if !slot.Equal(time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)) || between != countMost {
		t.Errorf("%v %d", slot, between)
	}
	daily := mustParse(t, "0 3 * * *", nil)
	slot, between = latest(daily, time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC), now)
	if !slot.Equal(time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC)) || between != 7 {
		t.Errorf("%v %d", slot, between)
	}
}

// a machine suspended in the night, awake again before the job's time: the
// timer slept with it, and the job ran - or was missed - hours late
func TestATimeAfterASleepIsRunAtItsTime(t *testing.T) {
	c := newClock(time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	var at atomic.Value
	started(t, c, Job{Name: fresh("morning"), Spec: "0 10 * * *", Run: func(ctx context.Context) error {
		at.Store(c.Now())
		return nil
	}})
	eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
	c.sleep(9 * time.Hour)
	for range 60 {
		eventually(t, "the loop waits", func() bool { return c.waiting() >= 1 })
		c.advance(time.Minute)
	}
	eventually(t, "it runs", func() bool { return at.Load() != nil })
	if ran := at.Load().(time.Time); ran.Hour() != 10 || ran.Minute() != 0 {
		t.Errorf("the run of 10:00 began at %s", ran.Format("15:04"))
	}
}

// onOff is a database that takes every statement, or is away
type onOff struct {
	away atomic.Bool
	// told each statement it takes
	saw func(query string, args []driver.NamedValue)
}

func (d *onOff) Connect(context.Context) (driver.Conn, error) { return onOffConn{d}, nil }
func (d *onOff) Driver() driver.Driver                        { return nil }

type onOffConn struct{ d *onOff }

func (c onOffConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c onOffConn) Close() error                        { return nil }
func (c onOffConn) Begin() (driver.Tx, error)           { return nil, errors.New("unused") }
func (c onOffConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	if c.d.away.Load() {
		return nil, errors.New("the database is restarting")
	}
	if c.d.saw != nil {
		c.d.saw(query, args)
	}
	return driver.RowsAffected(1), nil
}
func (c onOffConn) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	return nil, errors.New("no row")
}

// how long a time is asked for while the database is away: as long as it is
// of use - a minute late, or until the next one for a job that would rather
// run late than not - and then it is missed, and counted
func TestATimeNoDatabaseGivesIsMissedInTheEnd(t *testing.T) {
	for _, tt := range []struct {
		missed Missed
		away   time.Duration
		runs   int32
	}{
		{Forget, 40 * time.Second, 1},
		{Forget, 5 * time.Minute, 0},
		{RunOnce, 30 * time.Minute, 1},
		{RunOnce, 90 * time.Minute, 1},
	} {
		synctest.Test(t, func(t *testing.T) {
			c := newClock(time.Date(2026, 12, 8, 9, 59, 30, 0, time.UTC))
			d := &onOff{}
			db := sql.OpenDB(d)
			defer db.Close()
			var runs atomic.Int32
			var last atomic.Value
			name := fresh("away")
			s := started(t, c, Job{Name: name, Spec: "0 * * * *", Missed: tt.missed, Store: NewStore(db, SQLite), Run: func(ctx context.Context) error {
				last.Store(Scheduled(ctx))
				runs.Add(1)
				return nil
			}})
			eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
			d.away.Store(true)
			step := func(n time.Duration) {
				for range n / (10 * time.Second) {
					// the loop and the run that asks are both at the clock again:
					// a step while one is still on its way is a time it never saw
					synctest.Wait()
					c.advance(10 * time.Second)
				}
			}
			step(30*time.Second + tt.away)
			d.away.Store(false)
			step(time.Minute)
			eventually(t, "nothing goes on", func() bool { return idle(s) })
			st := statsOf(name)
			st.mu.Lock()
			skipped := st.v.skipped["missed"]
			st.mu.Unlock()
			if runs.Load() != tt.runs {
				t.Errorf("%v, away for %s: %d runs, want %d", tt.missed, tt.away, runs.Load(), tt.runs)
			}
			want := uint64(1 - tt.runs)
			at := 10
			if tt.away > time.Hour {
				want, at = 1, 11 // 10:00 is given up for the time after it
			}
			if uint64(skipped) != want {
				t.Errorf("%v, away for %s: %d missed, want %d", tt.missed, tt.away, skipped, want)
			}
			if tt.runs == 1 && last.Load().(time.Time).Hour() != at {
				t.Errorf("%v, away for %s: ran the time %s", tt.missed, tt.away, last.Load())
			}
		})
	}
}

// a clock set back: the times that will come again are run again only where
// leaving them out would silence the job
func TestAClockSetBack(t *testing.T) {
	day := func(d, h, m, s int) time.Time { return time.Date(2026, 12, d, h, m, s, 0, time.UTC) }
	for _, tt := range []struct {
		name, spec string
		start      time.Time
		// how long it runs before, and what the clock is put to
		before time.Duration
		to     time.Time
		after  time.Duration
		want   []time.Time
	}{
		{"years ahead at the boot, before any run", "0 3 * * *", time.Date(2031, 1, 1, 0, 0, 30, 0, time.UTC), 10 * time.Minute, day(8, 2, 30, 0), time.Hour, []time.Time{day(8, 3, 0, 0)}},
		{"a few seconds, just after a run", "* * * * *", day(8, 10, 0, 30), 32 * time.Second, day(8, 10, 0, 50), 80 * time.Second, []time.Time{day(8, 10, 1, 0), day(8, 10, 2, 0)}},
		{"ten minutes, a job of every minute", "* * * * *", day(8, 10, 10, 30), 80 * time.Second, day(8, 10, 1, 30), 80 * time.Second, []time.Time{day(8, 10, 11, 0), day(8, 10, 2, 0)}},
		{"to a moment before a time, seen after it", "0 3 * * *", day(8, 9, 0, 0), 10 * time.Minute, day(8, 2, 59, 50), time.Hour, []time.Time{day(8, 3, 0, 0)}},
		{"a second, just after a start just after a time", "0 3 * * *", day(8, 3, 0, 2), 0, day(8, 3, 0, 1), time.Hour, nil},
		{"three hours, over the one run in them", "0 */6 * * *", day(8, 5, 50, 0), 20 * time.Minute, day(8, 3, 10, 0), 9 * time.Hour, []time.Time{day(8, 6, 0, 0), day(8, 12, 0, 0)}},
		{"three hours, with no run in them", "0 3 * * *", day(8, 5, 0, 0), 20 * time.Minute, day(8, 2, 20, 0), time.Hour, []time.Time{day(8, 3, 0, 0)}},
		{"three hours, over three runs of an hourly one", "0 * * * *", day(8, 2, 50, 0), 140 * time.Minute, day(8, 2, 10, 0), time.Hour, []time.Time{day(8, 3, 0, 0), day(8, 4, 0, 0), day(8, 5, 0, 0), day(8, 3, 0, 0)}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			c := newClock(tt.start)
			var mu sync.Mutex
			var ran []time.Time
			s := started(t, c, Job{Name: fresh("back"), Spec: tt.spec, Run: func(ctx context.Context) error {
				mu.Lock()
				defer mu.Unlock()
				ran = append(ran, Scheduled(ctx))
				return nil
			}})
			wait := func() {
				eventually(t, "the loop waits", func() bool { return c.waiting() == 1 && idle(s) })
			}
			pass := func(d time.Duration) {
				for ; d > 0; d -= look {
					wait()
					c.advance(min(d, look))
				}
				wait()
			}
			pass(tt.before)
			c.sleep(tt.to.Sub(c.Now())) // the wall alone: a timer does not see it
			pass(tt.after)
			mu.Lock()
			defer mu.Unlock()
			if len(ran) != len(tt.want) {
				t.Fatalf("ran %v, want %v", ran, tt.want)
			}
			for i := range ran {
				if !ran[i].Equal(tt.want[i]) {
					t.Fatalf("ran %v, want %v", ran, tt.want)
				}
			}
		})
	}
}

// the row holds the times this process took by the wrong clock, which would
// refuse every time before them to every instance: it is put back with the
// clock, and only from the time this process wrote
func TestAClockSetBackGivesBackWhatItTook(t *testing.T) {
	for back, given := range map[time.Duration]bool{30 * time.Second: false, 5 * 365 * 24 * time.Hour: true} {
		start := time.Date(2031, 1, 1, 10, 0, 30, 0, time.UTC)
		c := newClock(start)
		var mu sync.Mutex
		var gave [][2]int64
		d := &onOff{saw: func(query string, args []driver.NamedValue) {
			if strings.HasSuffix(query, "and slot = ?2") {
				mu.Lock()
				defer mu.Unlock()
				gave = append(gave, [2]int64{args[1].Value.(int64), args[2].Value.(int64)})
			}
		}}
		db := sql.OpenDB(d)
		defer db.Close()
		var runs atomic.Int32
		s := started(t, c, Job{Name: fresh("gave"), Spec: "* * * * *", Store: NewStore(db, SQLite), Run: func(context.Context) error { runs.Add(1); return nil }})
		eventually(t, "the loop waits", func() bool { return c.waiting() == 1 })
		c.advance(30 * time.Second)
		eventually(t, "it runs", func() bool { return runs.Load() == 1 && idle(s) && c.waiting() >= 1 })
		took := c.Now()
		c.sleep(-back)
		c.advance(look)
		eventually(t, "the loop waits again", func() bool { return c.waiting() >= 1 })
		if given {
			eventually(t, "the time is given back", func() bool { mu.Lock(); defer mu.Unlock(); return len(gave) > 0 })
		}
		time.Sleep(50 * time.Millisecond)
		mu.Lock()
		if !given && len(gave) != 0 {
			t.Errorf("back by %s: gave %v", back, gave)
		}
		if given && (len(gave) != 1 || gave[0] != [2]int64{took.UnixMilli(), took.Add(-back).UnixMilli()}) {
			t.Errorf("back by %s: gave %v, want the time %d", back, gave, took.UnixMilli())
		}
		mu.Unlock()
	}
}
