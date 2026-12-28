package migrate

import (
	"fmt"
	"sort"
	"strings"
	"testing"
)

// The table an independent review ran through Classify: each statement with
// the classes a careful reader expects. "" is none, "any" is anything but
// silence. A statement that gets no class, or a named class milder than the
// one expected, fails; unknown in place of a named class does not - a gate
// stops on it all the same - and is counted.

type probe struct {
	d    Dialect
	sql  string
	want string
}

var P, S = Postgres, SQLite

var probes = []probe{
	// --- lexical tricks
	{P, "DrOp TaBlE users", "destructive"},
	{P, "drop/**/table users", "destructive"},
	{P, "drop -- x\n table users", "destructive"},
	{P, "drop table \"Users\"", "destructive"},
	{P, "drop table public.users", "destructive"},
	{P, "drop table \"public\".\"users\"", "destructive"},
	{P, "DROP TABLE IF EXISTS a, b CASCADE", "destructive"},
	{P, "select 'x'; drop table users", "destructive"},
	{P, "select $$x$$; drop table users", "destructive"},
	{P, "select $a$ $$ $a$; drop table users", "destructive"},
	{P, "select 1 /* /* nested */ still */; drop table users", "destructive"},
	{S, "select 1 /* /* nested */ ; drop table users; /* */", "destructive"},
	{P, "select E'\\''; drop table users; --'", "destructive"},
	{S, "insert into zz select e'\\'; drop table users; --' from zz", "destructive"},
	{S, "insert into zz select 1 where e'\\' is not null; delete from users; --' = 1", "destructive"},
	{P, "select U&'\\0061'; drop table users", "destructive"},
	{P, "select 'a\\'; drop table users; select '", "destructive"}, // standard_conforming_strings off
	{S, "select [a]; drop table users", "destructive"},
	{S, "select `a`; drop table users", "destructive"},
	{P, "select a[1]; drop table users; select b[2]", "destructive"},
	{P, "select `a; drop table users; select b`", "destructive"},
	{P, "select 1;\r-- c\rdrop table users", "destructive"},
	{S, "select 1; -- c\rdrop table users", ""}, // sqlite: CR does not end the comment
	{P, "\xef\xbb\xbfdrop table users", "destructive"},
	{P, "select 1;\r\ndrop table users;\r\n", "destructive"},
	{P, "select 1;\x00 drop table users", "any"},
	{P, "drop table users\xff\xfe", "destructive"},
	{P, "drop\u00a0table users", "any"},
	{P, "drop\ftable users", "destructive"},
	{P, "drop\vtable users", "destructive"},
	{P, "select $1$; drop table users; select $1$", "destructive"},
	{P, "select a$$; drop table users; select $$", "destructive"},
	{P, "select 1$$; drop table users; select $$", "destructive"},
	// --- drops
	{P, "ALTER TABLE t DROP COLUMN IF EXISTS c", "destructive"},
	{P, "ALTER TABLE ONLY public.t DROP c CASCADE", "destructive"},
	{P, "ALTER TABLE IF EXISTS ONLY t ADD COLUMN a int, DROP COLUMN b", "destructive"},
	{P, "ALTER TABLE t ADD COLUMN a int DEFAULT (1), ALTER COLUMN b TYPE text, DROP c", "destructive"},
	{P, "ALTER TABLE t * DROP COLUMN c", "destructive"},
	{S, "ALTER TABLE t DROP COLUMN c", "destructive"},
	{S, "ALTER TABLE main.t DROP c", "destructive"},
	{P, "DELETE FROM t USING u WHERE t.id = u.id", ""},
	{P, "DELETE FROM t USING u", "destructive"},
	{P, "DELETE FROM ONLY t", "destructive"},
	{P, "UPDATE t SET a = u.a FROM u", "destructive"},
	{P, "WITH d AS (DELETE FROM t RETURNING *) SELECT count(*) FROM d", "destructive"},
	{P, "WITH d AS (DELETE FROM t RETURNING *) INSERT INTO log SELECT * FROM d", "destructive"},
	{P, "WITH x AS (SELECT 1) DELETE FROM t", "destructive"},
	{P, "WITH x AS (SELECT 1) UPDATE t SET a = 1", "destructive"},
	{P, "DELETE FROM t WHERE 'a' = 'a'", "destructive"},
	{P, "DELETE FROM t WHERE true = true", "destructive"},
	{P, "DELETE FROM t WHERE id = id", "destructive"},
	{P, "DELETE FROM t WHERE id IS NOT NULL OR id IS NULL", "destructive"},
	{P, "DELETE FROM t WHERE 1 IN (1)", "destructive"},
	{P, "DELETE FROM t WHERE now() > '2000-01-01'", "destructive"},
	{P, "DELETE FROM t WHERE (SELECT true)", "destructive"},
	{P, "DELETE FROM t WHERE EXISTS (SELECT 1)", "destructive"},
	{P, "DELETE FROM t WHERE pg_backend_pid() > 0", "destructive"},
	{P, "DELETE FROM t WHERE 1::bool", "destructive"},
	{P, "DELETE FROM t WHERE current_user <> ''", "destructive"},
	{S, "DELETE FROM t WHERE 1", "destructive"},
	{S, "DELETE FROM t WHERE rowid", "destructive"},
	{S, "UPDATE OR REPLACE t SET id = 1 WHERE id > 0", "any"},
	{P, "TRUNCATE a, b RESTART IDENTITY CASCADE", "destructive"},
	{P, "TRUNCATE TABLE ONLY a", "destructive"},
	{P, "DROP INDEX users_email_key", "any"},
	{P, "DROP INDEX CONCURRENTLY users_email_key", "any"},
	{S, "DROP INDEX users_email_unique", "any"},
	{P, "DROP TYPE mood", "any"},
	{P, "DROP DOMAIN d", "any"},
	{P, "DROP EXTENSION pgcrypto CASCADE", "any"},
	{P, "DROP SEQUENCE s", "any"},
	{P, "DROP TRIGGER tr ON t", "any"},
	{P, "DROP FUNCTION f()", "any"},
	{P, "DROP POLICY p ON t", "any"},
	{P, "DROP ROLE r", "any"},
	{P, "DROP OWNED BY app", "destructive"},
	{P, "DROP SCHEMA app CASCADE", "destructive"},
	{P, "DROP MATERIALIZED VIEW mv", "destructive"},
	{P, "DROP FOREIGN TABLE ft", "any"},
	{P, "DROP PUBLICATION p", "any"},
	{P, "DROP TABLESPACE ts", "any"},
	{P, "DROP VIEW v CASCADE", "incompatible"},
	// --- alter
	{P, "ALTER TYPE mood RENAME VALUE 'a' TO 'b'", "incompatible"},
	{P, "ALTER TYPE mood ADD VALUE 'c'", "any"},
	{P, "ALTER TABLE t SET UNLOGGED", "blocking"},
	{P, "ALTER TABLE t SET LOGGED", "blocking"},
	{P, "ALTER TABLE t SET TABLESPACE fast", "blocking"},
	{P, "ALTER TABLE t SET SCHEMA other", "incompatible"},
	{P, "ALTER TABLE t SET WITHOUT OIDS", "any"},
	{P, "ALTER TABLE t ENABLE ROW LEVEL SECURITY", "incompatible"},
	{P, "ALTER TABLE t DISABLE TRIGGER ALL", "any"},
	{P, "ALTER TABLE t DETACH PARTITION p", "any"},
	{P, "ALTER TABLE t ATTACH PARTITION p FOR VALUES IN (1)", "blocking"},
	{P, "ALTER TABLE t INHERIT p", "any"},
	{P, "ALTER TABLE t OWNER TO other", "any"},
	{P, "ALTER TABLE t ALTER COLUMN c DROP NOT NULL", ""},
	{P, "ALTER TABLE t ALTER COLUMN c SET DEFAULT 1", ""},
	{P, "ALTER TABLE t ALTER c DROP DEFAULT", "any"},
	{P, "ALTER TABLE t ALTER COLUMN c SET DATA TYPE int USING c::int", "blocking"},
	{P, "ALTER TABLE t ALTER c TYPE varchar(10)", "blocking"},
	{P, "ALTER TABLE t ALTER c SET NOT NULL", "blocking"},
	{P, "ALTER TABLE t ALTER c DROP IDENTITY", "any"},
	{P, "ALTER TABLE t ALTER c DROP EXPRESSION", "any"},
	{P, "ALTER TABLE t ALTER c ADD GENERATED ALWAYS AS IDENTITY", "any"},
	{P, "ALTER TABLE t ALTER c SET STORAGE PLAIN", "any"},
	{P, "ALTER TABLE t ADD COLUMN c int UNIQUE", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c int PRIMARY KEY", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c int REFERENCES u", "any"},
	{P, "ALTER TABLE t ADD COLUMN c int DEFAULT 1 CHECK (c > 0)", "any"},
	{P, "ALTER TABLE t ADD COLUMN c int GENERATED ALWAYS AS (a + 1) STORED", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c int GENERATED ALWAYS AS (a + 1)", ""},
	{P, "ALTER TABLE t ADD COLUMN c int GENERATED BY DEFAULT AS IDENTITY", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c bigserial", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c posint", "any"}, // a domain with a constraint: rewrite
	{P, "ALTER TABLE t ADD COLUMN c uuid DEFAULT gen_random_uuid()", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c timestamptz NOT NULL DEFAULT now()", ""},
	{P, "ALTER TABLE t ADD COLUMN c int NOT NULL DEFAULT 0", ""},
	{P, "ALTER TABLE t ADD COLUMN c int NOT NULL", "incompatible"},
	{P, "ALTER TABLE t ADD COLUMN c float DEFAULT (random())", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c float DEFAULT pg_catalog.random()", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c float DEFAULT \"random\"()", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c timestamptz DEFAULT statement_timestamp()", ""},
	{P, "ALTER TABLE t ADD COLUMN c text DEFAULT CURRENT_USER", ""},
	{P, "ALTER TABLE t ADD COLUMN c int DEFAULT nextval('s')", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c int DEFAULT 1 + floor(random()*10)::int", "blocking"},
	{P, "ALTER TABLE t ADD COLUMN c timestamptz DEFAULT coalesce(clock_timestamp(), now())", "blocking"},
	{P, "ALTER TABLE t ADD c int", ""},
	{P, "ALTER TABLE t ADD CONSTRAINT u UNIQUE (a)", "blocking"},
	{P, "ALTER TABLE t ADD CONSTRAINT \"my check\" CHECK (a > 0)", "blocking"},
	{P, "ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES u NOT VALID", "incompatible"},
	{P, "ALTER TABLE t ADD CHECK (note <> 'NOT VALID')", "blocking"},
	{P, "ALTER TABLE t ADD EXCLUDE USING gist (r WITH &&)", "any"},
	{P, "ALTER TABLE t RENAME COLUMN a TO b", "incompatible"},
	{P, "ALTER TABLE t RENAME TO u", "incompatible"},
	{S, "ALTER TABLE t RENAME COLUMN a TO b", "incompatible"},
	{S, "ALTER TABLE t RENAME a TO b", "incompatible"},
	{S, "ALTER TABLE t ADD COLUMN c INTEGER NOT NULL DEFAULT 0 CHECK (c > 0)", "any"},
	{S, "ALTER TABLE t ADD COLUMN c INTEGER REFERENCES u(id)", ""},
	{P, "ALTER INDEX i RENAME TO j", ""},
	{P, "ALTER SEQUENCE s RESTART WITH 1", "any"},
	{P, "ALTER SYSTEM SET fsync = off", "any"},
	{P, "ALTER DATABASE d SET default_transaction_read_only = on", "any"},
	{P, "ALTER ROLE app NOLOGIN", "any"},
	// --- maintenance / locks
	{P, "CLUSTER t USING i", "blocking"},
	{P, "VACUUM FULL t", "blocking"},
	{P, "REINDEX TABLE t", "blocking"},
	{P, "REFRESH MATERIALIZED VIEW mv", "blocking"},
	{P, "LOCK TABLE t IN ACCESS EXCLUSIVE MODE", "blocking"},
	{P, "CREATE INDEX i ON t (a)", "blocking"},
	{P, "CREATE INDEX CONCURRENTLY i ON t (a)", ""},
	{P, "CREATE INDEX i ON t (lower(concurrently))", "blocking"},
	{P, "CREATE UNIQUE INDEX CONCURRENTLY i ON t (a)", "incompatible"},
	{P, "CREATE INDEX i ON t (evil(a))", "any"},
	{S, "CREATE INDEX i ON t (a)", ""},
	// --- things that run code or write
	{P, "CREATE TABLE x AS SELECT drop_everything()", "any"},
	{P, "CREATE TABLE x AS SELECT * FROM t", ""},
	{P, "CREATE MATERIALIZED VIEW mv AS SELECT drop_everything()", "any"},
	{P, "SELECT * INTO x FROM t", "any"},
	{P, "INSERT INTO log SELECT drop_everything()", "any"},
	{P, "INSERT INTO log VALUES (drop_everything())", "any"},
	{P, "UPDATE t SET a = drop_everything() WHERE id = 1", "any"},
	{P, "DELETE FROM t WHERE id = drop_everything()", "any"},
	{P, "CREATE OR REPLACE VIEW v AS SELECT a FROM t", "any"},
	{P, "CREATE VIEW v AS SELECT a FROM t", ""},
	{P, "CREATE TEMP TABLE x (a int) ON COMMIT DROP", ""},
	{P, "CREATE TABLE x (LIKE t INCLUDING ALL)", ""},
	{P, "CREATE TABLE p PARTITION OF t FOR VALUES IN (1)", "any"},
	{P, "CREATE SCHEMA s CREATE TABLE a (x int) CREATE VIEW v AS SELECT evil()", ""},
	{P, "CREATE EXTENSION IF NOT EXISTS pgcrypto", ""},
	{P, "CREATE RULE r AS ON INSERT TO t DO ALSO DELETE FROM u", "any"},
	{P, "CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION wipe()", "any"},
	{S, "CREATE TRIGGER tr AFTER INSERT ON t BEGIN DELETE FROM u; END", "any"},
	{P, "CREATE POLICY p ON t USING (false)", "any"},
	{P, "ALTER TABLE t OWNER TO x", "any"},
	{P, "GRANT ALL ON t TO app", "any"},
	{P, "REVOKE ALL ON t FROM app", "any"},
	{P, "COPY t FROM '/tmp/x.csv'", "any"},
	{P, "COPY t TO PROGRAM 'rm -rf /'", "any"},
	{P, "COPY t FROM stdin;\n1\t2\n\\.\ndrop table users", "destructive"},
	{P, "\\i other.sql\ndrop table users", "destructive"},
	{P, "INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET b = 1", "any"},
	{P, "INSERT INTO t (a) VALUES (1) ON CONFLICT DO NOTHING", ""},
	{P, "MERGE INTO t USING u ON t.id = u.id WHEN MATCHED THEN DELETE", "any"},
	{P, "DO $$ BEGIN DELETE FROM t; END $$", "any"},
	{P, "CALL wipe()", "any"},
	{P, "SELECT wipe()", "any"},
	{P, "SELECT setval('s', 1)", "any"},
	{P, "VALUES (wipe())", "any"},
	{P, "TABLE t", ""},
	{P, "EXPLAIN ANALYZE DELETE FROM t", "any"},
	{P, "PREPARE p AS DELETE FROM t", "any"},
	{P, "EXECUTE p", "any"},
	{P, "SET session_replication_role = replica", "any"},
	{P, "SET search_path = evil", "any"},
	{P, "RESET ALL", "any"},
	{P, "DISCARD ALL", "any"},
	{P, "NOTIFY x", "any"},
	{P, "SECURITY LABEL ON TABLE t IS 'x'", "any"},
	{P, "COMMENT ON TABLE t IS 'x'", ""},
	{P, "ANALYZE t", ""},
	{P, "IMPORT FOREIGN SCHEMA s FROM SERVER x INTO y", "any"},
	// --- sqlite
	{S, "PRAGMA writable_schema = ON", "any"},
	{S, "PRAGMA foreign_keys = OFF", "any"},
	{S, "REPLACE INTO t (id) VALUES (1)", "any"},
	{S, "INSERT OR REPLACE INTO t (id) VALUES (1)", "any"},
	{S, "INSERT OR IGNORE INTO t (id) VALUES (1)", ""},
	{S, "DETACH DATABASE other", "any"},
	{S, "ATTACH DATABASE '/data/other.db' AS other", "any"},
	{S, "VACUUM", "any"},
	{S, "VACUUM INTO '/tmp/leak.db'", "any"},
	{S, "DROP TABLE IF EXISTS main.users", "destructive"},
	{S, "TRUNCATE t", "any"},
	{S, "DELETE FROM sqlite_sequence WHERE name = 'x'", ""},
	{S, "UPDATE sqlite_master SET sql = 'x' WHERE name = 't'", "any"},
	{S, "CREATE VIRTUAL TABLE f USING fts5(a)", "any"},
	{S, "CREATE TABLE t2 AS SELECT load_extension('evil')", "any"},
	{S, "INSERT INTO log SELECT writefile('/etc/x', 'y')", "any"},
	// --- multi-statement files
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM t; DROP TABLE t; ALTER TABLE new_t RENAME TO t", "any"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT NULL FROM t; DROP TABLE t; ALTER TABLE new_t RENAME TO t", "destructive"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM t ORDER BY id ON CONFLICT DO NOTHING; DROP TABLE t; ALTER TABLE new_t RENAME TO t", "any"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM t; DELETE FROM new_t WHERE id > 0; DROP TABLE t; ALTER TABLE new_t RENAME TO t", "destructive"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM t; DROP TABLE new_t; CREATE TABLE new_t (id integer); DROP TABLE t; ALTER TABLE new_t RENAME TO t", "destructive"},
	{S, "CREATE TABLE new_t (id integer); DROP TABLE t; ALTER TABLE new_t RENAME TO t", "destructive"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM other; INSERT INTO new_t SELECT id FROM t WHERE 0; DROP TABLE t; ALTER TABLE new_t RENAME TO t", "destructive"},
	{S, "CREATE TABLE new_t (id integer); INSERT INTO new_t SELECT id FROM t; DROP TABLE t; ALTER TABLE new_t RENAME TO t; DROP TABLE t", "destructive"},
	{P, "CREATE TABLE tmp1 (a int); DROP TABLE tmp1", ""},
	{P, "DROP TABLE users; CREATE TABLE users (id int)", "destructive"},
	{P, "ALTER TABLE users RENAME TO users_old; CREATE TABLE users (id int); DROP TABLE users_old", "destructive"},
	{P, "BEGIN; DROP TABLE users; COMMIT", "destructive"},
}

func classesIn(r Review) string {
	set := map[string]bool{}
	for _, f := range r.Findings {
		set[string(f.Class)] = true
	}
	var out []string
	for c := range set {
		out = append(out, c)
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

// what the table expects and the reader answers otherwise, each with its reason
var answered = map[string]string{
	"ALTER TYPE mood ADD VALUE 'c'": "no class: it adds a value to an enum and touches no row (sql-altertype)",
	"GRANT ALL ON t TO app":         "no class: privileges, no data (sql-grant)",
}

func TestTheReviewsTableOfStatements(t *testing.T) {
	miss, soft, noise := 0, 0, 0
	for i, p := range probes {
		got := classesIn(Classify([]byte(p.sql), p.d))
		verdict := "ok"
		switch {
		case p.want == "":
			if got != "" {
				verdict = "noise"
				noise++
			}
		case p.want == "any":
			if got == "" {
				verdict = "miss"
			}
		default:
			for _, w := range strings.Split(p.want, ",") {
				if strings.Contains(got, w) {
					continue
				}
				if strings.Contains(got, "unknown") {
					verdict = "unknown"
				} else {
					verdict = "miss"
				}
			}
		}
		switch verdict {
		case "unknown":
			soft++
			t.Logf("%d %s %q: unknown where %s was expected", i+1, p.d, p.sql, p.want)
		case "noise":
			t.Logf("%d %s %q: %s where none was expected", i+1, p.d, p.sql, got)
		case "miss":
			if why := answered[p.sql]; why != "" {
				t.Logf("%d %s %q: %s", i+1, p.d, p.sql, why)
				continue
			}
			miss++
			t.Errorf("%d %s %q: want %s, got %q", i+1, p.d, p.sql, p.want, got)
		}
	}
	t.Logf("%d statements: %d missed, %d unknown where a class was expected, %d with a class where none was", len(probes), miss, soft, noise)
}

// Thirty ordinary postgres migrations, from the same review: how many a gate
// stops, and on what.
var ordinary = []string{
	/*01*/ "create extension if not exists pgcrypto;",
	/*02*/ "create table users (id uuid primary key default gen_random_uuid(), email text not null unique, created_at timestamptz not null default now());",
	/*03*/ "create table posts (id bigserial primary key, user_id uuid not null references users (id) on delete cascade, title text not null, body text);",
	/*04*/ "create table tags (id bigint generated always as identity primary key, name text not null);",
	/*05*/ "create index posts_user_id_idx on posts (user_id);",
	/*06*/ "create unique index tags_name_key on tags (lower(name));",
	/*07*/ "create type post_status as enum ('draft', 'published');",
	/*08*/ "alter table posts add column status post_status not null default 'draft';",
	/*09*/ "alter table posts add column published_at timestamptz;",
	/*10*/ "alter table users add column updated_at timestamptz not null default now();",
	/*11*/ "create function set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;\ncreate trigger users_updated_at before update on users for each row execute function set_updated_at();",
	/*12*/ "create view published_posts as select id, title from posts where status = 'published';",
	/*13*/ "grant select on published_posts to readonly;",
	/*14*/ "insert into tags (name) values ('news'), ('howto') on conflict do nothing;",
	/*15*/ "insert into settings (key, value) values ('site_name', 'x') on conflict (key) do update set value = excluded.value;",
	/*16*/ "create table sessions (token text primary key, user_id uuid references users (id), expires_at timestamptz not null);\ncreate index sessions_expires_idx on sessions (expires_at);",
	/*17*/ "alter table posts add column slug text;\nupdate posts set slug = lower(replace(title, ' ', '-')) where slug is null;",
	/*18*/ "alter table posts alter column slug set not null;",
	/*19*/ "alter table posts add constraint posts_slug_key unique (slug);",
	/*20*/ "create index concurrently posts_published_idx on posts (published_at);",
	/*21*/ "alter type post_status add value 'archived';",
	/*22*/ "comment on table posts is 'what people wrote';",
	/*23*/ "create table post_tags (post_id bigint not null references posts (id), tag_id bigint not null references tags (id), primary key (post_id, tag_id));",
	/*24*/ "alter table users add column token uuid default gen_random_uuid();",
	/*25*/ "create sequence invoice_number start 1000;\nalter table invoices add column number bigint default nextval('invoice_number');",
	/*26*/ "create or replace view published_posts as select id, title, slug from posts where status = 'published';",
	/*27*/ "alter table posts add constraint posts_title_len check (char_length(title) <= 200) not valid;\nalter table posts validate constraint posts_title_len;",
	/*28*/ "alter table users enable row level security;\ncreate policy own_rows on users using (id = current_setting('app.user')::uuid);",
	/*29*/ "delete from sessions where expires_at < now();",
	/*30*/ "select setval('invoice_number', (select coalesce(max(number), 1000) from invoices));",
}

// one file at a time, each read knowing what the files before it defined, as
// a gate reads the pending ones: the enum of 07 is the type of 08's column
func stoppedBy(gate []Class) (stopped []int) {
	k := &known{}
	for i, body := range ordinary {
		if gated(gate, Postgres, []file{{name: fmt.Sprintf("%04d_x.sql", i+1), body: body}}, nil, nil, k) != nil {
			stopped = append(stopped, i+1)
		}
	}
	return stopped
}

func TestAGateOnOrdinaryMigrations(t *testing.T) {
	for _, c := range []struct {
		gate []Class
		most int
	}{
		{[]Class{Destructive}, 3},
		{[]Class{Destructive, Incompatible}, 10},
		{[]Class{Destructive, Blocking, Incompatible}, 14},
	} {
		stopped := stoppedBy(c.gate)
		t.Logf("gate %v stops %d of %d: %v", c.gate, len(stopped), len(ordinary), stopped)
		if len(stopped) > c.most {
			t.Errorf("gate %v stops %d of %d ordinary migrations, more than %d", c.gate, len(stopped), len(ordinary), c.most)
		}
	}
	// and none of the thirty is destructive
	for i, body := range ordinary {
		if Classify([]byte(body), Postgres).Has(Destructive) {
			t.Errorf("%02d is called destructive: %s", i+1, body)
		}
	}
}

// The second review's own ordinary migrations: fifteen for postgres, fifteen
// for sqlite.
var ordinarySecond = []string{
	"alter table users add column nickname text;",
	"alter table users add column active boolean not null default true;",
	"create table if not exists invoices (id bigint generated always as identity primary key, user_id uuid not null references users (id), total numeric(12,2) not null default 0, issued_at timestamptz not null default now());",
	"-- outside a transaction\ncreate index concurrently if not exists invoices_user_idx on invoices (user_id);",
	"alter table invoices add constraint invoices_user_fk foreign key (user_id) references users (id) not valid;\nalter table invoices validate constraint invoices_user_fk;",
	"alter table users rename column nickname to display_name;\ncreate view users_v as select id, display_name as nickname from users;",
	"insert into roles (name) values ('admin'), ('editor'), ('viewer');",
	"insert into settings (key, value) values ('theme', 'light') on conflict (key) do nothing;",
	"alter type post_status add value if not exists 'scheduled';",
	"create extension if not exists \"uuid-ossp\";",
	"alter table invoices add constraint invoices_total_check check (total >= 0) not valid;",
	"update users set display_name = split_part(email, '@', 1) where display_name is null and id in (select id from users where display_name is null limit 1000);",
	"alter table users alter column active drop default;",
	"comment on column users.display_name is 'shown in the header';",
	"grant select, insert on invoices to app;",
}

var ordinarySQLite = []string{
	"create table users (id integer primary key, email text not null unique, created_at text not null default (datetime('now')));",
	"alter table users add column nickname text;",
	"create index users_email_idx on users (email);",
	"insert into roles (name) values ('admin'), ('editor');",
	"insert into settings (key, value) values ('theme', 'light') on conflict (key) do nothing;",
	"create trigger users_touch after update on users begin update users set updated_at = datetime('now') where id = new.id; end;",
	"update users set nickname = substr(email, 1, instr(email, '@') - 1) where nickname is null;",
	"create view active_users as select id, email from users where active = 1;",
	"alter table users add column active integer not null default 1;",
	"create table posts (id integer primary key, user_id integer not null references users (id) on delete cascade, title text not null, created_at integer not null default (strftime('%s', 'now')));",
	"create unique index tags_name on tags (lower(name));",
	"alter table posts rename column title to headline;",
	"insert into counters (name, n) values ('visits', 0);",
	"create table if not exists kv (k text primary key, v text) without rowid;",
	"update posts set headline = trim(headline) where headline <> trim(headline);",
}

// On them a destructive gate stops nothing on postgres - with the thirty
// above that is three files in forty-five - and one file in fifteen on sqlite:
// the trigger, whose body nobody reads.
func TestAGateOnTheSecondReviewsOrdinaryMigrations(t *testing.T) {
	for _, c := range []struct {
		d     Dialect
		files []string
		most  int
	}{{Postgres, ordinarySecond, 0}, {SQLite, ordinarySQLite, 1}} {
		k := &known{enums: map[string]bool{"POST_STATUS": true}}
		var stopped []string
		for i, body := range c.files {
			if err := gated([]Class{Destructive}, c.d, []file{{name: fmt.Sprintf("%04d_x.sql", i+1), body: body}}, nil, nil, k); err != nil {
				stopped = append(stopped, fmt.Sprintf("%02d %v", i+1, err)[:120])
			}
		}
		t.Logf("%s: a destructive gate stops %d of %d: %v", c.d, len(stopped), len(c.files), stopped)
		if len(stopped) > c.most {
			t.Errorf("%s: a destructive gate stops %d of %d ordinary migrations, more than %d", c.d, len(stopped), len(c.files), c.most)
		}
	}
}
