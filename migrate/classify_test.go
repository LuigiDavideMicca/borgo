package migrate

import (
	"sort"
	"strings"
	"testing"
	"time"
)

// classes is what Classify found in sql, unacknowledged: "blocking,destructive"
func classes(sql string, d Dialect) string {
	seen := map[string]bool{}
	for _, f := range Classify([]byte(sql), d).Findings {
		if f.Acknowledged == "" {
			seen[string(f.Class)] = true
		}
	}
	var out []string
	for c := range seen {
		out = append(out, c)
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

func TestClassifyReadsWhatAStatementDoes(t *testing.T) {
	both := []Dialect{Postgres, SQLite}
	pg := []Dialect{Postgres}
	lite := []Dialect{SQLite}
	for _, c := range []struct {
		sql  string
		on   []Dialect
		want string
	}{
		// additive: no class
		{`create table a (id integer primary key, name text not null default '')`, both, ""},
		{`create table if not exists a (id integer)`, both, ""},
		{`alter table a add column note text`, both, ""},
		{`alter table a add column n integer not null default 0`, both, ""},
		{`alter table a add column at timestamptz not null default now()`, pg, ""},
		{`insert into a (id) values (1), (2)`, both, ""},
		{`update a set name = 'x' where id = 1`, both, ""},
		{`delete from a where id in (select id from b)`, both, ""},
		{`create index concurrently a_name on a (name)`, pg, ""},
		{`create index a_name on a (name)`, lite, ""},
		{`drop index a_name`, pg, "blocking,unknown"},
		{`drop index concurrently a_name`, pg, "unknown"},
		{`drop index a_name`, lite, "unknown"},
		{`alter table a alter column name set default 'x'`, pg, ""},
		{`alter table a alter column name drop not null`, pg, ""},
		{`alter table a validate constraint a_check`, pg, ""},
		{`alter table a add constraint a_fk foreign key (b) references b (id) not valid`, pg, "incompatible"},

		// destructive
		{`drop table a`, both, "destructive,incompatible"},
		{`DROP TABLE IF EXISTS "a"`, both, "destructive,incompatible"},
		{`alter table a drop column name`, pg, "destructive,incompatible"},
		{`alter table a drop name`, pg, "destructive,incompatible"},
		{`alter table a drop column name`, lite, "blocking,destructive,incompatible"},
		{`truncate a`, pg, "destructive"},
		{`truncate table a, b cascade`, pg, "destructive"},
		{`delete from a`, both, "destructive"},
		{`delete from a where true`, both, "destructive"},
		{`delete from a where 1=1`, both, "destructive"},
		{`delete from a where 1`, lite, "destructive"},
		{`update a set name = ''`, both, "destructive"},
		{`update a set name = (select n from b where b.id = a.id)`, both, "destructive"},
		{`with gone as (delete from a returning id) insert into log select id from gone`, pg, "destructive"},
		{`with keep as (select id from b where x) delete from a where id not in (select id from keep)`, both, ""},
		{`with keep as (select id from b where x) delete from a`, both, "destructive"},
		{`drop schema old cascade`, pg, "destructive,incompatible"},
		{`drop materialized view totals`, pg, "destructive,incompatible"},
		// one statement, two actions: the second is read too
		{`alter table a add column b text, drop column c`, pg, "destructive,incompatible"},
		{`alter table a add column b int not null default 0,drop column c`, pg, "destructive,incompatible"},

		// incompatible with the code still running
		{`alter table a rename to b`, both, "incompatible"},
		{`alter table a rename column x to y`, both, "incompatible"},
		{`alter table a rename x to y`, both, "incompatible"},
		{`alter index a_name rename to a_title`, pg, "incompatible"},
		{`drop view totals`, both, "incompatible"},
		{`alter table a add column n integer not null`, both, "incompatible"},
		{`alter table a alter column n set not null`, pg, "blocking,incompatible"},
		{`create unique index a_name on a (name)`, lite, "incompatible"},
		{`create unique index concurrently a_name on a (name)`, pg, "incompatible"},
		{`create unique index a_name on a (name)`, pg, "blocking,incompatible"},

		// blocking on a large table, postgres
		{`create index a_name on a (name)`, pg, "blocking"},
		{`alter table a add column r double precision default random()`, pg, "blocking"},
		{`alter table a add column n bigint generated always as identity`, pg, "blocking"},
		{`alter table a add column n int generated always as (m * 2) stored`, pg, "blocking"},
		{`alter table a add column n int default my_function()`, pg, "unknown"},
		{`alter table a alter column n type bigint`, pg, "blocking,unknown"},
		{`alter table a alter n set data type text using n::text`, pg, "blocking,unknown"},
		{`alter table a add constraint a_check check (n > 0)`, pg, "blocking,incompatible"},
		{`alter table a add constraint a_check check (n > 0) not valid`, pg, "incompatible"},
		{`alter table a add constraint a_fk foreign key (b) references b (id)`, pg, "blocking,incompatible"},
		{`alter table a add constraint a_key unique (n)`, pg, "blocking,incompatible"},
		{`alter table a add primary key (id)`, pg, "blocking,incompatible"},
		{`alter table a add constraint a_key unique using index a_n`, pg, "incompatible"},

		// could not tell: never read as safe
		{`select cleanup()`, both, "unknown"},
		{`do $$ begin execute 'drop table a'; end $$`, pg, "unknown"},
		{`create or replace function f() returns void language sql as $$ delete from a $$`, pg, "unknown"},
		{`call archive()`, pg, "unknown"},
		{`pragma writable_schema = on`, lite, "unknown"},
		{`alter table a drop constraint a_check`, pg, "unknown"},
		{`alter table a alter column n drop default`, pg, "incompatible"},
		{`alter table a set unlogged`, pg, "blocking"},
		{`replace into a (id) values (1)`, lite, "unknown"},
		{`insert or replace into a (id) values (1)`, lite, "unknown"},
		{`insert into a (id) values (1) on conflict (id) do update set name = excluded.name`, both, "unknown"},
		{`insert into a (id) values (1) on conflict do nothing`, both, ""},
		{`grant all on a to public`, pg, ""},
		{`revoke all on a from public`, pg, "incompatible"},
		{`vacuum`, lite, "unknown"},
		{`truncate a`, lite, "unknown"},
		{`frobnicate the database`, both, "unknown"},
		{`create trigger t after insert on a begin delete from b; end`, lite, "destructive,incompatible,unknown"},
		{`create trigger t after insert on a begin select 1; end`, lite, "incompatible,unknown"},
	} {
		for _, d := range c.on {
			if got := classes(c.sql, d); got != c.want {
				t.Errorf("%s: %q is %q, want %q", d, c.sql, got, c.want)
			}
		}
	}
}

// what is not a statement is not read as one
func TestClassifyStepsOverCommentsStringsAndBodies(t *testing.T) {
	for _, sql := range []string{
		"-- DROP TABLE a;\ncreate table b (id integer);",
		"/* drop table a; */ create table b (id integer);",
		"insert into notes (body) values ('DROP TABLE a; DELETE FROM b');",
		"insert into notes (body) values ('it''s; drop table a');",
		`create table "drop table a" (id integer);`,
	} {
		for _, d := range []Dialect{Postgres, SQLite} {
			if got := classes(sql, d); got != "" {
				t.Errorf("%s: %q is %q", d, sql, got)
			}
		}
	}
	// a body is not read: defining it runs nothing, and what calls it is
	// not called safe
	if got := classes("create function f() returns void language plpgsql as $body$ begin drop table a; end $body$;", Postgres); got != "unknown" {
		t.Errorf("a function defined: %q", got)
	}
	if got := classes("create function f() returns void language plpgsql as $body$ begin drop table a; end $body$; insert into log select f();", Postgres); got != "unknown" {
		t.Errorf("a dollar-quoted body: %q", got)
	}
	// and a statement after a comment that looks like the end of one is read
	if got := classes("select 1 -- ;\n; drop table a;", SQLite); got != "destructive,incompatible,unknown" {
		t.Errorf("after a comment: %q", got)
	}
	// postgres nests comments, sqlite does not: each is read its engine's way
	nested := "/* /* */ drop table a; /* */ create table b (id integer);"
	if got := classes(nested, SQLite); got != "destructive,incompatible" {
		t.Errorf("sqlite, an unnested comment: %q", got)
	}
	if got := classes(nested, Postgres); got != "" {
		t.Errorf("postgres, a nested comment: %q", got)
	}
}

func TestClassifySaysWhereAndWhy(t *testing.T) {
	r := Classify([]byte("create table b (id integer);\n\n-- gone\ndrop table a;\n"), SQLite)
	if len(r.Findings) != 2 {
		t.Fatalf("%+v", r.Findings)
	}
	f := r.Findings[0]
	if f.Class != Destructive || f.Line != 4 || f.Rule != "drop-table" || !strings.Contains(f.Statement, "drop table a") || f.Why == "" {
		t.Errorf("%+v", f)
	}
}

func TestASQLiteRebuildIsNotCalledADropAndNotCalledSafe(t *testing.T) {
	rebuild := `create table new_a (id integer primary key, name text);
insert into new_a (id, name) select id, name from a;
drop table a;
alter table new_a rename to a;`
	if got := classes(rebuild, SQLite); got != "incompatible,unknown" {
		t.Errorf("a rebuild: %q", got)
	}
	// with nothing copied across it is a table lost, whatever takes its name
	for _, lost := range []string{
		"drop table a;\ncreate table new_a (id integer);\nalter table new_a rename to a;",
		"create table new_a (id integer);\ninsert into new_a (id) values (1);\ndrop table a;\nalter table new_a rename to a;",
		"create table new_a (id integer);\ninsert into other (id) select id from a;\ndrop table a;\nalter table new_a rename to a;",
		"create table new_a (id integer);\ndrop table a;\ninsert into new_a (id) select id from a;\nalter table new_a rename to a;",
	} {
		if got := classes(lost, SQLite); !strings.Contains(got, "destructive") {
			t.Errorf("no rebuild: %q is %q", lost, got)
		}
	}
	// the name is what makes it one: another table's is a drop and a rename
	other := strings.Replace(rebuild, "rename to a", "rename to b", 1)
	if got := classes(other, SQLite); got != "destructive,incompatible" {
		t.Errorf("not a rebuild: %q", got)
	}
}

func TestAnAcknowledgmentIsWrittenAboveItsStatementWithAReason(t *testing.T) {
	acknowledged := "-- borgo: destructive, nothing reads legacy since 0041\n-- borgo: incompatible, the release before never named it\ndrop table legacy;\n"
	r := Classify([]byte(acknowledged), Postgres)
	if got := classes(acknowledged, Postgres); got != "" {
		t.Errorf("acknowledged: %q", got)
	}
	if len(r.Findings) != 2 || r.Findings[0].Acknowledged != "nothing reads legacy since 0041" {
		t.Errorf("the finding stays, with the reason: %+v", r.Findings)
	}
	for name, sql := range map[string]string{
		"no reason":          "-- borgo: destructive\ndrop table legacy;",
		"an empty reason":    "-- borgo: destructive,   \ndrop table legacy;",
		"another class":      "-- borgo: blocking, it is small\ndrop table legacy;",
		"beside a statement": "create table x (id integer); -- borgo: destructive, because\ndrop table legacy;",
		"in a block comment": "/*\n-- borgo: destructive, because\n*/\ndrop table legacy;",
		"in a string":        "insert into t values ('\n-- borgo: destructive, because\n'); drop table legacy;",
		"a class not known":  "-- borgo: everything, because\ndrop table legacy;",
	} {
		if got := classes(sql, Postgres); !strings.Contains(got, "destructive") {
			t.Errorf("%s: %q", name, got)
		}
	}
	// CRLF, a mark an editor on windows writes first, and the runner's own first line
	for _, sql := range []string{
		"\xef\xbb\xbf-- borgo: destructive, because\r\n-- borgo: incompatible, because\r\ndrop table legacy;\r\n",
		"-- outside a transaction\n-- borgo: destructive, because\n-- borgo: incompatible, because\ndrop table legacy;",
	} {
		if got := classes(sql, Postgres); got != "" {
			t.Errorf("%q: %q", sql, got)
		}
	}
}

func TestClassifyHostileFiles(t *testing.T) {
	// a NUL: sqlite stops reading there, and what follows is not vouched for
	if got := classes("create table a (id integer);\x00drop table b;", SQLite); got != "unknown" {
		t.Errorf("a NUL: %q", got)
	}
	// quotes and comments never closed, bytes that are no text
	for _, sql := range []string{"drop table a; '", "/* drop table a;", "$$ drop table a;", "\xff\xfe\x00d\x00r\x00o\x00p", "((((((((", "))))", ";;;;", "alter table", "alter", "delete", "with", "update", "alter table a add", "alter table a alter column"} {
		for _, d := range []Dialect{Postgres, SQLite} {
			Classify([]byte(sql), d)
		}
	}
	if got := classes("alter table", Postgres); got != "unknown" {
		t.Errorf("half a statement: %q", got)
	}
	// very large, and written to cost a reader that looks back: linear, or the test does not end.
	// Linear is some seconds, and half a minute under the race detector on a busy machine
	var big strings.Builder
	for big.Len() < 8<<20 {
		big.WriteString("insert into a (id, name) values (1, 'x');\n")
	}
	big.WriteString("with ")
	for i := 0; i < 50000; i++ {
		big.WriteString("c as (delete from a where (((id = 1)))), ")
	}
	big.WriteString("d as (select 1) delete from a;\ndrop table a;")
	start := time.Now()
	got := classes(big.String(), Postgres)
	if got != "destructive,incompatible" {
		t.Errorf("a large file: %q", got)
	}
	if took := time.Since(start); took > 2*time.Minute {
		t.Errorf("a large file took %s", took)
	}
}
