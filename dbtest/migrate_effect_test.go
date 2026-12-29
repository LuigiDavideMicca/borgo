package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// Under a gate the app's file goes to sqlite a statement at a time, and each
// statement's effect is held against its kind. An ordinary migration does
// nothing its statements do not say: every kind of statement a migration is
// made of passes, with the same result as the file sent whole.
func TestAnOrdinaryMigrationPassesTheEffectCheck(t *testing.T) {
	const ack = "-- borgo: destructive, a test\n-- borgo: blocking, a test\n-- borgo: incompatible, a test\n-- borgo: unknown, a test\n"
	statements := []string{
		`create table author (id integer primary key autoincrement, name text not null, mail text unique)`,
		`create table book (id integer primary key, author_id integer references author(id) on delete cascade, title text, old text, n integer default 0)`,
		`create index book_author on book (author_id)`,
		`create unique index if not exists book_title on book (title)`,
		`create view titles as select title from book`,
		`insert into author (name, mail) values ('a', 'a@x'), ('b', 'b@x')`,
		`insert into book (author_id, title, old) values (1, 'one', 'o'), (2, 'two', 'p')`,
		"create trigger book_n after insert on book begin\n  update book set n = n + 1 where id = new.id;\n  select case when new.n > 3 then 1 else 2 end;\nend",
		`create trigger book_when after update on book when (new.n>5)begin delete from book where id = -1; end`,
		`insert into book (author_id, title) values (1, 'three')`,
		`with more(t) as (select 'four' union all select 'five') insert into book (author_id, title) select 2, t from more`,
		`update book set old = 'q' where id = 1`,
		`delete from book where title = 'five'`,
		`insert or replace into author (id, name, mail) values (2, 'b2', 'b@x')`,
		`alter table book add column pages integer default 1`,
		`alter table book rename column old to former`,
		`alter table book rename to volume`,
		`alter table volume drop column former`,
		`alter table "volume" add note text`,
		`create table copy as select * from volume`,
		`create temp table scratch (a integer)`,
		`insert into scratch values (1)`,
		`drop table scratch`,
		`select count(*) from volume`,
		`pragma user_version = 7`,
		`analyze`,
		`reindex`,
		`drop view titles`,
		`drop trigger book_when`,
		`drop index book_title`,
		// sqlite's own way to change a table: a new one, the rows, the name
		`create table volume_new (id integer primary key, author_id integer, title text)`,
		`insert into volume_new select id, author_id, title from volume`,
		`drop table volume`,
		`alter table volume_new rename to volume`,
		`drop table if exists nothing_by_this_name`,
		`drop table author`,
		`create table "odd; name" ("a;b" text default ';')`,
		`drop table "odd; name"`,
	}
	virtual := []string{
		`create virtual table ft using fts5(body)`,
		`insert into ft (body) values ('some words')`,
		`drop table ft`,
	}
	run := func(t *testing.T, list []string, gate []migrate.Class) string {
		db := sqliteBackend.open(t)
		defer db.Close()
		body := ""
		for _, s := range list {
			body += ack + s + ";\n\n"
		}
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": body}), Dialect: migrate.SQLite, Gate: gate}
		if _, err := m.Up(context.Background()); err != nil {
			t.Fatalf("up with gate %v: %v", gate, err)
		}
		rows, err := db.Query(`select type || ' ' || name || ' ' || coalesce(sql, '') from sqlite_master order by 1`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var s string
			rows.Scan(&s)
			out = append(out, s)
		}
		var n int
		db.QueryRow(`select count(*) from volume`).Scan(&n)
		return strings.Join(out, "\n") + "\nrows " + string(rune('0'+n))
	}
	all := []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}
	whole, checked := run(t, statements, nil), run(t, statements, all)
	if whole != checked {
		t.Errorf("sent whole and sent a statement at a time, the database is not the same:\n%s\n---\n%s", whole, checked)
	}
	if !strings.Contains(checked, "rows 4") {
		t.Errorf("the rows: %s", checked)
	}
	t.Run("a virtual table", func(t *testing.T) {
		db := sqliteBackend.open(t)
		if _, err := db.Exec(`create virtual table probe using fts5(body)`); err != nil {
			db.Close()
			t.Skipf("this sqlite has no fts5: %v", err)
		}
		db.Close()
		run(t, append([]string{`create table volume (id integer)`}, virtual...), all)
	})
}

// What a statement of its kind does not do is refused whatever the reader
// read: here the text is read rightly, and it is the statement itself that
// reaches past its kind - an UPDATE that rewrites the schema's own table.
func TestTheEffectCheckRefusesAStatementThatReachesPastItsKind(t *testing.T) {
	const ack = "-- borgo: destructive, a test\n-- borgo: blocking, a test\n-- borgo: incompatible, a test\n-- borgo: unknown, a test\n"
	db := sqliteBackend.open(t)
	defer db.Close()
	if _, err := db.Exec(`create table v1 (a integer); insert into v1 values (1)`); err != nil {
		t.Fatal(err)
	}
	body := ack + "pragma writable_schema = 1;\n" + ack + "update sqlite_master set name = 'vx', tbl_name = 'vx', sql = 'create table vx (a integer)' where name = 'v1';\n"
	fsys := files(map[string]string{"0001_x.sql": body})
	m := &migrate.Migrator{DB: db, FS: fsys, Dialect: migrate.SQLite, Gate: []migrate.Class{migrate.Destructive}}
	_, err := m.Up(context.Background())
	if !errors.Is(err, migrate.ErrEffect) {
		t.Fatalf("up said %v, want ErrEffect", err)
	}
	for _, want := range []string{"0001_x.sql", "line 10", "table v1", "rolled back", "BORGO_E9082"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("the refusal does not say %q: %v", want, err)
		}
	}
	var n int
	if err := db.QueryRow(`select count(*) from v1`).Scan(&n); err != nil || n != 1 {
		t.Errorf("v1 after the refusal: %d rows, %v", n, err)
	}
	// the schema's number set by hand: the check counts by it
	var cookie int
	db.QueryRow(`pragma schema_version`).Scan(&cookie)
	m = &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": ack + fmt.Sprintf("pragma schema_version = %d;\n", cookie+7)}), Dialect: migrate.SQLite, Gate: []migrate.Class{migrate.Destructive}}
	if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrEffect) || !strings.Contains(err.Error(), "changed the schema 7 times") {
		t.Errorf("a schema_version set by hand: %v", err)
	}
	// with no gate the file is the app's business, and is sent as it always was
	m = &migrate.Migrator{DB: db, FS: fsys, Dialect: migrate.SQLite}
	if _, err := m.Up(context.Background()); errors.Is(err, migrate.ErrEffect) {
		t.Errorf("with no gate: %v", err)
	}
}

// The third review's sqlite texts (note 42, R2, R3, R8) through a gate on all
// four classes, on the engine: the ones that hid a statement are refused by
// the gate under every acknowledgment and leave the tables as they were, and
// the trigger whose BEGIN stands against a parenthesis is applied.
func TestTheThirdReviewsSQLiteTextsThroughTheGate(t *testing.T) {
	const acks = "-- borgo: unknown, a reason of words\n-- borgo: incompatible, a reason of words\n-- borgo: destructive, a reason of words\n"
	all := []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}
	open := func(t *testing.T) *sql.DB {
		db := sqliteBackend.open(t)
		if _, err := db.Exec(`create table t (a integer); create table u (a); create table v1 (a integer); insert into v1 values (1); create table v2 (a integer); insert into v2 values (1);`); err != nil {
			t.Fatal(err)
		}
		return db
	}
	intact := func(t *testing.T, db *sql.DB, name string) {
		for _, v := range []string{"v1", "v2"} {
			var n int
			if err := db.QueryRow(`select count(*) from ` + v).Scan(&n); err != nil || n != 1 {
				t.Errorf("%s: %s is gone or empty (%v)", name, v, err)
			}
		}
	}
	for _, c := range []struct{ name, sql string }{
		{"R2 a vertical tab after END", "create trigger tr after insert on t begin select 1; end \v; drop table v1; delete from v2"},
		{"R2 a tab and a vertical tab", "create trigger tr after insert on t begin select 1; end\t\v; drop table v1"},
		{"R2 a vertical tab in DROP", "drop \vtable v1"},
		{"R2 a vertical tab in a condition", "delete from v1 where \v1"},
		{"R3 a variable that holds a quote", `insert into u values ($a(';));drop table v1;--')`},
		{"R3 a variable with ::", `insert into u values ($a::b(';));delete from v1;--')`},
		{"R3 variables, then a DROP", "select :a, @b, ?1; drop table v1"},
	} {
		db := open(t)
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": acks + c.sql}), Dialect: migrate.SQLite, Gate: all}
		if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrGate) {
			t.Errorf("%s: up said %v, want the gate's refusal", c.name, err)
		}
		intact(t, db, c.name)
		db.Close()
	}
	db := open(t)
	defer db.Close()
	m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": acks + "create trigger tr after insert on t when (new.a>0)begin delete from v2 where a = 7; end;\ninsert into t values (1);\ncreate table z (a integer);"}), Dialect: migrate.SQLite, Gate: all}
	if _, err := m.Up(context.Background()); err != nil {
		t.Errorf("R8: a trigger whose BEGIN stands against a parenthesis: %v", err)
	}
	intact(t, db, "R8")
}
