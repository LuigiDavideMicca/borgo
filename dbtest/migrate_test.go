package dbtest

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The runner, on both backends: what the full template's migrate_test and
// piazza's db tests held, against a real database.

func files(m map[string]string) fstest.MapFS {
	fsys := fstest.MapFS{}
	for name, body := range m {
		fsys[name] = &fstest.MapFile{Data: []byte(body)}
	}
	return fsys
}

func tables(t *testing.T, b backend, db *sql.DB) string {
	t.Helper()
	query := `select name from sqlite_master where type = 'table' and name not like 'sqlite_%'`
	if b.name == "postgres" {
		query = `select table_name from information_schema.tables where table_schema = current_schema()`
	}
	rows, err := db.Query(query)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var n string
		rows.Scan(&n)
		names = append(names, n)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	return strings.Join(names, ",")
}

func up(t *testing.T, b backend, db *sql.DB, fsys fstest.MapFS) ([]string, error) {
	t.Helper()
	return migrate.New(db, fsys, b.migrate).Up(context.Background())
}

func TestMigrationsAreAppliedInOrderOnce(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		// the second depends on the first: the number's order, not the map's
		fsys := files(map[string]string{
			"2_b.sql":    `alter table a add column extra text;`,
			"0001_a.sql": `create table a (id integer); create table a2 (id integer);`,
		})
		done, err := up(t, b, db, fsys)
		if err != nil || strings.Join(done, ",") != "0001_a.sql,2_b.sql" {
			t.Fatalf("%v %v", done, err)
		}
		if got := tables(t, b, db); got != "a,a2,schema_migrations" {
			t.Errorf("tables: %s", got)
		}
		// again: nothing (ADD COLUMN twice would fail)
		if done, err := up(t, b, db, fsys); err != nil || len(done) != 0 {
			t.Errorf("second run: %v %v", done, err)
		}
		fsys["10_c.sql"] = &fstest.MapFile{Data: []byte(`create table c (id integer);`)}
		if done, err := up(t, b, db, fsys); err != nil || strings.Join(done, ",") != "10_c.sql" {
			t.Errorf("a new file: %v %v", done, err)
		}
		lines, err := migrate.New(db, fsys, b.migrate).Status(context.Background())
		if err != nil || len(lines) != 3 {
			t.Fatalf("%v %+v", err, lines)
		}
		for _, l := range lines {
			if l.State != migrate.Applied || l.AppliedAt.IsZero() {
				t.Errorf("%+v", l)
			}
		}
	})
}

// a migration that ran is history: editing it, or losing it, refuses
func TestARewrittenHistoryIsRefused(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{"0001_a.sql": "create table a (id integer);", "0002_b.sql": "create table b (id integer);"})
		if _, err := up(t, b, db, fsys); err != nil {
			t.Fatal(err)
		}
		changed := files(map[string]string{"0001_a.sql": "create table a (id integer, x text);", "0002_b.sql": "create table b (id integer);"})
		if _, err := up(t, b, db, changed); !errors.Is(err, migrate.ErrChanged) || !strings.Contains(err.Error(), "0001_a.sql") {
			t.Errorf("changed: %v", err)
		}
		older := files(map[string]string{"0001_a.sql": "create table a (id integer);"})
		if _, err := up(t, b, db, older); !errors.Is(err, migrate.ErrAhead) || !strings.Contains(err.Error(), "0002_b.sql") {
			t.Errorf("an older build: %v", err)
		}
		// refused before anything new was applied
		changed["0003_c.sql"] = &fstest.MapFile{Data: []byte("create table c (id integer);")}
		up(t, b, db, changed)
		if got := tables(t, b, db); got != "a,b,schema_migrations" {
			t.Errorf("a refusal applied something: %s", got)
		}
		var out bytes.Buffer
		code := migrate.New(db, changed, b.migrate).Command(context.Background(), []string{"status"}, &out)
		if code != 1 || !strings.Contains(out.String(), "changed   0001_a.sql") || !strings.Contains(out.String(), "pending   0003_c.sql") {
			t.Errorf("status: %d\n%s", code, out.String())
		}
	})
}

func TestCRLFAndLFAreOneFile(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		if _, err := up(t, b, db, files(map[string]string{"0001_a.sql": "create table a (id integer);\r\ncreate table b (id integer);\r\n"})); err != nil {
			t.Fatal(err)
		}
		if done, err := up(t, b, db, files(map[string]string{"0001_a.sql": "create table a (id integer);\ncreate table b (id integer);\n"})); err != nil || len(done) != 0 {
			t.Errorf("%v %v", done, err)
		}
	})
}

func TestAFailedMigrationIsRolledBackAndNotRecorded(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{
			"0001_a.sql": "create table a (id integer);",
			"0002_b.sql": "create table b (id integer);\ninsert into nowhere values (1);",
		})
		done, err := up(t, b, db, fsys)
		if err == nil || !strings.Contains(err.Error(), "0002_b.sql") || strings.Join(done, ",") != "0001_a.sql" {
			t.Fatalf("%v %v", done, err)
		}
		if got := tables(t, b, db); got != "a,schema_migrations" {
			t.Errorf("the half of 0002 is there: %s", got)
		}
		// fixed, it runs
		fsys["0002_b.sql"] = &fstest.MapFile{Data: []byte("create table b (id integer);")}
		if done, err := up(t, b, db, fsys); err != nil || strings.Join(done, ",") != "0002_b.sql" {
			t.Errorf("%v %v", done, err)
		}
	})
}

// two instances started together: every migration runs once
func TestTwoRunnersAtOnceApplyEachMigrationOnce(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		m := map[string]string{}
		for _, name := range []string{"0001_a", "0002_b", "0003_c", "0004_d", "0005_e", "0006_f"} {
			// a second run of any of them fails: the table is there
			m[name+".sql"] = "create table t" + name + " (id integer);"
		}
		fsys := files(m)
		var wg sync.WaitGroup
		var mu sync.Mutex
		var applied []string
		errs := make(chan error, 4)
		for range 4 {
			wg.Go(func() {
				// each its own pool: four processes
				own := db
				done, err := migrate.New(own, fsys, b.migrate).Up(context.Background())
				mu.Lock()
				applied = append(applied, done...)
				mu.Unlock()
				errs <- err
			})
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			if err != nil {
				t.Error(err)
			}
		}
		sort.Strings(applied)
		if len(applied) != 6 {
			t.Errorf("applied %v", applied)
		}
	})
}

// a table of piazza's runner - version, applied_at, no checksum - and one of
// the full template's - name, checksum - are read as they are
func TestATableOfAnOlderRunnerIsAdopted(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		ts := "timestamptz not null default now()"
		if b.name == "sqlite" {
			ts = "timestamp not null default current_timestamp"
		}
		if _, err := db.Exec(`create table schema_migrations (version text primary key, applied_at ` + ts + `)`); err != nil {
			t.Fatal(err)
		}
		db.Exec(`create table a (id integer)`)
		db.Exec(`insert into schema_migrations (version) values ('0001_a.sql')`)
		fsys := files(map[string]string{"0001_a.sql": "create table a (id integer);", "0002_b.sql": "create table b (id integer);"})
		lines, err := migrate.New(db, fsys, b.migrate).Status(context.Background())
		if err != nil || lines[0].State != migrate.Unchecked || lines[1].State != migrate.Pending {
			t.Fatalf("%v %+v", err, lines)
		}
		var logged []string
		m := migrate.New(db, fsys, b.migrate)
		m.Logf = func(f string, args ...any) { logged = append(logged, f) }
		if done, err := m.Up(context.Background()); err != nil || strings.Join(done, ",") != "0002_b.sql" {
			t.Fatalf("%v %v", done, err)
		}
		lines, _ = migrate.New(db, fsys, b.migrate).Status(context.Background())
		if lines[0].State != migrate.Applied || lines[1].State != migrate.Applied {
			t.Errorf("%+v", lines)
		}
		// from now on, a change to it is seen
		fsys["0001_a.sql"] = &fstest.MapFile{Data: []byte("create table a (id integer, x text);")}
		if _, err := up(t, b, db, fsys); !errors.Is(err, migrate.ErrChanged) {
			t.Errorf("%v", err)
		}

		template := b.open(t)
		if _, err := template.Exec(`create table schema_migrations (name text primary key, checksum text not null, applied_at ` + ts + `)`); err != nil {
			t.Fatal(err)
		}
		template.Exec(`create table a (id integer)`)
		if _, err := template.Exec(b.q(`insert into schema_migrations (name, checksum) values ($1, $2)`), "0001_a.sql", migrate.Checksum([]byte("create table a (id integer);"))); err != nil {
			t.Fatal(err)
		}
		fsys["0001_a.sql"] = &fstest.MapFile{Data: []byte("create table a (id integer);")}
		if done, err := up(t, b, template, fsys); err != nil || strings.Join(done, ",") != "0002_b.sql" {
			t.Errorf("the template's table: %v %v", done, err)
		}
	})
}

func TestADryRunChangesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{"0001_a.sql": "create table a (id integer);"})
		var out bytes.Buffer
		if code := migrate.New(db, fsys, b.migrate).Command(context.Background(), []string{"up", "--dry-run"}, &out); code != 0 || !strings.Contains(out.String(), "would apply 0001_a.sql") {
			t.Errorf("%d %s", code, out.String())
		}
		if got := tables(t, b, db); got != "" {
			t.Errorf("a dry run made %s", got)
		}
		out.Reset()
		if code := migrate.New(db, fsys, b.migrate).Command(context.Background(), []string{"up"}, &out); code != 0 || !strings.Contains(out.String(), "applied 0001_a.sql") {
			t.Errorf("%d %s", code, out.String())
		}
		out.Reset()
		if code := migrate.New(db, fsys, b.migrate).Command(context.Background(), []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "applied   0001_a.sql") || !strings.Contains(out.String(), "up to date") {
			t.Errorf("%d %s", code, out.String())
		}
	})
}

// postgres: an index built concurrently runs outside a transaction, and a
// run that stops half way is not recorded and runs again
func TestAnIndexBuiltConcurrentlyIsBuilt(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	fsys := files(map[string]string{
		"0001_a.sql":    "create table a (id integer, n integer);",
		"0002_a_n.sql":  "drop index concurrently if exists a_n;\ncreate index concurrently a_n on a (n);",
		"0003_said.sql": migrate.Outside + "\ndrop index concurrently if exists a_id;\ncreate index concurrently a_id on a (id);\nanalyze a;",
	})
	done, err := up(t, b, db, fsys)
	if err != nil || len(done) != 3 {
		t.Fatalf("%v %v", done, err)
	}
	var valid int
	db.QueryRow(`select count(*) from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname in ('a_n', 'a_id') and i.indisvalid`).Scan(&valid)
	if valid != 2 {
		t.Errorf("%d valid indexes", valid)
	}
	// a file that stops half way: not recorded, and run again whole
	fsys["0004_half.sql"] = &fstest.MapFile{Data: []byte(migrate.Outside + "\ndrop index concurrently if exists a_both;\ncreate index concurrently a_both on a (id, n);\nselect * from nowhere;")}
	if _, err := up(t, b, db, fsys); err == nil || !strings.Contains(err.Error(), "outside a transaction") {
		t.Fatalf("%v", err)
	}
	fsys["0004_half.sql"] = &fstest.MapFile{Data: []byte(migrate.Outside + "\ndrop index concurrently if exists a_both;\ncreate index concurrently a_both on a (id, n);")}
	if done, err := up(t, b, db, fsys); err != nil || strings.Join(done, ",") != "0004_half.sql" {
		t.Errorf("%v %v", done, err)
	}
	// mixed with what needs a transaction: refused before anything runs
	mixed := files(map[string]string{"0001_x.sql": "create table x (n integer);\ncreate index concurrently x_n on x (n);"})
	if _, err := up(t, b, b.open(t), mixed); !errors.Is(err, migrate.ErrConcurrently) {
		t.Errorf("%v", err)
	}
}

// sqlite: the table rebuild sqlite documents does not cascade through the
// children, and what leaves rows dangling is refused
func TestSQLiteForeignKeysSurviveARebuild(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	fsys := files(map[string]string{
		"0001_init.sql": `create table parent (id integer primary key, name text);
			create table child (id integer primary key, parent integer references parent(id) on delete cascade);
			insert into parent values (1, 'p'); insert into child values (1, 1);`,
		"0002_rebuild.sql": `create table parent_new (id integer primary key, name text not null default '');
			insert into parent_new select id, coalesce(name, '') from parent;
			drop table parent;
			alter table parent_new rename to parent;`,
	})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	var n int
	db.QueryRow(`select count(*) from child`).Scan(&n)
	if n != 1 {
		t.Errorf("the rebuild deleted the children: %d left", n)
	}
	fsys["0003_dangle.sql"] = &fstest.MapFile{Data: []byte(`insert into child values (2, 99);`)}
	if _, err := up(t, b, db, fsys); err == nil || !strings.Contains(err.Error(), "do not exist") {
		t.Errorf("%v", err)
	}
	db.QueryRow(`select count(*) from child`).Scan(&n)
	if n != 1 {
		t.Errorf("the dangling row stayed: %d", n)
	}
	// the keys are on again for the app
	var on int
	conn, _ := db.Conn(context.Background())
	defer conn.Close()
	conn.QueryRowContext(context.Background(), `PRAGMA foreign_keys`).Scan(&on)
	if on != 1 {
		t.Error("foreign keys were left off")
	}
}
