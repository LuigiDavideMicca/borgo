package dbtest

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The fourth review's trials (note 45, P1 and P2). A trial "passed, with
// gaps" says: an INSERT used some ids. A sequence a function of the database
// threw to the end of its range is no gap, though it moved forward, belongs
// to a column and the file reads clean: the move is held against the rows
// the trial put into the table that owns the sequence. And a sequence an
// ALTER SEQUENCE restarted went back with the rollback: what is said of it is
// where it stands now.
func TestATrialHoldsASequencesMoveAgainstTheRowsInserted(t *testing.T) {
	b := postgresBackend
	const base = `create table a (id serial primary key, n text unique); insert into a (n) values ('seed');`
	many := "insert into a (n) values ('n0')"
	for i := 1; i < 1500; i++ {
		many += fmt.Sprintf(", ('n%d')", i)
	}
	many += ";"
	for _, c := range []struct {
		name, setup, file string
		state             string
		// what the sequence of a.id reads after the trial, and what Moved holds
		last  int64
		moved string
	}{
		{"an insert", base, `insert into a (n) values ('x');`, migrate.TrialGaps, 2, "a_id_seq from 1 to 2"},
		{"more rows inserted than the spare values", base, many, migrate.TrialGaps, 1501, "a_id_seq from 1 to 1501"},
		{"a row that took an id and was not inserted", base, `insert into a (n) values ('seed') on conflict do nothing;`, migrate.TrialGaps, 2, "a_id_seq from 1 to 2"},
		{"T07 a default whose function sets the sequence to its end", base + `create function jump() returns bigint language sql as 'select setval(''a_id_seq'', 2147483646)'; create table d (id bigint default jump(), b int);`,
			`insert into d (b) values (1);`, migrate.TrialUnknown, 2147483646, "a_id_seq from 1 to 2147483646"},
		{"T13 back and far forward inside a default's function", base + `select setval('a_id_seq', 100); create function bf() returns bigint language sql as 'select setval(''a_id_seq'', 1) + setval(''a_id_seq'', 5000)'; create table e (id bigint default bf(), b int);`,
			`insert into e (b) values (1);`, migrate.TrialUnknown, 5000, "a_id_seq from 100 to 5000"},
		{"T03 a sequence restarted, then an insert", base, `alter sequence a_id_seq restart with 500000; insert into a (n) values ('x');`, migrate.TrialPassed, 1, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			db := b.open(t)
			db.SetMaxOpenConns(3)
			if _, err := db.Exec(c.setup); err != nil {
				t.Fatalf("setup: %v", err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": c.file}), Dialect: migrate.Postgres}
			report, err := m.Check(ctx, migrate.CheckOptions{Try: migrate.TryAlways})
			if err != nil {
				t.Fatal(err)
			}
			var last int64
			if err := db.QueryRow(`select last_value from a_id_seq`).Scan(&last); err != nil {
				t.Fatal(err)
			}
			if last != c.last {
				t.Fatalf("the sequence reads %d after the trial, the case was written for %d", last, c.last)
			}
			trial := report.Trial
			if trial.State != c.state {
				t.Errorf("the trial %q, want %q: %s", trial.State, c.state, trial.Reason)
			}
			if got := strings.Join(trial.Moved, "; "); (c.moved == "") != (got == "") || !strings.Contains(got, c.moved) {
				t.Errorf("moved: %q, want %q", got, c.moved)
			}
			if c.moved == "" && (strings.Contains(trial.Reason, "to 500000") && !strings.Contains(trial.Reason, "went back with the rollback") || strings.Contains(trial.Reason, "No sequence moved")) {
				t.Errorf("what is said of the sequence that was restarted is not where it stands now: %s", trial.Reason)
			}
		})
	}
}
