package migrate

import (
	"strings"
	"testing"
)

// what each kind of statement may do, and what it may not, whatever the text
// was: the judgment is made of the schema before and after and of the rows
// changed
func TestTheEffectOfAStatementIsHeldAgainstItsKind(t *testing.T) {
	table := func(name, sql string) object { return object{"table", name, name, sql} }
	index := func(name, on string) object {
		return object{"index", name, on, "CREATE INDEX " + name + " ON " + on + " (a)"}
	}
	trigger := func(name, on string) object { return object{"trigger", name, on, "CREATE TRIGGER " + name} }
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
		{"a drop of a table that took another", "drop table a", schema(), 0, "took away more than one table"},
		{"a drop of an index that took its table", "drop index a_a", schema(b), 0, "took away more than one index"},
		{"a drop of an index", "drop index if exists a_a", schema(a, b, at), 0, ""},
		{"a drop of a trigger that took a table", "drop trigger a_t", schema(a, ai), 0, "took away more than one trigger"},
		{"a drop that changed rows", "drop table b", schema(a, ai, at), 4, "a DROP changed rows"},
		{"a drop the reader could not read", "drop tabel b", schema(a, ai, at), 0, "could not read"},
		{"a drop of nothing", "drop table if exists z", base, 0, ""},
		{"a column added", "alter table a add column c integer", schema(table("a", "CREATE TABLE a (a, b, c integer)"), b, ai, at), 0, ""},
		{"a column added and one gone", "alter table a add column c integer", schema(table("a", "CREATE TABLE a (a, c integer)"), b, ai, at), 0, "took something out"},
		{"a column added, and another table altered", "alter table a add c", schema(table("a", "CREATE TABLE a (a, b, c)"), table("b", "CREATE TABLE b (z)"), ai, at), 0, "more than one table"},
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
		got := effect(cut(split(c.sql, false)[0].words), base, c.after, c.rows)
		if (c.refused == "") != (got == "") || !strings.Contains(got, c.refused) {
			t.Errorf("%s: %q, want %q", c.name, got, c.refused)
		}
	}
}
