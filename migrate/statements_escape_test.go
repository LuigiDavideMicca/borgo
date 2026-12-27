package migrate

import (
	"errors"
	"strings"
	"testing"
)

// e'...' with backslash escapes is postgres's. To sqlite e is a column and
// '\' a whole string: read postgres's way, the reader took the statements
// after it for the inside of a string, and sqlite ran them unread.
func TestABackslashEscapesOnlyWherePostgresReadsIt(t *testing.T) {
	words := func(sql string, nested bool) string {
		var out []string
		for _, s := range split(sql, nested) {
			out = append(out, strings.Join(s.words, " "))
		}
		return strings.Join(out, " | ")
	}
	hidden := `insert into zz select e'\' from zz; drop table users; --';`
	if got := words(hidden, false); got != "INSERT INTO ZZ SELECT E ' FROM ZZ | DROP TABLE USERS" {
		t.Errorf("sqlite: %s", got)
	}
	// postgres reads \' as a quote inside the string, which goes on to the last one
	if got := words(hidden, true); got != "INSERT INTO ZZ SELECT E '" {
		t.Errorf("postgres: %s", got)
	}
	for _, sql := range []string{
		`insert into zz select E'\' from zz; drop table users; --';`,
		`insert into zz select 1 where e'\' is not null; drop table users; --' = 1;`,
	} {
		if got := words(sql, false); !strings.Contains(got, "| DROP TABLE USERS") {
			t.Errorf("sqlite: %q is read %s", sql, got)
		}
	}
	// a COMMIT hidden the same way is refused, as any other is
	hides := files(map[string]string{"0001_a.sql": `insert into zz select e'\' from zz; commit; --';`})
	if _, err := Names(hides, SQLite); !errors.Is(err, ErrTransaction) {
		t.Errorf("a COMMIT after e'\\' on sqlite: %v", err)
	}
	// on postgres the same text is one string, and holds no COMMIT
	if _, err := Names(hides, Postgres); err != nil {
		t.Errorf("postgres: %v", err)
	}
}

// Dollar quoting is postgres's too. To sqlite $a$ is a parameter's name, and
// a driver that binds nothing to it runs what stands between two of them.
func TestADollarQuotesOnlyWherePostgresReadsIt(t *testing.T) {
	between := `select $a$ from t; drop table users; select $a$ from t`
	if got := split(between, false); len(got) != 3 || strings.Join(got[1].words, " ") != "DROP TABLE USERS" {
		t.Errorf("sqlite: %+v", got)
	}
	if got := split(between, true); len(got) != 1 {
		t.Errorf("postgres: %+v", got)
	}
	if got := split(`select $$; drop table users; select $$`, false); len(got) != 3 {
		t.Errorf("sqlite, no tag: %+v", got)
	}
}

// A body that runs past its semicolons is sqlite's trigger and postgres's
// BEGIN ATOMIC, each in its own engine: a postgres trigger on a table called
// begin, and a function with a parameter called begin of a type called
// atomic, were each read as a body that never ended, and every statement
// after them went unread.
func TestABodyIsReadOnlyWhereTheEngineHasOne(t *testing.T) {
	for _, sql := range []string{
		`create trigger tr after insert on begin for each row execute function nothing(); drop table users; select 1`,
		`create function f( begin atomic ) returns int language sql return 1; drop table users; select 1`,
	} {
		if got := split(sql, true); len(got) != 3 || strings.Join(got[1].words, " ") != "DROP TABLE USERS" {
			t.Errorf("postgres: %q is read as %d statements", sql, len(got))
		}
	}
	if _, err := Names(files(map[string]string{"0001_a.sql": `create trigger tr after insert on begin for each row execute function nothing(); commit;`}), Postgres); !errors.Is(err, ErrTransaction) {
		t.Errorf("a COMMIT after a postgres trigger on a table called begin: %v", err)
	}
	// and the bodies there are still are one statement
	if got := split(`create trigger tr after insert on t begin delete from u; end; drop table users`, false); len(got) != 2 {
		t.Errorf("sqlite's trigger: %d statements", len(got))
	}
	if got := split(`create function f(a int default (1)) returns int language sql begin atomic select a; end; drop table users`, true); len(got) != 2 {
		t.Errorf("postgres's BEGIN ATOMIC: %d statements", len(got))
	}
}
