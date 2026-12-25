package migrate

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func sourced(app map[string]string, pkg string, own map[string]string) *Migrator {
	return &Migrator{FS: files(app), Dialect: SQLite, Sources: []Source{{Name: pkg, FS: files(own)}}}
}

func TestAPackagesFilesFollowTheAppsUnderItsName(t *testing.T) {
	m := sourced(map[string]string{"0001_init.sql": "create table tasks (id integer);"}, "analytics",
		map[string]string{"0001_views.sql": "create table analytics_views (id integer);\ncreate index analytics_views_path on analytics_views (id);"})
	got, err := m.files()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range got {
		names = append(names, f.name)
	}
	if want := []string{"0001_init.sql", "analytics/0001_views.sql"}; !reflect.DeepEqual(names, want) {
		t.Fatalf("files = %v, want %v", names, want)
	}
}

func TestAPackageTouchesOnlyItsOwnNames(t *testing.T) {
	refused := map[string]string{
		"create table users (id integer);":                       "users",
		"create table if not exists public.users (id integer);":  "users",
		"alter table tasks add column seen integer;":             "tasks",
		"drop table if exists tasks;":                            "tasks",
		"create unique index tasks_one on analytics_views (id);": "tasks_one",
		"create index analytics_one on tasks (id);":              "tasks",
		"drop index tasks_one;":                                  "tasks_one",
		"create table \"analytics_views\" (id integer);":         "in quotes",
		"create table analyticsviews (id integer);":              "analyticsviews",
		"drop table analytics_views;\ndrop table tasks;":         "tasks",
		"create table scratch (id integer);":                     "scratch",
	}
	for sql, word := range refused {
		_, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), word) || !strings.Contains(err.Error(), "analytics/0001_x.sql") || !strings.Contains(err.Error(), "[BORGO_E9050]") {
			t.Errorf("%q: err = %v, want a refusal naming %s and the file", sql, err, word)
		}
	}
	// two of the files above as they were first written: a list of names in
	// one drop and a temporary table are no forms of the grammar, so the
	// refusal is of the form (E9076), before any name in it is read
	for sql, word := range map[string]string{
		"drop table analytics_views, tasks;":                        "where the statement ends",
		"-- a comment\ncreate temporary table scratch (id integer)": "create temporary",
	} {
		_, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), word) || !strings.Contains(err.Error(), "analytics/0001_x.sql") || !strings.Contains(err.Error(), "[BORGO_E9076]") {
			t.Errorf("%q: err = %v, want a refusal of the form, with the file", sql, err)
		}
	}
	taken := []string{
		"create table analytics_views (id integer, note text default 'create table users');",
		"create table if not exists analytics_views(id integer);",
		"CREATE INDEX IF NOT EXISTS analytics_views_path ON analytics_views (id);",
		"alter table analytics_views add column seen integer;\ndrop index analytics_views_path;\ndrop table analytics_views;",
	}
	// a row is written by the package's Go code, never by its file
	if _, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": "insert into analytics_views (id) values (1);"}).files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9076]") || !strings.Contains(err.Error(), "Go") {
		t.Errorf("an insert: err = %v, want a refusal that points to Go", err)
	}
	for _, sql := range taken {
		if _, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files(); err != nil {
			t.Errorf("%q: %v", sql, err)
		}
	}
	// the name's - is the table's _
	if _, err := sourced(nil, "my-cms", map[string]string{"0001_x.sql": "create table my_cms_entries (id integer);"}).files(); err != nil {
		t.Error(err)
	}
}

func TestASourceIsNamedOnceAsAPackageIs(t *testing.T) {
	for _, name := range []string{"", "Analytics", "a/b", "1a", "a_b"} {
		if _, err := sourced(nil, name, nil).files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9051]") {
			t.Errorf("%q: err = %v", name, err)
		}
	}
	m := &Migrator{FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: "a", FS: files(nil)}, {Name: "a", FS: files(nil)}}}
	if _, err := m.files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "twice") {
		t.Errorf("err = %v", err)
	}
	m = &Migrator{FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: "a"}}}
	if _, err := m.files(); !errors.Is(err, ErrSource) {
		t.Errorf("err = %v", err)
	}
}

func TestWhatAPackageNoLongerMountedLeftIsNotAhead(t *testing.T) {
	m := sourced(map[string]string{"0001_init.sql": "select 1;"}, "analytics", map[string]string{"0001_views.sql": "create table analytics_views (id integer);"})
	got, err := m.files()
	if err != nil {
		t.Fatal(err)
	}
	applied := map[string]record{}
	for _, f := range got {
		applied[f.name] = record{sum: f.sum}
	}
	applied["cms/0001_entries.sql"] = record{sum: "x"}
	if err := refuse(got, applied, m.mounted); err != nil {
		t.Fatalf("a removed package's record refused the database: %v", err)
	}
	lines := status(got, applied, m.mounted)
	if last := lines[len(lines)-1]; last.Name != "cms/0001_entries.sql" || last.State != Removed {
		t.Fatalf("last line = %+v", last)
	}
	// a file of a package that is mounted, gone from the build, is ahead as the app's is
	applied["analytics/0002_gone.sql"] = record{sum: "x"}
	if err := refuse(got, applied, m.mounted); !errors.Is(err, ErrAhead) {
		t.Fatalf("err = %v, want ErrAhead", err)
	}
}

func TestTablesAreTheOnesTheFilesCreate(t *testing.T) {
	got, err := Tables(files(map[string]string{
		"0001_a.sql": "create table analytics_views (id integer);\ncreate index analytics_views_i on analytics_views (id);",
		"0002_b.sql": "CREATE TABLE IF NOT EXISTS analytics_days (day text);\nalter table analytics_views add column x integer;",
	}), SQLite)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"analytics_views", "analytics_days"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("tables = %v, want %v", got, want)
	}
}
