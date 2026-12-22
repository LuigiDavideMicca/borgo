package migrate

import (
	"errors"
	"strings"
	"testing"
)

// a postgres trigger calls a function and has no BEGIN ... END of its own: read
// as sqlite's, it stepped over everything after it in the file
func TestWhatFollowsAPostgresTriggerIsRead(t *testing.T) {
	const trigger = "create trigger bump before insert on a for each row execute function bump();\n"
	if _, err := readOne(Postgres, trigger+"commit;\ncreate table b (id int);"); !errors.Is(err, ErrTransaction) {
		t.Errorf("a commit after a trigger: %v", err)
	}
	if _, err := readOne(Postgres, trigger+"create index concurrently a_n on a (n);"); !errors.Is(err, ErrConcurrently) {
		t.Errorf("an index built concurrently after a trigger: %v", err)
	}
	f, err := readOne(Postgres, Outside+"\n"+trigger+"create index concurrently a_n on a (n);")
	if err != nil || len(f.statements) != 2 {
		t.Errorf("outside a transaction it is sent as %d statement(s), want 2: %v", len(f.statements), err)
	}
}

// the mark an editor on windows writes before the first line is no part of
// the sql: postgres refuses it as a syntax error, and the first word of the
// file was not read for what it is
func TestAByteOrderMarkIsNotSent(t *testing.T) {
	plain, err := readOne(Postgres, "create table a (id int);")
	if err != nil {
		t.Fatal(err)
	}
	f, err := readOne(Postgres, bom+"create table a (id int);")
	if err != nil || strings.Contains(f.body, bom) {
		t.Errorf("sent as %q, %v", f.body, err)
	}
	// history: the checksum is still of the file as it is
	if f.sum == plain.sum || f.sum != Checksum([]byte(bom+"create table a (id int);")) {
		t.Error("the checksum moved")
	}
	f, err = readOne(Postgres, bom+Outside+"\nanalyze a;")
	if err != nil || !f.outside || len(f.statements) != 1 || strings.Contains(f.statements[0].text, bom) {
		t.Errorf("outside a transaction: %+v, %v", f.statements, err)
	}
	f, err = readOne(Postgres, bom+"create index concurrently a_n on a (n);")
	if err != nil || !f.outside {
		t.Errorf("an index built concurrently: %v, %v", f.outside, err)
	}
	if _, err := readOne(SQLite, bom+"commit;"); !errors.Is(err, ErrTransaction) {
		t.Errorf("a commit after the mark: %v", err)
	}
}
