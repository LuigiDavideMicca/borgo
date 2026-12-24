package jobs

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func TestParseBackendReadsConfiguration(t *testing.T) {
	for in, want := range map[string]Backend{"": Postgres, "postgres": Postgres, "sqlite": SQLite} {
		if got, err := ParseBackend(in); err != nil || got != want {
			t.Errorf("%q: %v %v", in, got, err)
		}
	}
	for _, bad := range []string{"Postgres", "sqlite3", "mysql", " sqlite"} {
		if _, err := ParseBackend(bad); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

func TestAnUnknownBackendIsRefusedBeforeAnythingIsWritten(t *testing.T) {
	q := New(nil)
	q.Backend = "mysql"
	q.Register(Kind{Name: "mail", Run: noop})
	ex := &recorder{n: 1}
	if _, err := q.Enqueue(context.Background(), ex, "mail", "k", ""); err == nil || !strings.Contains(err.Error(), "mysql") || len(ex.queries) != 0 {
		t.Errorf("enqueue: %v, %d written", err, len(ex.queries))
	}
	q.db = fakeDB(t, nil, 0)
	if err := q.Start(context.Background()); err == nil || !strings.Contains(err.Error(), "mysql") {
		t.Errorf("start: %v", err)
	}
}

func TestEnqueueSpeaksItsBackend(t *testing.T) {
	for backend, placeholder := range map[Backend]string{Postgres: "$1", SQLite: "?1"} {
		q := New(nil)
		q.Backend = backend
		q.Register(Kind{Name: "mail", Run: noop})
		ex := &recorder{n: 1}
		if _, err := q.Enqueue(context.Background(), ex, "mail", "k", "p"); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(ex.queries[0], placeholder) {
			t.Errorf("%s: %s", backend, ex.queries[0])
		}
	}
}

func TestStartOnSQLiteNamesItsSchema(t *testing.T) {
	q := New(fakeDB(t, errors.New("no such table: borgo_jobs"), 0))
	q.Backend = SQLite
	q.Register(Kind{Name: "mail", Run: noop})
	if err := q.Start(context.Background()); err == nil || !strings.Contains(err.Error(), "jobs.SchemaSQLite") {
		t.Errorf("%v", err)
	}
}

func TestTheVisibilityTimeoutOutlivesTheRun(t *testing.T) {
	q := New(nil)
	q.Register(Kind{Name: "mail", Run: noop})
	q.Register(Kind{Name: "push", Run: noop, Timeout: time.Second, Visibility: 5 * time.Second})
	if v := q.kinds["mail"].Visibility; v != time.Minute+30*time.Second {
		t.Errorf("the default: %v", v)
	}
	if v := q.kinds["push"].Visibility; v != 5*time.Second {
		t.Errorf("set: %v", v)
	}
	for _, v := range []time.Duration{time.Minute, time.Second, -time.Second} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("a visibility of %v under a minute's timeout was registered", v)
				}
			}()
			New(nil).Register(Kind{Name: "mail", Run: noop, Timeout: time.Minute, Visibility: v})
		}()
	}
}

// the two backends' statements take the same arguments in the same places:
// a statement that skips a number would bind the wrong value
func TestBothBackendsNumberTheirArgumentsAlike(t *testing.T) {
	pairs := map[string][2]string{
		"enqueue": {postgresQueries.enqueue, sqliteQueries.enqueue}, "claim": {postgresQueries.claim, sqliteQueries.claim},
		"giveBack": {postgresQueries.giveBack, sqliteQueries.giveBack}, "finish": {postgresQueries.finish, sqliteQueries.finish},
		"die": {postgresQueries.die, sqliteQueries.die}, "later": {postgresQueries.later, sqliteQueries.later},
		"release": {postgresQueries.release, sqliteQueries.release}, "reap": {postgresQueries.reap, sqliteQueries.reap},
		"sweep": {postgresQueries.sweep, sqliteQueries.sweep}, "dead": {postgresQueries.dead, sqliteQueries.dead},
		"retry": {postgresQueries.retry, sqliteQueries.retry}, "discard": {postgresQueries.discard, sqliteQueries.discard},
		"enqueueAt": {postgresQueries.enqueueAt, sqliteQueries.enqueueAt}, "enqueueIn": {postgresQueries.enqueueIn, sqliteQueries.enqueueIn},
		"runNow": {postgresQueries.runNow, sqliteQueries.runNow}, "cancel": {postgresQueries.cancel, sqliteQueries.cancel},
		"counts": {postgresQueries.counts, sqliteQueries.counts},
	}
	for name, p := range pairs {
		for i := 1; i <= 5; i++ {
			pg, lite := strings.Count(p[0], "$"+string(rune('0'+i))), strings.Count(p[1], "?"+string(rune('0'+i)))
			if pg != lite {
				t.Errorf("%s: $%d %d times, ?%d %d times", name, i, pg, i, lite)
			}
		}
		if strings.Contains(p[1], "$") || strings.Contains(p[1], "now()") {
			t.Errorf("%s: postgres's spelling in sqlite's: %s", name, p[1])
		}
	}
}

func TestTheDocsShowTheSQLiteSchema(t *testing.T) {
	raw, err := os.ReadFile("../docs/jobs.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := strings.ReplaceAll(string(raw), "\r\n", "\n")
	if !strings.Contains(doc, "```sql\n"+SchemaSQLite+"```\n") {
		t.Error("docs/jobs.md does not show jobs.SchemaSQLite as it is")
	}
}
