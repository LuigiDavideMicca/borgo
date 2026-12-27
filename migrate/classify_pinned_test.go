package migrate

import (
	"strings"
	"testing"
)

func unacknowledged(r Review) string {
	var out []string
	for _, f := range r.Findings {
		if f.Acknowledged == "" {
			out = append(out, string(f.Class)+":"+f.Rule)
		}
	}
	return strings.Join(out, " ")
}

// An acknowledgment covers the statement it stands directly above, and no
// other: a line at the top of a file once covered every statement of its
// class in the file, those written after it was reviewed included.
func TestAnAcknowledgmentCoversTheStatementBelowIt(t *testing.T) {
	for _, c := range []struct{ sql, left string }{
		{"-- borgo: destructive, one reason\ndrop table a;\ndrop table b;", "incompatible:drop-table destructive:drop-table incompatible:drop-table"},
		{"-- borgo: destructive, the table is empty\n-- borgo: incompatible, nothing reads it\ndrop table a;", ""},
		{"create table z (i int);\n\n-- borgo: destructive, late\n-- borgo: incompatible, late\ndrop table a;", ""},
		{"drop table a; -- borgo: destructive, beside the one before\ndrop table b;", "destructive:drop-table incompatible:drop-table destructive:drop-table incompatible:drop-table"},
		{"-- borgo: unknown, a trigger function\ncreate or replace function f() returns trigger language plpgsql as $$ begin return new; end $$;\nselect drop_everything();", "unknown:select"},
		{"/*\n-- borgo: destructive, in a block\n*/\ntruncate a;", "destructive:truncate"},
		{"/*\n-- borgo: destructive, in a block\n*/ truncate a;", "destructive:truncate"},
		{"-- outside a transaction\n-- borgo: destructive, the rows are a cache\ntruncate a;", ""},
		// directly above: not across a blank line, a statement commented out,
		// another comment, and not inside a block comment
		{"-- borgo: destructive, the rows are a cache\n\n\n  truncate a;", "destructive:truncate"},
		{"-- borgo: destructive, the rows are a cache\n\n-- drop table legacy;\n\n\ntruncate a;", "destructive:truncate"},
		{"-- borgo: destructive, the rows are a cache\n-- drop table legacy;\ntruncate a;", "destructive:truncate"},
		{"/* x\n-- borgo: destructive, the rows are a cache\n-- */\ntruncate a;", "destructive:truncate"},
		{"/* x\n-- borgo: destructive, the rows are a cache\n*/\n-- borgo: incompatible, in the open\ndrop table a;", "destructive:drop-table"},
		{"/*\n-- borgo: destructive, the rows are a cache\n*/\ntruncate a;", "destructive:truncate"},
		// a reason is words
		{"-- borgo: destructive, .\ntruncate a;", "destructive:truncate"},
		{"-- borgo: destructive, ok\ntruncate a;", "destructive:truncate"},
		{"\xef\xbb\xbf-- borgo: destructive, bom\r\ntruncate a;\r\n", ""},
	} {
		if got := unacknowledged(Classify([]byte(c.sql), Postgres)); got != c.left {
			t.Errorf("%q: left %q, want %q", c.sql, got, c.left)
		}
	}
}

// A line that is nearly an acknowledgment, or one that acknowledges what the
// statement below it is not, is said, not passed over
func TestALineThatAcknowledgesNothingIsNamed(t *testing.T) {
	for sql, want := range map[string]int{
		"-- borgo: destructive; no comma\ntruncate a;":              1,
		"-- borgo: all, x\ntruncate a;":                             1,
		"-- borgo: destructive\ntruncate a;":                        1,
		"-- borgo: blocking, it is not\ntruncate a;":                1,
		"-- borgo: destructive, it is not\ncreate table a (i int);": 1,
		"truncate a;\n-- borgo: destructive, after it all\n":        1,
		"-- borgo: destructive, a cache\ntruncate a;":               0,
		"-- a note about borgo: nothing\ncreate table a (i int)":    0,
	} {
		r := Classify([]byte(sql), Postgres)
		if len(r.Ignored) != want {
			t.Errorf("%q: %d lines named, want %d: %v", sql, len(r.Ignored), want, r.Ignored)
		}
	}
}

func TestWhatRunsInsideAnotherStatementIsRead(t *testing.T) {
	for sql, want := range map[string]string{
		"create table x2 as with d as (delete from log returning x) select x from d": "destructive",
		"create table t (a int default evil())":                                      "unknown",
		"create table t (a int check (evil(a)))":                                     "unknown",
		"create index i on t (evil(a))":                                              "unknown",
		"create view v as select evil() from t":                                      "unknown",
		"insert into t (a) values (1) returning evil(a)":                             "unknown",
		"insert into t select a from u where evil(a)":                                "unknown",
		"insert into t select a from u join w on evil(a)":                            "unknown",
		"delete from a using evil(1) e where a.id = e.id":                            "unknown",
		"update t set a = \"evil\"(1) where id = 1":                                  "unknown",
		"update t set a = pg_catalog.lower(a) where id = 1":                          "",
		"update t set a = other.lower(a) where id = 1":                               "unknown",
		"insert into t (a, b) values (lower('X'), coalesce(null, 1))":                "",
		"create table t (id uuid primary key default gen_random_uuid(), n numeric(10, 2), at timestamptz default now(), unique (id), check (n > 0))": "",
		"delete from t where 1 in (" + strings.TrimSuffix(strings.Repeat("1, ", 130), ", ") + ")":                                                    "unknown",
		"delete from t where e'a' = e'a'":      "destructive",
		"delete from t where id = 1 or evil()": "unknown",
	} {
		got := classesIn(Classify([]byte(sql), Postgres))
		if want == "" && got != "" || want != "" && !strings.Contains(got, want) {
			t.Errorf("%.90q: got %q, want %q", sql, got, want)
		}
	}
	for sql, want := range map[string]string{
		"delete from t where \"a\" = \"a\"":     "unknown",
		"delete from t where 'a' = 'a'":         "destructive",
		"delete from t where [a] > 1 and b = 2": "",
	} {
		got := classesIn(Classify([]byte(sql), SQLite))
		if want == "" && got != "" || want != "" && !strings.Contains(got, want) {
			t.Errorf("sqlite %q: got %q, want %q", sql, got, want)
		}
	}
}

// A package's files are locked by their hash: the app cannot write an
// acknowledgment into one, and they were judged by the package grammar when
// the package was accepted. The gate is for the app's own.
func TestAGateDoesNotStopOnAPackagesFile(t *testing.T) {
	index := "create index i on t (a);"
	if err := gated([]Class{Blocking}, Postgres, []file{{name: "0001_x.sql", body: index}}, nil, nil); err == nil {
		t.Fatal("the app's own file passed")
	}
	if err := gated([]Class{Blocking}, Postgres, []file{{name: "pkg/0001_x.sql", source: "pkg", body: index}}, nil, nil); err != nil {
		t.Errorf("a package's file: %v", err)
	}
}

func TestTheGatesRefusalSaysWhereTheLineGoes(t *testing.T) {
	err := gated([]Class{Destructive}, Postgres, []file{{name: "0001_x.sql", body: "-- borgo: destructive, the first\ndrop table a;\ndrop table b;"}}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "line 3") || strings.Contains(err.Error(), "line 2,") || !strings.Contains(err.Error(), "directly above") {
		t.Errorf("%v", err)
	}
}
