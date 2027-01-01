package migrate

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

// The fifth review, P-2: a table was the package's when its name began with
// the package's prefix, and nothing more. An app with a table audit_log that
// installed a package named audit had handed it that table: to drop, to
// rename away and put another in its place, to alter - and the lock, which
// lists the tables the files create, showed none of it. So did the tables a
// package that was taken out left behind, to the next package whose name
// begins theirs (my, after my-cms).
//
// The files of a package are its whole history. Read in their order, they
// say which tables and indexes the package created and still has; a
// statement alters, indexes, references and drops those, and no others.
func TestAPackageAltersAndDropsOnlyWhatItsFilesCreated(t *testing.T) {
	type pkg struct {
		name  string
		files map[string]string
		// the word the refusal carries
		word string
	}
	refused := []pkg{
		// the review's two inputs
		{"audit", map[string]string{"0001_x.sql": "drop table audit_log;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log rename to audit_old;\ncreate table audit_log (id int);\ncreate unique index audit_x on audit_log (id);"}, "audit_log"},
		// and every other statement on a table that was there before
		{"audit", map[string]string{"0001_x.sql": "drop table if exists audit_log;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "create index audit_i on audit_log (id);"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "create unique index audit_i on audit_log (actor) where actor is not null;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log add column x int;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log drop column actor;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log rename column actor to nobody;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log alter column actor drop not null;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log add constraint audit_c check (id > 0);"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "alter table audit_log drop constraint audit_log_pkey;"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "drop index audit_log_at;"}, "audit_log_at"},
		{"audit", map[string]string{"0001_x.sql": "drop index if exists audit_log_at;"}, "audit_log_at"},
		// a key to it stops the app's deletes like a key to any table of the app's
		{"audit", map[string]string{"0001_x.sql": "create table audit_notes (id int, log int references audit_log (id));"}, "audit_log"},
		{"audit", map[string]string{"0001_x.sql": "create table audit_notes (id int, log int, foreign key (log) references audit_log (id));"}, "audit_log"},
		// in a later file, after files that created tables of the package's own
		{"audit", map[string]string{"0001_a.sql": "create table audit_notes (id int);", "0002_b.sql": "create index audit_notes_i on audit_notes (id);\ndrop table audit_log;"}, "audit_log"},
		// if not exists made the app's table one the file "created"
		{"audit", map[string]string{"0001_x.sql": "create table if not exists audit_log (x int);\ndrop table audit_log;"}, "if not exists"},
		{"audit", map[string]string{"0001_x.sql": "create table audit_notes (id int);\ncreate index if not exists audit_log_at on audit_notes (id);\ndrop index audit_log_at;"}, "if not exists"},
		// what a package that was taken out left behind is not the next one's
		{"my", map[string]string{"0001_x.sql": "drop table my_cms_entries;"}, "my_cms_entries"},
		{"my", map[string]string{"0001_x.sql": "alter table my_cms_entries rename to my_entries;"}, "my_cms_entries"},
		// a table the package dropped, or renamed, is no longer one it has
		{"audit", map[string]string{"0001_a.sql": "create table audit_a (id int);\ndrop table audit_a;", "0002_b.sql": "alter table audit_a add column x int;"}, "audit_a"},
		{"audit", map[string]string{"0001_a.sql": "create table audit_a (id int);\nalter table audit_a rename to audit_b;", "0002_b.sql": "drop table audit_a;"}, "audit_a"},
		// and its indexes went with it
		{"audit", map[string]string{"0001_a.sql": "create table audit_a (id int);\ncreate index audit_a_i on audit_a (id);\ndrop table audit_a;\ndrop index audit_a_i;"}, "audit_a_i"},
		// the order is the files', not the one they are handed in
		{"audit", map[string]string{"0002_b.sql": "create table audit_a (id int);", "0001_a.sql": "alter table audit_a add column x int;"}, "audit_a"},
	}
	for _, c := range refused {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			m := &Migrator{FS: files(nil), Dialect: dialect, Sources: []Source{{Name: c.name, FS: files(c.files)}}}
			_, err := m.files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), c.word) || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
				t.Errorf("%s %s %v: err = %v, want a refusal naming %s before anything runs", dialect, c.name, c.files, err, c.word)
			}
		}
		// the build reads the same files by the same rule, and stops
		if tables, err := TablesOf(c.name, files(c.files), SQLite); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), c.word) {
			t.Errorf("the build, %s %v: tables = %v, err = %v, want the refusal Up gives", c.name, c.files, tables, err)
		}
	}

	// what a package does with its own, over several files
	own := map[string]string{
		"0001_a.sql": "create table audit_a (id int primary key, parent int references audit_a (id));\ncreate index audit_a_i on audit_a (id);",
		"0002_b.sql": "alter table audit_a rename to audit_b;\ncreate index audit_b_i on audit_b (parent);\ndrop index audit_a_i;\nalter table audit_b add column n int;",
		"0003_c.sql": "create table audit_c (b int references audit_b (id), constraint audit_c_fk foreign key (b) references audit_b (id) on delete cascade);\nalter table audit_c add constraint audit_c_b foreign key (b) references audit_b (id);\ndrop table audit_c;",
		"0004_d.sql": "drop index if exists audit_b_i;\ndrop table if exists audit_b;\ncreate table audit_b (id int);\ncreate unique index audit_b_i on audit_b (id);",
	}
	for _, dialect := range []Dialect{SQLite, Postgres} {
		m := &Migrator{FS: files(nil), Dialect: dialect, Sources: []Source{{Name: "audit", FS: files(own)}}}
		if got, err := m.files(); err != nil || len(got) != 4 {
			t.Errorf("%s: a package's own tables over four files: %d files, %v", dialect, len(got), err)
		}
	}
	// and the build lists the name a table was renamed to among the tables:
	// it is one the package has, and the lock showed only the first name
	tables, err := TablesOf("audit", files(own), SQLite)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"audit_a", "audit_b", "audit_c"}; !reflect.DeepEqual(tables, want) {
		t.Errorf("tables = %v, want %v", tables, want)
	}
}
