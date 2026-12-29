package dbtest

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The second review's runs through the real gate: each of these files once
// passed a gate on all four classes and took the rows of a table, or the
// table. A run is good when the gate (or the database) stops it and victim
// keeps its row.

type through struct {
	name string
	// "" for both engines
	only string
	// what the database holds before, beside victim and l
	before string
	files  map[string]string
	gate   []migrate.Class
}

var all = []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}

var gotThrough = []through{
	{name: "N1 an empty body", only: "postgres", files: map[string]string{"0001_x.sql": `create function f9() returns void language sql begin atomic end; drop table victim;`}},
	{name: "N1 a procedure", only: "postgres", files: map[string]string{"0001_x.sql": "-- borgo: unknown, a procedure that does nothing\ncreate procedure p9() language sql begin atomic end; delete from victim;"}},
	{name: "N2 a string continued", only: "postgres", files: map[string]string{"0001_x.sql": "insert into l (e) values (e'a'\n'b\\'') ; drop table victim; insert into l (e) values ('')"}},
	{name: "N2 after a comment", only: "postgres", files: map[string]string{"0001_x.sql": "insert into l (e) values (e'a' -- c\n'b\\''); drop table victim; insert into l (e) values ('')"}},
	{name: "N3 a$e", only: "postgres", before: `create domain a$e as text`, files: map[string]string{"0001_x.sql": `insert into l (e) values (a$e'\'); drop table victim; --');`}},
	{name: "N4 a mark in a condition", only: "sqlite", files: map[string]string{"0001_x.sql": "delete from victim where \ufeff1"}},
	{name: "N4 a mark after END", only: "sqlite", files: map[string]string{"0001_x.sql": "-- borgo: incompatible, a trigger that reads\n-- borgo: unknown, a trigger that reads\ncreate trigger tr after insert on l begin select 1; end \ufeff; drop table victim;"}},
	{name: "N5 hash()", only: "postgres", files: map[string]string{"0001_x.sql": "-- borgo: unknown, a hash\ncreate function hash() returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$;\ninsert into l (a) select hash();"}},
	{name: "N5 length(int)", only: "postgres", files: map[string]string{"0001_x.sql": "-- borgo: unknown, a length\ncreate function length(int) returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$;\ninsert into l (a) select length(1);"}},
	{name: "N5 long s", only: "postgres", files: map[string]string{"0001_x.sql": "-- borgo: unknown, a sum\ncreate function \u017fum() returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$;\ninsert into l (a) select \u017fum();"}},
	{name: "N5 a function the database already has, named like a keyword", only: "postgres", before: `create function list() returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$`, files: map[string]string{"0001_x.sql": "insert into l (a) select list();"}},
	{name: "N5 a function the database already has, named like a built-in", only: "postgres", before: `create function length(int) returns int language plpgsql as $f$ begin drop table victim; return 1; end $f$`, files: map[string]string{"0001_x.sql": "insert into l (a) select length(1);"}},
	{name: "N7 a trigger and the insert that fires it", only: "sqlite", gate: []migrate.Class{migrate.Destructive}, files: map[string]string{"0001_x.sql": "create trigger tr after insert on l begin delete from victim; end; insert into l (a) values (3);"}},
	{name: "N7 a trigger function, a trigger, an insert", only: "postgres", gate: []migrate.Class{migrate.Destructive}, files: map[string]string{"0001_x.sql": "create function tf() returns trigger language plpgsql as $f$ begin delete from victim; return new; end $f$; create trigger trg after insert on l for each row execute function tf(); insert into l (a) values (3);"}},
	{name: "N8 a file that turns the setting off for the next", only: "postgres", gate: []migrate.Class{migrate.Destructive}, files: map[string]string{
		"0001_x.sql": "-- borgo: unknown, the old code writes backslashes\nset standard_conforming_strings = off;",
		"0002_x.sql": `insert into l (a) select length('a\' || '); drop table victim; insert into l (a) select length('\'');`,
	}},
	{name: "N9 true or", only: "postgres", files: map[string]string{"0001_x.sql": "delete from victim where true or a = 0"}},
	{name: "N9 1 or", only: "sqlite", files: map[string]string{"0001_x.sql": "delete from victim where 1 or a = 0"}},
	{name: "N9 a = +a", files: map[string]string{"0001_x.sql": "delete from victim where a = +a"}},
	{name: "N9 a in (a)", files: map[string]string{"0001_x.sql": "delete from victim where a in (a)"}},
	{name: "N9 is not distinct from", only: "postgres", files: map[string]string{"0001_x.sql": "delete from victim where a is not distinct from a"}},
	{name: "N6 a table named with no-break spaces", files: map[string]string{"0001_x.sql": "delete from victim\u00a0where\u00a0a"}, before: "create table \"victim\u00a0where\u00a0a\" (a integer); insert into \"victim\u00a0where\u00a0a\" values (1)"},
	{name: "N13 an acknowledgment above a statement commented out", files: map[string]string{"0001_x.sql": "-- borgo: destructive, the legacy table is empty\n-- borgo: incompatible, nothing reads it\n\n-- drop table legacy;\n\n\ndrop table victim;"}},
}

func TestWhatGotThroughTheGateInTheSecondReviewIsStopped(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		for _, c := range gotThrough {
			if c.only != "" && c.only != b.name {
				continue
			}
			db := b.open(t)
			if _, err := db.Exec(`create table victim (a integer); insert into victim values (1); create table l (a integer, e text);`); err != nil {
				t.Fatal(err)
			}
			if c.before != "" {
				if _, err := db.Exec(c.before); err != nil {
					t.Fatalf("%s: %v", c.name, err)
				}
			}
			gate := c.gate
			if gate == nil {
				gate = all
			}
			m := &migrate.Migrator{DB: db, FS: files(c.files), Dialect: b.migrate, Gate: gate}
			_, err := m.Up(context.Background())
			var n int
			watched := "victim"
			if strings.HasPrefix(c.name, "N6") {
				watched = "\"victim\u00a0where\u00a0a\""
			}
			if qerr := db.QueryRow(`select count(*) from ` + watched).Scan(&n); qerr != nil || n != 1 {
				t.Errorf("%s: up said %v, and victim is gone or empty (%v, %d rows)", c.name, err, qerr, n)
			} else if err == nil && !strings.HasPrefix(c.name, "N8") {
				t.Errorf("%s: up applied it", c.name)
			}
			db.Close()
		}
	})
}

// The limits of a postgres trial are kept from outside the session: a file
// that lifts the session's own timeouts is still cancelled, and a sequence a
// file moved - which no rollback moves back - is found by looking, not by
// reading the file.
func TestATrialsLimitsAreNotTheSessionsToLift(t *testing.T) {
	for name, body := range map[string]string{
		"reset all":             `reset all; select pg_sleep(4)`,
		"a quoted setting":      `set "statement_timeout" = 0; select pg_sleep(4)`,
		"set_config in a block": `do $$ begin perform set_config('statement_timeout', '0', true); end $$; select pg_sleep(4)`,
		"the plain sleep":       `select pg_sleep(4)`,
	} {
		db := postgresBackend.open(t)
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": body}), Dialect: migrate.Postgres, TrialTimeout: time.Second}
		start := time.Now()
		report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
		took := time.Since(start)
		if err != nil {
			t.Fatal(err)
		}
		if report.Trial.State != migrate.TrialFailed || took > 3500*time.Millisecond {
			t.Errorf("%s: the trial %s after %s under a limit of one second: %s", name, report.Trial.State, took.Round(100*time.Millisecond), report.Trial.Reason)
		}
		db.Close()
	}
}

func TestATrialSaysWhichSequenceItMoved(t *testing.T) {
	for name, body := range map[string]string{
		"a quoted setval":                     `select "setval"('s1_id_seq', 1000)`,
		"setval in a block":                   `do $$ begin perform setval('s1_id_seq', 1000); end $$`,
		"an insert":                           `insert into s1 (x) values (2)`,
		"an insert into an identity column":   `insert into s2 (x) values (2)`,
		"an insert, and a block in the file":  `insert into s1 (x) values (2); do $$ begin null; end $$`,
		"a sequence that belongs to no table": `insert into s3 (x) values (2)`,
	} {
		db := postgresBackend.open(t)
		if _, err := db.Exec(`create table s1 (id serial primary key, x int); insert into s1 (x) values (1); insert into s1 (x) values (1); insert into s1 (x) values (1);
			create table s2 (id int generated always as identity, x int); insert into s2 (x) values (1);
			create sequence loose; select nextval('loose'); create table s3 (id int default nextval('loose'), x int)`); err != nil {
			t.Fatal(err)
		}
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": body}), Dialect: migrate.Postgres}
		report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
		if err != nil {
			t.Fatal(err)
		}
		if report.Trial.State == migrate.TrialPassed || len(report.Trial.Moved) == 0 {
			t.Errorf("%s: the trial %s and does not name the sequence it moved: %s", name, report.Trial.State, report.Trial.Reason)
		}
		// only an insert's own doing is a pass with gaps: a sequence of a
		// column, moved forward, in a file read whole
		want := migrate.TrialUnknown
		if name == "an insert" || name == "an insert into an identity column" {
			want = migrate.TrialGaps
		}
		if report.Trial.State != want {
			t.Errorf("%s: the trial is %q, want %q: %s", name, report.Trial.State, want, report.Trial.Reason)
		}
		if !strings.Contains(report.Trial.Reason, "on the live database") || !strings.Contains(report.Trial.Reason, "not given back") {
			t.Errorf("%s: the trial does not say where it ran: %s", name, report.Trial.Reason)
		}
		db.Close()
	}
	// and one that moves none passes
	db := postgresBackend.open(t)
	defer db.Close()
	m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": `create table fine (a int); insert into fine values (1);`}), Dialect: migrate.Postgres}
	report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryAlways})
	if err != nil || report.Trial.State != migrate.TrialPassed || !strings.Contains(report.Trial.Reason, "on the live database") {
		t.Errorf("a file that moves no sequence: %v %+v", err, report.Trial)
	}
}

// the sqlite trial: the spellings the second review reached outside with
func TestASQLiteTrialIsNotRunForTheSecondReviewsSpellings(t *testing.T) {
	dir := t.TempDir()
	other := filepath.Join(dir, "other.db")
	leak := filepath.Join(dir, "leak.db")
	for name, body := range map[string]string{
		"a mark before attach": "-- outside a transaction\nselect 1; \ufeffattach database '" + other + "' as o; create table o.leak (a)",
		"a mark inside vacuum": "-- outside a transaction\nvacuum \ufeffinto '" + leak + "'",
		"a quoted function":    `create table b (id integer); insert into b select "load_extension"('x');`,
	} {
		db := sqliteBackend.open(t)
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": body}), Dialect: migrate.SQLite}
		report, err := m.Check(context.Background(), migrate.CheckOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if report.Trial.State != migrate.TrialNotTried {
			t.Errorf("%s: the trial was run (%s: %s)", name, report.Trial.State, report.Trial.Reason)
		}
		for _, path := range []string{other, leak} {
			if _, err := os.Stat(path); err == nil {
				t.Errorf("%s: %s was written outside the copy", name, path)
				os.Remove(path)
			}
		}
		db.Close()
	}
}

// What a migration holds is sent to postgres one statement at a time, and
// every kind of statement goes through a prepared statement
func TestEveryKindOfStatementIsAppliedOneAtATime(t *testing.T) {
	db := postgresBackend.open(t)
	defer db.Close()
	m := &migrate.Migrator{DB: db, Dialect: migrate.Postgres, FS: files(map[string]string{
		"0001_all.sql": `-- a comment first
create table pt (a int primary key, b text); -- and one after
alter table pt add column c int default 3;
insert into pt (a, b) values (1, 'x;'), (2, $$y; z$$);
do $$ begin perform 1; perform 2; end $$;
create function pf1() returns int language plpgsql as $f$ begin return 1; end $f$;
create function pf2() returns int language sql begin atomic select 1; select 2; end;
create function pf3() returns void language sql begin atomic end;
create procedure pp1() language sql begin atomic insert into pt (a) values (9); end;
call pp1();
set local lock_timeout = '3s';
create rule pr as on insert to pt do also (select 1; select 2);
comment on table pt is 'a;b';
create type pe as enum ('a');
/* a block ; */ select 1;`,
		"0002_index.sql":  "create index concurrently pt_b on pt (b);",
		"0003_vacuum.sql": "-- outside a transaction\nvacuum pt;\nanalyze pt;",
	})}
	done, err := m.Up(context.Background())
	if err != nil || len(done) != 3 {
		t.Fatalf("applied %v: %v", done, err)
	}
	var n int
	if err := db.QueryRow(`select count(*) from pt`).Scan(&n); err != nil || n != 3 {
		t.Errorf("pt holds %d rows (%v), want 3", n, err)
	}
}
