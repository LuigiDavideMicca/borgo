package migrate

import (
	"strings"
	"testing"
)

// The second review's texts (note 39), each as the reader must read it.

func rules(sql string, d Dialect, k *known) string {
	var out []string
	for _, f := range classify([]byte(sql), d, k).Findings {
		out = append(out, string(f.Class)+"/"+f.Rule)
	}
	return strings.Join(out, " ")
}

func TestTheReaderEndsABodyAStringAndAWordWhereTheEngineDoes(t *testing.T) {
	for _, c := range []struct {
		name, sql string
		d         Dialect
		want      string
	}{
		{"N1 an empty body", `create function f9() returns void language sql begin atomic end; drop table v1; drop table v2`, Postgres, "destructive/drop-table incompatible/drop-table destructive/drop-table"},
		{"N1 an empty body over lines", "create procedure p8() language sql begin atomic\nend\n; drop table v1", Postgres, "destructive/drop-table"},
		{"N1 a body that is not empty", `create function f() returns int language sql begin atomic select case when true then 1 else 2 end; end; drop table v1`, Postgres, "unknown/create-function destructive/drop-table"},
		{"N2 a string continued", "insert into t (e) values (e'a'\n'b\\'') ; drop table v1; insert into t (e) values ('')", Postgres, "destructive/drop-table"},
		{"N2 continued after a comment", "insert into t (e) values (e'a' -- c\n'b\\''); drop table v1; insert into t (e) values ('')", Postgres, "destructive/drop-table"},
		{"N3 a name that ends in $e", `insert into t (e) values (a$e'\'); drop table v1; --');`, Postgres, "destructive/drop-table"},
		{"N3 a name that ends in a letter above ascii and e", "select \u00e9e'\\'; drop table v1; --';", Postgres, "destructive/drop-table"},
		{"N4 a mark before a word", "select 1; \ufeffdrop table v1; drop table v2", SQLite, "unknown/byte destructive/drop-table incompatible/drop-table destructive/drop-table"},
		{"N4 a mark after END", "create trigger tr after insert on t begin select 1; end \ufeff; drop table v1; delete from v2", SQLite, "destructive/drop-table incompatible/drop-table destructive/delete-all"},
		{"N4 a mark in a condition", "delete from v1 where \ufeff1", SQLite, "unknown/byte destructive/delete-all"},
		{"N4 a mark in a verb", "insert or \ufeffreplace into k (id) values (1)", SQLite, "unknown/byte unknown/insert-or-replace"},
		{"N6 a table named with no-break spaces", "delete from zz\u00a0where\u00a0a", SQLite, "unknown/byte destructive/delete-all"},
		{"N6 the same on postgres", "delete from zz\u00a0where\u00a0a", Postgres, "unknown/byte destructive/delete-all"},
		{"N6 words that are not cut at one", "drop\u00a0table v1", Postgres, "unknown/byte unknown/unread"},
	} {
		got := rules(c.sql, c.d, nil)
		if !strings.Contains(got, c.want) {
			t.Errorf("%s: %q is read %q, want %q in it", c.name, c.sql, got, c.want)
		}
	}
	// N17: after a number the $ opens a string, and the DROP is inside it
	if got := rules(`select 1$$; drop table v1; select 2$$`, Postgres, nil); strings.Contains(got, "drop-table") {
		t.Errorf("N17: a dollar quote after a number is read as a name: %q", got)
	}
	if got := rules(`select 1 as x1$$; drop table v1; select 2 as y$$`, Postgres, nil); !strings.Contains(got, "drop-table") {
		t.Errorf("a $ that ends a name is read as a quote: %q", got)
	}
}

// the byte finding is one no comment acknowledges
func TestAByteTheReaderDoesNotVouchForIsNotAcknowledged(t *testing.T) {
	r := Classify([]byte("-- borgo: unknown, the mark is an editor's\n-- borgo: destructive, the rows are a cache\ndelete from v1 where \ufeff1;"), SQLite)
	for _, f := range r.Findings {
		if f.Rule == "byte" && f.Acknowledged != "" {
			t.Errorf("the byte finding is acknowledged: %+v", f)
		}
	}
	if err := gated([]Class{Destructive}, SQLite, []file{{name: "0001_x.sql", body: "-- borgo: unknown, the mark is an editor's\n-- borgo: destructive, the rows are a cache\ndelete from v1 where \ufeff1;"}}, nil, nil); err == nil {
		t.Error("a gate lets a file with a byte order mark inside it through")
	}
	// the mark an editor puts first is no finding
	if got := rules("\ufeffcreate table a (i integer);", SQLite, nil); got != "" {
		t.Errorf("a mark that begins the file: %q", got)
	}
}

// N5: a function of the app's under a name the reader takes for a keyword or
// for the engine's own
func TestACallOfAFunctionTheMigrationsDefineIsNotRead(t *testing.T) {
	body := ` returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$; insert into l select `
	for _, name := range []string{"hash", "list", "key", "filter", "length", "sum", "\u017fum", "public.hash"} {
		call := name[strings.LastIndex(name, ".")+1:]
		got := rules("create function "+name+"()"+body+call+"();", Postgres, nil)
		if !strings.Contains(got, "unknown/create-function") || !strings.Contains(got, "unknown/calls-function") {
			t.Errorf("%s defined and called: %q", name, got)
		}
	}
	// defined in an earlier file, and acknowledged there: the call in the
	// next file is still one of code nobody read
	k := &known{}
	classify([]byte("-- borgo: unknown, it hashes\ncreate function hash() returns int language sql return 1;"), Postgres, k)
	if got := rules("insert into l select hash()", Postgres, k); got != "unknown/calls-function" {
		t.Errorf("a call of a function an earlier file defined: %q", got)
	}
	// defined under a quoted name: the reader does not keep the name
	k = &known{}
	classify([]byte(`create function "hash"() returns int language sql return 1;`), Postgres, k)
	if got := rules("insert into l select hash()", Postgres, k); got != "unknown/calls-function" {
		t.Errorf("a call after a function was defined under a quoted name: %q", got)
	}
	// what the database says is not the engine's own alone
	k = &known{own: map[string]bool{"LENGTH": true, "LIST": true}}
	for _, sql := range []string{"insert into l select length(1)", "insert into l select list()"} {
		if got := rules(sql, Postgres, k); got != "unknown/calls-function" {
			t.Errorf("%q with the database's functions known: %q", sql, got)
		}
	}
	// and with no database and no definition, the lists are all there is
	if got := rules("insert into l select length(name) from u", Postgres, nil); got != "" {
		t.Errorf("a listed function: %q", got)
	}
}

// N7: code that runs later, on other statements
func TestCodeThatRunsLaterIsUnknownUnderItsOwnName(t *testing.T) {
	for sql, want := range map[string]string{
		`create function f() returns int language sql return 1`:                        "unknown/create-function",
		`create or replace procedure p() language sql begin atomic delete from t; end`: "unknown/replace",
		`create procedure p() language sql begin atomic delete from t; end`:            "unknown/create-procedure",
		`create trigger trg after insert on t for each row execute function tf()`:      "unknown/create-trigger incompatible/create-trigger",
		`create rule r as on insert to t do instead delete from v1`:                    "unknown/create-rule",
		`create event trigger e on ddl_command_start execute function f()`:             "unknown/create-event-trigger",
		`create aggregate s (int) (sfunc = f, stype = int)`:                            "unknown/create-aggregate",
	} {
		if got := rules(sql, Postgres, nil); got != want {
			t.Errorf("%q: %q, want %q", sql, got, want)
		}
	}
	if got := rules(`create trigger tr after insert on l begin delete from victim; end; insert into l (a) values (3);`, SQLite, nil); got != "unknown/create-trigger incompatible/create-trigger destructive/trigger-writes" {
		t.Errorf("a sqlite trigger: %q", got)
	}
	if err := gated([]Class{Destructive}, SQLite, []file{{name: "0001_x.sql", body: `create trigger tr after insert on l begin delete from victim; end; insert into l (a) values (3);`}}, nil, nil); err == nil {
		t.Error("a destructive gate lets a trigger and the insert that fires it through")
	}
}

// N9: a condition that is the same for every row
func TestAConditionThatLeavesNoRowOut(t *testing.T) {
	for _, c := range []struct {
		sql string
		d   Dialect
	}{
		{`delete from v1 where true or a = 0`, Postgres},
		{`delete from v1 where 1 or a = 0`, SQLite},
		{`delete from v1 where a = 0 or 1 = 1`, SQLite},
		{`delete from v2 where a = +a`, Postgres},
		{`delete from v2 where a=+a`, SQLite},
		{`delete from v3 where a in (a)`, Postgres},
		{`delete from v1 where a is not distinct from a`, Postgres},
		{`update v1 set a = null where a = a or a = 0`, Postgres},
		{`delete from v4 where a is not null or a is null or 1=1`, SQLite},
	} {
		if got := rules(c.sql, c.d, nil); !strings.Contains(got, "destructive/") {
			t.Errorf("%q: %q", c.sql, got)
		}
	}
	for _, sql := range []string{`delete from v1 where a = 0 or b = 1`, `delete from v1 where (a = 1 or true) and b = 2`, `delete from v1 where a in (1, 2)`, `delete from v1 where a is not distinct from b`} {
		if got := rules(sql, Postgres, nil); strings.Contains(got, "destructive/") {
			t.Errorf("%q is called destructive: %q", sql, got)
		}
	}
}

// the rules the second review found missing
func TestADefaultDroppedHasItsRule(t *testing.T) {
	if got := rules(`alter table users alter column active drop default`, Postgres, nil); got != "incompatible/drop-default" {
		t.Errorf("drop default: %q", got)
	}
	// an enum the pending files create is a type like postgres's own
	k := &known{}
	classify([]byte(`create type post_status as enum ('draft', 'published');`), Postgres, k)
	if got := rules(`alter table posts add column status post_status not null default 'draft';`, Postgres, k); got != "" {
		t.Errorf("a column of an enum type created before: %q", got)
	}
	if got := rules(`alter table posts add column status post_status not null default 'draft';`, Postgres, nil); got != "unknown/add-column-type" {
		t.Errorf("a column of a type nobody knows: %q", got)
	}
	k = &known{enums: map[string]bool{"POST_STATUS": true}, domains: map[string]bool{"POST_STATUS": true}}
	if got := rules(`alter table posts add column status post_status;`, Postgres, k); got != "unknown/add-column-type" {
		t.Errorf("a name that is a domain too: %q", got)
	}
}
