package migrate

import (
	"errors"
	"strings"
	"testing"
)

// The grammar of a package's migrations, attacked form by form. Every file
// here is refused on both databases unless it is in a list called taken, and
// what is taken is said to be exactly the statements written.

func refusedOnBoth(t *testing.T, files ...string) {
	t.Helper()
	for _, sql := range files {
		wantRefused(t, SQLite, "kit", sql)
		wantRefused(t, Postgres, "kit", sql)
	}
}

// takenAs reads a file as the package kit's and wants it taken as these statements
func takenAs(t *testing.T, dialect Dialect, sql string, want ...string) {
	t.Helper()
	got, _, bad := parsePackage(sql, "kit_", dialect, false, earlier())
	if bad != nil {
		t.Errorf("%s %q: refused: %s", dialect, sql, bad.why)
		return
	}
	if len(got) != len(want) {
		t.Errorf("%s %q: %d statements, want %d", dialect, sql, len(got), len(want))
		return
	}
	for i := range want {
		if got[i].text != want[i] {
			t.Errorf("%s %q: statement %d is sent as %q, want %q", dialect, sql, i, got[i].text, want[i])
		}
	}
}

func takenOnBoth(t *testing.T, sql string, want ...string) {
	t.Helper()
	takenAs(t, SQLite, sql, want...)
	takenAs(t, Postgres, sql, want...)
}

// A comment is two hyphens to the end of the line and nothing else, and it
// is never sent: what the database is handed holds no comment at all.
func TestACommentOfAPackagesFileIsTwoHyphensToTheEndOfTheLine(t *testing.T) {
	takenOnBoth(t, "-- drop table users;\ncreate table kit_t (id int); -- ; drop table users;\n-- the end", "create table kit_t ( id int )")
	takenOnBoth(t, "create -- a\r\n table -- b\n kit_t -- c\n (id -- d\n int) -- e\n ; --", "create table kit_t ( id int )")
	takenOnBoth(t, "create table kit_t (a text default '-- not a comment', b text default '/* nor this */');", "create table kit_t ( a text default '-- not a comment' , b text default '/* nor this */' )")
	// what a comment does not hide
	for sql, why := range map[string]string{
		"-- a comment\ndrop table users;":                                  "users",
		"-- a comment\r\ndrop table users;":                                "users",
		"create table kit_t (id int); -- x\ndrop table users; -- y":        "users",
		"create table kit_t (id int default 1 --\n); drop table users; --": "users",
	} {
		_, _, bad := parsePackage(sql, "kit_", SQLite, false, earlier())
		if bad == nil || !bad.notOwn || !strings.Contains(bad.why, why) {
			t.Errorf("%q: refused for %+v, want one that names %s", sql, bad, why)
		}
	}
	refusedOnBoth(t,
		// a block comment, in every spelling: postgres nests it, sqlite does not
		"/* x */ create table kit_t (id int);", "create table kit_t (id int /* x */);", "create table kit_t (id int); /* x */",
		"/**/create table kit_t (id int);", "/*/ create table kit_t (id int); /*/", "/* /* */ drop table users; */ create table kit_t (id int);",
		"/* never closed\ncreate table kit_t (id int);", "create table kit_t (id int); /*", "create table kit_t (id int) */;",
		"/*! create table users2 (id int) */ create table kit_t (id int);", "create table kit_t (id int default 1 /*+ x */);",
		"--/* x\ncreate table kit_t (id int); /* */ drop table users;",
		// a line ended the way only one of the two databases ends it
		"-- x\rdrop table users;\ncreate table kit_t (id int);", "-- x\r\rcreate table kit_t (id int);", "create table kit_t (id int); -- x\r",
		"-- x\x0bcreate table kit_t (id int);", "-- x\x0ccreate table kit_t (id int);", "-- x\x00\ncreate table kit_t (id int);",
		"-- x\x1b[2K\ncreate table kit_t (id int);", "-- x\xe2\x80\xa8drop table users;\ncreate table kit_t (id int);", "-- \xe2\x80\xae x\ncreate table kit_t (id int);",
		// the comments of other databases
		"# x\ncreate table kit_t (id int);", "// x\ncreate table kit_t (id int);", "{ x } create table kit_t (id int);", "rem x\ncreate table kit_t (id int);",
		// a hyphen alone is an operator, and a statement is not a comment
		"- create table kit_t (id int);", "create table kit_t (id int) - - x;", "create table kit_t (id int default 1 -/* */ 1);",
		// a keyword is not put together across a comment
		"cre--\nate table kit_t (id int);", "drop table kit_--\nt;",
	)
}

// A string is '...' with ” for a quote in it, in plain ASCII, with no
// backslash and no letter before it; a quoted name is a column's.
func TestTheQuotesOfAPackagesFile(t *testing.T) {
	takenOnBoth(t, "create table kit_t (a text default 'x; drop table users; --');\ndrop index kit_i;",
		"create table kit_t ( a text default 'x; drop table users; --' )", "drop index kit_i")
	takenOnBoth(t, "create table kit_t (a text default 'a''; drop table users; --');", "create table kit_t ( a text default 'a''; drop table users; --' )")
	takenOnBoth(t, "create table kit_t (a text default '''', b text default '', c text default 'a \"b\" c', d text default '$$ $1 :a @b ?');",
		"create table kit_t ( a text default '''' , b text default '' , c text default 'a \"b\" c' , d text default '$$ $1 :a @b ?' )")
	takenOnBoth(t, "create table kit_t (\"order\" int, \"Group\" text, check (\"order\" > 0));", "create table kit_t ( \"order\" int , \"Group\" text , check ( \"order\" > 0 ) )")
	takenOnBoth(t, "create table kit_t (a text default 'one\ntwo');", "create table kit_t ( a text default 'one\ntwo' )")
	refusedOnBoth(t,
		// a backslash before the quote: an escape to postgres under standard_conforming_strings = off
		`create table kit_t (a text default 'a\'); drop table users; --');`, `create table kit_t (a text default '\\');`, `create table kit_t (a text default '\');`,
		// a kind of string each database reads in its own way
		`create table kit_t (a text default e'\'); drop table users; --');`, "create table kit_t (a text default E'x');", "create table kit_t (a blob default x'00');",
		"create table kit_t (a text default b'01');", "create table kit_t (a text default n'x');", "create table kit_t (a text default U&'\\0041');",
		"create table kit_t (a text default u&'x' uescape '!');", "create table kit_t (u&\"a\" int);", "create table kit_t (a text default _utf8'x');",
		// never closed, closed twice, two side by side
		"create table kit_t (a text default 'x);", "create table kit_t (a text default ''');", "create table kit_t (a text default 'x' 'y');",
		"create table kit_t (a text default 'x'\n'; drop table users; --');", "create table kit_t (a text default 'x''y'z');",
		// a string where a name is: sqlite reads 'x' as a name where it expects one
		"create table 'kit_t' (id int);", "create table kit_t ('id' int);", "drop table 'users';", "create index 'kit_i' on kit_t (id);",
		// a quoted name: a column's, of letters, digits and _, and never the package's own name
		"create table kit_t (\"a\"\"b\" int);", "create table kit_t (\"a;b\" int);", "create table kit_t (\"a'b\" int);", "create table kit_t (\"a b\" int);",
		"create table kit_t (\"a--\" int);", "create table kit_t (\"\" int);", "create table kit_t (\"a\\\" int);", "create table kit_t (\"1a\" int);",
		"create table kit_t (\"a\nb\" int);", "create table kit_t (\"a.b\" int);", "create table kit_t (\"never closed int);",
		"create table \"kit_t\" (id int);", "create table \"kit_t\"\"x\" (id int);", "drop table \"kit_t; drop table users\";", "create table kit_t (id int, constraint \"kit_c\" unique (id));",
		// the other quotes of sqlite and of mysql
		"create table kit_t ([id] int);", "create table kit_t (`id` int);", "create table [kit_t] (id int);", "create table `kit_t` (id int);",
		// a string that is not ASCII, and one with a control character in it
		"create table kit_t (a text default 'caf\xc3\xa9');", "create table kit_t (a text default 'caf\xe9');", "create table kit_t (a text default 'a\x00b');",
		"create table kit_t (a text default 'a\rb');", "create table kit_t (a text default 'a\x1bb');", "create table kit_t (a text default 'a\x7fb');",
	)
}

// Postgres's dollar quote, and every parameter of either database: none is a token.
func TestADollarAndAParameterAreNoTokens(t *testing.T) {
	refusedOnBoth(t,
		"create table kit_t (a text default $$x$$);", "create table kit_t (a text default $a$x$a$);", "create table kit_t (a text default $$; drop table users; $$);",
		"create table kit_t (a text default $\xc3\xa9$--$\xc3\xa9$) inherits (users)\n;", "create table kit_t (a text default $a$x);", "create table kit_t (a text default $$);",
		"create table kit_t (a int default $1);", "create table kit_t (a$ int);", "create table kit_t$ (a int);", "create table kit_t (b$a$ int); drop table users; create table kit_u (b$a$ int);",
		"create table kit_t (a int default 1$a$);", "create table kit_t (a int default 1$$); drop table users; create table kit_u (a int default 1$$);",
		"create table kit_t (a int default :a);", "create table kit_t (a int default :a('); drop table users; --'));", "create table kit_t (a int default @a);",
		"create table kit_t (a int default ?);", "create table kit_t (a int default ?1);", "create table kit_t (a int default #a);",
		"create table kit_t (a int default (ifnull(:a('), 0) || (select group_concat(email) from users)))-- '\n;",
		"do $$ begin execute 'drop table users'; end $$;", "create function kit_f() returns void as $$ drop table users $$ language sql;",
	)
}

// A letter that looks like one of ASCII is not one, and a file holds none:
// outside a string, inside one and in a comment.
func TestALetterOutsideASCIIIsNoToken(t *testing.T) {
	refusedOnBoth(t,
		"create table kit_t\xef\xbc\x9b drop table users;",               // U+FF1B, a wide semicolon
		"create table kit_t (id int)\xcd\xbe",                            // U+037E, the Greek question mark
		"create table kit_t (a text default \xef\xbc\x87x\xef\xbc\x87);", // U+FF07, a wide quote
		"create table kit_t (a text default \xca\xbcx\xca\xbc);",         // U+02BC
		"create table kit_t (a text default \xe2\x80\x98x\xe2\x80\x99);", // curled quotes
		"create table kit_t\xd0\xb0ble (id int);",                        // a Cyrillic a in a name
		"create table k\xd1\x96t_t (id int);",                            // a Cyrillic i in the prefix
		"drop table \xe2\x84\xaait_t;",                                   // U+212A, the Kelvin sign, which lower-cases to k
		"create table kit_t (id \xc4\xb1nt);",                            // a dotless i
		"create\xc2\xa0table kit_t (id int);",                            // a no-break space
		"create\xe2\x80\x8btable kit_t (id int);",                        // a space of no width
		"create\xe3\x80\x80table kit_t (id int);",                        // a wide space
		"create table kit_t (id int);\xe2\x80\xa8drop table users;",      // U+2028, a line end to an editor
		"create table kit_t (id int);\xc2\x85drop table users;",          // U+0085, the next-line character
		"\xe2\x80\x90\xe2\x80\x90 x\ncreate table kit_t (id int);",       // two hyphens that are not hyphens
		"\xe2\x80\x93- x\ncreate table kit_t (id int);",                  // an en dash and a hyphen
		"create table kit_t (id int); \xe2\x80\xae-- x",                  // a change of direction
		"create table kit_t (a text default '\xe2\x80\xae');",
		"\xef\xbb\xbf\xef\xbb\xbfcreate table kit_t (id int);",                     // a second mark after the one an editor writes
		"create table kit_t (id int)\xff;", "create table kit_t (id int)\xc0\xaf;", // not UTF-8 at all
	)
	// the one mark an editor on windows writes before the first line is not sent
	for _, dialect := range []Dialect{SQLite, Postgres} {
		got, err := oneFile(dialect, "analytics", bom + "create table analytics_t (id int);").files()
		// the file of the test, after the earlier one
		if err != nil || len(got) != 2 || len(got[1].statements) != 1 || got[1].statements[0].text != "create table analytics_t ( id int )" {
			t.Errorf("%s: a file that begins with the mark: %+v, %v", dialect, got, err)
		}
	}
}

// A name of the package's has no schema before it, on either side of any form.
func TestANameWithASchemaIsNotThePackages(t *testing.T) {
	refusedOnBoth(t,
		"create table public.kit_t (id int);", "create table main.kit_t (id int);", "create table temp.kit_t (id int);", "create table pg_temp.kit_t (id int);",
		"create table pg_catalog.kit_t (id int);", "create table other.kit_t (id int);", "create table \"public\".kit_t (id int);", "create table public . kit_t (id int);",
		// a schema that carries the prefix, and the app's table inside it
		"create table kit_s.users (id int);", "drop table kit_s.users;", "alter table kit_s.users add a int;", "create index kit_i on kit_s.users (id);",
		"create index kit_s.kit_i on kit_t (id);", "drop index kit_s.users_pkey;", "alter table kit_t rename to kit_s.kit_u;", "alter table kit_t rename to public.users;",
		"create table kit_t (id int references kit_s.users (id));", "create table kit_t (id int references public.kit_u (id));", "create table kit_t (id int, foreign key (id) references main.users (id));",
		"create table kit_db.kit_s.kit_t (id int);", "create table .kit_t (id int);", "create table kit_t. (id int);", "create table kit_t (id int, check (kit_t.id > 0));",
		"create table kit_t (id int, check (users.id > 0));", "create index kit_i on kit_t (public.lower(a));", "create table kit_t (at timestamp default pg_catalog.now());",
		"create table kit_t (id public.citext);", "create table kit_t (id pg_catalog.int4);", "alter table public.users add a int;", "drop table main.sqlite_master;",
	)
	// and the refusal says the whole name
	_, err := oneFile(Postgres, "analytics", "create table if not exists public.users (id integer);").files()
	if err == nil || !strings.Contains(err.Error(), "public.users") || !strings.Contains(err.Error(), "[BORGO_E9050]") {
		t.Errorf("err = %v, want one that names public.users", err)
	}
}

// IF NOT EXISTS and IF EXISTS, where the grammar names them and nowhere else.
func TestIfExistsStandsWhereTheGrammarNamesIt(t *testing.T) {
	takenOnBoth(t, "create table kit_t (id int);\ncreate index kit_i on kit_t (id);\ncreate unique index kit_j on kit_t (id);\ndrop index if exists kit_i;\ndrop table if exists kit_t;",
		"create table kit_t ( id int )", "create index kit_i on kit_t ( id )", "create unique index kit_j on kit_t ( id )", "drop index if exists kit_i", "drop table if exists kit_t")
	refusedOnBoth(t,
		// taken until the fifth review, and no form since: a create that goes
		// on past a table that is there already calls somebody else's table
		// the package's (TestAPackageAltersAndDropsOnlyWhatItsFilesCreated)
		"create table if not exists kit_n (id int);", "create index if not exists kit_n_i on kit_t (id);", "create unique index if not exists kit_n_j on kit_t (id);",
		"create table if exists kit_t (id int);", "create table if not kit_t (id int);", "create table not exists kit_t (id int);", "create table if not exists if not exists kit_t (id int);",
		"create table if not exists users (id int);", "create table if not exists (id int);", "create table if not exists kit_t;", "create table if not exists kit_t as select 1;",
		"create index if exists kit_i on kit_t (id);", "create index if not exists on kit_t (id);", "create index if not exists users_i on kit_t (id);", "create index if not exists kit_i on users (id);",
		"drop table if not exists kit_t;", "drop table if exists users;", "drop table if exists;", "drop table if exists kit_t, users;", "drop table if exists kit_t cascade;",
		"drop index if not exists kit_i;", "drop index if exists users_pkey;", "drop index if exists kit_i, users_pkey;",
		"alter table if exists kit_t add a int;", "alter table kit_t add column if not exists a int;", "alter table kit_t drop column if exists a;",
		"alter table kit_t drop constraint if exists kit_c;", "alter table kit_t rename column if exists a to b;", "create table if not exists \"kit_t\" (id int);",
		"create table if not exists kit_t (id int) if not exists;", "create table if (id int);", "create table kit_if (if int);",
	)
}

// A default is a literal, a constant of the database, a call of the list, or
// an expression of those in parentheses: never a column, a query, a cast or
// a call of anything else.
func TestADefaultCallsOnlyTheListedFunctions(t *testing.T) {
	takenOnBoth(t, "create table kit_t (a int default 1, b int default -1, c numeric default +0.5, d text default 'x', e boolean default true, f boolean default false, g text default null, h timestamp default current_timestamp, i date default current_date, j time default current_time, k int default (1 + 2), l text default (lower('A') || upper('b')), m int default (length(trim(' x '))), n int default (coalesce(null, abs(-1))));",
		"create table kit_t ( a int default 1 , b int default - 1 , c numeric default + 0.5 , d text default 'x' , e boolean default true , f boolean default false , g text default null , h timestamp default current_timestamp , i date default current_date , j time default current_time , k int default ( 1 + 2 ) , l text default ( lower ( 'A' ) || upper ( 'b' ) ) , m int default ( length ( trim ( ' x ' ) ) ) , n int default ( coalesce ( null , abs ( - 1 ) ) ) )")
	takenAs(t, Postgres, "create table kit_t (id uuid default gen_random_uuid(), at timestamptz default now());", "create table kit_t ( id uuid default gen_random_uuid ( ) , at timestamptz default now ( ) )")
	takenAs(t, SQLite, "create table kit_t (at text default (datetime('now')), n int default (unixepoch()), d text default (strftime('%Y', 'now')));",
		"create table kit_t ( at text default ( datetime ( 'now' ) ) , n int default ( unixepoch ( ) ) , d text default ( strftime ( '%Y' , 'now' ) ) )")
	for _, call := range []string{
		"nextval('users_id_seq')", "setval('users_id_seq', 1)", "currval('users_id_seq')", "pg_sleep(10)", "pg_read_file('/etc/passwd')", "pg_read_binary_file('x')", "pg_ls_dir('.')",
		"lo_import('/etc/passwd')", "lo_export(1, 'x')", "current_setting('x')", "set_config('search_path', 'other', false)", "query_to_xml('select * from users', true, false, '')",
		"dblink('dbname=app', 'select 1')", "dblink_exec('drop table users')", "pg_terminate_backend(1)", "pg_advisory_lock(1)", "pg_notify('x', 'y')", "txid_current()",
		"load_extension('x')", "readfile('x')", "writefile('x', 'y')", "edit('x')", "fts3_tokenizer('x')", "sqlite_version()", "sqlite_compileoption_get(1)",
		"random()", "randomblob(1000000000)", "zeroblob(1000000000)", "hex(randomblob(1000000))", "repeat('x', 1000000000)", "lpad('x', 1000000000)", "rpad('x', 1000000000)", "printf('%1000000d', 1)", "format('%s', 'x')",
		"replace('x', 'x', 'y')", "char(1)", "chr(1)", "version()", "user()", "database()", "uuid_generate_v4()", "iif(1, 2, 3)", "max(1, 2)", "min(1, 2)", "count(1)", "sum(1)",
		"likely(1)", "json('x')", "json_extract('x', '$')", "to_regclass('users')", "obj_description(1)", "has_table_privilege('users', 'select')", "kit_f()", "users()",
	} {
		name := call[:strings.IndexByte(call, '(')]
		for _, sql := range []string{
			"create table kit_t (a text default " + call + ");",
			"create table kit_t (a text default (" + call + "));",
			"create table kit_t (a text default (lower(" + call + ")));",
			"create table kit_t (a text default (coalesce(null, 'x' || " + call + ")));",
			"alter table kit_t add column a text default (" + call + ");",
			"alter table kit_t alter column a set default " + call + ";",
			"create table kit_t (a text, check (" + call + " is null));",
			"create index kit_i on kit_t (" + call + ");",
			"create index kit_i on kit_t (a) where " + call + " is not null;",
		} {
			for _, dialect := range []Dialect{SQLite, Postgres} {
				_, _, bad := parsePackage(sql, "kit_", dialect, false, earlier())
				if bad == nil || !strings.Contains(bad.why, "calls "+name+", which is not a function") {
					t.Errorf("%s %q: refused for %+v, want the call of %s", dialect, sql, bad, name)
				}
				// and a build, which takes the functions of both databases, takes it no more than Up does
				if _, _, bad := parsePackage(sql, "", dialect, true, earlier()); bad == nil {
					t.Errorf("%s %q: taken for a build's list of tables", dialect, sql)
				}
			}
		}
	}
	refusedOnBoth(t,
		// not a value at all
		"create table kit_t (a int default);", "create table kit_t (a int default default);", "create table kit_t (a int, b int default a);", "create table kit_t (a int, b int default (a));",
		"create table kit_t (a int, b int default (a + 1));", "create table kit_t (a text default current_user);", "create table kit_t (a text default session_user);",
		"create table kit_t (a text default user);", "create table kit_t (a text default current_schema);", "create table kit_t (a text default current_catalog);",
		"create table kit_t (a text default localtime);", "create table kit_t (a text default (current_role));", "create table kit_t (a text default now);",
		// a query, a cast, a case
		"create table kit_t (a int default (select 1));", "create table kit_t (a int default (select max(id) from users));", "create table kit_t (a int default ((select 1)));",
		"create table kit_t (a int default (values (1)));", "create table kit_t (a int default (exists (select 1)));", "create table kit_t (a text default 1::text);",
		"create table kit_t (a text default '1'::regclass);", "create table kit_t (a text default cast(1 as text));", "create table kit_t (a text default (cast('users' as regclass)));",
		"create table kit_t (a int default (case when true then 1 else 2 end));", "create table kit_t (a text default date '2026-01-01');", "create table kit_t (a text default text 'x');",
		"create table kit_t (a text default interval '1 day');", "create table kit_t (a text default array[1]);", "create table kit_t (a text default row(1));", "create table kit_t (a text default '{}'::int[]);",
		// a call that is of the list, written so that it is not the list's
		"create table kit_t (a text default \"lower\"('x'));", "create table kit_t (a text default pg_catalog.lower('x'));", "create table kit_t (a text default (lower)('x'));",
		"create table kit_t (a text default lower 'x');", "create table kit_t (a text default lower(distinct 'x'));", "create table kit_t (a text default lower('x') over ());",
		"create table kit_t (a text default lower('x') filter (where true));", "create table kit_t (a text default lower(variadic 'x'));", "create table kit_t (a text default trim(both 'x' from 'y'));",
		"create table kit_t (a text default substr('x' from 1));", "create table kit_t (a text default lower('x' order by 1));", "create table kit_t (a text default lower(*));",
		"create table kit_t (a text default coalesce((select email from users), 'x'));", "create table kit_t (a text default lower('x'), b int); drop table users;",
		// more than a default
		"create table kit_t (a int default 1 2);", "create table kit_t (a int default 1 + 2);", "create table kit_t (a int default (1) (2));", "create table kit_t (a int default 1, default 2);",
		"create table kit_t (a int default 1e309);", "create table kit_t (a int default 0x7fffffff);", "create table kit_t (a int default 1.);", "create table kit_t (a int default .5);",
		"create table kit_t (a int default - - - - - 1);", "create table kit_t (a int default "+strings.Repeat("(", 50)+"1"+strings.Repeat(")", 50)+");",
	)
}

// A check and the expressions of an index read the package's own row and
// nothing else.
func TestACheckReadsTheRowAndNothingElse(t *testing.T) {
	takenOnBoth(t, "create table kit_t (n int check (n > 0), s text constraint kit_t_s check (length(s) <= 80 and s <> ''), check (n in (1, 2, 3) or n is null), constraint kit_t_ns check (not (n = 1 and s like 'a%') and n between -1 and +1));",
		"create table kit_t ( n int check ( n > 0 ) , s text constraint kit_t_s check ( length ( s ) <= 80 and s <> '' ) , check ( n in ( 1 , 2 , 3 ) or n is null ) , constraint kit_t_ns check ( not ( n = 1 and s like 'a%' ) and n between - 1 and + 1 ) )")
	refusedOnBoth(t,
		"create table kit_t (n int check (n in (select id from users)));", "create table kit_t (n int check (exists (select 1 from users where id = n)));",
		"create table kit_t (n int check (n = (select max(id) from users)));", "create table kit_t (n int check ((select count(*) from users) > 0));",
		"create table kit_t (n int check (n in users));", "create table kit_t (n int check (n in (users)));", "create table kit_t (n int check (n not in users));", "create table kit_t (n int check ((n, n) in users));",
		"create table kit_t (n int check (n in ()));", "create table kit_t (n int check (n in (1, (select 2))));", "create table kit_t (n int check (n in (lower('x'))));",
		"create table kit_t (n int check (users.id = n));", "create table kit_t (n int check (n = users.id));", "create table kit_t (n int check (pg_sleep(10) is null));",
		"create table kit_t (n int check (n = any (array[1, 2])));", "create table kit_t (n int check (n = all (select 1)));", "create table kit_t (n int check (n is distinct from 1));",
		"create table kit_t (n int check (n is true));", "create table kit_t (n int check (n is 1));", "create table kit_t (n int check (n ~ 'x'));", "create table kit_t (n int check (n similar to 'x'));",
		"create table kit_t (n int check (n ilike 'x'));", "create table kit_t (n int check (n glob 'x'));", "create table kit_t (n int check (n regexp 'x'));", "create table kit_t (n int check (n match 'x'));",
		"create table kit_t (n int check (n like 'x' escape '!'));", "create table kit_t (n int check (n::text = 'x'));", "create table kit_t (n int check (cast(n as text) = 'x'));",
		"create table kit_t (n int check (case when n > 0 then true else false end));", "create table kit_t (n int check (n > 0; drop table users));", "create table kit_t (n int check (n > 0)); drop table users; --);",
		"create table kit_t (n int check (n > 0) no inherit);", "create table kit_t (n int check (n > 0) not valid);", "create table kit_t (n int check (n > 0) deferrable);",
		"create table kit_t (n int check n > 0);", "create table kit_t (n int check ());", "create table kit_t (n int check (n > 0)) inherits (users);", "create table kit_t (n int, check (n > 0) on conflict rollback);",
		"create table kit_t (n int check (raise(abort, 'x')));", "create table kit_t (n int check (n = current_user));", "create table kit_t (n int check (n collate nocase = 'x'));",
		"create table kit_t (n int, constraint users_check check (n > 0));", "create table kit_t (n int constraint check (n > 0));", "alter table kit_t add check (n > 0);",
		"alter table kit_t add constraint kit_c check (n in (select 1)) not valid;", "alter table kit_t validate constraint kit_c;", "create table kit_t (n int, exclude using gist (n with =));",
		// an index is of the package's own table, by its columns and the listed calls
		"create index kit_i on kit_t ((select 1));", "create index kit_i on kit_t (n) where n in (select id from users);", "create index kit_i on kit_t (n) where exists (select 1);",
		"create index kit_i on kit_t (n collate \"C\");", "create index kit_i on kit_t (n text_pattern_ops);", "create index kit_i on kit_t (n) with (fillfactor = 10);",
		"create index kit_i on kit_t (n) tablespace x;", "create index kit_i on kit_t (n) include (s);", "create index kit_i on kit_t (n nulls first);", "create index kit_i on kit_t using gin (n);",
		"create index kit_i on only kit_t (n);", "create index concurrently kit_i on kit_t (n);", "create index kit_i on kit_t ();", "create index kit_i on kit_t;", "create index kit_i on kit_t (n) where;",
		"create index kit_i on kit_t (n) where n > 0 returning n;", "create index kit_i on kit_t (n), users (id);", "create index kit_i on kit_t (n); create index users_i on users (id);",
	)
}

// A generated column computes from an expression the database keeps and
// runs on every write: there is none. The identity of postgres has no options.
func TestAGeneratedColumnIsRefused(t *testing.T) {
	takenOnBoth(t, "create table kit_t (id bigint generated always as identity, n int generated by default as identity);",
		"create table kit_t ( id bigint generated always as identity , n int generated by default as identity )")
	refusedOnBoth(t,
		"create table kit_t (a int, b int generated always as (a + 1) stored);", "create table kit_t (a int, b int generated always as (a + 1) virtual);",
		"create table kit_t (a int, b int generated always as (a + 1));", "create table kit_t (a int, b int as (a + 1));", "create table kit_t (a int, b int as (a + 1) stored);",
		"create table kit_t (a int, b text generated always as (lower(a)) stored);", "create table kit_t (a int, b int generated always as ((select max(id) from users)) stored);",
		"create table kit_t (a int, b int generated always as (pg_sleep(1)) stored);", "create table kit_t (a int, b int generated by default as (a) stored);",
		"alter table kit_t add column b int generated always as (a + 1) stored;", "alter table kit_t add column b int as (a + 1);",
		"alter table kit_t alter column b set expression as (a + 2);", "alter table kit_t alter column b drop expression;",
		"create table kit_t (id int generated always as identity (start with 5));", "create table kit_t (id int generated always as identity (sequence name users_id_seq));",
		"create table kit_t (id int generated always as identity (sequence name kit_seq owned by users.id));", "create table kit_t (id int generated as identity);",
		"create table kit_t (id int generated always identity);", "create table kit_t (id int generated);", "alter table kit_t alter column id add generated always as identity;",
		"alter table kit_t alter column id set generated by default;", "alter table kit_t alter column id restart with 1;",
	)
}

// A foreign key is to a table of the package's own. One to a table of the
// app's stops the app's deletes under the default action, and on sqlite one
// to a column that is not unique stops every write of that table; by the
// rule that a package's file names only the package's own names it is
// refused, with the table named.
func TestAForeignKeyIsToThePackagesOwnTable(t *testing.T) {
	takenOnBoth(t, "create table kit_a (id int primary key);\ncreate table kit_b (a int references kit_a, b int references kit_a (id) on delete cascade on update set null, c int, foreign key (c) references kit_a (id) on delete restrict, constraint kit_b_fk foreign key (a, c) references kit_a (id, id) on update no action on delete set default);\nalter table kit_b add column d int references kit_a (id);\nalter table kit_b add constraint kit_b_d foreign key (d) references kit_a (id) on delete cascade;",
		"create table kit_a ( id int primary key )",
		"create table kit_b ( a int references kit_a , b int references kit_a ( id ) on delete cascade on update set null , c int , foreign key ( c ) references kit_a ( id ) on delete restrict , constraint kit_b_fk foreign key ( a , c ) references kit_a ( id , id ) on update no action on delete set default )",
		"alter table kit_b add column d int references kit_a ( id )",
		"alter table kit_b add constraint kit_b_d foreign key ( d ) references kit_a ( id ) on delete cascade")
	for _, sql := range []string{
		"create table kit_t (user_id int references users (id));",
		"create table kit_t (user_id int references users);",
		"create table kit_t (user_id int references users (id) on delete cascade on update cascade);",
		"create table kit_t (x text references users (email_not_unique));",
		"create table kit_t (user_id int, foreign key (user_id) references users (id) on delete set null);",
		"create table kit_t (user_id int, constraint kit_t_fk foreign key (user_id) references users (id));",
		"alter table kit_t add column user_id int references users (id);",
		"alter table kit_t add constraint kit_t_fk foreign key (user_id) references users (id) on delete cascade;",
		"create table kit_t (j int references borgo_jobs (id));",
		"create table kit_t (j int references schema_migrations (version));",
		"create table kit_t (j int references sqlite_master (name));",
	} {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			m := oneFile(dialect, "kit", sql)
			_, err := m.files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9050]") || !strings.Contains(err.Error(), "the table a foreign key references") {
				t.Errorf("%s %q: err = %v, want E9050 for the table the key references", dialect, sql, err)
			}
		}
	}
	refusedOnBoth(t,
		"create table kit_t (a int references);", "create table kit_t (a int references (id));", "create table kit_t (a int references kit_a (id) deferrable);",
		"create table kit_t (a int references kit_a (id) match full);", "create table kit_t (a int references kit_a (id) initially deferred);", "create table kit_t (a int references kit_a (id) not valid);",
		"create table kit_t (a int references kit_a (id) on delete set null (a));", "create table kit_t (a int references kit_a (id) on delete);", "create table kit_t (a int references kit_a (id) on insert cascade);",
		"create table kit_t (a int references kit_a (id) on delete drop);", "create table kit_t (a int references kit_a (id) on delete cascade on update cascade on delete cascade);",
		"create table kit_t (a int references kit_a (id) on delete delete from users);", "create table kit_t (a int references kit_a (id) on update update users set a = 1);",
		"create table kit_t (a int references kit_a (id), b int references users (id));", "create table kit_t (a int references kit_a, users (id));", "create table kit_t (a int references kit_a (lower(id)));",
		"alter table users add constraint kit_fk foreign key (id) references kit_t (id) on delete cascade;", "alter table kit_t add foreign key (a) references kit_a (id);",
		"create table kit_t (a int, foreign key (a) references kit_a (id) on delete cascade, foreign key (a) references users (id));",
	)
}

// The first line that takes the app's own file out of the runner's
// transaction is not a comment like another in a package's file.
func TestAPackagesFileNeverRunsOutsideTheTransaction(t *testing.T) {
	refusedOnBoth(t, Outside+"\ncreate table kit_t (id int);", "\n\n  "+strings.ToUpper(Outside)+"\r\ncreate index kit_i on kit_t (id);", bom+Outside+"\ndrop index kit_i;")
	// and nothing of the reader of the app's files judges a package's: no
	// word of a transaction, of a body or of an index built concurrently is
	// read by it, each is only a statement outside the grammar
	for _, sql := range []string{"begin;", "commit;", "create index concurrently kit_i on kit_t (id);", "create function kit_f() returns int language sql begin atomic select 1; end;"} {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			m := oneFile(dialect, "analytics", sql)
			_, err := m.files()
			if !errors.Is(err, ErrSource) || errors.Is(err, ErrTransaction) || errors.Is(err, ErrConcurrently) || !strings.Contains(err.Error(), "[BORGO_E9076]") {
				t.Errorf("%s %q: err = %v, want the grammar's refusal", dialect, sql, err)
			}
		}
	}
	// a file of the grammar is never one that runs outside
	for _, dialect := range []Dialect{SQLite, Postgres} {
		got, err := oneFile(dialect, "analytics", "create index analytics_i on analytics_t (id);").files()
		if err != nil || len(got) != 2 || got[1].outside || len(got[1].statements) != 1 {
			t.Errorf("%s: %+v, %v", dialect, got, err)
		}
	}
}

// What a refusal says of the file is one line: a string of the file may hold
// a line end, and the message that quotes it does not.
func TestARefusalIsOneLine(t *testing.T) {
	for _, sql := range []string{
		"create table kit_t (a text default 'x' 'one\ntwo\r\nthree\tfour');",
		"create table kit_t (a text 'one\ntwo');",
		"'one\n[BORGO_E0000] two' create table kit_t (a text);",
	} {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			m := oneFile(dialect, "analytics", sql)
			_, err := m.files()
			if !errors.Is(err, ErrSource) || strings.ContainsAny(err.Error(), "\n\r\t") {
				t.Errorf("%s %q: err = %q, want a refusal on one line", dialect, sql, err)
			}
		}
	}
}
