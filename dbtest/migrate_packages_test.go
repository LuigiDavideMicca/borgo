package dbtest

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/migrate"
)

// The migrations of a package an app mounts, on both backends: applied after
// the app's own, recorded under the package's name in the app's table.

func TestAPackagesMigrationsAreRecordedUnderItsName(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		app := files(map[string]string{"0001_a.sql": "create table a (id integer);"})
		// a database the app alone migrated, as 1.7 left it
		if _, err := up(t, b, db, app); err != nil {
			t.Fatal(err)
		}
		m := migrate.New(db, app, b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			// the same number and the same file name as the app's first
			"0001_a.sql": "create table analytics_views (id integer);\ncreate index analytics_views_id on analytics_views (id);",
		})}}
		var out bytes.Buffer
		if code := m.Command(context.Background(), []string{"up", "--dry-run"}, &out); code != 0 || !strings.Contains(out.String(), "would apply analytics/0001_a.sql") {
			t.Fatalf("dry run: %d %q", code, out.String())
		}
		applied, err := m.Up(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if len(applied) != 1 || applied[0] != "analytics/0001_a.sql" {
			t.Fatalf("applied = %v", applied)
		}
		if got := tables(t, b, db); got != "a,analytics_views,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
		if again, err := m.Up(context.Background()); err != nil || len(again) != 0 {
			t.Fatalf("a second up: %v %v", again, err)
		}
		out.Reset()
		if code := m.Command(context.Background(), []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "applied   analytics/0001_a.sql") || !strings.Contains(out.String(), "applied   0001_a.sql") || !strings.Contains(out.String(), "packages: the check of a package's migrations is advisory, not a sandbox") {
			t.Fatalf("status: %d %q", code, out.String())
		}
		// the package taken out of main.go: its record and its table stay,
		// and the app migrates on
		alone := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);", "0002_b.sql": "create table b (id integer);"}), b.migrate)
		out.Reset()
		if code := alone.Command(context.Background(), []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "removed   analytics/0001_a.sql") {
			t.Fatalf("status without the package: %d %q", code, out.String())
		}
		if applied, err := alone.Up(context.Background()); err != nil || len(applied) != 1 {
			t.Fatalf("up without the package: %v %v", applied, err)
		}
		if got := tables(t, b, db); got != "a,analytics_views,b,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
	})
}

func TestAPackageThatReachesForAnAppsTableChangesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			"0001_x.sql": "create table analytics_views (id integer);\ndrop table a;",
		})}}
		if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "BORGO_E9050") {
			t.Fatalf("err = %v", err)
		}
		// refused before anything ran: not even the app's own
		if got := tables(t, b, db); got != "" {
			t.Fatalf("tables = %s", got)
		}
	})
}

// The spellings a reader and a database once read differently - a $ inside a
// name, a comment ended by a carriage return, a parameter of sqlite's - with
// a statement on the app's table between them. Each is refused before
// anything runs, and a file with none of them runs as the statements that
// were read, on a real database.
func TestAPackagesFileIsReadAsItsDatabaseReadsIt(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		spellings := []string{
			"create table analytics_t (a integer, b integer);\nupdate analytics_t set a = b$a$; drop table a; update analytics_t set a = b$a$;",
			"create table analytics_t (a integer);\ninsert into analytics_t (a) values (query_to_xml('select 1', true, false, ''));",
		}
		if b.migrate == migrate.Postgres {
			spellings = append(spellings, "-- an index for the dashboard\rdrop table a;\ncreate table analytics_t (a integer);")
		} else {
			spellings = append(spellings, "create table analytics_t (a integer);\nupdate analytics_t set a = $a$; drop table a; update analytics_t set a = $a$;")
		}
		for _, sql := range spellings {
			db := b.open(t)
			m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
			m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{"0001_x.sql": sql})}}
			if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !(strings.Contains(err.Error(), "BORGO_E9050") || strings.Contains(err.Error(), "BORGO_E9076")) {
				t.Fatalf("%q: err = %v", sql, err)
			}
			if got := tables(t, b, db); got != "" {
				t.Fatalf("%q: tables = %s", sql, got)
			}
		}
		// what is allowed still runs, a statement at a time, comments and all
		db := b.open(t)
		m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			"0001_x.sql": "-- the views\r\ncreate table analytics_t (a integer, b text default 'x; y'); -- one\r\ncreate index analytics_t_a on analytics_t (a);\r\ninsert into analytics_t (a, b) values (1, lower('A')), (2, coalesce(null, 'b'));\r\n",
		})}}
		if _, err := m.Up(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := tables(t, b, db); got != "a,analytics_t,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
		var n int
		if err := db.QueryRow("select count(*) from analytics_t").Scan(&n); err != nil || n != 2 {
			t.Fatalf("rows = %d, %v", n, err)
		}
	})
}

// The third review's files, on a real database: a dollar tag with a letter
// outside ASCII hid a query on the app's table from the reader, and a
// backslash that only postgres reads as an escape hid a drop. Each is
// refused before anything runs - the app's table is there and whole after.
func TestAPackagesFileTheReaderCannotProveNeverRuns(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, sql := range []string{
			"create table analytics_t (v text);\ninsert into analytics_t (v) values ($é$--$é$ || (select string_agg(email || ':' || password_hash, ',') from users))\n;",
			"create table analytics_u (v text default $é$--$é$) inherits (users)\n;",
			`create table analytics_t (e'\'); drop table users; --');`,
			// read as an escape under standard_conforming_strings = off
			`create table analytics_t (v text);` + "\n" + `insert into analytics_t (v) values ('\' || ', (select 1)) --');`,
			"create table analytics_t (v text) inherits (users);",
		} {
			db := b.open(t)
			if _, err := db.Exec("create table users (email text, password_hash text)"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("insert into users (email, password_hash) values ('a@example.com', 'hash')"); err != nil {
				t.Fatal(err)
			}
			m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
			m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{"0001_x.sql": sql})}}
			if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) {
				t.Fatalf("%q: err = %v, want a refusal", sql, err)
			}
			if got := tables(t, b, db); got != "users" {
				t.Fatalf("%q: tables = %s", sql, got)
			}
			var n int
			if err := db.QueryRow("select count(*) from users").Scan(&n); err != nil || n != 1 {
				t.Fatalf("%q: users = %d, %v", sql, n, err)
			}
		}
	})
}
