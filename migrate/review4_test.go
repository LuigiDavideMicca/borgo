package migrate

import (
	"strings"
	"testing"
)

// The fourth review's S7 (note 45): a trigger is made with two
// acknowledgments, unknown and incompatible, and neither word says that it
// deletes. Where the reader can see the trigger's body - in sqlite it is in
// the statement, in postgres it is the function the trigger names when that
// function is made in the same file - a body that deletes, updates, drops or
// replaces makes the trigger destructive as well, and the acknowledgment has
// to say so.
func TestATriggerWhoseBodyWritesIsDestructive(t *testing.T) {
	const made = "unknown/create-trigger incompatible/create-trigger"
	for _, c := range []struct {
		name, sql string
		d         Dialect
		want      string
	}{
		{"a body that deletes", `create trigger log_tidy after insert on log begin delete from users; end`, SQLite, made + " destructive/trigger-writes"},
		{"a body that updates another table", `create trigger tr after insert on log begin update users set name = null; end`, SQLite, made + " destructive/trigger-writes"},
		{"a body that replaces", `create trigger tr after insert on log begin replace into users (id) values (1); end`, SQLite, made + " destructive/trigger-writes"},
		{"a body that inserts or replaces", `create trigger tr after insert on log begin insert or replace into users (id) values (1); end`, SQLite, made + " destructive/trigger-writes"},
		{"a temporary trigger that deletes", `create temp trigger tr after insert on log begin select 1; delete from users where id = new.id; end`, SQLite, made + " destructive/trigger-writes unknown/temporary"},
		{"a body that selects", `create trigger keep after insert on t begin select 1; end`, SQLite, made},
		{"a body that inserts", `create trigger docs_ai after insert on docs begin insert into docs_fts (rowid, body) values (new.id, new.body); end`, SQLite, made},
		{"update of, in what fires it, and replace() the function", `create trigger tr after update of name on users begin insert into log (m) values (replace(new.name, 'a', 'b')); end`, SQLite, made},
		{"a column named deleted", `create trigger tr after insert on users begin insert into log (m, deleted) values (new.name, 0); end`, SQLite, made},
		// postgres: the body is the function's
		{"a function of the file that deletes", "create function wipe() returns trigger language plpgsql as $$ begin delete from users; return new; end $$;\ncreate trigger tr after insert on log for each row execute function wipe();", Postgres, "unknown/create-function " + made + " destructive/trigger-writes"},
		{"a function of the file that truncates, named with its schema", "create or replace function public.wipe() returns trigger language plpgsql as $f$ begin truncate users; return null; end $f$;\ncreate trigger tr after insert on log execute procedure public.wipe();", Postgres, "unknown/replace " + made + " destructive/trigger-writes"},
		{"a function of the file that sets a column of the new row", "create function touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;\ncreate trigger tr before update on log for each row execute function touch();", Postgres, "unknown/create-function " + made},
		{"a function made elsewhere", "create trigger tr after insert on log for each row execute function wipe();", Postgres, made},
	} {
		if got := rules(c.sql, c.d, nil); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// A temporary table, view or trigger is the connection's, and the connection
// goes back to the app's pool with it: a temporary trigger fires on the
// app's own writes from that connection, and no other. Nobody reads that off
// the file, so it is unknown at least.
func TestATemporaryObjectOfSqliteIsUnknown(t *testing.T) {
	for sql, want := range map[string]string{
		`create temp table scratch (a integer)`:           "unknown/temporary",
		`create temporary view sv as select 1`:            "unknown/temporary",
		`create table temp.scratch (a integer)`:           "unknown/temporary",
		`create index temp.scratch_a on scratch (a)`:      "unknown/temporary",
		`create table temperatures (a integer)`:           "",
		`create table main.temp (a integer)`:              "",
		`create index temperatures_a on temperatures (a)`: "",
	} {
		if got := rules(sql, SQLite, nil); got != want {
			t.Errorf("%s: %q, want %q", sql, got, want)
		}
	}
	if got := rules(`create temp table scratch (a integer) on commit drop`, Postgres, nil); strings.Contains(got, "temporary") {
		t.Errorf("postgres: %q", got)
	}
}

// COPY .. PROGRAM runs a command in a shell on the database server, as the
// server's own user (postgresql.org/docs/current/sql-copy.html). It has a
// rule of its own, so that the word a developer writes above it is written
// about that; and a trial does not run it, since no rollback undoes it.
func TestCopyWithAProgramHasItsRuleAndIsNotTried(t *testing.T) {
	for sql, want := range map[string]string{
		`copy t from program 'curl -s http://example.test/x.csv'`: "unknown/program",
		`copy t to program 'gzip > /tmp/t.gz'`:                    "unknown/program",
		`copy (select 1) to program 'cat'`:                        "unknown/program",
		`copy t (a, b) from program 'cat /x' with (format csv)`:   "unknown/program",
		`copy t from '/var/lib/x.csv'`:                            "unknown/unread",
		`copy t (a, program) from '/x'`:                           "unknown/unread",
	} {
		if got := rules(sql, Postgres, nil); got != want {
			t.Errorf("%s: %q, want %q", sql, got, want)
		}
	}
	for _, sql := range []string{`copy t from program 'true'`, `copy t to program 'true'`} {
		if why := reaches([]file{{name: "0001_x.sql", body: sql}}, Postgres); !strings.Contains(why, "runs a program on the database server") {
			t.Errorf("%s: a trial would run it: %q", sql, why)
		}
	}
	if why := reaches([]file{{name: "0001_x.sql", body: `create table program (a int); insert into program values (1)`}}, Postgres); why != "" {
		t.Errorf("a table named program: %q", why)
	}
}
