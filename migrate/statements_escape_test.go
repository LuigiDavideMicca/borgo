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
