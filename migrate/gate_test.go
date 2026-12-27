package migrate

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func pendingFile(name, body string) file {
	return file{name: name, body: body, sum: Checksum([]byte(body))}
}

// a gate judges what it could read: what it could not is not let through
// under the name of a class it was never held to
func TestAGateStopsOnWhatCouldNotBeRead(t *testing.T) {
	for _, sql := range []string{
		`select drop_everything();`,
		`do $$ begin execute 'drop table a'; end $$;`,
		`create or replace function f() returns void language sql as $$ delete from a $$;`,
		`call archive();`,
	} {
		for _, gate := range [][]Class{{Destructive}, {Blocking}, {Incompatible}} {
			err := gated(gate, Postgres, []file{pendingFile("0002_x.sql", sql)}, nil, nil)
			if !errors.Is(err, ErrGate) || !strings.Contains(err.Error(), "could not be read") {
				t.Errorf("%v lets %q through: %v", gate, sql, err)
			}
		}
		// said in the file, on purpose, it passes
		acknowledged := "-- borgo: unknown, calls a function that only archives\n" + sql
		if err := gated([]Class{Destructive}, Postgres, []file{pendingFile("0002_x.sql", acknowledged)}, nil, nil); err != nil {
			t.Errorf("acknowledged: %v", err)
		}
	}
	// what was read and is of another class is not the gate's
	if err := gated([]Class{Destructive}, Postgres, []file{pendingFile("0002_x.sql", `create index a_n on a (n);`)}, nil, nil); err != nil {
		t.Errorf("a blocking statement under a gate on destructive: %v", err)
	}
	// no gate, no refusal
	if err := gated(nil, Postgres, []file{pendingFile("0002_x.sql", `select drop_everything();`)}, nil, nil); err != nil {
		t.Errorf("no gate: %v", err)
	}
	// a symbolic link is refused by any gate, and no line in what it points at vouches for it
	linked := pendingFile("0002_x.sql", "-- borgo: unknown, it is fine\ncreate table b (id integer);")
	err := gated([]Class{Destructive}, Postgres, []file{linked}, nil, map[string]bool{"0002_x.sql": true})
	if !errors.Is(err, ErrGate) || !strings.Contains(err.Error(), "symbolic link") {
		t.Errorf("a symbolic link: %v", err)
	}
	// the report's own gate says the same
	report := CheckReport{Migrations: []Checked{{Name: "0002_x.sql", Review: Classify([]byte(`select drop_everything();`), Postgres)}}}
	if got := strings.Join(report.failed([]Class{Destructive}, false), ","); got != "unknown" {
		t.Errorf("check --fail-on destructive: %q", got)
	}
	if got := strings.Join(report.failed(nil, true), ","); got != "" {
		t.Errorf("check --fail-on order: %q", got)
	}
}

func TestAWhereThatNamesNoColumnFiltersNothing(t *testing.T) {
	for _, sql := range []string{
		`delete from a where 2 > 1`,
		`delete from a where not false`,
		`delete from a where 1 = 1 and true`,
		`delete from a where (1=1)`,
		`delete from a where now() is not null`,
		`update a set n = 0 where 1::int = 1`,
		`update a set n = 0 where true returning id`,
		`with gone as (delete from a where 0 = 0 returning id) select count(*) from gone`,
	} {
		for _, d := range []Dialect{Postgres, SQLite} {
			if got := classes(sql, d); !strings.Contains(got, "destructive") {
				t.Errorf("%s: %q is %q", d, sql, got)
			}
		}
	}
	// a column makes it a filter the reader does not evaluate: said in the docs
	for _, sql := range []string{`delete from a where id > 0`, `delete from a where a.id=1`, `update a set n = 0 where "n" is null`, `delete from a where exists (select 1 from b where b.a = a.id)`} {
		if got := classes(sql, Postgres); got != "" {
			t.Errorf("%q is %q", sql, got)
		}
	}
}

func TestARebuildCopiesEveryRow(t *testing.T) {
	rebuild := func(copy string) string {
		return "create table new_a (id integer primary key);\n" + copy + ";\ndrop table a;\nalter table new_a rename to a;"
	}
	for _, whole := range []string{`insert into new_a (id) select id from a`, `insert into new_a select * from a order by id`, `INSERT INTO new_a(id) SELECT id FROM a`} {
		if got := classes(rebuild(whole), SQLite); got != "incompatible,unknown" {
			t.Errorf("%q: %q", whole, got)
		}
	}
	for _, part := range []string{
		`insert into new_a (id) select id from a where false`,
		`insert into new_a (id) select id from a limit 0`,
		`insert into new_a (id) select a.id from a join b on b.id = a.id`,
		`insert into new_a (id) select id from a, b`,
		`insert into new_a (id) select distinct id from a`,
		`insert into new_a (id) select id from a group by id`,
		`insert into new_a (id) select id from b where id in (select id from a)`,
		`insert into new_a (id) select id from a union select id from b where false`,
	} {
		if got := classes(rebuild(part), SQLite); !strings.Contains(got, "destructive") {
			t.Errorf("%q: %q", part, got)
		}
	}
}

// what the documentation names volatile rewrites the table; what it names
// stable does not; anything else is not guessed at
func TestADefaultIsJudgedByWhatTheDocumentationSays(t *testing.T) {
	for sql, want := range map[string]string{
		`alter table a add column at timestamptz default now()`:                   "",
		`alter table a add column at timestamptz default transaction_timestamp()`: "",
		`alter table a add column at timestamptz default current_timestamp`:       "",
		`alter table a add column n numeric(10,2) default 0`:                      "",
		`alter table a add column at timestamptz default clock_timestamp()`:       "blocking",
		`alter table a add column r float8 default random()`:                      "blocking",
		`alter table a add column t text default timeofday()`:                     "blocking",
		`alter table a add column id2 uuid default gen_random_uuid()`:             "blocking",
		`alter table a add column n bigint default nextval('s')`:                  "blocking",
		`alter table a add column n bigserial`:                                    "blocking",
		`alter table a add column t text default lower('X')`:                      "",
		`alter table a add column t text default my_lower('X')`:                   "unknown",
		`alter table a add column c int default 1 + floor(random()*10)::int`:      "blocking",
		`alter table a add column c posint`:                                       "unknown",
		`alter table a add column c int unique`:                                   "blocking,incompatible",
		`alter table a add column c int references u`:                             "blocking,incompatible",
		`alter table a add column n bigint generated always as identity`:          "blocking",
	} {
		if got := classes(sql, Postgres); got != want {
			t.Errorf("%q is %q, want %q", sql, got, want)
		}
	}
}

func TestNoAddressAndNoPasswordIsShown(t *testing.T) {
	a, err := parseAddress("postgres://app:p%40ss:w0rd-Xy@db.example.com/app?sslmode=require", "the source")
	if err != nil || a.password != "p@ss:w0rd-Xy" || a.port != "5432" || a.database != "app" {
		t.Fatalf("%+v %v", a, err)
	}
	said := mask(`connection to "postgres://app:p%40ss:w0rd-Xy@db.example.com/app?sslmode=require" failed: password "p@ss:w0rd-Xy" (p%40ss%3Aw0rd-Xy)`, []pgAddress{a})
	if strings.Contains(said, "w0rd") || strings.Contains(said, "postgres://") {
		t.Error(said)
	}
	// an address that cannot be read is refused without being quoted
	for _, bad := range []string{"postgres://app:S3cr3tWord@", "mysql://app:S3cr3tWord@h/db", "app:S3cr3tWord@h/db", "postgres://app:S3cr3tWord@h/", "postgres://app:S3cr3tWord@h/-d", "postgres://app:S3cr3tWord@h:port/db"} {
		_, err := parseAddress(bad, "the scratch database")
		if err == nil || strings.Contains(err.Error(), "S3cr3tWord") {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if !a.same(a) {
		t.Error("an address is not itself")
	}
	local, _ := parseAddress("postgres://u@localhost:5433/x", "a")
	loop, _ := parseAddress("postgresql://v:pw@127.0.0.1:5433/x?sslmode=disable", "b")
	other, _ := parseAddress("postgres://u@localhost:5433/y", "c")
	if !local.same(loop) || local.same(other) {
		t.Error("localhost and 127.0.0.1 are one host; x and y are two databases")
	}
}

// the copy a trial is made on is this user's alone, and what an earlier run
// could not remove is removed by the next one, a day later
func TestTheScratchFolderOfATrial(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	t.Setenv("TMP", os.Getenv("TMPDIR"))
	t.Setenv("TEMP", os.Getenv("TMPDIR"))
	stale := filepath.Join(os.TempDir(), "borgo-migrate-check-stale")
	fresh := filepath.Join(os.TempDir(), "borgo-migrate-check-fresh")
	other := filepath.Join(os.TempDir(), "something-else")
	for _, d := range []string{stale, fresh, other} {
		if err := os.MkdirAll(filepath.Join(d, "sub"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-25 * time.Hour)
	os.Chtimes(stale, old, old)
	os.Chtimes(other, old, old)
	dir, path, err := newScratch()
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if _, err := os.Stat(stale); err == nil {
		t.Error("a folder a day old was left")
	}
	for _, kept := range []string{fresh, other} {
		if _, err := os.Stat(kept); err != nil {
			t.Errorf("%s was removed", kept)
		}
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() != 0 {
		t.Fatalf("the file sqlite is to write into: %v", err)
	}
	if runtime.GOOS != "windows" {
		if dirInfo, _ := os.Stat(dir); dirInfo.Mode().Perm() != 0o700 || info.Mode().Perm() != 0o600 {
			t.Errorf("the folder is %o and the file %o", dirInfo.Mode().Perm(), info.Mode().Perm())
		}
	}
}

// A password that is also part of a longer name is left in the name: cut out
// of it, the name would show where the password stood
func TestAPasswordInsideANameIsNotCutOutOfIt(t *testing.T) {
	a := pgAddress{raw: "postgres://app:bk@db.internal:5432/shop_bknone", password: "bk"}
	said := mask(`connection to "shop_bknone" failed for app: bk is not the password (postgres://app:bk@db.internal:5432/shop_bknone)`, []pgAddress{a})
	if said != `connection to "shop_bknone" failed for app: *** is not the password (***)` {
		t.Errorf("%s", said)
	}
}
