package dbtest

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The fourth review's set-up (note 45) for its sqlite texts: something to
// lose of every kind - rows, a column's values, an index, a view, a trigger,
// and a real table whose name begins like a virtual one's own tables.
const fourthSetup = `create table users (id integer primary key, name text, secret text);
insert into users values (1,'a','s1'),(2,'b','s2'),(3,'c','s3');
create table log (id integer primary key, m text);
create table t (a integer, e text);
create table zz (e text); insert into zz values ('x');
create table v1 (a integer); insert into v1 values (1);
create table v2 (a integer); create index v2_a on v2 (a); insert into v2 values (1),(2);
create view vw as select a from v1;
create trigger keep after insert on t begin select 1; end;
create table x_archive (a); insert into x_archive values (1);`

// what the set-up leaves, as fourthRun says it
const fourthIntact = "users=3 secrets=s1,s2,s3 v1=1 v2=2 zz=1 log=0 xa=1 recorded=0 objs=[trigger:keep view:vw] temp=[]"

const fourthAck = "-- borgo: destructive, a test of it\n-- borgo: blocking, a test of it\n-- borgo: incompatible, a test of it\n-- borgo: unknown, a test of it\n"

var allFour = []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}

// fourthRun applies the files to a new database that has the set-up, on one
// connection - a temporary object is the connection's -, and says what is
// left
func fourthRun(t *testing.T, fs map[string]string, gate []migrate.Class) (error, string) {
	t.Helper()
	db := sqliteBackend.open(t)
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(fourthSetup); err != nil {
		t.Fatalf("setup: %v", err)
	}
	m := &migrate.Migrator{DB: db, FS: files(fs), Dialect: migrate.SQLite, Gate: gate}
	_, err := m.Up(context.Background())
	return err, fourthLeft(db)
}

func fourthLeft(db *sql.DB) string {
	one := func(q string) string {
		var s any
		if e := db.QueryRow(q).Scan(&s); e != nil {
			return "ERR(" + e.Error() + ")"
		}
		return fmt.Sprint(s)
	}
	list := func(q string) []string {
		out := []string{}
		rows, err := db.Query(q)
		if err != nil {
			return []string{"ERR(" + err.Error() + ")"}
		}
		defer rows.Close()
		for rows.Next() {
			var s string
			rows.Scan(&s)
			out = append(out, s)
		}
		sort.Strings(out)
		return out
	}
	recorded := one(`select count(*) from schema_migrations`)
	if strings.HasPrefix(recorded, "ERR") {
		// refused before the table of migrations was made
		recorded = "0"
	}
	return fmt.Sprintf("users=%s secrets=%s v1=%s v2=%s zz=%s log=%s xa=%s recorded=%s objs=%v temp=%v",
		one(`select count(*) from users`), one(`select coalesce(group_concat(secret),'NULL') from users`), one(`select count(*) from v1`), one(`select count(*) from v2`),
		one(`select count(*) from zz`), one(`select count(*) from log`), one(`select count(*) from x_archive`), recorded,
		list(`select type||':'||name from sqlite_master where name not like 'sqlite_%' and name not in ('users','log','t','zz','v1','v2','v2_a','x_archive','schema_migrations')`),
		list(`select type||':'||name from sqlite_temp_master`))
}

// The fourth review's legal migrations: what real sqlite migrations are made
// of, each statement under all four acknowledgments. Under a gate each is
// sent a statement at a time and held against its kind, and every one that
// applies with no gate applies under one: the effect check refuses nothing
// that is legal. (Two of them, a rename of an FTS5 table and of an rtree
// table, were refused.)
func TestEveryLegalMigrationOfTheFourthReviewPassesTheEffectCheck(t *testing.T) {
	seed := "insert into big (a) values (0)"
	for i := 1; i < 3000; i++ {
		seed += fmt.Sprintf(",(%d)", i)
	}
	cases := []struct {
		name string
		list []string
		pre  string // first line of the file
	}{
		{"01 fts5 rename", []string{`create virtual table ft using fts5(body)`, `insert into ft(body) values ('a')`, `alter table ft rename to ft2`}, ""},
		{"02 rtree rename", []string{`create virtual table rt using rtree(id, minx, maxx)`, `insert into rt values (1, 0, 1)`, `alter table rt rename to rt2`}, ""},
		{"03 fts5 external content", []string{`create table docs (id integer primary key, body text)`, `create virtual table docs_fts using fts5(body, content='docs', content_rowid='id')`,
			"create trigger docs_ai after insert on docs begin insert into docs_fts(rowid, body) values (new.id, new.body); end", `insert into docs (body) values ('hello world')`,
			`insert into docs_fts(docs_fts) values ('rebuild')`, `insert into docs_fts(docs_fts) values ('optimize')`, `delete from docs_fts where rowid = 1`, `drop table docs_fts`}, ""},
		{"04 autoincrement rename and drop", []string{`create table au (id integer primary key autoincrement, n text unique)`, `insert into au (n) values ('x'),('y')`, `alter table au rename to au2`, `insert into au2 (n) values ('z')`, `drop table au2`}, ""},
		{"05 analyze twice, optimize, reindex", []string{`analyze`, `analyze`, `pragma optimize`, `reindex`, `analyze users`, `drop table sqlite_stat1`}, ""},
		{"06 vacuum outside", []string{`vacuum`}, "-- outside a transaction\n"},
		{"07 rebuild with a view kept", []string{`pragma legacy_alter_table = on`, `create table v1_new (a integer, b text)`, `insert into v1_new (a) select a from v1`, `drop table v1`, `alter table v1_new rename to v1`, `pragma legacy_alter_table = off`}, ""},
		{"08 without rowid, generated, strict, partial and expression index", []string{`create table wr (a text primary key, b integer, c integer generated always as (b * 2) stored) without rowid`, `create table st (a integer, b text) strict`,
			`create index wr_b on wr (b) where b > 0`, `create index st_l on st (lower(b))`, `insert into wr (a, b) values ('k', 2)`, `alter table st add column c integer`, `alter table wr add column d text`, `alter table wr add column g integer generated always as (b + 1) virtual`}, ""},
		{"09 upsert, or ignore, replace, update from, returning", []string{`insert into users (id, name) values (1, 'z') on conflict (id) do update set name = excluded.name`, `insert or ignore into users (id) values (1)`, `replace into users (id, name) values (2, 'r')`,
			`update users set name = v1.a from v1 where users.id = v1.a`, `insert into log (m) select name from users`, `with w as (select 1 as a) update users set name = 'w' where id in (select a from w)`, `delete from log where id = 1 returning id`, `insert into log default values`}, ""},
		{"10 big seed", []string{`create table big (a integer)`, seed, `create index big_a on big (a)`}, ""},
		{"11 add column on odd texts", []string{"create table odd (a integer, -- a comment\n b text /* c */ , primary key (a) )", `alter table odd add column c integer default 0`, `create table ctas as select * from users`, `alter table ctas add column q`, `create table "a b" ("c d" text)`, `alter table "a b" add column "e f" integer not null default 1`, `alter table odd add column "drop" text`, `alter table odd add "rename" text`}, ""},
		{"12 rename column used by index, view, trigger", []string{`create index users_name on users (name)`, `create view un as select name from users`, `create trigger ut after update of name on users begin select new.name; end`, `alter table users rename column name to full_name`, `alter table users rename secret to hidden`}, ""},
		{"13 drop column", []string{`alter table users drop column secret`, `alter table users drop name`}, ""},
		{"14 drops", []string{`create trigger v2t after insert on v2 begin select 1; end`, `create trigger vwt instead of insert on vw begin select 1; end`, `DROP TABLE V2`, `drop view vw`, `drop index if exists nothing`, `drop trigger if exists keep`, `drop table if exists main.x_archive`}, ""},
		{"15 temp things", []string{`create temp table scratch (a integer)`, `create index temp.scratch_a on scratch (a)`, `insert into scratch values (1)`, `create temp view sv as select * from scratch`, `create temp trigger st after insert on scratch begin select 1; end`, `drop table scratch`}, ""},
		{"16 pragmas", []string{`pragma user_version = 3`, `pragma foreign_keys = off`, `pragma defer_foreign_keys = on`, `pragma case_sensitive_like = on`}, ""},
		{"17 rename with schema name and quotes", []string{`alter table main.users rename to people`, `alter table people rename to "Users 2"`, `alter table "Users 2" rename to users`, `alter table v2 rename to "add"`, `alter table "add" rename to "drop"`, `alter table "drop" add column c`}, ""},
		{"18 rename a table with autoindex, index, trigger, view", []string{`create table r1 (a integer primary key, b text unique, c text, unique (c))`, `create index r1_c on r1 (c)`, `create trigger r1_t after insert on r1 begin select 1; end`, `create view r1_v as select b from r1`, `alter table r1 rename to r2`}, ""},
		{"19 if not exists on what exists", []string{`create table if not exists users (id integer)`, `create index if not exists v2_a on v2 (a)`, `create view if not exists vw as select 1`, `create trigger if not exists keep after insert on t begin select 1; end`}, ""},
		{"20 select, explain, values", []string{`select count(*) from users`, `explain select 1`, `values (1)`, `explain query plan select * from users`}, ""},
		{"21 trigger with case, fired", []string{"create trigger lt after insert on log begin\n update log set m = case when new.m is null then 'n' else new.m end where id = new.id;\nend", `insert into log (m) values (null)`}, ""},
		{"22 form feed and CRLF between statements", []string{"create table ff (a integer)\f", "insert into ff values (1)\r\n", "/* c */ alter table ff add column b"}, ""},
		{"23 fts5 with rank config and delete all", []string{`create virtual table f2 using fts5(a, b, tokenize = 'porter unicode61')`, `insert into f2 values ('x', 'y')`, `insert into f2(f2, rank) values ('rank', 'bm25(10.0, 5.0)')`, `insert into f2(f2) values ('delete-all')`, `drop table f2`}, ""},
		{"24 rename column named to, table named to", []string{`create table tt ("to" text, b text)`, `alter table tt rename "to" to c`, `alter table tt rename to "to"`, `alter table "to" add column d`, `drop table "to"`}, ""},
		{"25 create table as, first autoincrement, sqlite_sequence", []string{`create table c1 as select id, name from users where id > 1`, `create table a1 (id integer primary key autoincrement)`, `insert into a1 default values`, `update sqlite_sequence set seq = 100 where name = 'a1'`, `delete from sqlite_sequence where name = 'a1'`}, ""},
		{"26 vacuum outside after other statements", []string{`create table va (a)`, `insert into va values (1)`, `vacuum`, `pragma wal_checkpoint(truncate)`}, "-- outside a transaction\n"},
		{"27 rtree and fts5 dropped beside a table with their prefix", []string{`create virtual table x using fts5(body)`, `drop table x`}, ""},
		{"28 statement after empty ones", []string{`;`, `create table e1 (a)`, `;`}, ""},
		{"14b drops", []string{`create trigger v2t after insert on v2 begin select 1; end`, `create trigger vwt instead of insert on vw begin select 1; end`, `DROP TABLE V2`, `drop view vw`, `drop index if exists nope`, `drop trigger if exists keep`, `drop table if exists main.x_archive`}, ""},
		{"23b contentless fts5, rank, delete-all", []string{`create virtual table f2 using fts5(a, b, content='', tokenize = 'porter unicode61')`, `insert into f2 (rowid, a, b) values (1, 'x', 'y')`, `insert into f2(f2, rank) values ('rank', 'bm25(10.0, 5.0)')`, `insert into f2(f2) values ('delete-all')`, `drop table f2`}, ""},
		{"29 analyze, then drop an analyzed table", []string{`analyze`, `drop table v2`, `drop table users`}, ""},
		{"30 fts4 create, insert, drop", []string{`create virtual table f3 using fts4(body)`, `insert into f3 (body) values ('a')`, `drop table f3`}, ""},
		{"31 fts4 rename", []string{`create virtual table f3 using fts4(body)`, `alter table f3 rename to f4`}, ""},
		{"32 virtual if not exists twice, drop if exists of none", []string{`create virtual table if not exists ft using fts5(body)`, `create virtual table if not exists ft using fts5(body)`, `drop table if exists nope`, `drop table ft`}, ""},
		{"33 fts5 trigram and vocab", []string{`create virtual table ft using fts5(body, tokenize = 'trigram')`, `create virtual table ftv using fts5vocab(ft, 'row')`, `drop table ftv`, `drop table ft`}, ""},
		{"34 rename a table another table's trigger and a view name", []string{`create trigger lt after insert on log begin insert into v1 values (1); end`, `alter table v1 rename to v1b`}, ""},
		// not the review's: a virtual table written and then read, dropped
		// and renamed in the same file - fts5 keeps what was written in
		// memory until something makes it write
		{"35 fts5 written, then other statements, a read, a rename", []string{`create virtual table ft using fts5(body)`, `insert into ft (body) values ('a b c'), ('d e f')`, `create table after_ft (a)`, `select count(*) from ft where ft match 'a'`, `insert into ft (body) values ('g')`, `alter table users add column q`, `insert into ft (body) values ('h')`, `pragma user_version = 2`, `insert into ft (body) values ('i')`, `alter table ft rename to ft2`, `insert into ft2 (body) values ('j')`, `drop table ft2`}, ""},
		{"36 rtree and geopoly written, read, renamed, dropped", []string{`create virtual table rt using rtree(id, minx, maxx)`, `insert into rt values (1, 0, 1), (2, 3, 4)`, `select count(*) from rt where minx > 0`, `alter table rt rename to rt2`, `insert into rt2 values (3, 0, 1)`, `drop table rt2`, `create virtual table gp using geopoly(a)`, `insert into gp (_shape) values ('[[0,0],[1,0],[1,1],[0,0]]')`, `alter table gp rename to gp2`, `drop table gp2`}, ""},
	}
	ran := 0
	for _, c := range cases {
		body, plain := c.pre, c.pre
		for _, s := range c.list {
			body += fourthAck + s + ";\n\n"
			plain += s + ";\n\n"
		}
		ungated, want := fourthRun(t, map[string]string{"0001_x.sql": plain}, nil)
		if ungated != nil {
			// this build of sqlite does not have it (fts4)
			t.Logf("%s: not applied with no gate either: %v", c.name, ungated)
			continue
		}
		ran++
		for _, gate := range [][]migrate.Class{{migrate.Destructive}, allFour} {
			err, left := fourthRun(t, map[string]string{"0001_x.sql": body}, gate)
			if err != nil {
				t.Errorf("%s: applies with no gate and is refused under %v: %v", c.name, gate, err)
			} else if left != want {
				t.Errorf("%s: under %v the database is not what it is with no gate:\n%s\n%s", c.name, gate, left, want)
			}
		}
	}
	if ran < 32 {
		t.Errorf("%d legal migrations ran, want the review's 32", ran)
	}
}
