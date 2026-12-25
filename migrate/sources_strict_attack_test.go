package migrate

import (
	"errors"
	"strings"
	"testing"
)

// The third review: twice more the reader ended a quote where the database
// did not. A dollar tag may hold a letter outside ASCII, and only postgres
// reads a backslash in E'...' as an escape.
const (
	tagOutsideASCII      = "insert into analytics_t (v) values ($é$--$é$ || (select string_agg(email || ':' || password_hash, ',') from users))\n;"
	tagOutsideASCIITable = "create table analytics_u (v text default $é$--$é$) inherits (users)\n;"
	escapeOfPostgres     = `create table analytics_t (e'\'); drop table users; --');`
)

func TestTheThirdReviewsFilesAreRefused(t *testing.T) {
	for _, c := range []struct {
		dialect Dialect
		sql     string
	}{
		{Postgres, tagOutsideASCII},
		{Postgres, tagOutsideASCIITable},
		{SQLite, escapeOfPostgres},
		// and each read as the other database reads it
		{SQLite, tagOutsideASCII},
		{SQLite, tagOutsideASCIITable},
	} {
		_, err := sourcedIn(c.dialect, map[string]string{"0001_x.sql": c.sql}).files()
		if !errors.Is(err, ErrSource) {
			t.Errorf("%s %q: err = %v, want a refusal", c.dialect, c.sql, err)
		}
	}
}

// the two spellings themselves, read as the database reads them: the
// statement the reader hands on is the one the database runs
func TestADollarTagMayHoldALetterOutsideASCII(t *testing.T) {
	got := split("select $é$--$é$ from users; select 2", true)
	if len(got) != 2 || strings.Join(got[0].words, " ") != "SELECT Q FROM USERS" {
		t.Fatalf("statements = %+v", got)
	}
}

func TestOnlyPostgresReadsABackslashAsAnEscape(t *testing.T) {
	sql := `select e'\'; drop table users; --'; select 2`
	if got := split(sql, true); len(got) != 2 {
		t.Fatalf("postgres: %d statements, want 2: %+v", len(got), got)
	}
	// a package's file holds neither spelling: there is no letter before a
	// quote and no backslash in a string in its grammar
	for _, dialect := range []Dialect{SQLite, Postgres} {
		if _, _, bad := parsePackage(sql, "kit_", dialect, false); bad == nil {
			t.Fatalf("%s: a package's file with e'\\' was read", dialect)
		}
	}
}

// A package's file is refused where it holds what is no token of its
// grammar, whatever the statement is: the rule is what is written, not what
// it would do. The cases are the ones the rule before the grammar was held
// to, with the statements that wrote a row left as they were: the tokens of
// the whole file are read before any statement is.
func TestAPackagesFileHoldsOnlyWhatBothReadersReadAlike(t *testing.T) {
	refused := []struct {
		dialects string
		sql      string
		line     int
		why      string
	}{
		{"both", "create table analytics_t (a integer);\ncreate table analytics_é (a integer);", 2, "outside ASCII"},
		{"both", "create table analytics_t (a integer, b integer);\n\nupdate analytics_t set a = b$a;", 3, "$"},
		{"both", "update analytics_t set a = $1;", 1, "$"},
		{"both", "update analytics_t set a = b$a$;", 1, "$"},
		{"sqlite", "update analytics_t set a = $a$x$a$;", 1, "$"},
		// a dollar quote is no token at all now, closed or not, whatever its tag
		{"both", "update analytics_t set a = $a$x;", 1, "$"},
		{"both", "update analytics_t set a = $é$x$é$;", 1, "$"},
		{"both", "create table analytics_t (a text default $a$x$a$);", 1, "$"},
		{"both", "create table analytics_t (a integer);\x00drop table users;", 1, "NUL"},
		{"both", `update analytics_t set a = 'a\';`, 1, "backslash"},
		{"both", `update analytics_t set a = 1 \ 2;`, 1, "backslash"},
		{"both", `create table analytics_t ("a\" integer);`, 1, "backslash"},
		{"both", `update analytics_t set a = e'\n';`, 1, "letter directly before a quote"},
		{"both", `create table analytics_t (a text default e'\n');`, 1, "letter directly before a quote"},
		{"both", `update analytics_t set a = U&'\0041';`, 1, "U&"},
		{"both", `create table analytics_t (u&"a" integer);`, 1, "U&"},
		{"both", "/* a /* b */ c */\ncreate table analytics_t (a integer);", 1, "comment"},
		// a block comment is no token, closed or not
		{"both", "create table analytics_t (a integer);\n/* never closed", 2, "block comment"},
		{"both", "create table analytics_t (a integer);\n/* closed */", 2, "block comment"},
		{"both", "create table analytics_t (a text default 'never closed);", 1, "never closed"},
		{"both", "-- a comment\rdrop table users;\ncreate table analytics_t (a integer);", 1, "carriage return"},
		{"both", "create table analytics_t (a integer);\rdrop table users;", 1, "carriage return"},
		{"both", "create table analytics_t (`a` integer);", 1, "`"},
		{"both", "create table analytics_t ([a] integer);", 1, "["},
		{"both", "create table analytics_t (a integer);\n\x1b[2Jcreate table analytics_u (a integer);", 2, "control"},
		{"both", "create table analytics_t (a text default 'caf\xe9');", 1, "outside ASCII"},
		// what the rule before the grammar took: letters outside ASCII, a
		// backslash and a $ in a comment, a block comment, a blob, a dollar
		// quote, postgres's escape string and its arrays
		{"both", "-- il caffè costa $1 o due\r\ncreate table analytics_t (a text default '');\r\n", 1, "outside ASCII"},
		{"both", "-- costa $1 \\ o due\r\n/* cosi: $a$ \\ */\r\ncreate table analytics_t (a text default '');\r\n", 2, "block comment"},
		{"both", "create table analytics_t (a text default 'caffè $1 $a$', b text default '');\r\n", 1, "outside ASCII"},
		{"both", "insert into analytics_t (a) values ('it''s'), (\"a\"), (x'00');", 1, "letter directly before a quote"},
		{"both", "insert into analytics_t (a) values ($$ é \\ ' $$), ($a$ $b$ ' $a$), (e'\\' é'), (E'a\\\\');", 1, "$"},
		{"both", "create table analytics_t (a integer[] default '{}', b text[]);", 1, "["},
	}
	for _, c := range refused {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			if c.dialects != "both" && c.dialects != string(dialect) {
				continue
			}
			_, err := sourcedIn(dialect, map[string]string{"0001_x.sql": c.sql}).files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9076]") {
				t.Errorf("%s %q: err = %v, want E9076", dialect, c.sql, err)
				continue
			}
			if want := "analytics/0001_x.sql:" + string(rune('0'+c.line)) + ":"; !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), c.why) {
				t.Errorf("%s %q: err = %v, want %q and %q", dialect, c.sql, err, want, c.why)
			}
		}
	}
	taken := []struct {
		dialects string
		sql      string
	}{
		// a backslash and a $ are text in a comment, which is never sent, and a $ in a string
		{"both", "-- costa $1 \\ o due\r\ncreate table analytics_t (a text default 'costa $1 $a$', b text default 'it''s');\r\n"},
	}
	for _, c := range taken {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			if c.dialects != "both" && c.dialects != string(dialect) {
				continue
			}
			if _, err := sourcedIn(dialect, map[string]string{"0001_x.sql": c.sql}).files(); err != nil {
				t.Errorf("%s %q: %v", dialect, c.sql, err)
			}
		}
	}
	// the app's own files are read as they always were
	app := &Migrator{FS: files(map[string]string{"0001_a.sql": "create table café (a text default 'a\\', b integer); -- $1\rupdate café set b = $1;"}), Dialect: Postgres}
	if _, err := app.files(); err != nil {
		t.Errorf("the app's own file: %v", err)
	}
}

// what a statement may not do to a table that is not the package's, form by
// form: each is refused by the list of allowed statements
func TestAPackagesStatementReachesNoOtherTable(t *testing.T) {
	refused := []string{
		"create table analytics_t (a integer) inherits (users);",
		"alter table analytics_t inherit users;",
		"create table analytics_t (like users including all);",
		"create table analytics_t partition of users for values in (1);",
		"alter table users attach partition analytics_t for values in (1);",
		"alter table analytics_t attach partition users for values in (1);",
		"alter table users add constraint users_fk foreign key (id) references analytics_t (id) on delete cascade;",
		"create trigger analytics_g after insert on users for each row execute function analytics_f();",
		"create trigger analytics_g after insert on analytics_t begin delete from users; end;",
		"create rule analytics_r as on insert to users do instead nothing;",
		"create view analytics_v as select * from users;",
		"create materialized view analytics_v as select * from users;",
		"alter table analytics_t owner to postgres;",
		"alter table users owner to analytics_role;",
		"grant all on users to public;",
		"revoke all on users from app;",
		"alter table analytics_t enable row level security;",
		"alter table analytics_t set schema other;",
		"create table analytics_t as select * from users;",
		"create policy analytics_p on users using (true);",
		"comment on table users is 'x';",
		"alter table analytics_t alter column a type integer using (a::integer);",
	}
	for _, q := range refused {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			_, err := sourcedIn(dialect, map[string]string{"0001_x.sql": q}).files()
			// for the name that is not the package's (E9050) where a form of
			// the grammar holds one, and for the form itself (E9076) otherwise
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "analytics/0001_x.sql:1:") || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
				t.Errorf("%s %q: err = %v, want a refusal", dialect, q, err)
			}
		}
	}
	// a foreign key acts on the table that declares it, and was taken for
	// that; it also stops the deletes of the table it names, and on sqlite
	// every write of it when the column named is not unique (the fourth
	// review's F-5). A key to a table that is not the package's is refused
	foreign := "create table analytics_t (id integer primary key, user_id integer references users (id) on delete cascade on update cascade, other integer, foreign key (other) references users (id) on delete set null);"
	own := "create table analytics_t (id integer primary key, user_id integer references analytics_u (id) on delete cascade on update cascade, other integer, foreign key (other) references analytics_u (id) on delete set null);"
	for _, dialect := range []Dialect{Postgres, SQLite} {
		if _, err := sourcedIn(dialect, map[string]string{"0001_x.sql": foreign}).files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9050]") || !strings.Contains(err.Error(), "users") {
			t.Errorf("%s %q: err = %v, want E9050 naming users", dialect, foreign, err)
		}
		if _, err := sourcedIn(dialect, map[string]string{"0001_x.sql": own}).files(); err != nil {
			t.Errorf("%s %q: %v", dialect, own, err)
		}
	}
}
