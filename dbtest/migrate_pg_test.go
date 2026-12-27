package dbtest

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/migrate"
)

// What only a real Postgres can say of migrate check, the gate and backup.

// ownDatabase is a database of the test's own on the server DATABASE_URL
// names, dropped at the end, and its address
func ownDatabase(t *testing.T, what string) (*sql.DB, string) {
	t.Helper()
	raw := os.Getenv("DATABASE_URL")
	if raw == "" {
		t.Skip("DATABASE_URL is not set: postgres is not tested")
	}
	admin, err := sql.Open("pgx", raw)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("borgo_migrations_%s_%d", what, time.Now().UnixNano())
	if _, err := admin.Exec(`create database ` + name); err != nil {
		admin.Close()
		t.Fatalf("no database to test on: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	db, err := sql.Open("pgx", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Close()
		admin.Exec(`drop database ` + name + ` with (force)`)
		admin.Close()
	})
	return db, u.String()
}

func password(t *testing.T) string {
	u, err := url.Parse(os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	p, _ := u.User.Password()
	if p == "" {
		t.Skip("DATABASE_URL has no password to look for")
	}
	return p
}

func TestATrialLeavesNoLockNoTableAndNoRow(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id serial primary key, n integer); insert into a (n) values (1), (2);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	fsys["0002_b.sql"] = fileOf(`create table b (id integer); alter table a add column more text; insert into a (n) values (3); delete from a where n = 1;`)
	var before int64
	db.QueryRow(`select last_value from a_id_seq`).Scan(&before)
	m := migrate.New(db, fsys, b.migrate)
	report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	// the files applied, and the INSERT moved the serial column's sequence,
	// which the trial saw and says: its state is unknown, not passed
	if err != nil || report.Trial.State != migrate.TrialUnknown || len(report.Trial.Moved) != 1 || !strings.Contains(report.Trial.Moved[0], "a_id_seq") {
		t.Fatalf("%+v %v", report.Trial, err)
	}
	// a second session: nothing of this schema is locked by anybody
	other, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	var locks int
	if err := other.QueryRowContext(context.Background(), `select count(*) from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace where n.nspname = current_schema() and l.pid <> pg_backend_pid()`).Scan(&locks); err != nil || locks != 0 {
		t.Errorf("locks left after a trial: %d %v", locks, err)
	}
	var advisory int
	other.QueryRowContext(context.Background(), `select count(*) from pg_locks where locktype = 'advisory' and objid = $1`, migrate.LockKey("schema_migrations")&0xffffffff).Scan(&advisory)
	if advisory != 0 {
		t.Errorf("an advisory lock left after a trial: %d", advisory)
	}
	// and it can take the strongest lock at once
	if _, err := other.ExecContext(context.Background(), `begin; set local lock_timeout = '1s'; lock table a in access exclusive mode; commit`); err != nil {
		t.Errorf("the table is still held: %v", err)
	}
	if got := tables(t, b, db); got != "a,schema_migrations" {
		t.Errorf("tables after a trial: %s", got)
	}
	var rows, columns int
	db.QueryRow(`select count(*) from a`).Scan(&rows)
	db.QueryRow(`select count(*) from information_schema.columns where table_schema = current_schema() and table_name = 'a'`).Scan(&columns)
	if rows != 2 || columns != 2 {
		t.Errorf("after a trial: %d rows, %d columns", rows, columns)
	}
	// what does survive, and the report says so: the sequence the insert advanced
	var after int64
	db.QueryRow(`select last_value from a_id_seq`).Scan(&after)
	if after != before+1 || !strings.Contains(report.Trial.Reason, "sequence") {
		t.Errorf("the sequence went from %d to %d; the report says %q", before, after, report.Trial.Reason)
	}
}

// a table another session holds: the trial gives up after its lock_timeout
// and is a failure that says so, not a wait
func TestATrialDoesNotQueueBehindALock(t *testing.T) {
	b := postgresBackend
	db := b.open(t)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer);`})
	if _, err := up(t, b, db, fsys); err != nil {
		t.Fatal(err)
	}
	holder, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	if _, err := holder.ExecContext(context.Background(), `begin; lock table a in access exclusive mode`); err != nil {
		t.Fatal(err)
	}
	defer holder.ExecContext(context.Background(), `rollback`)
	fsys["0002_b.sql"] = fileOf(`alter table a add column more text;`)
	start := time.Now()
	report, err := migrate.New(db, fsys, b.migrate).Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if err != nil || report.Trial.State != migrate.TrialFailed || !strings.Contains(report.Trial.Reason, "lock timeout") {
		t.Errorf("%+v %v", report.Trial, err)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Errorf("the trial waited %s", took)
	}
}

// two processes started together, both with the gate: both refuse, nothing
// runs; then without it, each file runs once
func TestTwoRunnersRaceUnderTheGate(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		fsys := files(map[string]string{
			"0001_a.sql": `create table a (id integer);`,
			"0002_b.sql": `drop table a;`,
		})
		race := func(gate []migrate.Class) (applied int, errs []error) {
			var wg sync.WaitGroup
			var mu sync.Mutex
			for i := 0; i < 4; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					m := migrate.New(db, fsys, b.migrate)
					m.Gate = gate
					done, err := m.Up(context.Background())
					mu.Lock()
					applied += len(done)
					if err != nil {
						errs = append(errs, err)
					}
					mu.Unlock()
				}()
			}
			wg.Wait()
			return
		}
		applied, errs := race([]migrate.Class{migrate.Destructive})
		if applied != 0 || len(errs) != 4 {
			t.Fatalf("gated: %d applied, %v", applied, errs)
		}
		// sqlite rolls the table of records back with the refusal
		if got := tables(t, b, db); got != "schema_migrations" && got != "" {
			t.Errorf("tables after a gated race: %s", got)
		}
		applied, errs = race(nil)
		if applied != 2 || len(errs) != 0 {
			t.Errorf("ungated: %d applied, %v", applied, errs)
		}
	})
}

// nothing the commands print holds the password, whatever fails
func TestNoOutputHoldsThePassword(t *testing.T) {
	// it makes two roles, which are the server's and not a database's: only
	// on a server where that was said to be fine
	if os.Getenv("BORGO_TEST_MAY_CREATE_ROLES") == "" {
		t.Skip("BORGO_TEST_MAY_CREATE_ROLES is not set: no role is made on this server")
	}
	password(t)
	// a role of the test's own, with a password that is part of no other word
	admin := postgresBackend.open(t)
	secret := fmt.Sprintf("S3cr3t%d", time.Now().UnixNano())
	owner := fmt.Sprintf("borgo_migrations_rw_%d", time.Now().UnixNano())
	if _, err := admin.Exec(`create role ` + owner + ` login password '` + secret + `'`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Exec(`drop owned by ` + owner + ` cascade; drop role ` + owner) })
	if _, err := admin.Exec(`grant create on schema ` + currentSchema(t, admin) + ` to ` + owner + `; grant usage on schema ` + currentSchema(t, admin) + ` to ` + owner); err != nil {
		t.Fatal(err)
	}
	ru, _ := url.Parse(os.Getenv("DATABASE_URL"))
	ru.User = url.UserPassword(owner, secret)
	q := ru.Query()
	q.Set("search_path", currentSchema(t, admin))
	ru.RawQuery = q.Encode()
	raw := ru.String()
	say := func(db *sql.DB, fsys map[string]string, args ...string) string {
		var out bytes.Buffer
		migrate.New(db, files(fsys), migrate.Postgres).Command(context.Background(), args, &out)
		return out.String()
	}
	clean := func(what, out string) {
		t.Helper()
		if out == "" {
			t.Errorf("%s: nothing was said", what)
		}
		if strings.Contains(out, secret) || strings.Contains(out, "postgres://") {
			t.Errorf("%s: %s", what, out)
		}
	}
	one := map[string]string{"0001_a.sql": `create table a (id integer);`}
	// a server that is not there
	u, _ := url.Parse(raw)
	u.Host = "127.0.0.1:1"
	gone, _ := sql.Open("pgx", u.String())
	defer gone.Close()
	for _, args := range [][]string{{"status"}, {"check"}, {"up"}, {"check", "--json"}} {
		clean("no server, "+args[0], say(gone, one, args...))
	}
	// a password that is wrong: the right one is in no message, nor is the wrong one
	u, _ = url.Parse(raw)
	u.User = url.UserPassword(u.User.Username(), "wrong-"+secret+"-wrong")
	denied, _ := sql.Open("pgx", u.String())
	defer denied.Close()
	clean("a wrong password", say(denied, one, "check"))
	// a file that is not SQL, in the trial and in the run
	db, _ := sql.Open("pgx", raw)
	defer db.Close()
	broken := map[string]string{"0001_a.sql": `create table a (id integer);`, "0002_b.sql": `creat table b (id integer);`}
	if out := say(db, broken, "check", "--try"); !strings.Contains(out, "0002_b.sql") || !strings.Contains(out, "syntax error") {
		t.Errorf("a syntax error in a trial: %s", out)
	} else {
		clean("a syntax error in a trial", out)
	}
	out := say(db, broken, "up")
	if !strings.Contains(out, "applied 0001_a.sql") || !strings.Contains(out, "migrate: 0002_b.sql:") || !strings.Contains(out, "syntax error") {
		t.Errorf("a syntax error: %s", out)
	}
	clean("a syntax error", out)
	// a role that may not: its own password is in no message either
	role := fmt.Sprintf("borgo_migrations_ro_%d", time.Now().UnixNano())
	if _, err := admin.Exec(`create role ` + role + ` login password '` + secret + `-role'`); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(`drop role ` + role)
	u, _ = url.Parse(os.Getenv("DATABASE_URL"))
	u.User = url.UserPassword(role, secret+"-role")
	limited, _ := sql.Open("pgx", u.String())
	defer limited.Close()
	out = say(limited, map[string]string{"0001_a.sql": `create schema nope;`}, "up")
	if !strings.Contains(out, "permission denied") {
		t.Errorf("a permission error: %s", out)
	}
	clean("a permission error", out)
	clean("backup", say(db, one, "backup", filepath.Join(t.TempDir(), "b.dump")))
}

func TestAPostgresBackupIsRestoredIntoAScratchDatabaseAndCompared(t *testing.T) {
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is not on PATH", tool)
		}
	}
	secret := password(t)
	source, sourceURL := ownDatabase(t, "src")
	scratch, scratchURL := ownDatabase(t, "dst")
	fsys := files(map[string]string{"0001_a.sql": `create table a (id integer primary key, name text not null);
create table "odd "" name" (id integer);
create index a_name on a (name);
insert into a (id, name) values (1, 'x'), (2, 'y'), (3, 'z');
insert into "odd "" name" (id) values (1);
grant select on a to public;
create sequence counted; select setval('counted', 41);
create view named as select name from a;
create function touched() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger a_touched before update on a for each row execute function touched();
create type mood as enum ('fine', 'better');`})
	if _, err := migrate.New(source, fsys, migrate.Postgres).Up(context.Background()); err != nil {
		t.Fatal(err)
	}
	m := migrate.New(source, fsys, migrate.Postgres)
	dir := t.TempDir()
	path := filepath.Join(dir, "first.dump")
	report, err := m.BackupPostgres(context.Background(), path, migrate.PostgresBackup{Source: sourceURL, RestoreInto: scratchURL})
	if err != nil {
		t.Fatal(err)
	}
	if !report.Verified || report.Tables != 3 || report.Rows != 5 || report.Migrations != 1 || !report.Held {
		t.Errorf("%+v", report)
	}
	// the file is the whole logical backup: the grant is in it, and - the
	// scratch role being a superuser of a server that has the roles - was
	// restored and compared
	var acl string
	if err := scratch.QueryRow(`select coalesce(relacl::text, '') from pg_class where relname = 'a'`).Scan(&acl); err != nil || !strings.Contains(acl, "=r/") {
		t.Errorf("the grant to public in what was restored: %q %v", acl, err)
	}
	said := strings.Join(report.Compared, "; ")
	for _, what := range []string{"row counts", "views", "functions", "triggers", "sequence values", "owners and grants"} {
		if !strings.Contains(said, what) {
			t.Errorf("compared, and not said: %s (%s)", what, said)
		}
	}
	if not := strings.Join(report.NotCompared, "; "); !strings.Contains(not, "row content") || report.RestoredWithoutOwners {
		t.Errorf("not compared: %s; without owners: %v", not, report.RestoredWithoutOwners)
	}
	var seq int64
	if err := scratch.QueryRow(`select last_value from counted`).Scan(&seq); err != nil || seq != 41 {
		t.Errorf("the sequence restored: %d %v", seq, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.partial")); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
	// and with the content: every row of every table, by a checksum
	withContent, contentURL := ownDatabase(t, "dst3")
	_ = withContent
	report, err = m.BackupPostgres(context.Background(), filepath.Join(dir, "content.dump"), migrate.PostgresBackup{Source: sourceURL, RestoreInto: contentURL, Content: true})
	if err != nil || !strings.Contains(strings.Join(report.Compared, "; "), "row content") || strings.Contains(strings.Join(report.NotCompared, "; "), "row content") {
		t.Errorf("with the content: %+v %v", report, err)
	}
	if info, err := os.Stat(path); err != nil || info.Size() == 0 || info.Mode().Perm() != 0o600 {
		t.Errorf("the dump: %v %v", info, err)
	}
	var n int
	if err := scratch.QueryRow(`select count(*) from a`).Scan(&n); err != nil || n != 3 {
		t.Errorf("rows restored: %d %v", n, err)
	}
	// a second time: the scratch database is not empty now, and is refused
	second := filepath.Join(dir, "second.dump")
	_, err = m.BackupPostgres(context.Background(), second, migrate.PostgresBackup{Source: sourceURL, RestoreInto: scratchURL})
	if err == nil || !strings.Contains(err.Error(), "not empty") {
		t.Errorf("a scratch database that is not empty: %v", err)
	}
	if _, statErr := os.Stat(second); statErr == nil {
		t.Error("a dump was kept that was not verified")
	}
	if err := scratch.QueryRow(`select count(*) from a`).Scan(&n); err != nil || n != 3 {
		t.Errorf("the scratch database was touched: %d %v", n, err)
	}
	// the source itself, under another spelling of its address, is refused
	alias := strings.Replace(sourceURL, "127.0.0.1", "localhost", 1)
	_, err = m.BackupPostgres(context.Background(), second, migrate.PostgresBackup{Source: sourceURL, RestoreInto: alias})
	if err == nil || !strings.Contains(err.Error(), "the database the backup is taken of") {
		t.Errorf("restoring into the source: %v", err)
	}
	if err := source.QueryRow(`select count(*) from a`).Scan(&n); err != nil || n != 3 {
		t.Errorf("the source: %d %v", n, err)
	}
	// the command: addresses from the environment, and none in what it says
	third, thirdURL := ownDatabase(t, "dst2")
	_ = third
	t.Setenv("BORGO_TEST_SOURCE", sourceURL)
	t.Setenv("BORGO_TEST_SCRATCH", thirdURL)
	var out bytes.Buffer
	code := m.Command(context.Background(), []string{"backup", filepath.Join(dir, "third.dump"), "--source", "env:BORGO_TEST_SOURCE", "--restore-into", "env:BORGO_TEST_SCRATCH"}, &out)
	if code != 0 || !strings.Contains(out.String(), "verified") {
		t.Errorf("%d %s", code, out.String())
	}
	// a failure of the tools is said without the address
	out.Reset()
	bad := strings.Replace(thirdURL, "@", "x@", 1)
	t.Setenv("BORGO_TEST_SOURCE", bad)
	code = m.Command(context.Background(), []string{"backup", filepath.Join(dir, "fourth.dump"), "--source", "env:BORGO_TEST_SOURCE", "--restore-into", scratchURL, "--json"}, &out)
	if code != 1 {
		t.Errorf("a wrong password for pg_dump: %d %s", code, out.String())
	}
	if strings.Contains(out.String(), ":"+secret) || strings.Contains(out.String(), secret+"x") || strings.Contains(out.String(), "postgres://") {
		t.Errorf("an address or a password in the output: %s", out.String())
	}
}

func currentSchema(t *testing.T, db *sql.DB) string {
	t.Helper()
	var name string
	if err := db.QueryRow(`select current_schema()`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	return name
}
