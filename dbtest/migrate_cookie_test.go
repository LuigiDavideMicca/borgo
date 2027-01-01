package dbtest

import (
	"context"
	"testing"
)

// What the effect check of a gated sqlite migration stands on (see
// migrate/effects.go), measured on the driver the tests run with: sqlite
// adds one to a schema's cookie (PRAGMA schema_version) for each statement
// that changes that schema and none for any other, and total_changes()
// counts no row for a statement that changes a schema. A driver or an sqlite
// that moves either differently must fail here, loudly, before it makes the
// check refuse a legal migration or pass a hidden statement.
func TestTheSchemaCookieMovesOncePerStatement(t *testing.T) {
	db := sqliteBackend.open(t)
	db.SetMaxOpenConns(1)
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	read := func() (rows, cookie, temp int64) {
		t.Helper()
		for q, into := range map[string]*int64{`select total_changes()`: &rows, `PRAGMA main.schema_version`: &cookie, `PRAGMA temp.schema_version`: &temp} {
			if err := conn.QueryRowContext(ctx, q).Scan(into); err != nil {
				t.Fatalf("%s: %v", q, err)
			}
		}
		return
	}
	const any = -1
	for _, c := range []struct {
		sql                string
		cookie, temp, rows int64
	}{
		{`BEGIN IMMEDIATE`, 0, 0, 0},
		{`create table a (x integer primary key, y text, z text)`, 1, 0, 0},
		{`create table au (id integer primary key autoincrement, n text unique)`, 1, 0, 0},
		{`insert into a (y) values ('1'), ('2')`, 0, 0, 2},
		{`create table b as select * from a`, 1, 0, 0},
		{`create index a_y on a (y)`, 1, 0, 0},
		{`create unique index if not exists a_y on a (y)`, 0, 0, 0},
		{`create table if not exists a (q)`, 0, 0, 0},
		{`create view v as select * from a`, 1, 0, 0},
		{`create trigger tr after insert on a begin select 1; end`, 1, 0, 0},
		{`alter table a add column w integer`, 1, 0, 0},
		{`alter table a drop column w`, 1, 0, 0},
		{`alter table a rename column z to zz`, 1, 0, 0},
		{`alter table a rename to a2`, 1, 0, 0},
		{`alter table au rename to au2`, 1, 0, 0},
		{`drop table au2`, 1, 0, 0},
		// with its index, its trigger, and the view that reads it left behind
		{`drop table a2`, 1, 0, 0},
		{`drop view v`, 1, 0, 0},
		{`drop table if exists nope`, 0, 0, 0},
		{`analyze`, 1, 0, 0},
		{`analyze`, 0, 0, 0},
		{`reindex`, 0, 0, 0},
		{`pragma optimize`, 0, 0, 0},
		{`pragma user_version = 3`, 0, 0, 0},
		{`select count(*) from b`, 0, 0, 0},
		{`insert into b (y) values ('q')`, 0, 0, 1},
		{`update b set y = 'r'`, 0, 0, 3},
		{`delete from b where x = 1`, 0, 0, 1},
		{`replace into b (x) values (1)`, 0, 0, 1},
		{`with w as (select 1) delete from b`, 0, 0, 3},
		// the temporary schema has a cookie of its own
		{`create temp table tt (x)`, 0, 1, 0},
		{`create temp trigger ttr after insert on b begin select 1; end`, 0, 1, 0},
		{`create temp view tv as select 1`, 0, 1, 0},
		{`create index temp.tt_x on tt (x)`, 0, 1, 0},
		{`insert into tt values (1)`, 0, 0, 1},
		{`drop table tt`, 0, 1, 0},
		// a table of main dropped with the temporary trigger on it: one each
		{`drop table b`, 1, 1, 0},
		// a virtual table's module makes its own tables, and writes rows in them
		{`create virtual table ft using fts5(body)`, any, 0, any},
		{`alter table ft rename to ft2`, 1, 0, 0},
		{`drop table ft2`, 1, 0, 0},
		{`create virtual table rt using rtree(id, minx, maxx)`, any, 0, any},
		{`alter table rt rename to rt2`, 1, 0, 0},
		{`drop table rt2`, 1, 0, 0},
		// two statements in one text: what the check is there to see
		{`create table c (a); drop table c; create table c (a)`, 3, 0, 0},
		{`alter table c add column tmp; alter table c drop column a; alter table c add column a; alter table c drop column tmp`, 4, 0, 0},
		{`COMMIT`, 0, 0, 0},
		{`vacuum`, 1, 0, 0},
	} {
		rows, cookie, temp := read()
		if _, err := conn.ExecContext(ctx, c.sql); err != nil {
			t.Fatalf("%s: %v", c.sql, err)
		}
		rows2, cookie2, temp2 := read()
		if c.cookie != any && cookie2-cookie != c.cookie || temp2-temp != c.temp || c.rows != any && rows2-rows != c.rows {
			t.Errorf("%s: the cookie moved by %d, the temporary schema's by %d, and %d rows were counted; the effect check stands on %d, %d and %d", c.sql, cookie2-cookie, temp2-temp, rows2-rows, c.cookie, c.temp, c.rows)
		}
		if c.cookie == any && cookie2-cookie < 2 {
			t.Errorf("%s: the cookie moved by %d: a module that makes tables of its own moves it more than once", c.sql, cookie2-cookie)
		}
	}
}
