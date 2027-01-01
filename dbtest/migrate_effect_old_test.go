//go:build borgo_old_reader

package dbtest

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The proof that the effect check on sqlite does not lean on the reader, as
// TestPostgresRefusesWhatTheOldReaderDidNotRead is for postgres. Built with
// the reader taken back to where it was before the reviews (the tag
// borgo_old_reader): every text here is one that reader read as fewer
// statements than sqlite runs, and each, under a gate on all four classes and
// with the acknowledgments its first statement asks for, once dropped a table
// or emptied one that nobody had read a statement against. The gate passes
// them still - the reader is the old one. The runner sends what the reader
// read as one statement, sees that sqlite did what a statement of that kind
// does not do, and refuses: Up fails with ErrEffect and every table is as it
// was.
//
//	go test -tags borgo_old_reader -run TestTheEffectCheckRefusesWhatTheOldReaderDidNotRead .
func TestTheEffectCheckRefusesWhatTheOldReaderDidNotRead(t *testing.T) {
	// destructive too, since the fourth review: the old reader takes the
	// hidden statements for the trigger's body, a body that deletes or drops
	// is destructive (trigger-writes), and a gate alone would stop these
	// texts. The proof is of the line behind the gate, so the text says the
	// word, as a text written to get through would
	const acks = "-- borgo: destructive, the trigger deletes nothing\n-- borgo: unknown, the trigger only selects\n-- borgo: incompatible, old code does not fire it\n"
	texts := []struct{ name, sql string }{
		{"M1 (note 33): a backslash is no escape", `insert into zz select e'\' from zz; drop table v1; --';`},
		{"N4 (note 39): a byte order mark after END", acks + "create trigger tr after insert on t begin select 1; end \ufeff; drop table v1; delete from v2"},
		{"N4: a byte order mark before a word", "-- borgo: unknown, it reads one row\nselect 1 from t;\n-- borgo: unknown, it drops nothing that is used\n\ufeffdrop table v1"},
		{"R2 (note 42): a vertical tab after END", acks + "create trigger tr after insert on t begin select 1; end \v; drop table v1; delete from v2"},
		{"R2: a tab and a vertical tab", acks + "create trigger tr after insert on t begin select 1; end\t\v; drop table v1"},
		{"R2: a vertical tab in DROP TABLE", "-- borgo: unknown, it drops nothing that is used\ndrop \vtable v1"},
		{"R2: only rows, after a CREATE", acks + "create trigger tr after insert on t begin select 1; end \v; delete from v2"},
	}
	all := []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}
	for _, outside := range []bool{false, true} {
		for _, c := range texts {
			db := sqliteBackend.open(t)
			setup := `create table t (a integer, e text); create table zz (e text); insert into zz values ('x');`
			for v := 1; v <= 3; v++ {
				setup += fmt.Sprintf(` create table v%d (a integer); insert into v%d values (1);`, v, v)
			}
			if _, err := db.Exec(setup); err != nil {
				t.Fatal(err)
			}
			text := c.sql
			if outside {
				text = "-- outside a transaction\n" + text
			}
			m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": text}), Dialect: migrate.SQLite, Gate: all}
			_, err := m.Up(context.Background())
			if !errors.Is(err, migrate.ErrEffect) || !strings.Contains(fmt.Sprint(err), "BORGO_E9082") {
				t.Errorf("%s (outside %v): up said %v, want ErrEffect", c.name, outside, err)
			}
			if outside {
				// nothing rolls such a file back, and the refusal says so
				if err != nil && !strings.Contains(err.Error(), "nothing was rolled back") {
					t.Errorf("%s: the refusal of a file outside a transaction does not say what stays: %v", c.name, err)
				}
				db.Close()
				continue
			}
			for v := 1; v <= 3; v++ {
				var n int
				if qerr := db.QueryRow(fmt.Sprintf(`select count(*) from v%d`, v)).Scan(&n); qerr != nil || n != 1 {
					t.Errorf("%s: v%d is gone or empty (%v)", c.name, v, qerr)
				}
			}
			var recorded int
			db.QueryRow(`select count(*) from schema_migrations`).Scan(&recorded)
			if recorded != 0 {
				t.Errorf("%s: the file is recorded", c.name)
			}
			db.Close()
		}
	}
}
