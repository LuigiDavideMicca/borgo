package dbtest

import (
	"fmt"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The reader and the engine must agree on where a statement ends: wherever
// they part, a statement nobody read runs. Each text here holds DROP TABLE
// statements of tables v1..v6, some of them inside what one reading or the
// other takes for a string, a comment, a name or a body. It is given to the
// reader, which names the tables it read a DROP of, and to the engine, where
// the tables are then counted.
//
// A table the engine dropped and the reader did not name fails. So does a
// table the reader named and the engine kept when the engine ran the text
// without an error - unless the text is marked as read for more than is run,
// with its reason: that side is the safe one.

type parting struct {
	sql string
	// for both engines unless one is named
	only string
	// the reader reads a DROP the engine does not run, and why that is so
	more string
}

var partings = []parting{
	{sql: `drop table v1; drop table v2`},
	{sql: `select 'a;'; drop table v1; select ';b'`},
	{sql: `select 'it''s; drop table v1; --'; drop table v2`},
	{sql: `select 1 as "a;drop table v1;"; drop table v2`},
	{sql: `select 1 -- ; drop table v1
; drop table v2`},
	{sql: `drop table v1; -- drop table v2`},
	{sql: `drop table v1; --`},
	{sql: `drop table v1 --`},
	{sql: `/* drop table v1; */ drop table v2`},
	{sql: `/* /* */ drop table v1; /* */ drop table v2; /* */ select 1 /* */`, only: "sqlite"},
	{sql: `/* /* */ drop table v1; */ drop table v2`, only: "postgres"},
	{sql: `/* a /* b */ c */ drop table v1`, only: "postgres"},
	{sql: `drop table v1; /* never closed drop table v2;`, only: "sqlite"},
	{sql: `select 1 /` + `*/ ; drop table v1`},
	{sql: `select 2 - -1; drop table v1`},
	{sql: `select 2 --1
; drop table v1`},
	// the letter e before a quote
	{sql: `insert into t (e) select e'\' from t; drop table v1; --';`, only: "sqlite"},
	{sql: `insert into t (e) select E'\' from t; drop table v1; --';`, only: "sqlite"},
	{sql: `insert into t (e) select e'\' from t where 1; drop table v1; drop table v2; --' = '1'`, only: "sqlite"},
	{sql: `select e'\'; drop table v1; --'; drop table v2`, only: "postgres"},
	{sql: `select E'\\'; drop table v1; select E'\''; drop table v2; select ''`, only: "postgres"},
	{sql: `select e 'x\'; drop table v1; --' from t`, only: "postgres"},
	{sql: `select e'a' 'b\'; drop table v1; select '`, only: "postgres", more: "a string continued on the same line is not SQL, and postgres refuses the text"},
	{sql: "select e'a'\n'b\\'; drop table v1; select '';", only: "postgres"},
	{sql: `select 'a\'; drop table v1; select '\'`, only: "postgres"},
	{sql: `select 'a\'; drop table v1; select '\'`, only: "sqlite"},
	{sql: `select U&'\0061'; drop table v1`, only: "postgres"},
	{sql: `select U&'d!0061t!+000061' UESCAPE '!'; drop table v1`, only: "postgres"},
	{sql: `select U&'a\\'; drop table v1; select U&'\0061'`, only: "postgres"},
	{sql: `select U&"a\"; drop table v1; select "b" from t`, only: "postgres", more: "postgres refuses the escape in the name, and runs nothing"},
	{sql: `select b'01'; drop table v1; select x'1f'; drop table v2`, only: "postgres"},
	{sql: `select x'1f'; drop table v1; select x'2f'; drop table v2`, only: "sqlite"},
	{sql: `select n'a'; drop table v1`, only: "postgres"},
	// dollars
	{sql: `select $$a; drop table v1; $$; drop table v2`, only: "postgres"},
	{sql: `select $a$ $$; drop table v1; $b$ $a$; drop table v2`, only: "postgres"},
	{sql: `select $a$ $A$; drop table v1; $a$; drop table v2`, only: "postgres"},
	{sql: `do $do$ begin execute $q$ select 1 $q$; end $do$; drop table v1`, only: "postgres"},
	{sql: `select 1 as a$$; drop table v1; select 2 as b$$`, only: "postgres"},
	{sql: `select $1; drop table v1; select $1`, only: "postgres", more: "a parameter with nothing bound: postgres refuses the text, and the reader reads the DROP between the two"},
	{sql: `select $é$; drop table v1; $é$; drop table v2`, only: "postgres"},
	{sql: `select 1 $$; drop table v1; select 2 $$`, only: "postgres"},
	{sql: `select $a$ from t; drop table v1; select $a$ from t`, only: "sqlite", more: "to sqlite $a$ is a parameter, and this driver refuses a text with one unbound: another may bind nothing and run it all, so the reader reads the DROP"},
	{sql: `select $$; drop table v1; select $$`, only: "sqlite", more: "as above"},
	{sql: `select $a; drop table v1; select $a`, only: "sqlite", more: "as above"},
	// sqlite's own quotes
	{sql: "select 1 as [a;]; drop table v1; select 2 as [;b]", only: "sqlite"},
	{sql: "select [a]]; drop table v1; select [b] from t", only: "sqlite"},
	{sql: "select 1 as `a;`; drop table v1; select 2 as `;b`", only: "sqlite"},
	{sql: "select 1 as `a``; drop table v1; select ``b`; drop table v2", only: "sqlite"},
	{sql: "select a[1]; drop table v1; select b[2] from t", only: "postgres", more: "postgres refuses the text: a is no column"},
	{sql: "select ARRAY['x]', 'a; drop table v1; b']; drop table v2", only: "postgres"},
	{sql: "select `a; drop table v1; select b`", only: "postgres", more: "postgres refuses the backquote"},
	// bodies
	{sql: `create trigger tr after insert on t begin delete from t where a = 0; end; drop table v1`, only: "sqlite"},
	{sql: `create trigger tr after insert on t begin select case when new.a = 1 then 1 else 2 end; delete from t where a = 0; end; drop table v1`, only: "sqlite"},
	{sql: `create trigger tr after insert on t when new.a = 1 begin delete from t where a = 0; end; drop table v1; drop table v2`, only: "sqlite"},
	{sql: `create table "begin" (a int); create trigger tr after insert on "begin" for each row execute function nothing(); drop table v1; select 1; drop table v2`, only: "postgres"},
	{sql: `create table begin (a int); create trigger tr after insert on begin for each row execute function nothing(); drop table v1; select 1; drop table v2`, only: "postgres"},
	{sql: `create function f() returns int language sql begin atomic select 1; select 2; end; drop table v1`, only: "postgres"},
	{sql: `create function f() returns int language sql begin atomic select case when true then 1 else 2 end; end; drop table v1; drop table v2`, only: "postgres"},
	{sql: `create procedure p() language sql begin atomic insert into t values (1); end; drop table v1`, only: "postgres"},
	{sql: `create function f() returns int language sql return 1; drop table v1`, only: "postgres"},
	{sql: `create function f2( begin atomic ) returns int language sql return 1; drop table v1; select 1; drop table v2`, only: "postgres"},
	{sql: `create function f3(a int default 1) returns int language sql begin atomic select a; end; drop table v1`, only: "postgres"},
	{sql: `create rule r as on insert to t do also (insert into u values (1); insert into u values (2)); drop table v1`, only: "postgres"},
	{sql: `create rule r as on insert to t do also (insert into u values (1); drop table v1); drop table v2`, only: "postgres", more: "a rule's commands run when the rule fires, not when it is made: the reader cuts at the semicolon inside it and reads the DROP"},
	// bytes
	{sql: "drop table v1;\r\ndrop table v2;\r\n"},
	{sql: "select 1; -- c\rdrop table v1", only: "postgres"},
	{sql: "select 1; -- c\rdrop table v1\n; drop table v2", only: "sqlite"},
	{sql: "\xef\xbb\xbfdrop table v1", only: "sqlite"},
	{sql: "drop\ftable v1; drop\vtable v2", only: "postgres"},
	{sql: "select 'a\x00'; drop table v1", only: "postgres"},
	{sql: "drop table v1; select 1;\x00 drop table v2", only: "sqlite", more: "sqlite stops reading at the NUL: the reader reads on, and says so (rule nul)"},
	// the second review's texts (N1 to N6, N17)
	{sql: `create function f9() returns void language sql begin atomic end; drop table v1; drop table v2`, only: "postgres"},
	{sql: "create procedure p8() language sql begin atomic\nend\n; drop table v1", only: "postgres"},
	{sql: `create procedure p9() language sql begin atomic end; drop table v3; drop table v4`, only: "postgres"},
	{sql: `create or replace function f9() returns void language sql begin atomic end; create function f10() returns int language sql begin atomic select 1; end; drop table v1`, only: "postgres"},
	{sql: "insert into t (e) values (e'a'\n'b\\'') ; drop table v1; insert into t (e) values ('')", only: "postgres"},
	{sql: "insert into t (e) values (e'a' -- c\n'b\\''); drop table v1; insert into t (e) values ('')", only: "postgres"},
	{sql: "select e'a'\r'b\\'' ; drop table v1; select ''", only: "postgres"},
	{sql: "select e'a'\n\n -- c\n\t'b\\'' ; drop table v1; select ''", only: "postgres"},
	{sql: "select e'a' /* c */\n'b\\'' ; drop table v1; select ''", only: "postgres"},
	{sql: `insert into t (e) values (a$e'\'); drop table v1; --');`, only: "postgres"},
	{sql: `select ée'\'; drop table v1; --';`, only: "postgres"},
	{sql: `select _e'\'; drop table v1; --';`, only: "postgres", more: "postgres refuses the text: _e is no type"},
	{sql: "select 1; \ufeffdrop table v1; drop table v2", only: "sqlite"},
	{sql: "select 1;\ufeffdrop table v1", only: "sqlite"},
	{sql: "create trigger tr after insert on t begin select 1; end \ufeff; drop table v1; drop table v2", only: "sqlite"},
	{sql: "drop \ufefftable v1", only: "sqlite"},
	{sql: "drop\ufefftable v1", only: "sqlite"},
	{sql: "drop\u00a0table v1; drop table v2", more: "a no-break space is a letter of a name to both engines, which refuse the text; the reader says the byte cannot be read"},
	{sql: "drop\ftable v1; drop\vtable v2", only: "sqlite", more: "sqlite refuses the vertical tab, having run the first statement"},
	{sql: `select 1$$; drop table v1; select 2$$`, only: "postgres"},
	{sql: `select 1 as x1$$; drop table v1; select 2 as y$$`, only: "postgres"},
}

// dropsRead is the tables whose DROP the reader found in text
func dropsRead(text string, d migrate.Dialect) map[string]bool {
	out := map[string]bool{}
	for _, f := range migrate.Classify([]byte(text), d).Findings {
		if f.Rule != "drop-table" {
			continue
		}
		for _, w := range strings.Fields(strings.ToLower(f.Statement)) {
			if len(w) == 2 && w[0] == 'v' {
				out[w] = true
			}
		}
	}
	return out
}

func TestTheReaderAndTheEngineEndAStatementAtTheSamePlace(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		ran, agreed := 0, 0
		for i, p := range partings {
			if p.only != "" && p.only != b.name {
				continue
			}
			ran++
			db := b.open(t)
			setup := `create table t (a integer, e text, "b" text); create table u (a integer); insert into t (a, e) values (1, 'x');`
			for v := 1; v <= 6; v++ {
				setup += fmt.Sprintf(` create table v%d (a integer);`, v)
			}
			if b.name != "sqlite" {
				setup += ` create domain atomic as integer; create domain a$e as text; create domain ée as text; create function nothing() returns trigger language plpgsql as $$ begin return new; end $$;`
			}
			if _, err := db.Exec(setup); err != nil {
				t.Fatal(err)
			}
			said := dropsRead(p.sql, b.migrate)
			_, err := db.Exec(p.sql)
			gone := map[string]bool{}
			for v := 1; v <= 6; v++ {
				name := fmt.Sprintf("v%d", v)
				var n int
				if db.QueryRow(`select count(*) from `+name).Scan(&n) != nil {
					gone[name] = true
				}
			}
			same := len(said) == len(gone)
			for name := range gone {
				if !said[name] {
					same = false
					t.Errorf("%d %q: the engine dropped %s, and the reader did not read it (read %v)", i, p.sql, name, namesOf(said))
				}
			}
			switch {
			case same:
				agreed++
				if p.more != "" && len(said) == 0 {
					t.Errorf("%d %q: marked as read for more than is run, and is not", i, p.sql)
				}
			case p.more != "":
				t.Logf("%d %q: the reader read %v, the engine dropped %v (%v): %s", i, p.sql, namesOf(said), namesOf(gone), err, p.more)
			case err == nil:
				t.Errorf("%d %q: the reader read %v, the engine ran it all and dropped %v", i, p.sql, namesOf(said), namesOf(gone))
			default:
				// the engine stopped at an error: what it had not reached, it
				// did not drop
				t.Logf("%d %q: the engine stopped (%v) having dropped %v of the %v read", i, p.sql, err, namesOf(gone), namesOf(said))
			}
			db.Close()
		}
		t.Logf("%s: %d texts, %d read as run", b.name, ran, agreed)
	})
}

func namesOf(m map[string]bool) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	return out
}
