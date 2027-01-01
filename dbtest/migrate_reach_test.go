package dbtest

import (
	"bytes"
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// A trial runs the pending files, and a file reaches wherever it points: one
// that attaches another database, or writes a copy elsewhere, wrote there
// during a check. Such a file is not tried.
func TestATrialDoesNotRunAFileThatReachesOutsideTheDatabase(t *testing.T) {
	b := sqliteBackend
	dir := t.TempDir()
	other := filepath.Join(dir, "other.db")
	odb, err := sql.Open("sqlite", other)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := odb.Exec(`create table t (id integer)`); err != nil {
		t.Fatal(err)
	}
	odb.Close()
	leak := filepath.Join(dir, "leak.db")
	for name, body := range map[string]string{
		"attach":       `attach database '` + other + `' as o; insert into o.t values (1); detach database o;`,
		"vacuum into":  "-- outside a transaction\nvacuum into '" + leak + "';",
		"an extension": `create table b (id integer); insert into b select load_extension('nowhere');`,
		"hidden in e":  `create table e (e text); insert into e select e'\' from e; attach database '` + other + `' as o; insert into o.t values (2); --';`,
	} {
		db := b.open(t)
		fsys := files(map[string]string{"0001_a.sql": `create table a (id integer);`})
		if _, err := up(t, b, db, fsys); err != nil {
			t.Fatal(err)
		}
		fsys["0002_b.sql"] = fileOf(body)
		report, err := migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
		if err != nil {
			t.Fatal(err)
		}
		if report.Trial.State != migrate.TrialNotTried || !strings.Contains(report.Trial.Reason, "reaches outside the database") {
			t.Errorf("%s: %+v", name, report.Trial)
		}
		if _, err := os.Stat(leak); err == nil {
			t.Errorf("%s: a copy was left at %s", name, leak)
			os.Remove(leak)
		}
		odb, _ := sql.Open("sqlite", other)
		var n int
		odb.QueryRow(`select count(*) from t`).Scan(&n)
		odb.Close()
		if n != 0 {
			t.Fatalf("%s: the check wrote %d rows into another database", name, n)
		}
	}
}

// What a rollback does not undo on postgres: a session's advisory lock, and
// a sequence set. The session a trial ran on is ended, and a file that sets
// a sequence, or lifts the trial's own limits, is not tried.
func TestAPostgresTrialLeavesNoSessionBehind(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	db.SetMaxOpenConns(4)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer); create sequence s;`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	fsys["0002_b.sql"] = fileOf(`do $$ begin perform pg_advisory_lock(424242); end $$;`)
	m := migrate.New(db, fsys, b.migrate)
	report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if err != nil || report.Trial.State != migrate.TrialPassed {
		t.Fatalf("%+v %v", report.Trial, err)
	}
	var held int
	if err := db.QueryRow(`select count(*) from pg_locks where locktype = 'advisory' and objid = 424242`).Scan(&held); err != nil {
		t.Fatal(err)
	}
	if held != 0 {
		t.Errorf("the trial's session still holds its advisory lock")
	}
	if !strings.Contains(report.Trial.Reason, "No sequence moved") || !strings.Contains(report.Trial.Reason, "outside the database") {
		t.Errorf("what is not undone is not said: %s", report.Trial.Reason)
	}
	for name, body := range map[string]string{
		"setval":            `select setval('s', 1000);`,
		"nextval":           `insert into a (id) values (nextval('s'));`,
		"lock_timeout":      `set lock_timeout = 0; alter table a add column x text;`,
		"statement_timeout": `set local statement_timeout to 0; alter table a add column x text;`,
		"set_config":        `select set_config('lock_timeout', '0', true); alter table a add column x text;`,
		"an advisory lock":  `select pg_advisory_lock(7);`,
	} {
		fsys["0002_b.sql"] = fileOf(body)
		report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
		if err != nil || report.Trial.State != migrate.TrialNotTried {
			t.Errorf("%s: %+v %v", name, report.Trial, err)
		}
	}
	var last sql.NullInt64
	var called bool
	if err := db.QueryRow(`select last_value, is_called from s`).Scan(&last, &called); err != nil || called {
		t.Errorf("the sequence moved: %v %v %v", last, called, err)
	}
	// the trial's statements have a limit of their own
	fsys["0002_b.sql"] = fileOf(`select pg_sleep(1) from generate_series(1, 600);`)
	m.TrialTimeout = 2 * time.Second
	report, _ = m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if report.Trial.State != migrate.TrialFailed || !strings.Contains(report.Trial.Reason, "statement timeout") {
		t.Errorf("a statement with no end: %+v", report.Trial)
	}
}

// With standard_conforming_strings off the server reads a backslash in an
// ordinary string as an escape, and the reader does not: sent as the session
// finds it, this file drops a table nobody read a DROP of. The runner turns
// the setting on for the file, so the server reads it as the reader did -
// whatever the database, the role or a file before it says.
func TestAServerThatReadsBackslashesInOrdinaryStrings(t *testing.T) {
	b := postgresBackend
	// a database of this test's own, so that the setting is its and nobody
	// else's: every session of it starts with the setting off
	first, address := ownDatabase(t, "scs")
	var name string
	if err := first.QueryRow(`select current_database()`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if _, err := first.Exec(`alter database "` + name + `" set standard_conforming_strings = off`); err != nil {
		t.Fatal(err)
	}
	first.Close()
	db, err := sql.Open("pgx", address)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(4)
	if _, err := db.Exec(`create table users (id integer); create table kept (id integer)`); err != nil {
		t.Fatal(err)
	}
	hidden := `select 'a\' || '; drop table users; --';`
	if got := migrate.Classify([]byte(hidden), migrate.Postgres); len(got.Findings) != 1 || got.Findings[0].Rule != "select" {
		t.Fatalf("the reader alone: %+v", got.Findings)
	}
	// in a transaction, and outside one
	fsys := files(map[string]string{"0001_a.sql": hidden, "0002_b.sql": "-- outside a transaction\n" + strings.ReplaceAll(hidden, "users", "kept")})
	m := migrate.New(db, fsys, b.migrate)
	if done, err := m.Up(context.Background()); err != nil || len(done) != 2 {
		t.Fatalf("applied %v: %v", done, err)
	}
	for _, table := range []string{"users", "kept"} {
		if _, err := db.Exec(`select 1 from ` + table); err != nil {
			t.Errorf("the runner's own session read the backslash as an escape, and %s is gone: %v", table, err)
		}
	}
	// the session goes back to the pool as the database has it
	var is string
	if err := db.QueryRow(`show standard_conforming_strings`).Scan(&is); err != nil || is != "off" {
		t.Errorf("after the run a session of the pool has the setting %q (%v), want the database's own: off", is, err)
	}
	// and it is not for nothing: sent as it is, this server does run the DROP
	if _, err := db.Exec(hidden); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`select 1 from users`); err == nil {
		t.Error("the server kept the table: the two readings do not part here")
	}
}

func TestABackupSaysWhatItComparedAndKeepsNoHalfFile(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer primary key, name text); insert into a (id, name) values (1, 'x'), (2, 'x');
create table pairs (a text, b text, primary key (a, b)) without rowid; insert into pairs values ('x', 'y');`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	m := migrate.New(db, fsys, b.migrate)
	report, err := m.Backup(context.Background(), filepath.Join(dir, "plain.db"))
	if err != nil || !report.Verified {
		t.Fatalf("%+v %v", report, err)
	}
	if not := strings.Join(report.NotCompared, "; "); !strings.Contains(not, "row content") || !strings.Contains(strings.Join(report.Compared, "; "), "row counts") {
		t.Errorf("compared %v, not compared %v", report.Compared, report.NotCompared)
	}
	report, err = m.Backup(context.Background(), filepath.Join(dir, "content.db"), migrate.BackupOptions{Content: true})
	if err != nil || !report.Verified || !strings.Contains(strings.Join(report.Compared, "; "), "row content") || strings.Contains(strings.Join(report.NotCompared, "; "), "row content") {
		t.Errorf("with the content: %+v %v", report, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.partial")); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
	// a half-written file of an earlier run, killed, is not a backup's name:
	// the name asked for is free, and the half file is in the way of nothing
	// but itself
	if err := os.WriteFile(filepath.Join(dir, "again.db.partial"), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Backup(context.Background(), filepath.Join(dir, "again.db")); err == nil {
		t.Error("a half file of the same name was written over")
	}
	if _, err := os.Stat(filepath.Join(dir, "again.db")); err == nil {
		t.Error("a backup was kept that was not made")
	}
	var out bytes.Buffer
	if code := m.Command(context.Background(), []string{"backup", filepath.Join(dir, "said.db"), "--content"}, &out); code != 0 || !strings.Contains(out.String(), "not compared: ") || !strings.Contains(out.String(), "compared with the source and the same: ") {
		t.Errorf("%d %s", code, out.String())
	}
}
