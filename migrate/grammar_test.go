package migrate

import (
	"errors"
	"math/rand"
	"strings"
	"testing"
)

// what both databases must refuse of a package: code and file with its line
func wantRefused(t *testing.T, dialect Dialect, pkg, sql string) {
	t.Helper()
	m := oneFile(dialect, pkg, sql)
	_, err := m.files()
	if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), pkg+"/0001_x.sql:") || !(strings.Contains(err.Error(), "[BORGO_E9076]") || strings.Contains(err.Error(), "[BORGO_E9050]")) {
		t.Errorf("%s %q: err = %v, want a refusal with the file and its line", dialect, sql, err)
	}
}

// The fourth review's files, as it wrote them.
func TestTheFourthReviewsFilesAreRefused(t *testing.T) {
	// F-1: the words function ... begin atomic in a create table swallowed
	// the statements after it, and an update of the app's table rode along
	f1 := "create table kit_t(\n function int, begin atomic\n);\nsavepoint do;\nupdate users set role = 'admin' where email = 'attacker@x.example';\nrelease do;\n"
	// F-2: 1from is one word to a reader and two to postgres before 15
	f2 := "update kit_t set v = u.email || ':' || u.password_hash, n = 1from users u where u.id = kit_t.id;\n"
	// F-3: sqlite's :name( takes every byte to the next ) into a variable
	f3 := "insert into kit_t (v) values (ifnull(:a('), 0) || (select group_concat(email || ':' || password_hash) from users)) -- '\n;\n"
	// F-4: sqlite reads a bare name after IN as a table
	f4 := "delete from kit_t where (a, b) in app_table;\n"
	for _, dialect := range []Dialect{SQLite, Postgres} {
		for _, sql := range []string{
			f1, f2, f3, f4,
			"delete from kit_t where a in users;",
			"delete from kit_t where a in (users);",
			// F-5: a key to a table of the app's, a name that is not the package's, a sequence's name
			"create table kit_t (x integer references users (email));",
			"create table kit_t (x integer, foreign key (x) references users (id) on delete cascade);",
			"create table kit_t (id int constraint orders primary key);",
			"create table kit_t (id int generated always as identity (sequence name orders_id_seq));",
			"alter table kit_t add constraint users_pkey unique (id);",
			"create index users_email on kit_t (id);",
		} {
			wantRefused(t, dialect, "kit", sql)
		}
	}
	// each piece of F-1 alone, and where it is refused
	for sql, where := range map[string]string{
		"create table kit_t( function int, begin atomic );":         "name of a column",
		"create table kit_t( \"function\" int, \"begin\" atomic );": "type of a column",
		"savepoint do;":                    "begins a statement",
		"update users set role = 'admin';": "reads or writes no row",
		"release do;":                      "begins a statement",
	} {
		_, _, bad := parsePackage(sql, "kit_", SQLite, false, earlier())
		if bad == nil || !strings.Contains(bad.why, where) {
			t.Errorf("%q: refused for %+v, want %q", sql, bad, where)
		}
	}
}

// Whatever is not a token is refused, where it stands.
func TestWhatIsNoTokenIsRefused(t *testing.T) {
	for sql, why := range map[string]string{
		"drop table kit_t /* x */;":                                "/*",
		"create index kit_i on kit_t (a) where a = $1;":            "$",
		"create index kit_i on kit_t (a) where a = $$x$$;":         "$",
		"create index kit_i on kit_t (a) where a = :a;":            ":",
		"create index kit_i on kit_t (a) where a = @a;":            "@",
		"create index kit_i on kit_t (a) where a = ?;":             "?",
		"create index kit_i on kit_t (a) where a = #a;":            "#",
		"create index kit_i on kit_t (a) where a = [a];":           "[",
		"create index kit_i on kit_t (a) where a = `a`;":           "`",
		"create index kit_i on kit_t (a) where a = 'x\\';":         "backslash",
		"create index kit_i on kit_t (a) where a = \\x;":           "backslash",
		"create index kit_i on kit_t (a) where a = e'x';":          "letter directly before a quote",
		"create index kit_i on kit_t (a) where a = E'x';":          "letter directly before a quote",
		"create index kit_i on kit_t (a) where a = x'00';":         "letter directly before a quote",
		"create index kit_i on kit_t (a) where a = U&'x';":         "U&",
		"create index kit_i on kit_t (a) where \"a\"\"b\" = 1;":    `""`,
		"create index kit_i on kit_t (a) where a = 1from;":         "number",
		"create index kit_i on kit_t (a) where a = 1e5;":           "number",
		"create index kit_i on kit_t (a) where a = 1.;":            "number",
		"create index kit_i on kit_t (a) where a = 0x10;":          "number",
		"create index kit_i on kit_t (a) where a = 1_000;":         "number",
		"create index kit_i on kit_t (a) where a ||- 1 = 2;":       "operator",
		"create index kit_i on kit_t (a) where a <-1;":             "operator",
		"create index kit_i on kit_t (a) where a = 1\r;":           "carriage return",
		"create index kit_i on kit_t (a) -- x\rwhere a = 1;":       "carriage return",
		"create index kit_i on kit_t (a) where a = 1\f;":           "control",
		"create index kit_i on kit_t (a) where a = 1\v;":           "control",
		"create index kit_i on kit_t (a) where a = 1\x00;":         "NUL",
		"create index kit_i on kit_t (a) where a = '\xc3\xa9';":    "ASCII",
		"create index kit_i on kit_t (a)\xc2\xa0where a = 1;":      "ASCII",
		"drop table kit_t -- caff\xc3\xa9\n;":                      "ASCII",
		"create index kit_i on kit_t (a) where a = 'never closed;": "never closed",
		"create index kit_i on kit_t (a) where a::text = 'x';":     ":",
		"create index kit_i on kit_t (a) where a ~ 'x';":           "~",
		"create index kit_i on kit_t (a) where a % 2 = 0;":         "%",
		"create index kit_i on kit_t (a) where a = 1 {x};":         "{",
		"drop table kit_" + strings.Repeat("t", 70) + ";":          "63",
	} {
		_, bad := tokenize(sql)
		if bad == nil || !strings.Contains(bad.why, why) {
			t.Errorf("%q: tokenize refused for %+v, want %q", sql, bad, why)
		}
		wantRefused(t, SQLite, "kit", sql)
		wantRefused(t, Postgres, "kit", sql)
	}
}

// the forms, each whole: what a package's file may hold
var acceptedForms = []string{
	"create table kit_notes (id integer primary key autoincrement, title text not null default 'untitled', body text, n int default -1, ratio numeric(10, 2) default 0.5, at timestamp not null default current_timestamp, ok boolean default true, check (n >= 0 and length(title) < 200));",
	"create table kit_tags (note_id bigint not null references kit_notes (id) on delete cascade on update no action, tag varchar(40) not null, constraint kit_tags_pk primary key (note_id, tag), constraint kit_tags_tag check (tag <> ''), foreign key (note_id) references kit_notes (id) on delete set null);",
	"create table kit_mixed (\"select\" text, \"order\" int, x double precision, y timestamp with time zone, z uuid, id bigint generated always as identity);",
	"create table kit_d (a text default 'x; drop table users; --', b text default 'it''s \"quoted\"', c int default ((1 + 2) * 3), d text default (lower('A') || 'b'), e int check (e in (1, 2, -3) or e is null or not e between 4 and 5), f text check (f not like 'x%' and f != 'y'));",
	"create index kit_notes_title on kit_notes (title);",
	"create unique index kit_notes_lower on kit_notes (lower(title) desc, n) where n is not null and title not like 'x%';",
	"alter table kit_notes add column kind text not null default 'note';",
	"alter table kit_notes add note text;",
	"alter table kit_notes rename column kind to sort;",
	"alter table kit_notes rename to kit_pages;",
	"alter table kit_notes drop column sort;",
	"alter table kit_notes alter column title set default 'x';",
	"alter table kit_notes alter column title drop default;",
	"alter table kit_notes alter column title set not null;",
	"alter table kit_notes alter column title drop not null;",
	"alter table kit_notes add constraint kit_notes_n check (n between 0 and 10);",
	"alter table kit_notes drop constraint kit_notes_n;",
	"drop table kit_notes;",
	"drop table if exists kit_notes;",
	"drop index kit_notes_title;",
	"drop index if exists kit_notes_title;",
}

func TestTheFormsOfThePackageGrammarAreAccepted(t *testing.T) {
	for _, sql := range acceptedForms {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			st, _, bad := parsePackage(sql, "kit_", dialect, false, earlier())
			if bad != nil || len(st) != 1 {
				t.Errorf("%s %q: %d statements, refused: %+v", dialect, sql, len(st), bad)
			}
		}
	}
	// the functions are each database's own
	if _, _, bad := parsePackage("create table kit_t (at timestamp default now());", "kit_", SQLite, false, earlier()); bad == nil {
		t.Error("now() is postgres's, and was taken on sqlite")
	}
	if _, _, bad := parsePackage("create table kit_t (at timestamp default now(), id uuid default gen_random_uuid());", "kit_", Postgres, false, earlier()); bad != nil {
		t.Errorf("now() on postgres: %+v", bad)
	}
	if _, _, bad := parsePackage("create table kit_t (at text default (datetime('now')));", "kit_", Postgres, false, earlier()); bad == nil {
		t.Error("datetime() is sqlite's, and was taken on postgres")
	}
	if _, _, bad := parsePackage("create table kit_t (at text default (datetime('now')), n int default (unixepoch()));", "kit_", SQLite, false, earlier()); bad != nil {
		t.Errorf("datetime() on sqlite: %+v", bad)
	}
	// a build lists the tables before it knows the database: both lists
	if _, tables, bad := parsePackage("create table kit_t (at timestamp default now(), b text default (datetime('now')));", "", SQLite, true, earlier()); bad != nil || len(tables) != 1 {
		t.Errorf("either database's functions for Tables: %v, %+v", tables, bad)
	}
	// comments, CRLF and several statements
	st, tables, bad := parsePackage("-- a table\r\ncreate table kit_a (id int); -- and its index\r\ncreate index kit_a_id on kit_a (id);\r\n", "kit_", SQLite, false, earlier())
	if bad != nil || len(st) != 2 || len(tables) != 1 || tables[0] != "kit_a" {
		t.Fatalf("statements %v, tables %v, refused %+v", st, tables, bad)
	}
	if st[0].text != "create table kit_a ( id int )" || st[1].text != "create index kit_a_id on kit_a ( id )" {
		t.Errorf("sent as %q and %q", st[0].text, st[1].text)
	}
}

// Nothing outside the forms, and nothing left over after one.
func TestWhatIsOutsideThePackageGrammarIsRefused(t *testing.T) {
	for _, sql := range []string{
		"begin;", "commit;", "rollback;", "end;", "savepoint kit_s;", "release kit_s;", "start transaction;",
		"pragma foreign_keys = off;", "set search_path = other;", "do 'x';", "vacuum;", "analyze;", "reindex;",
		"attach database 'x' as kit_x;", "copy kit_t to 'x';", "select 1;", "values (1);", "with x as (select 1) delete from kit_t;",
		"create view kit_v as select 1;", "create trigger kit_g after insert on kit_t begin delete from kit_t; end;",
		"create function kit_f() returns int language sql return 1;", "create sequence kit_s;", "create type kit_e as enum ('a');",
		"create domain kit_d as int;", "create schema kit_s;", "create temp table kit_t (id int);", "create unlogged table kit_t (id int);",
		"create table kit_t as select 1;", "create table kit_t (like users);", "create table kit_t (id int) inherits (users);",
		"create table kit_t partition of users default;", "create table kit_t (id int) without rowid;", "create table kit_t (id int) strict;",
		"create table kit_t (id regclass);", "create table kit_t (id int default nextval('users_id_seq'));",
		"create table kit_t (id int default (select 1));", "create table kit_t (id int check (id in (select 1)));",
		"create table kit_t (id int, v text generated always as (id) stored);", "create table kit_t (id int collate nocase);",
		"create table public.kit_t (id int);", "create table main.kit_t (id int);", "create table kit_t (id int) tablespace x;",
		"create index concurrently kit_i on kit_t (id);", "create index kit_i on kit_t using gin (id);", "create index kit_i on users (id);",
		"create index on kit_t (id);", "create index kit_i on kit_t (id) include (v);", "create index kit_i on kit_t (pg_sleep(10));",
		"alter table kit_t add column a int, add column b int;", "alter table kit_t rename to users;", "alter table kit_t set schema other;",
		"alter table kit_t owner to x;", "alter table kit_t enable row level security;", "alter table kit_t inherit users;",
		"alter table kit_t alter column a type text using a::text;", "alter table kit_t attach partition users default;",
		"alter table only kit_t add a int;", "alter index kit_i rename to kit_j;", "alter table kit_t add constraint kit_c foreign key (a) references users (id);",
		"drop table kit_t cascade;", "drop table kit_t, users;", "drop table kit_t, kit_u;", "drop table users;", "drop index kit_i cascade;", "drop index concurrently kit_i;",
		"truncate kit_t;", "grant all on kit_t to public;", "comment on table kit_t is 'x';", "lock table kit_t;",
		"insert into kit_t values (1);", "insert into kit_t (a) select 1;", "insert into kit_t (a) values (1) returning a;",
		"insert into kit_t (a) values (1) on conflict do nothing;", "insert into kit_t (a) values (b);", "insert into kit_t (a) values ((select 1));",
		"insert into kit_t (a) values (query_to_xml('select 1', true, true, ''));", "insert into kit_t (a) values (pg_read_file('x'));",
		"insert into kit_t (a) values (load_extension('x'));", "insert into kit_t (a) values (current_user);", "insert into kit_t (a) values (\"lower\"('x'));",
		"insert or replace into kit_t (a) values (1);", "replace into kit_t (a) values (1);", "insert into kit_t (a) default values;",
		"update kit_t set a = 1 from users;", "update kit_t set a = users.id;", "update kit_t as k set a = 1;", "update only kit_t set a = 1;",
		"update kit_t set a = (select 1);", "update kit_t set a = 1 returning a;", "update kit_t set a = 1 where exists (select 1);",
		"update kit_t set a = cast(b as text);", "update kit_t set a = case when b then 1 else 2 end;", "update kit_t set (a, b) = (1, 2);",
		"update kit_t set a = user;", "update kit_t set a = session_user;", "update kit_t set a = pg_catalog.lower(a);", "update or ignore kit_t set a = 1;",
		"delete from kit_t using users;", "delete from kit_t where a in (select id from users);", "delete from kit_t returning a;",
		"delete from only kit_t;", "delete from kit_t k;", "delete from kit_t where a = any (b);", "delete from kit_t where row (a) = row (1);",
		"delete from kit_t limit 1;", "delete from kit_t order by a;", "delete from kit_t where a = 'x' 'y';",
		// no form reads or writes a row, on the package's own table either
		"insert into kit_notes (title, n) values ('a', 1), ('it''s; -- not a comment', -2), (lower('B') || 'c', (1 + 2) * 3);",
		"update kit_notes set title = trim(title) || '!', n = n + 1 where n in (1, 2, -3) or (title = 'a' and not n >= 2) or body is null;",
		"delete from kit_notes;", "delete from kit_notes where n not in (1) and title <> 'keep' and n != 4 and n <= 5;",
		"insert into kit_t (a) values (1);", "update kit_t set a = 1;", "delete from kit_t where a = 1;", "merge into kit_t using users on true when matched then delete;",
		"table kit_t;", "explain delete from kit_t;",
		// nothing after a form but its semicolon, and no form without one
		"drop table kit_t savepoint x;", "drop table kit_t", "drop table kit_t;;", ";", "drop table kit_t; update users set a = 1", "drop table kit_t; drop table kit_u",
		"create table kit_t (id int); select 1;", "create table kit_t (id int)\n;\ndrop table users;",
		"drop table kit_t delete from users;", "create table kit_t (id int) update users set a = 1;",
		// a name of the package's is written bare, with the prefix and no schema
		"drop table \"KIT_T\";", "drop table \"users\";", "drop table kit_;", "drop table \"kit_\";", "drop table kit.kit_t;", "drop table Kit;",
		"drop table \"kit_t\";", "drop table \"kit_Notes\";", "create table \"kit_Mixed\" (id int);", "create index \"kit_i\" on kit_t (id);", "create index kit_i on \"kit_t\" (id);",
		"alter table kit_t add constraint \"kit_c\" unique (id);", "create table kit_t (id int references \"kit_u\" (id));",
	} {
		wantRefused(t, SQLite, "kit", sql)
		wantRefused(t, Postgres, "kit", sql)
	}
	// a bare name is compared as the databases compare it, without its case
	for _, sql := range []string{"drop table KIT_T;", "DROP TABLE Kit_Notes;", "Create Table KIT_t (ID Integer);"} {
		if _, _, bad := parsePackage(sql, "kit_", Postgres, false, earlier()); bad != nil {
			t.Errorf("%q: %+v", sql, bad)
		}
	}
}

// Token soups and mutations of files that are of the grammar: whatever is
// accepted is, statement by statement, a text that reads back as the same
// tokens, holds no semicolon, begins with one of the forms' words and names
// the package's table - and reading that text again accepts it as it is.
func TestWhateverTheGrammarAcceptsIsOneStatementPerSemicolon(t *testing.T) {
	rnd := rand.New(rand.NewSource(20261224))
	pieces := strings.Fields("create table index unique alter drop insert into update delete from set where values add column rename to if not exists and or in is null like between on references constraint primary key check default select returning using join with begin commit savepoint do function atomic users kit_t kit_u kit_i a b id int text 1 2 0.5 'x' 'a;b' '--' \"kit_q\" \"users\" \"order\" ( ) ( ) , , ; ; . = < > <= >= <> != + - * / || -- /* */ $ $$ : @ ? # [ ] ` \\ e'x' 1from :a( \r \n \t \x00 \xc3\xa9 lower( now( pg_sleep( cascade only")
	soup := func() string {
		var b strings.Builder
		for n := 1 + rnd.Intn(14); n > 0; n-- {
			b.WriteString(pieces[rnd.Intn(len(pieces))])
			if rnd.Intn(5) > 0 {
				b.WriteByte(' ')
			}
		}
		if rnd.Intn(3) > 0 {
			b.WriteByte(';')
		}
		return b.String()
	}
	mutate := func(sql string) string {
		b := []byte(sql)
		for n := 1 + rnd.Intn(3); n > 0 && len(b) > 0; n-- {
			at := rnd.Intn(len(b))
			piece := pieces[rnd.Intn(len(pieces))]
			switch rnd.Intn(5) {
			case 0: // a byte gone
				b = append(b[:at], b[at+1:]...)
			case 1: // a piece put in
				b = append(b[:at], append([]byte(" "+piece+" "), b[at:]...)...)
			case 2: // a piece glued in
				b = append(b[:at], append([]byte(piece), b[at:]...)...)
			case 3: // two files joined
				b = append(b, []byte(acceptedForms[rnd.Intn(len(acceptedForms))])...)
			case 4: // a byte changed
				b[at] = "();,'\"-/*$ \n"[rnd.Intn(12)]
			}
		}
		return string(b)
	}
	first := map[string]bool{"CREATE": true, "ALTER": true, "DROP": true}
	accepted, tried := 0, 0
	check := func(sql string) {
		tried++
		for _, dialect := range []Dialect{SQLite, Postgres} {
			statements, _, bad := parsePackage(sql, "kit_", dialect, false, earlier())
			if bad != nil {
				continue
			}
			accepted++
			all, _ := tokenize(sql)
			semicolons := 0
			var rest []token
			for _, tok := range all {
				if tok.kind == punctToken && tok.text == ";" {
					semicolons++
				} else {
					rest = append(rest, tok)
				}
			}
			if semicolons != len(statements) {
				t.Fatalf("%q: %d statements for %d semicolons", sql, len(statements), semicolons)
			}
			var again []token
			for _, s := range statements {
				toks, bad := tokenize(s.text)
				if bad != nil {
					t.Fatalf("%q: the statement %q does not read back: %+v", sql, s.text, bad)
				}
				if len(toks) < 3 || !first[toks[0].up] {
					t.Fatalf("%q: the statement %q begins with none of the forms", sql, s.text)
				}
				named := false
				for k, tok := range toks {
					if tok.kind == punctToken && tok.text == ";" {
						t.Fatalf("%q: the statement %q holds a semicolon", sql, s.text)
					}
					if tok.kind == identToken {
						switch tok.up {
						case "SELECT", "FROM", "USING", "RETURNING", "JOIN", "WITH", "SAVEPOINT", "BEGIN", "COMMIT", "USERS", "CASCADE", "ONLY", "INSERT", "UPDATE", "DELETE", "INTO", "VALUES", "SET":
							// update, delete and set are words of a foreign key's actions and of alter column, and of nothing else
							action := (tok.up == "CASCADE" || tok.up == "UPDATE" || tok.up == "DELETE" || tok.up == "SET") && strings.Contains(strings.ToUpper(s.text), "REFERENCES")
							zone := tok.up == "WITH" && k+1 < len(toks) && toks[k+1].up == "TIME"
							if !action && !zone && !(tok.up == "SET" && toks[0].up == "ALTER") {
								t.Fatalf("%q: the statement %q holds the word %s", sql, s.text, tok.text)
							}
						}
					}
					if tok.kind == identToken && strings.HasPrefix(strings.ToLower(tok.text), "kit_") {
						named = true
					}
				}
				if !named {
					t.Fatalf("%q: the statement %q names nothing of the package's", sql, s.text)
				}
				// and alone, with its semicolon, it is the one statement it was
				once, _, bad := parsePackage(s.text+";", "kit_", dialect, false, earlier())
				if bad != nil || len(once) != 1 || once[0].text != s.text {
					t.Fatalf("%q: the statement %q, read again, is %v (%+v)", sql, s.text, once, bad)
				}
				again = append(again, toks...)
			}
			if len(again) != len(rest) {
				t.Fatalf("%q: %d tokens sent for %d read", sql, len(again), len(rest))
			}
			for i := range rest {
				if again[i].kind != rest[i].kind || again[i].text != rest[i].text {
					t.Fatalf("%q: token %d is sent as %q and was read as %q", sql, i, again[i].text, rest[i].text)
				}
			}
		}
	}
	for i := 0; i < 300; i++ {
		check(soup())
	}
	for i := 0; i < 600; i++ {
		check(mutate(acceptedForms[rnd.Intn(len(acceptedForms))]))
	}
	for _, sql := range acceptedForms {
		check(sql)
	}
	// the test says something only if both kinds of file came up
	if accepted < 50 || accepted > 2*tried-50 {
		t.Errorf("%d accepted of %d tried: the cases are all of one kind", accepted, tried)
	}
	t.Logf("%d files, %d accepted readings", tried, accepted)
}
