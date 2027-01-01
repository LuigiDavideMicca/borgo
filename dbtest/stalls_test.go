package dbtest

import (
	"context"
	"database/sql"
	"sync"
	"testing"
	"time"
)

// stalls is what the machine took from a test that is held to the clock: a
// row of a table of its own is committed again and again beside the test, and
// while that takes long no commit of anybody's is quick. A disk shared with
// other databases held one row for eight seconds, and a test that asks how
// late a job is then read the disk and not the queue. The bounds stay what
// the docs say; what is taken off is only the time in which the database
// could not commit a row nothing else touches
type stalls struct {
	mu    sync.Mutex
	spans [][2]time.Time
	since time.Time // the end of the last commit
}

const (
	stallEvery = 10 * time.Millisecond
	stallSlow  = 60 * time.Millisecond
)

// stallsOf watches the database until the test ends. Of sqlite it says
// nothing: there a second writer is what would hold up the test
func stallsOf(t *testing.T, b backend, db *sql.DB) *stalls {
	t.Helper()
	if b.name != "postgres" {
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `create table stall_probe (n bigint not null)`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `insert into stall_probe values (0)`); err != nil {
		t.Fatal(err)
	}
	s := &stalls{since: time.Now()}
	over := make(chan struct{})
	go func() {
		defer close(over)
		defer conn.Close()
		for {
			time.Sleep(stallEvery)
			if _, err := conn.ExecContext(ctx, `update stall_probe set n = n + 1`); err != nil {
				return
			}
			now := time.Now()
			s.mu.Lock()
			if now.Sub(s.since) > stallSlow {
				s.spans = append(s.spans, [2]time.Time{s.since.Add(stallEvery), now})
			}
			s.since = now
			s.mu.Unlock()
		}
	}()
	t.Cleanup(func() { cancel(); <-over })
	return s
}

// without is the time from began to now less what the machine stood still
func (s *stalls) without(began time.Time) time.Duration {
	now := time.Now()
	took := now.Sub(began)
	if s == nil {
		return took
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	spans := s.spans
	if now.Sub(s.since) > stallSlow { // the commit in hand
		spans = append(spans[:len(spans):len(spans)], [2]time.Time{s.since.Add(stallEvery), now})
	}
	for _, span := range spans {
		from := span[0]
		if from.Before(began) {
			from = began
		}
		if span[1].After(from) {
			took -= span[1].Sub(from)
		}
	}
	return took
}

func TestStallsAreTakenOffOnceAndOnlyWhatFallsInside(t *testing.T) {
	at := time.Now()
	s := &stalls{since: at.Add(time.Hour), spans: [][2]time.Time{
		{at.Add(-9 * time.Second), at.Add(-8 * time.Second)}, // before
		{at.Add(-6 * time.Second), at.Add(-4 * time.Second)}, // half of it
		{at.Add(-3 * time.Second), at.Add(-2 * time.Second)}, // the whole
	}}
	if got := s.without(at.Add(-5 * time.Second)); got < 3*time.Second || got > 3*time.Second+500*time.Millisecond {
		t.Errorf("five seconds less one and one: %v", got)
	}
	if got := (*stalls)(nil).without(at.Add(-5 * time.Second)); got < 5*time.Second {
		t.Errorf("with nothing watched: %v", got)
	}
}
