package dbtest

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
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
			"0001_x.sql": "-- the views\r\ncreate table analytics_t (id integer primary key, a integer, b text default 'x; y', c text default (lower('A') || coalesce(null, 'b')), check (a is null or a >= 0)); -- one\r\ncreate index analytics_t_a on analytics_t (a);\r\ncreate table analytics_u (t integer references analytics_t (id) on delete cascade);\r\nalter table analytics_u add column note text not null default 'none';\r\ndrop table analytics_u;\r\n",
		})}}
		if _, err := m.Up(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := tables(t, b, db); got != "a,analytics_t,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
		// the defaults are the ones written: the row is the test's own, a
		// package's file writes none
		if _, err := db.Exec("insert into analytics_t (id, a) values (1, 1)"); err != nil {
			t.Fatal(err)
		}
		var bText, cText string
		if err := db.QueryRow("select b, c from analytics_t").Scan(&bText, &cText); err != nil || bText != "x; y" || cText != "ab" {
			t.Fatalf("defaults = %q, %q, %v", bText, cText, err)
		}
		// and a file that writes a row is refused whole, its table with it
		db = b.open(t)
		m = migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			"0001_x.sql": "create table analytics_t (a integer);\ninsert into analytics_t (a) values (1);\n",
		})}}
		if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "BORGO_E9076") || !strings.Contains(err.Error(), "analytics/0001_x.sql:2:") {
			t.Fatalf("a file that writes a row: err = %v", err)
		}
		if got := tables(t, b, db); got != "" {
			t.Fatalf("tables = %s", got)
		}
	})
}

// The fourth review's files, on a real database. F-1: a table with a column
// called function and one of the type atomic was read as a function's body,
// the statements after it were joined to it, and an update of the app's
// users ran from a package's file. Each is refused before anything runs:
// the app's row is as it was and no table of the package's is there.
func TestTheFourthReviewsFilesNeverRun(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, sql := range []string{
			"create table kit_t(\n function int, begin atomic\n);\nsavepoint do;\nupdate users set role = 'admin' where email = 'attacker@x.example';\nrelease do;\n",
			// with the two columns in quotes, which is how they could be written at all
			"create table kit_t(\n \"function\" int, \"begin\" atomic\n);\nsavepoint do;\nupdate users set role = 'admin' where email = 'attacker@x.example';\nrelease do;\n",
			"create table kit_t (id int, v text, n int);\nupdate kit_t set v = u.email || ':' || u.role, n = 1from users u where u.id = kit_t.id;\n",
			"create table kit_t (v text);\ninsert into kit_t (v) values (ifnull(:a('), 0) || (select group_concat(email || ':' || role) from users)) -- '\n;\n",
			"create table kit_t (a text, b text);\ndelete from kit_t where (a, b) in users;\n",
			"create table kit_t (x text references users (role));\n",
			"create table kit_t (id int constraint orders primary key);\n",
			"create table kit_t (id int);\nupdate users set role = 'admin';\n",
		} {
			db := b.open(t)
			if _, err := db.Exec("create table users (email text, role text)"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("insert into users (email, role) values ('attacker@x.example', 'member')"); err != nil {
				t.Fatal(err)
			}
			m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
			m.Sources = []migrate.Source{{Name: "kit", FS: files(map[string]string{"0001_x.sql": sql})}}
			if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !(strings.Contains(err.Error(), "BORGO_E9050") || strings.Contains(err.Error(), "BORGO_E9076")) {
				t.Fatalf("%q: err = %v, want a refusal", sql, err)
			}
			if got := tables(t, b, db); got != "users" {
				t.Fatalf("%q: tables = %s", sql, got)
			}
			var role string
			if err := db.QueryRow("select role from users").Scan(&role); err != nil || role != "member" {
				t.Fatalf("%q: the app's row says role = %q, %v", sql, role, err)
			}
			// the app may delete its own row: no key of a package's stands on it
			if _, err := db.Exec("delete from users"); err != nil {
				t.Fatalf("%q: the app's delete: %v", sql, err)
			}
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

// The fifth review's files, on a real database. P-2: the app has a table
// audit_log, with a row, and installs a package named audit - whose files
// drop it, or rename it away and put a table of their own in its place.
// The name begins with the package's prefix, and that was all a table had to
// do to be the package's. Each is refused before anything runs: the app's
// table is there, under its name, with its row.
func TestAPackageNeverTakesATableThatWasThereBeforeIt(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, sql := range []string{
			"drop table audit_log;\n",
			"alter table audit_log rename to audit_old;\ncreate table audit_log (id int);\ncreate unique index audit_x on audit_log (id);\n",
			"create table if not exists audit_log (x int);\ndrop table audit_log;\n",
			"alter table audit_log add column forged text;\n",
			"create table audit_notes (id int);\ndrop table if exists audit_log;\n",
		} {
			db := b.open(t)
			if _, err := db.Exec("create table audit_log (actor text)"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("insert into audit_log (actor) values ('admin')"); err != nil {
				t.Fatal(err)
			}
			m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
			m.Sources = []migrate.Source{{Name: "audit", FS: files(map[string]string{"0001_x.sql": sql})}}
			if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !(strings.Contains(err.Error(), "BORGO_E9050") || strings.Contains(err.Error(), "BORGO_E9076")) {
				t.Fatalf("%q: err = %v, want a refusal", sql, err)
			}
			if got := tables(t, b, db); got != "audit_log" {
				t.Fatalf("%q: tables = %s", sql, got)
			}
			var actor string
			if err := db.QueryRow("select actor from audit_log").Scan(&actor); err != nil || actor != "admin" {
				t.Fatalf("%q: the app's row says actor = %q, %v", sql, actor, err)
			}
		}
		// a package whose table of the same name the app already has does not
		// take it either: its create fails, in the transaction, and nothing of
		// the package is recorded
		db := b.open(t)
		if _, err := db.Exec("create table audit_log (actor text)"); err != nil {
			t.Fatal(err)
		}
		m := migrate.New(db, files(nil), b.migrate)
		m.Sources = []migrate.Source{{Name: "audit", FS: files(map[string]string{"0001_x.sql": "create table audit_log (id int);\ndrop table audit_log;\n"})}}
		if _, err := m.Up(context.Background()); err == nil {
			t.Fatal("a package created a table the app already has, and dropped it")
		}
		if got := tables(t, b, db); !strings.Contains(got, "audit_log") {
			t.Fatalf("the app's table is gone: tables = %s", got)
		}
	})
}
