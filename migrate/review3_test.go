package migrate

import (
	"errors"
	"strings"
	"testing"
)

// The third review's texts (note 42), each as the reader must read it.

// R2: sqlite takes a vertical tab that follows a space for white space, and
// the reader took it for a letter: a trigger's END was not read as one, and
// the statements after it were the body's. No list of such bytes is kept: a
// control byte outside quotes and comments is not vouched for, in either
// engine, and no comment acknowledges it.
func TestAControlByteOutsideQuotesIsNotVouchedFor(t *testing.T) {
	for _, c := range []struct {
		name, sql string
		d         Dialect
		want      string
	}{
		{"R2 a vertical tab after END", "create trigger tr after insert on t begin select 1; end \v; drop table v1; delete from v2", SQLite, "unknown/byte unknown/create-trigger incompatible/create-trigger destructive/drop-table incompatible/drop-table destructive/delete-all"},
		{"R2 a tab and a vertical tab", "create trigger tr after insert on t begin select 1; end\t\v; drop table v1; delete from v2", SQLite, "unknown/byte unknown/create-trigger incompatible/create-trigger destructive/drop-table incompatible/drop-table destructive/delete-all"},
		{"R2 inside a verb", "drop \vtable v1", SQLite, "unknown/byte destructive/drop-table"},
		{"R2 in a condition", "delete from v1 where \v1", SQLite, "unknown/byte destructive/delete-all"},
		{"inside a trigger's body", "create trigger tr after insert on t begin select \x01 1; end; drop table v1", SQLite, "unknown/byte"},
		{"0x7f", "select 1 \x7f; drop table v1", SQLite, "unknown/byte unknown/select destructive/drop-table"},
		{"0x1f on postgres", "select 1 \x1f; drop table v1", Postgres, "unknown/byte unknown/select destructive/drop-table"},
		{"a vertical tab on postgres", "drop \vtable v1", Postgres, "unknown/byte destructive/drop-table"},
		{"0x08 on postgres", "drop\x08table v1", Postgres, "unknown/byte"},
		{"after the last statement", "drop table v1;\n\x02", SQLite, "unknown/byte"},
	} {
		got := rules(c.sql, c.d, nil)
		if !strings.Contains(got, c.want) {
			t.Errorf("%s: %q is read %q, want %q in it", c.name, c.sql, got, c.want)
		}
		acked := "-- borgo: unknown, a reason of words\n-- borgo: incompatible, a reason of words\n-- borgo: destructive, a reason of words\n" + c.sql
		if err := gated([]Class{Destructive, Blocking, Incompatible, Unknown}, c.d, []file{{name: "0001_x.sql", body: acked}}, nil, nil); err == nil {
			t.Errorf("%s: a gate lets it through under acknowledgments", c.name)
		}
	}
	// the white space of both engines, and a control byte in a string or a
	// comment, are no finding
	for _, d := range []Dialect{SQLite, Postgres} {
		if got := rules("create table a (\r\n\ti integer,\f j text default '\v\x01\x7f' -- \v\x01\n /* \x02 */);", d, nil); got != "" {
			t.Errorf("%s: white space and quoted control bytes: %q", d, got)
		}
	}
}

// R3: sqlite reads ?, ?1, :a, @a and $a as variables, and ends $a( at the
// next ), whatever stands between. A migration is given no values.
func TestAVariableInAMigrationIsNotVouchedFor(t *testing.T) {
	for _, c := range []struct {
		name, sql string
		d         Dialect
		want      string
	}{
		{"R3 a variable that holds a quote", `insert into u values ($a(';));drop table v1;--')`, SQLite, "unknown/bind-variable destructive/drop-table"},
		{"a question mark", `delete from v1 where a = ?`, SQLite, "unknown/bind-variable"},
		{"a numbered one", `delete from v1 where a = ?1`, SQLite, "unknown/bind-variable"},
		{"a colon", `delete from v1 where a = :a`, SQLite, "unknown/bind-variable"},
		{"an at sign", `delete from v1 where a = @a`, SQLite, "unknown/bind-variable"},
		{"a dollar", `delete from v1 where a = $a::b`, SQLite, "unknown/bind-variable"},
		{"inside a trigger", `create trigger tr after insert on t begin delete from v1 where a = ?; end`, SQLite, "unknown/bind-variable"},
		{"postgres, in a statement", `delete from v1 where a = $1`, Postgres, "unknown/bind-variable"},
		{"postgres, after a name", `delete from v1 where a =$2`, Postgres, "unknown/bind-variable"},
	} {
		got := rules(c.sql, c.d, nil)
		if !strings.Contains(got, c.want) {
			t.Errorf("%s: %q is read %q, want %q in it", c.name, c.sql, got, c.want)
		}
		acked := "-- borgo: unknown, a reason of words\n-- borgo: incompatible, a reason of words\n-- borgo: destructive, a reason of words\n" + c.sql
		if err := gated([]Class{Destructive}, c.d, []file{{name: "0001_x.sql", body: acked}}, nil, nil); err == nil {
			t.Errorf("%s: a gate lets it through under acknowledgments", c.name)
		}
	}
	for _, c := range []struct {
		name, sql string
		d         Dialect
	}{
		{"a $ inside a name", `create table a$b (c$ integer)`, SQLite},
		{"quoted", `insert into t values ('?', ':a', "@b", [$c], '$1')`, SQLite},
		{"a comment", "select 1 -- ? :a\n/* @b $c */", SQLite},
		{"sqlite's json arrows", `select j -> 'a', j ->> 'b' from t`, SQLite},
		{"postgres: a function's own argument", `create function f(int) returns int language sql return $1`, Postgres},
		{"postgres: a function with a body", `create or replace function g(int, int) returns int language sql begin atomic select $1 + $2; end`, Postgres},
		{"postgres: a procedure", `create procedure p(int) language sql begin atomic insert into t values ($1); end`, Postgres},
		{"postgres: PREPARE", `prepare ins (int) as insert into t values ($1)`, Postgres},
		{"postgres: quoted", `insert into t values ('$1', $$ $2 $$)`, Postgres},
		{"postgres: a cast, a slice, a jsonb question", `select a::text, b[1:2], j ? 'k', j @> '{}', x @@ y from t`, Postgres},
		{"postgres: a $ inside a name", `create table a$1 (c integer)`, Postgres},
	} {
		if got := rules(c.sql, c.d, nil); strings.Contains(got, "bind-variable") {
			t.Errorf("%s: %q is read %q", c.name, c.sql, got)
		}
	}
}

// R8: BEGIN written against the parenthesis of WHEN is the body's all the
// same, and the END that closes it is no transaction's
func TestATriggersBeginMayStandAgainstAParenthesis(t *testing.T) {
	for _, sql := range []string{
		"create trigger tr after insert on t when (new.a>0)begin delete from v2; end; create table z (a integer);",
		"create trigger tr after insert on t when (new.a>0)BEGIN\ndelete from v2;\nEND;",
		"create temp trigger tr after insert on t when(1)begin select 1; end;",
	} {
		if _, err := read(SQLite, "0001_x.sql", 1, []byte(sql)); err != nil {
			t.Errorf("%q: %v", sql, err)
		}
	}
	got := split("create trigger tr after insert on t when (new.a>0)begin delete from v2; end; create table z (a integer);", false)
	if len(got) != 2 {
		t.Errorf("read as %d statements, want the trigger and the table: %+v", len(got), got)
	}
	// and a transaction's own END is still refused
	if _, err := read(SQLite, "0001_x.sql", 1, []byte("create table t (a integer); end;")); !errors.Is(err, ErrTransaction) {
		t.Errorf("END alone: %v", err)
	}
	if _, err := read(SQLite, "0001_x.sql", 1, []byte("create table trigger (begin integer); end;")); !errors.Is(err, ErrTransaction) {
		t.Errorf("END after a table named trigger: %v", err)
	}
}

// R6: a file that stops inside a comment was cut off: release 2.0's postgres
// refused it, and a runner that sends statements one at a time sent what
// stood before the comment and recorded the file
func TestAFileThatEndsInsideACommentIsRefused(t *testing.T) {
	for _, d := range []Dialect{SQLite, Postgres} {
		for _, sql := range []string{
			"create table a (i integer);\n/* and then",
			"create table a (i integer) /* never closed; drop table b;",
			"/*",
		} {
			if _, err := read(d, "0001_x.sql", 1, []byte(sql)); !errors.Is(err, ErrCutOff) {
				t.Errorf("%s: %q: %v", d, sql, err)
			}
		}
		for _, sql := range []string{
			"create table a (i integer); /* closed */",
			"create table a (i text default '/* in a string'); -- /* in a comment",
			"/**/",
		} {
			if _, err := read(d, "0001_x.sql", 1, []byte(sql)); err != nil {
				t.Errorf("%s: %q: %v", d, sql, err)
			}
		}
	}
	// postgres's comments nest: one */ does not close two
	if _, err := read(Postgres, "0001_x.sql", 1, []byte("select 1; /* a /* b */")); !errors.Is(err, ErrCutOff) {
		t.Errorf("a nested comment closed once: %v", err)
	}
	if _, err := read(SQLite, "0001_x.sql", 1, []byte("select 1; /* a /* b */")); err != nil {
		t.Errorf("sqlite's comments do not nest: %v", err)
	}
}

// R4: COPY .. FROM STDIN waits for rows no runner sends
func TestCopyFromStdinIsRefusedWhenTheFileIsRead(t *testing.T) {
	for _, sql := range []string{
		"create table t (a int);\ncopy t from stdin;\n1\n2\n\\.\n",
		"copy t from stdin;",
		"COPY t (a, b) FROM STDIN WITH (FORMAT csv);",
		"copy public.t from\nstdin",
	} {
		_, err := read(Postgres, "0001_x.sql", 1, []byte(sql))
		if !errors.Is(err, ErrCopyStdin) {
			t.Errorf("%q: %v", sql, err)
			continue
		}
		if !strings.Contains(err.Error(), "INSERT") || !strings.Contains(err.Error(), "BORGO_E9080") {
			t.Errorf("the message does not say what to write instead: %v", err)
		}
	}
	for _, sql := range []string{
		"copy t from '/srv/rows.csv';",
		"copy (select 1) to stdout;",
		"insert into t values ('copy t from stdin');",
		"create table stdin (a int); insert into stdin select a from t;",
	} {
		if _, err := read(Postgres, "0001_x.sql", 1, []byte(sql)); err != nil {
			t.Errorf("%q: %v", sql, err)
		}
	}
}

// ALTER COLUMN .. TYPE .. USING writes every value anew by an expression
func TestATypeChangedByAnExpressionHasItsRule(t *testing.T) {
	got := rules(`alter table t alter column a type integer using a::integer`, Postgres, nil)
	if got != "blocking/alter-type-using unknown/alter-type-using" {
		t.Errorf("TYPE .. USING is read %q", got)
	}
	if got := rules(`alter table t alter column a set data type integer using 0`, Postgres, nil); got != "blocking/alter-type-using unknown/alter-type-using" {
		t.Errorf("SET DATA TYPE .. USING is read %q", got)
	}
	if got := rules(`alter table t alter column a type bigint`, Postgres, nil); got != "blocking/alter-type unknown/alter-type" {
		t.Errorf("TYPE without USING is read %q", got)
	}
}

// what a driver hands back for postgres's refusal of two commands in one
// prepared statement: the fields are the ones pgx 5.13 gave on PostgreSQL
// 18.7; the message is made up, to stand for a server that does not speak
// English
type serverError struct {
	Severity, Code, Message, Routine string
}

func (e *serverError) Error() string { return e.Severity + ": " + e.Message }

type wrapped struct{ err error }

func (w wrapped) Error() string { return "prepare: " + w.err.Error() }
func (w wrapped) Unwrap() error { return w.err }

// R7: the refusal is known by what the server says of it whatever its
// language - the SQLSTATE and the routine that raised it - and by its English
// text where a driver gives no more than text
func TestTheRefusalOfTwoCommandsIsKnownInAnyLanguage(t *testing.T) {
	german := &serverError{"FEHLER", "42601", "kann nicht mehrere Befehle in vorbereitete Anweisung einf\u00fcgen", "exec_parse_message"}
	for _, err := range []error{german, wrapped{german}, wrapped{wrapped{german}}, errors.New(`pq: cannot insert multiple commands into a prepared statement`)} {
		if !isSeveral(err) {
			t.Errorf("%v is not known as the refusal of two commands", err)
		}
	}
	for _, err := range []error{
		&serverError{"FEHLER", "42601", "Syntaxfehler bei \u00bbselec\u00ab", "scanner_yyerror"},
		&serverError{"ERROR", "42P01", "relation does not exist", "exec_parse_message"},
		errors.New("syntax error"),
	} {
		if isSeveral(err) {
			t.Errorf("%v is taken for the refusal of two commands", err)
		}
	}
}
