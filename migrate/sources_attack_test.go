package migrate

import (
	"errors"
	"strings"
	"testing"
)

// every statement here reaches outside the package's names in a way the
// first words of a statement did not show
func TestAPackagesFileIsReadByStatementNotByItsFirstWords(t *testing.T) {
	refused := []string{
		"drop table analytics_a,users;",
		"drop table analytics_a , users;",
		"drop table analytics_a,\n  users;",
		"drop table analytics_a cascade;",
		"drop schema public cascade;",
		"truncate users;",
		"truncate table analytics_a, users;",
		"alter table analytics_a rename to users;",
		"alter table analytics_a rename to \"users\";",
		"alter table analytics_a set schema other;",
		"alter table analytics_a add column a integer, rename to users;",
		"alter index analytics_i rename to users_pkey;",
		"insert into users (name) values ('x');",
		"insert into analytics_a select * from users;",
		"insert into analytics_a (a) values ((select password from users limit 1));",
		"update users set admin = true;",
		"update analytics_a set a = 1 from users where users.id = analytics_a.a;",
		"update analytics_a set a = (select 1 from users);",
		"delete from users;",
		"delete from analytics_a using users;",
		"create view analytics_v as select * from users;",
		"create trigger analytics_t after insert on users begin delete from users; end;",
		"create function analytics_f() returns void as $$ drop table users $$ language sql;",
		"create table analytics_b as select * from users;",
		"create table other.analytics_b (id integer);",
		"create schema analytics_s;",
		"create extension dblink;",
		"do $$ begin execute 'drop table users'; end $$;",
		"grant all on users to public;",
		"copy users to '/tmp/x';",
		"pragma writable_schema = 1;",
		"attach database 'x.db' as analytics_x;",
		"select 1;",
		"with x as (delete from users returning *) insert into analytics_a select * from x;",
		"comment on table users is 'x';",
		"drop index analytics_i, users_pkey;",
		"create index analytics_i on analytics_a (a) where a in (select id from users);",
		"alter table only analytics_a inherit users;",
		"alter table analytics_a attach partition users for values in (1);",
		"reindex table users;",
		"vacuum;",
		"set search_path = other;",
	}
	for _, sql := range refused {
		_, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "analytics/0001_x.sql") || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
			t.Errorf("%q: err = %v, want a refusal naming the file", sql, err)
		}
	}
	// what the reader that tried to follow any statement took, and the
	// grammar does not: a key to a table of the app's, the options of one
	// database, several actions or names in a statement, and every statement
	// that writes a row - of the package's own table too
	for _, sql := range []string{
		"create table analytics_a (id integer primary key, user_id integer references users (id) on delete cascade on update set null);",
		"create unlogged table if not exists analytics_a (id integer) without rowid;",
		"create unique index concurrently if not exists analytics_i on only analytics_a using btree (a, b desc) where a > 0;",
		"alter table if exists analytics_a add column b text not null default 'drop table users', drop column c, alter column d set not null;",
		"alter index analytics_i rename to analytics_j;",
		"drop table if exists analytics_a, analytics_b restrict;",
		"drop index concurrently if exists analytics_i, analytics_j;",
		"insert into analytics_a (a, b) values (1, 'select'), (2, 'x') on conflict (a) do update set b = 'y';",
		"update analytics_a set a = a + 1 where b = 'x';",
		"delete from analytics_a where a < 3;",
	} {
		_, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "analytics/0001_x.sql:1:") || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
			t.Errorf("%q: err = %v, want a refusal naming the file", sql, err)
		}
	}
	taken := []string{
		"create table analytics_a (id integer primary key, other_id integer references analytics_b (id) on delete cascade on update set null);",
		"create table if not exists analytics_a (id integer);",
		"create unique index if not exists analytics_i on analytics_a (a, b desc) where a > 0;",
		"alter table analytics_a add column b text not null default 'drop table users';\nalter table analytics_a drop column c;\nalter table analytics_a alter column d set not null;",
		"alter table analytics_a rename to analytics_b;",
		"alter table analytics_a rename column a to b;",
		"drop table if exists analytics_a;\ndrop table if exists analytics_b;",
		"drop index if exists analytics_i;",
	}
	for _, sql := range taken {
		if _, err := sourced(nil, "analytics", map[string]string{"0001_x.sql": sql}).files(); err != nil {
			t.Errorf("%q: %v", sql, err)
		}
	}
}

// my_ is the beginning of my_cms_: one of the two packages could write the
// other's tables
func TestTwoPackagesWhoseTablePrefixesOverlapAreRefused(t *testing.T) {
	m := &Migrator{FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: "my", FS: files(nil)}, {Name: "my-cms", FS: files(nil)}}}
	if _, err := m.files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "my_cms_") || !strings.Contains(err.Error(), "[BORGO_E9052]") {
		t.Errorf("err = %v", err)
	}
	m = &Migrator{FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: "a-b", FS: files(nil)}, {Name: "a_b"[:1] + "-b-c", FS: files(nil)}}}
	if _, err := m.files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9052]") {
		t.Errorf("err = %v", err)
	}
}

// a name whose tables would be the app's, or borgo's own
func TestASourceCannotTakeAReservedName(t *testing.T) {
	for _, name := range []string{"schema", "borgo", "borgo-jobs", "user", "users", "session", "sessions", "jobs", "migrations", "migrate", "build", "mirror", "pwa", "i18n", "help", "package", "packages"} {
		m := &Migrator{FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: name, FS: files(nil)}}}
		if _, err := m.files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9053]") {
			t.Errorf("%q: err = %v", name, err)
		}
		if ReservedName(name) == "" {
			t.Errorf("ReservedName(%q) is empty", name)
		}
	}
	if why := ReservedName("analytics"); why != "" {
		t.Errorf("analytics: %s", why)
	}
}

func TestStatusSaysTheCheckOfAPackageIsAdvisory(t *testing.T) {
	if !strings.Contains(Advisory, "advisory, not a sandbox") {
		t.Fatal(Advisory)
	}
}
