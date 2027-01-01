package dbtest

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// migrate check, the gate and migrate backup, against a real database.

// scratchDirs is how many folders a trial has left behind in the system's
// temporary directory
func scratchDirs(t *testing.T) int {
	t.Helper()
	left, err := filepath.Glob(filepath.Join(os.TempDir(), "borgo-migrate-check-*"))
	if err != nil {
		t.Fatal(err)
	}
	return len(left)
}

func recorded(t *testing.T, db *sql.DB) string {
	t.Helper()
	rows, err := db.Query(`select version from schema_migrations order by version`)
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
	return strings.Join(names, ",")
}

func problems(r migrate.CheckReport) string {
	var kinds []string
	for _, p := range r.Problems {
		kinds = append(kinds, p.Kind+":"+p.Name)
	}
	return strings.Join(kinds, ",")
}

func TestCheckTriesThePendingFilesOnACopyAndLeavesTheDatabaseAlone(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer primary key); insert into a (id) values (1), (2);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	// a temporary folder of its own: another run's trial is not counted
	temp := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, temp)
	}
	before := scratchDirs(t)
	fsys["0002_drop.sql"] = fileOf(`drop table a;`)
	fsys["0003_broken.sql"] = fileOf(`alter table nowhere add column x text;`)
	report, err := migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Migrations) != 2 || report.Migrations[0].Name != "0002_drop.sql" || !report.Migrations[0].Has(migrate.Destructive) {
		t.Errorf("pending: %+v", report.Migrations)
	}
	if report.Trial.State != migrate.TrialFailed || report.Trial.Failed != "0003_broken.sql" || !strings.Contains(report.Trial.Reason, "nowhere") {
		t.Errorf("trial: %+v", report.Trial)
	}
	// the copy took the drop; the database did not
	if got := tables(t, b, db); got != "a,schema_migrations" {
		t.Errorf("tables after a check: %s", got)
	}
	if got := recorded(t, db); got != "0001_a.sql" {
		t.Errorf("recorded after a check: %s", got)
	}
	var n int
	if err := db.QueryRow(`select count(*) from a`).Scan(&n); err != nil || n != 2 {
		t.Errorf("rows after a check: %d %v", n, err)
	}
	fsys["0003_broken.sql"] = fileOf(`create table c (id integer);`)
	report, err = migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{})
	if err != nil || report.Trial.State != migrate.TrialPassed {
		t.Errorf("trial: %+v %v", report.Trial, err)
	}
	if got := tables(t, b, db); got != "a,schema_migrations" {
		t.Errorf("tables after a trial that passed: %s", got)
	}
	if after := scratchDirs(t); after != before {
		t.Errorf("a trial left %d folders behind", after-before)
	}
	// asked not to: not tried, and said so
	report, _ = migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{Try: migrate.TryNever})
	if report.Trial.State != migrate.TrialNotTried || report.Trial.Reason == "" {
		t.Errorf("--no-try: %+v", report.Trial)
	}
}

func fileOf(body string) *fstest.MapFile { return &fstest.MapFile{Data: []byte(body)} }

func TestTheTrialKeepsForeignKeysAsTheAppDoes(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table parent (id integer primary key);
create table child (id integer primary key, parent integer references parent (id));
insert into parent (id) values (1); insert into child (id, parent) values (1, 1);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	// up refuses this one for the row it leaves pointing at nothing: so must the trial
	fsys["0002_orphan.sql"] = fileOf("-- borgo: destructive, a test\ndelete from parent;")
	report, err := migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{})
	if err != nil || report.Trial.State != migrate.TrialFailed || !strings.Contains(report.Trial.Reason, "foreign_key_check") {
		t.Errorf("%+v %v", report.Trial, err)
	}
}

func TestCheckNamesWhatUpWouldRefuseAndWhatIsOutOfOrder(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{
			"0001_a.sql": `create table a (id integer);`,
			"0003_c.sql": `create table c (id integer);`,
		})
		if _, err := up(t, b, db, fsys); err != nil {
			t.Fatal(err)
		}
		fsys["0001_a.sql"] = fileOf(`create table a (id integer, more text);`)
		delete(fsys, "0003_c.sql")
		fsys["0002_b.sql"] = fileOf(`create table b (id integer);`)
		report, err := migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if got := problems(report); got != "changed:0001_a.sql,missing:0003_c.sql,order:0002_b.sql" {
			t.Errorf("problems: %s", got)
		}
		if report.Trial.State != migrate.TrialNotTried {
			t.Errorf("trial of a database up refuses: %+v", report.Trial)
		}
		if got := tables(t, b, db); got != "a,c,schema_migrations" {
			t.Errorf("tables: %s", got)
		}
	})
}

func TestPostgresIsTriedOnlyWhenAskedAndRolledBack(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	fsys["0002_b.sql"] = fileOf(`create table b (id integer); drop table a;`)
	m := migrate.New(db, fsys, b.migrate)
	report, err := m.Check(context.Background(), migrate.CheckOptions{})
	if err != nil || report.Trial.State != migrate.TrialNotTried {
		t.Fatalf("unasked: %+v %v", report.Trial, err)
	}
	report, err = m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if err != nil || report.Trial.State != migrate.TrialPassed {
		t.Fatalf("asked: %+v %v", report.Trial, err)
	}
	if got := tables(t, b, db); got != "a,schema_migrations" {
		t.Errorf("tables after a trial: %s", got)
	}
	fsys["0003_c.sql"] = fileOf(`alter table nowhere add column x text;`)
	report, _ = m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if report.Trial.State != migrate.TrialFailed || report.Trial.Failed != "0003_c.sql" {
		t.Errorf("a file that fails: %+v", report.Trial)
	}
	if got := tables(t, b, db); got != "a,schema_migrations" {
		t.Errorf("tables after a trial that failed: %s", got)
	}
	// a file that runs outside a transaction cannot be rolled back: not tried
	fsys["0003_c.sql"] = fileOf(`create index concurrently a_id on a (id);`)
	report, _ = m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if report.Trial.State != migrate.TrialNotTried || !strings.Contains(report.Trial.Reason, "0003_c.sql") {
		t.Errorf("outside a transaction: %+v", report.Trial)
	}
}

func TestTheCheckCommandsExitCodes(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{"0001_a.sql": `create table a (id integer);`})
		if _, err := up(t, b, db, fsys); err != nil {
			t.Fatal(err)
		}
		run := func(args ...string) (int, string) {
			var out bytes.Buffer
			code := migrate.New(db, fsys, b.migrate).Command(context.Background(), args, &out)
			return code, out.String()
		}
		if code, out := run("check"); code != 0 || !strings.Contains(out, "nothing is pending") {
			t.Errorf("nothing pending: %d %s", code, out)
		}
		fsys["0002_b.sql"] = fileOf(`drop table a;`)
		// a report, and no gate nobody asked for
		if code, out := run("check"); code != 0 || !strings.Contains(out, "destructive") || !strings.Contains(out, "0002_b.sql") {
			t.Errorf("a report: %d %s", code, out)
		}
		if code, out := run("check", "--fail-on", "destructive"); code != 3 {
			t.Errorf("the gate: %d %s", code, out)
		}
		if code, _ := run("check", "--fail-on", "blocking"); code != 0 {
			t.Errorf("a gate for another class: %d", code)
		}
		for _, misuse := range [][]string{{"check", "--fail-on"}, {"check", "--fail-on", "everything"}, {"check", "--sure"}, {"check", "--since", "0001_a.sql"}, {"check", "--try", "--no-try"}, {"up", "--fail-on", "order"}} {
			if code, out := run(misuse...); code != 2 {
				t.Errorf("%v: %d %s", misuse, code, out)
			}
		}
		// the json: one object, with a version
		code, out := run("check", "--json", "--fail-on", "destructive,incompatible")
		var report struct {
			Version    int
			Failed     []string
			Migrations []struct {
				Name     string
				Findings []struct{ Class, Rule, Statement string }
			}
			Trial struct{ State string }
		}
		if err := json.Unmarshal([]byte(out), &report); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		if code != 3 || report.Version != 1 || strings.Join(report.Failed, ",") != "destructive,incompatible" || len(report.Migrations) != 1 || report.Migrations[0].Findings[0].Class != "destructive" {
			t.Errorf("json: %d %+v", code, report)
		}
		// up with the gate applies nothing, and says the code
		if code, out := run("up", "--fail-on", "destructive"); code != 1 || !strings.Contains(out, "BORGO_E9078") || !strings.Contains(out, "0002_b.sql") {
			t.Errorf("up, gated: %d %s", code, out)
		}
		if got := tables(t, b, db); got != "a,schema_migrations" {
			t.Errorf("tables after a gated up: %s", got)
		}
		// acknowledged in the file, for both classes it has: the gate opens
		fsys["0002_b.sql"] = fileOf("-- borgo: destructive, nothing reads a\n-- borgo: incompatible, the release before never named it\ndrop table a;")
		if code, out := run("check", "--fail-on", "destructive,incompatible"); code != 0 || !strings.Contains(out, "nothing reads a") {
			t.Errorf("acknowledged: %d %s", code, out)
		}
		// without a database: what follows the file production has
		if code, out := run("check", "--offline", "--since", "0001_a.sql", "--fail-on", "destructive"); code != 0 || !strings.Contains(out, "0002_b.sql") || strings.Contains(out, "0001_a.sql ") {
			t.Errorf("offline: %d %s", code, out)
		}
		if code, _ := run("check", "--offline", "--since", "0009_no.sql"); code != 2 {
			t.Errorf("offline since a file that is not one: %d", code)
		}
		if code, out := run("up", "--fail-on", "destructive,incompatible"); code != 0 {
			t.Errorf("up, acknowledged: %d %s", code, out)
		}
		if got := tables(t, b, db); got != "schema_migrations" {
			t.Errorf("tables after up: %s", got)
		}
		// a trial that fails is 1, as a database up refuses is
		fsys["0003_c.sql"] = fileOf(`alter table nowhere add column x text;`)
		if b.name == "sqlite" {
			if code, out := run("check"); code != 1 || !strings.Contains(out, "0003_c.sql") {
				t.Errorf("a trial that fails: %d %s", code, out)
			}
		}
	})
}

func TestAGateOfTheAppsRefusesBeforeAnythingRuns(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{
			"0001_a.sql": `create table a (id integer);`,
			"0002_b.sql": `create table b (id integer);`,
			"0003_c.sql": `alter table a rename to z;`,
		})
		m := migrate.New(db, fsys, b.migrate)
		m.Gate = []migrate.Class{migrate.Destructive, migrate.Incompatible}
		done, err := m.Up(context.Background())
		if !errors.Is(err, migrate.ErrGate) || len(done) != 0 || !strings.Contains(err.Error(), "0003_c.sql") || !strings.Contains(err.Error(), "[BORGO_E9078]") {
			t.Fatalf("%v %v", done, err)
		}
		// nothing ran: not even the files before it
		if got := tables(t, b, db); got != "" && got != "schema_migrations" {
			t.Errorf("tables: %s", got)
		}
		if _, err := m.Plan(context.Background()); !errors.Is(err, migrate.ErrGate) {
			t.Errorf("plan: %v", err)
		}
		// what is applied already is history, and no gate reads it
		m.Gate = nil
		if _, err := m.Up(context.Background()); err != nil {
			t.Fatal(err)
		}
		m.Gate = []migrate.Class{migrate.Incompatible}
		if _, err := m.Up(context.Background()); err != nil {
			t.Errorf("a gate on what already ran: %v", err)
		}
	})
}

func TestASymbolicLinkAmongTheFilesIsNotVouchedFor(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "elsewhere.sql")
	os.WriteFile(outside, []byte(`create table a (id integer);`), 0o644)
	if err := os.Symlink(outside, filepath.Join(dir, "0001_a.sql")); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	db := sqliteBackend.open(t)
	report, err := migrate.New(db, os.DirFS(dir), migrate.SQLite).Check(context.Background(), migrate.CheckOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Migrations) != 1 || !report.Migrations[0].Has(migrate.Unknown) || report.Migrations[0].Findings[0].Rule != "symlink" {
		t.Errorf("%+v", report.Migrations)
	}
}

func TestABackupIsProvedToRestore(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer primary key, name text);
create table "odd "" name" (id integer);
create index a_name on a (name);
insert into a (id, name) values (1, 'x'), (2, 'y'), (3, 'z');
insert into "odd "" name" (id) values (1);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	m := migrate.New(db, fsys, b.migrate)
	// a name a careless command would splice into SQL
	path := filepath.Join(t.TempDir(), "it's a backup.db")
	report, err := m.Backup(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if !report.Verified || report.Tables != 3 || report.Rows != 5 || report.Migrations != 1 || !report.Held {
		t.Errorf("%+v", report)
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() == 0 {
		t.Fatalf("the backup: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("the backup is written %o", info.Mode().Perm())
	}
	// it opens, and holds what the source held
	copied, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer copied.Close()
	var n int
	if err := copied.QueryRow(`select count(*) from a`).Scan(&n); err != nil || n != 3 {
		t.Errorf("rows of the backup: %d %v", n, err)
	}
	// the source is as it was, unlocked, and nothing stayed attached
	if _, err := db.Exec(`insert into a (id, name) values (4, 'w')`); err != nil {
		t.Errorf("a write after the backup: %v", err)
	}
	rows, err := db.Query(`pragma database_list`)
	if err != nil {
		t.Fatal(err)
	}
	attached := 0
	for rows.Next() {
		attached++
	}
	rows.Close()
	if attached != 1 {
		t.Errorf("%d databases attached after a backup", attached)
	}
	// never over a file that is there
	if _, err := m.Backup(context.Background(), path); err == nil {
		t.Error("a backup was written over a file")
	}
	if again, _ := os.Stat(path); again == nil || again.Size() != info.Size() {
		t.Error("the file that was there was touched")
	}
	// the command: 0, and the path it wrote
	var out bytes.Buffer
	second := filepath.Join(t.TempDir(), "second.db")
	if code := m.Command(context.Background(), []string{"backup", second}, &out); code != 0 || !strings.Contains(out.String(), "verified") {
		t.Errorf("%d %s", code, out.String())
	}
	out.Reset()
	if code := m.Command(context.Background(), []string{"backup"}, &out); code != 2 {
		t.Errorf("no path: %d %s", code, out.String())
	}
}

func TestABackupOfAPoolOfOneConnection(t *testing.T) {
	db := sqliteBackend.open(t)
	db.SetMaxOpenConns(1)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer); insert into a (id) values (1);`})
	if _, err := up(t, sqliteBackend, db, fsys); err != nil {
		t.Fatal(err)
	}
	report, err := migrate.New(db, fsys, migrate.SQLite).Backup(context.Background(), filepath.Join(t.TempDir(), "b.db"))
	if err != nil || !report.Verified || report.Held {
		t.Errorf("%+v %v", report, err)
	}
}

func TestAPostgresBackupIsNotCalledVerified(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer);`})
	path := filepath.Join(t.TempDir(), "b.dump")
	var out bytes.Buffer
	code := migrate.New(db, fsys, b.migrate).Command(context.Background(), []string{"backup", path}, &out)
	if code != 1 || !strings.Contains(out.String(), "not verified") || !strings.Contains(out.String(), "pg_restore") {
		t.Errorf("%d %s", code, out.String())
	}
	if strings.Contains(out.String(), "postgres://") || strings.Contains(out.String(), "@127.0.0.1") {
		t.Errorf("an address in the output: %s", out.String())
	}
	if _, err := os.Stat(path); err == nil {
		t.Error("a file was written")
	}
}

// a database in sqlite's rollback journal, not WAL: the backup is read while
// the write lock is held by the connection that keeps the source still
func TestABackupOfADatabaseInRollbackJournal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plain.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(2000)&_pragma=journal_mode(DELETE)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer); insert into a (id) values (1), (2);`})
	if _, err := up(t, sqliteBackend, db, fsys); err != nil {
		t.Fatal(err)
	}
	report, err := migrate.New(db, fsys, migrate.SQLite).Backup(context.Background(), filepath.Join(t.TempDir(), "b.db"))
	if err != nil || !report.Verified || !report.Held || report.Rows != 3 {
		t.Errorf("%+v %v", report, err)
	}
	// and a trial on such a database
	fsys["0002_b.sql"] = fileOf(`create table b (id integer);`)
	checked, err := migrate.New(db, fsys, migrate.SQLite).Check(context.Background(), migrate.CheckOptions{})
	if err != nil || checked.Trial.State != migrate.TrialPassed {
		t.Errorf("%+v %v", checked.Trial, err)
	}
}
