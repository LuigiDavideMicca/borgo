package migrate

import (
	"strings"
	"testing"
)

// what each kind of statement may do, and what it may not, whatever the text
// was: the judgment is made of the schema before and after and of the rows
// changed
func TestTheEffectOfAStatementIsHeldAgainstItsKind(t *testing.T) {
	table := func(name, sql string) object { return object{kind: "table", name: name, table: name, sql: sql} }
	index := func(name, on string) object {
		return object{kind: "index", name: name, table: on, sql: "CREATE INDEX " + name + " ON " + on + " (a)"}
	}
	trigger := func(name, on string) object {
		return object{kind: "trigger", name: name, table: on, sql: "CREATE TRIGGER " + name}
	}
	schema := func(list ...object) map[string]object {
		out := map[string]object{}
		for _, o := range list {
			out[o.kind+" "+o.name] = o
		}
		return out
	}
	a, b := table("a", "CREATE TABLE a (a, b)"), table("b", "CREATE TABLE b (a)")
	ai, at := index("a_a", "a"), trigger("a_t", "a")
	base := schema(a, b, ai, at)
	for _, c := range []struct {
		name, sql string
		after     map[string]object
		rows      int64
		refused   string
	}{
		{"an insert", "insert into a values (1)", base, 3, ""},
		{"an insert after which a table is gone", "insert into a values (1)", schema(a, ai, at), 1, "gone after it: table b"},
		{"an update that made a table", "update a set a = 1", schema(a, b, ai, at, table("c", "CREATE TABLE c (a)")), 0, "new after it: table c"},
		{"a delete after which a table is altered", "delete from a where a = 1", schema(table("a", "CREATE TABLE a (a)"), b, ai, at), 0, "altered by it: table a"},
		{"a create", "create table c (a)", schema(a, b, ai, at, table("c", "CREATE TABLE c (a)")), 0, ""},
		{"a create that changed rows", "create trigger x after insert on a begin select 1; end", schema(a, b, ai, at, trigger("x", "a")), 2, "a CREATE changed rows"},
		{"a create after which a table is gone", "create index i on a (a)", schema(a, ai, at, index("i", "a")), 0, "gone after it: table b"},
		{"a drop of a table with what hangs on it", "drop table a", schema(b), 0, ""},
		{"a drop of a table that took another", "drop table a", schema(), 0, "took away more than the one table it names"},
		{"a drop of an index that took its table", "drop index a_a", schema(b), 0, "took away more than the one index it names"},
		{"a drop of an index", "drop index if exists a_a", schema(a, b, at), 0, ""},
		{"a drop of a trigger that took a table", "drop trigger a_t", schema(a, ai), 0, "took away more than the one trigger it names"},
		{"a drop that changed rows", "drop table b", schema(a, ai, at), 4, "a DROP changed rows"},
		{"a drop the reader could not read", "drop tabel b", schema(a, ai, at), 0, "could not read"},
		{"a drop of nothing", "drop table if exists z", base, 0, ""},
		{"a column added", "alter table a add column c integer", schema(table("a", "CREATE TABLE a (a, b, c integer)"), b, ai, at), 0, ""},
		{"a column added and one gone", "alter table a add column c integer", schema(table("a", "CREATE TABLE a (a, c integer)"), b, ai, at), 0, "took something out"},
		{"a column added, and another table altered", "alter table a add c", schema(table("a", "CREATE TABLE a (a, b, c)"), table("b", "CREATE TABLE b (z)"), ai, at), 0, "a table it does not name"},
		{"a column dropped", "alter table a drop column b", schema(table("a", "CREATE TABLE a (a)"), b, ai, at), 0, ""},
		{"a column dropped and a table gone", "alter table a drop column b", schema(table("a", "CREATE TABLE a (a)"), ai, at), 0, "took away table b"},
		{"a table renamed", "alter table b rename to c", schema(a, table("c", "CREATE TABLE c (a)"), ai, at), 0, ""},
		{"a table renamed and another gone", "alter table b rename to c", schema(table("c", "CREATE TABLE c (a)")), 0, "a rename of a table took away"},
		{"an alter that changed rows", "alter table b rename to c", schema(a, table("c", "CREATE TABLE c (a)"), ai, at), 1, "an ALTER changed rows"},
		{"a select", "select 1", base, 0, ""},
		{"a select that changed rows", "select f()", base, 1, "changed rows"},
		{"a pragma after which a table is gone", "pragma user_version = 1", schema(a, ai, at), 0, "gone after it: table b"},
		{"analyze", "analyze", schema(a, b, ai, at, table("sqlite_stat1", "CREATE TABLE sqlite_stat1(tbl,idx,stat)")), 0, ""},
		{"a word the reader does not know", "vacuum", schema(a, ai, at), 0, "gone after it: table b"},
	} {
		got := effect(cut(split(c.sql, false)[0].words), c.sql, base, c.after, moved{rows: c.rows})
		if (c.refused == "") != (got == "") || !strings.Contains(got, c.refused) {
			t.Errorf("%s: %q, want %q", c.name, got, c.refused)
		}
	}
}

// What the fourth review (note 45) put to the effect check directly: an
// allowance is no wider than the kind and the name the statement gives.
func TestAnEffectIsHeldAgainstTheNameTheStatementGives(t *testing.T) {
	table := func(name, sql string) object { return object{kind: "table", name: name, table: name, sql: sql} }
	schema := func(list ...object) map[string]object {
		out := map[string]object{}
		for _, o := range list {
			key := o.kind + " " + o.name
			if o.temp {
				key = "temp " + key
			}
			out[key] = o
		}
		return out
	}
	x := table("x", "CREATE VIRTUAL TABLE x USING fts5(body)")
	shadow := func(of, suffix string) object {
		return table(of+suffix, "CREATE TABLE '"+of+suffix+"'(id INTEGER PRIMARY KEY, block BLOB)")
	}
	xd, xi, xc, xs, xg := shadow("x", "_data"), shadow("x", "_idx"), shadow("x", "_content"), shadow("x", "_docsize"), shadow("x", "_config")
	y := table("y", "CREATE VIRTUAL TABLE y USING fts5(body)")
	yd, yi, yc, ys, yg := shadow("y", "_data"), shadow("y", "_idx"), shadow("y", "_content"), shadow("y", "_docsize"), shadow("y", "_config")
	archive := table("x_archive", "CREATE TABLE x_archive (a)")
	users, fewer := table("users", "CREATE TABLE users (id, name, secret)"), table("users", "CREATE TABLE users (id, name)")
	v1, v9 := table("v1", "CREATE TABLE v1 (a)"), table("v9", "CREATE TABLE v9 (a)")
	refers := object{kind: "view", name: "vw", table: "vw", sql: "CREATE VIEW vw AS SELECT a FROM v1"}
	follows := object{kind: "view", name: "vw", table: "vw", sql: `CREATE VIEW vw AS SELECT a FROM "v9"`}
	keep := object{kind: "trigger", name: "keep", table: "users", sql: "CREATE TRIGGER keep AFTER INSERT ON users BEGIN SELECT 1; END"}
	evil := object{kind: "trigger", name: "evil", table: "users", sql: "CREATE TRIGGER evil AFTER INSERT ON users BEGIN DELETE FROM v1; END"}
	hidden := evil
	hidden.temp = true
	for _, c := range []struct {
		name, sql     string
		before, after map[string]object
		moved         moved
		refused       string
	}{
		{"a virtual table dropped with its own tables", "drop table x", schema(x, xd, xi, xc, xs, xg, users), schema(users), moved{cookie: 1}, ""},
		{"a virtual table dropped, and a real table named like one of its own", "drop table x", schema(x, xd, archive, users), schema(users), moved{cookie: 1}, "more than the one table it names"},
		{"a virtual table dropped, and rows changed", "drop table x", schema(x, xd, users), schema(users), moved{rows: 500, cookie: 1}, "a DROP changed rows"},
		{"a virtual table made", "create virtual table x using fts5(body)", schema(users), schema(users, x, xd, xi, xc, xs, xg), moved{rows: 3, cookie: 6}, ""},
		{"a virtual table made, and 500 rows changed", "create virtual table x using fts5(body)", schema(users), schema(users, x, xd), moved{rows: 500, cookie: 2}, "a CREATE changed rows"},
		{"a virtual table made, and a real table beside it", "create virtual table x using fts5(body)", schema(users), schema(users, x, xd, archive), moved{cookie: 3}, "more than the one table it names"},
		{"a virtual table renamed", "alter table x rename to y", schema(x, xd, xi, xc, xs, xg, users), schema(y, yd, yi, yc, ys, yg, users), moved{rows: 4, cookie: 1}, ""},
		{"a virtual table renamed, and a real table gone", "alter table x rename to y", schema(x, xd, archive, users), schema(y, yd, users), moved{cookie: 1}, "a rename of a table took away"},
		{"a virtual table renamed, and 500 rows changed", "alter table x rename to y", schema(x, xd, users), schema(y, yd, users), moved{rows: 500, cookie: 1}, "an ALTER changed rows"},
		{"a table renamed, and what refers to it follows", "alter table v1 rename to v9", schema(v1, refers, users), schema(v9, follows, users), moved{cookie: 1}, ""},
		{"a table renamed, and another loses a column", "alter table v1 rename to v9", schema(v1, users), schema(v9, fewer), moved{cookie: 1}, "took words out of"},
		{"a column renamed, and another table loses a column", "alter table v1 rename column a to b", schema(v1, users), schema(table("v1", "CREATE TABLE v1 (b)"), fewer), moved{cookie: 1}, "took words out of"},
		{"a column dropped, and another table loses one too", "alter table v1 drop column a", schema(table("v1", "CREATE TABLE v1 (a, b)"), users), schema(table("v1", "CREATE TABLE v1 (b)"), fewer), moved{cookie: 1}, "a table it does not name"},
		{"a table made, and two more objects", "create table n (a)", schema(users), schema(users, table("n", "x"), table("n2", "x"), evil), moved{cookie: 1}, "more than the one table it names"},
		{"a table that was there, and a trigger made behind it", "create table if not exists users (id)", schema(users), schema(users, evil), moved{cookie: 1}, "more than the one table it names"},
		{"a trigger that was there, and another made behind it", "create trigger if not exists keep after insert on users begin select 1; end", schema(users, keep), schema(users, keep, evil), moved{cookie: 1}, "more than the one trigger it names"},
		{"a view made, and a temporary trigger behind it", "create view vw as select a from v1", schema(users, v1), schema(users, v1, refers, hidden), moved{cookie: 1, temp: 1}, "temporary trigger evil"},
		{"a select, and a temporary trigger behind it", "select 1", schema(users), schema(users, hidden), moved{temp: 1}, "temporary trigger evil"},
		{"a drop of what is not there, and another table gone", "drop table if exists nope", schema(users, v1), schema(users), moved{cookie: 1}, "what it does not name"},
		{"a quoted name, a schema's name before it", `drop table if exists main . "v1"`, schema(users, v1), schema(users), moved{cookie: 1}, ""},
		{"a name in brackets after a comment", "create /* c */ table [n] (a)", schema(users), schema(users, table("n", "x")), moved{cookie: 1}, ""},
		// the schema cookie: what was dropped is there again, as it was
		{"an insert, and a table dropped and made again", "insert into v1 values (1)", schema(users, v1), schema(users, v1), moved{rows: 1, cookie: 2}, "changed the schema 2 times"},
		{"a select, and a column dropped and added back", "select 1", schema(users), schema(users), moved{cookie: 4}, "changed the schema 4 times"},
		{"a view made, and a table dropped and made again", "create view vw as select a from v1", schema(users, v1), schema(users, v1, refers), moved{cookie: 3}, "changes a schema once"},
		{"a column dropped and added back behind a drop", "drop table v1", schema(users, v1), schema(users), moved{cookie: 3}, "changes a schema once"},
		{"a temporary table dropped and made again behind an update", "update users set name = 1", schema(users), schema(users), moved{rows: 1, temp: 2}, "changed the schema 2 times"},
		{"the first analyze", "analyze", schema(users), schema(users, table("sqlite_stat1", "CREATE TABLE sqlite_stat1(tbl,idx,stat)")), moved{cookie: 1}, ""},
		{"a pragma that makes one of sqlite's tables", "pragma user_version = 1", schema(users), schema(users, table("sqlite_stat1", "CREATE TABLE sqlite_stat1(tbl,idx,stat)")), moved{cookie: 1}, "new after it: table sqlite_stat1"},
	} {
		got := effect(cut(split(c.sql, false)[0].words), c.sql, c.before, c.after, c.moved)
		if (c.refused == "") != (got == "") || !strings.Contains(got, c.refused) {
			t.Errorf("%s: %q, want %q", c.name, got, c.refused)
		}
	}
}
