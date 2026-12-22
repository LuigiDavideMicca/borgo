package dbtest

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/cron"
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
