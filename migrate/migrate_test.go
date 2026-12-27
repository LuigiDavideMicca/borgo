package migrate

import (
	"bytes"
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
)

// What needs no database is here: how a file is named, read, cut and
// refused. The runner against Postgres and SQLite is tested in dbtest, a
// module of its own so that the drivers it needs are no requirement of
// borgo's.

func files(m map[string]string) fstest.MapFS {
	fsys := fstest.MapFS{}
	for name, body := range m {
		fsys[name] = &fstest.MapFile{Data: []byte(body)}
	}
	return fsys
}

func TestNamesAreInTheOrderOfTheirNumbers(t *testing.T) {
	fsys := files(map[string]string{
		"10_later.sql":   "select 1;",
		"9_earlier.sql":  "select 1;",
		"0001_first.sql": "select 1;",
		".DS_Store":      "",
		"._0002_x.sql":   "",
		".gitkeep":       "",
	})
	fsys["sub/0003_nested.sql"] = &fstest.MapFile{Data: []byte("select 1;")}
	got, err := Names(fsys, SQLite)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"0001_first.sql", "9_earlier.sql", "10_later.sql"}; !reflect.DeepEqual(got, want) {
		t.Errorf("%q, want %q", got, want)
	}
}

func TestANameWithNoPlaceInTheOrderIsRefused(t *testing.T) {
	for _, set := range []map[string]string{
		{"init.sql": ""},
		{"0001_init.SQL": ""},
		{"0001-init.sql": ""},
		{".0001_hidden.sql": ""},
		{"0001_a.sql": "", "001_b.sql": ""},
		{"99999999999999999999999_a.sql": ""},
	} {
		if _, err := Names(files(set), Postgres); !errors.Is(err, ErrName) {
			t.Errorf("%v: %v", set, err)
		}
	}
	if _, err := Names(files(nil), "mysql"); err == nil {
		t.Error("a dialect neither postgres nor sqlite was taken")
	}
}

func TestTheChecksumReadsCRLFAsLF(t *testing.T) {
	if Checksum([]byte("create table a (id int);\r\ncreate table b (id int);\r\n")) != Checksum([]byte("create table a (id int);\ncreate table b (id int);\n")) {
		t.Error("one file, two checksums")
	}
	if Checksum([]byte("a")) == Checksum([]byte("b")) {
		t.Error("two files, one checksum")
	}
}

// the template's runner learned these one at a time: every spelling of a
// transaction a file can hold, and what only looks like one
func TestAFileThatOwnsATransactionIsRefused(t *testing.T) {
	for _, body := range []string{
		"CREATE TABLE a (id INTEGER);\nCOMMIT;\nCREATE TABLE b (id INTEGER);",
		"BEGIN TRANSACTION;\nCREATE TABLE a (id INTEGER);",
		"begin;\nCREATE TABLE a (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\n  rollback",
		"CREATE TABLE a (id INTEGER);\r\nCOMMIT;\r\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\nCOMMIT; -- done\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER); COMMIT; CREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\nCOMMIT /* x */;\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\nEND;\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\nEND TRANSACTION;",
		"CREATE TABLE a (id INTEGER);\nCOMMIT;\f\nCREATE TABLE b (id INTEGER);",
		"SAVEPOINT s;\nCREATE TABLE a (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\n-- the second half\nCOMMIT;",
		"CREATE TABLE a (id INTEGER);\n/* the second half */ COMMIT;",
		"CREATE TABLE audit(\n  trigger TEXT,\n  at INTEGER\n);\nCOMMIT;\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (id INTEGER);\nCOMMIT\u0000;\nCREATE TABLE b (id INTEGER);",
		"start transaction;\ncreate table a (id int);",
		"create table a (id int);\nabort;",
	} {
		for _, d := range []Dialect{Postgres, SQLite} {
			if _, err := Names(files(map[string]string{"0001_a.sql": body}), d); !errors.Is(err, ErrTransaction) {
				t.Errorf("%s %q: %v", d, body, err)
			}
		}
	}
	for _, body := range []string{
		"CREATE TABLE a (id INTEGER, n INTEGER);\nCREATE TRIGGER bump AFTER INSERT ON a\nBEGIN\n  UPDATE a SET n = 1 WHERE id = NEW.id;\nEND;",
		"CREATE TABLE a (id INTEGER, note TEXT DEFAULT 'BEGIN;');",
		"CREATE TABLE a (id INTEGER, n INTEGER);\nCREATE TEMP TRIGGER IF NOT EXISTS bump AFTER INSERT ON a\nBEGIN\n  UPDATE a SET n = 1 WHERE id = NEW.id;\nEND;",
		"CREATE TABLE a (id INTEGER, note TEXT DEFAULT 'a;\nend of note');",
		"CREATE TABLE a (id INTEGER);\n/* COMMIT;\n*/\nCREATE TABLE b (id INTEGER);",
		"CREATE TABLE a (\n  id INTEGER,\n  \"commit\" TEXT\n);",
		"CREATE TABLE a (id INTEGER, n INTEGER);\r\nCREATE TRIGGER bump AFTER INSERT ON a\r\nBEGIN\r\n  UPDATE a SET n = CASE WHEN n IS NULL THEN 1 ELSE n END WHERE id = NEW.id;\r\nEND;",
	} {
		if _, err := Names(files(map[string]string{"0001_a.sql": body}), SQLite); err != nil {
			t.Errorf("%q: %v", body, err)
		}
	}
	// an E string with its backslash is postgres's, and is read so there only;
	// so is a dollar quote
	for _, body := range []string{
		"insert into notes (body) values (E'it\\'s; commit;');",
		// postgres: a function's body is dollar quoted, BEGIN and END and all
		"create function f() returns trigger language plpgsql as $$\nbegin\n  new.n := 1;\n  return new;\nend;\n$$;",
		"create function g() returns int language plpgsql as $body$ begin return 1; end; $body$;",
		"do $$ begin perform 1; end $$;",
	} {
		if _, err := Names(files(map[string]string{"0001_a.sql": body}), Postgres); err != nil {
			t.Errorf("%q: %v", body, err)
		}
	}
}

// [name] and `name` are sqlite's quotes. In postgres [ opens an array, whose
// elements are quoted text of their own
func TestAPostgresArrayIsNoQuotedName(t *testing.T) {
	array := "insert into rules (chars) values (ARRAY['x]', 'a; commit; b']);\nselect '{1,2}'::int[], ARRAY['`', ';commit;'];"
	if _, err := Names(files(map[string]string{"0001_a.sql": array}), Postgres); err != nil {
		t.Errorf("a valid migration: %v", err)
	}
	if got := split(array, true); len(got) != 2 {
		t.Errorf("two statements read as %d: %+v", len(got), got)
	}
	hidden := "select ARRAY[1, 2]; commit; select ARRAY[3];"
	if _, err := Names(files(map[string]string{"0001_a.sql": hidden}), Postgres); !errors.Is(err, ErrTransaction) {
		t.Errorf("a commit between two arrays: %v", err)
	}
	for _, name := range []string{"create table [a; commit; b] (id int);", "create table `a; commit; b` (id int);"} {
		if _, err := Names(files(map[string]string{"0001_a.sql": name}), SQLite); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestStatementsAreCutWhereTheyEnd(t *testing.T) {
	body := "-- outside a transaction\r\n--\r\n-- why; and how\r\ndrop index concurrently if exists one;  \r\n" +
		"create index concurrently one\n    on messages using gin (f(body))\n    where deleted_at is null;\n\n  -- a note; between two\nanalyze messages;\n"
	var got []string
	for _, s := range split(body, false) {
		got = append(got, strings.Join(s.words, " "))
	}
	want := []string{
		"DROP INDEX CONCURRENTLY IF EXISTS ONE",
		"CREATE INDEX CONCURRENTLY ONE ON MESSAGES USING GIN (F(BODY)) WHERE DELETED_AT IS NULL",
		"ANALYZE MESSAGES",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%q", got)
	}
	// the text sent keeps its comments and its case, and loses the semicolon
	last := split(body, false)[2].text
	if !strings.HasSuffix(last, "analyze messages") || !strings.Contains(last, "-- a note; between two") {
		t.Errorf("%q", last)
	}
	if got := split("-- only words\n\n", false); len(got) != 0 {
		t.Errorf("%v", got)
	}
	// a trigger is one statement, its END included
	trigger := split("CREATE TABLE a (n INT);\nCREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET n = 1; UPDATE a SET n = 2; END;\nCREATE TABLE b (n INT);", false)
	if len(trigger) != 3 || !strings.HasSuffix(trigger[1].text, "END") || !strings.HasPrefix(trigger[1].text, "CREATE TRIGGER") {
		t.Errorf("%#v", trigger)
	}
}

func TestAnIndexBuiltConcurrentlyRunsOutsideATransaction(t *testing.T) {
	read := func(body string) (file, error) {
		return readOne(Postgres, body)
	}
	// every statement concurrent: outside, without saying so
	f, err := read("drop index concurrently if exists a_n;\ncreate index concurrently a_n on a (n);")
	if err != nil || !f.outside || len(f.statements) != 2 {
		t.Errorf("%v %v %d", err, f.outside, len(f.statements))
	}
	f, err = read("create unique index concurrently a_n on a (n)")
	if err != nil || !f.outside {
		t.Errorf("%v %v", err, f.outside)
	}
	// mixed with what needs a transaction: refused, naming the way out
	_, err = read("alter table a add column n int;\ncreate index concurrently a_n on a (n);")
	if !errors.Is(err, ErrConcurrently) || !strings.Contains(err.Error(), Outside) {
		t.Errorf("%v", err)
	}
	// said: outside, whatever it holds
	f, err = read(Outside + "\ndrop index concurrently if exists a_n;\nanalyze a;\n")
	if err != nil || !f.outside || len(f.statements) != 2 {
		t.Errorf("%v %v", err, f.outside)
	}
	// the word in a comment or a string is not the statement
	f, err = read("-- built concurrently later\ncreate table a (note text default 'concurrently');")
	if err != nil || f.outside {
		t.Errorf("%v %v", err, f.outside)
	}
	// sqlite has no such statement: nothing is read into the word there
	f, err = readOne(SQLite, "create index a_n on a (n);")
	if err != nil || f.outside {
		t.Errorf("%v %v", err, f.outside)
	}
	// and a file outside may not own a transaction either
	if _, err := read(Outside + "\nbegin;\ncreate index concurrently a_n on a (n);"); !errors.Is(err, ErrTransaction) {
		t.Errorf("%v", err)
	}
}

func readOne(d Dialect, body string) (file, error) {
	return read(d, "0001_a.sql", 1, []byte(body))
}

// every recorded name is of this build's sources
func all(string) bool { return true }

func TestStatusTellsWhereEachMigrationStands(t *testing.T) {
	fs := []file{{name: "0001_a.sql", sum: "x"}, {name: "0002_b.sql", sum: "y"}, {name: "0003_c.sql", sum: "z"}, {name: "0004_d.sql", sum: "w"}}
	got := status(fs, map[string]record{"0001_a.sql": {sum: "x"}, "0002_b.sql": {sum: "changed"}, "0003_c.sql": {}, "0000_gone.sql": {sum: "v"}}, all)
	var states []string
	for _, l := range got {
		states = append(states, l.Name+" "+string(l.State))
	}
	want := []string{"0001_a.sql applied", "0002_b.sql changed", "0003_c.sql unchecked", "0004_d.sql pending", "0000_gone.sql missing"}
	if !reflect.DeepEqual(states, want) {
		t.Errorf("%q", states)
	}
	if err := refuse(fs, map[string]record{"0002_b.sql": {sum: "changed"}}, all); !errors.Is(err, ErrChanged) {
		t.Error(err)
	}
	if err := refuse(fs, map[string]record{"0005_e.sql": {sum: "v"}}, all); !errors.Is(err, ErrAhead) || !strings.Contains(err.Error(), "0005_e.sql") {
		t.Error(err)
	}
	if err := refuse(fs, map[string]record{"0003_c.sql": {}}, all); err != nil {
		t.Errorf("a record with no checksum is taken, not refused: %v", err)
	}
}

func TestTheCommandRefusesAMisuseWithTwo(t *testing.T) {
	m := New(nil, files(nil), SQLite)
	for _, args := range [][]string{nil, {"down"}, {"status", "x"}, {"up", "--force"}} {
		var out bytes.Buffer
		if code := m.Command(context.Background(), args, &out); code != 2 || !strings.Contains(out.String(), "usage: migrate status | migrate up [--dry-run]") {
			t.Errorf("%q: %d %q", args, code, out.String())
		}
	}
	var out bytes.Buffer
	if code := m.Command(context.Background(), []string{"status"}, &out); code != 1 || !strings.Contains(out.String(), "needs a DB") {
		t.Errorf("no database: %d %q", code, out.String())
	}
}

func TestATableNameIsAPlainName(t *testing.T) {
	for _, ok := range []string{"schema_migrations", "app.schema_migrations", "_m"} {
		if !identifier.MatchString(ok) {
			t.Errorf("%s refused", ok)
		}
	}
	for _, bad := range []string{"x; drop table users", "a b", "1x", "a.b.c", ""} {
		if identifier.MatchString(bad) {
			t.Errorf("%s taken", bad)
		}
	}
}

func TestLockKeyIsTheTablesAndPositive(t *testing.T) {
	// one table's key, asked for twice, is the same key: the lock two
	// processes take must agree
	first, again := LockKey("schema_migrations"), LockKey("schema_migrations")
	if first == LockKey("other") || first != again || LockKey("x") < 0 {
		t.Error("a lock key that is not one per table")
	}
}
