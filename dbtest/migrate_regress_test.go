package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// Ordinary `up` on postgres is the same here as on release/2.0.
//
// The seventy files are the third review's (note 42): what real migrations
// are made of - bodies, rules, strings with semicolons and parentheses, $1
// in every place a file has one, SET and SET LOCAL, statements outside a
// transaction, CRLF, a byte order mark. testdata/migrate_regress_release_2_0.tsv
// is what release/2.0 (d449aef2) made of each, as the review recorded it:
// whether Up failed, which files it recorded, what the session was left
// with, and every column, index, function, rule, trigger, view, constraint,
// comment, enum and row afterwards. This tree must make the same of each,
// but for the differences named in the test, each asserted as what it is.

type regressCase struct {
	id    string
	files []string // 0001.., S is replaced by the case's schema
	conns int      // pool size, default 4
	extra string   // extra DSN params
	secs  int
}

const regressUsers = `create table users (id serial primary key, email text not null, name text);
insert into users (email, name) values ('a@x.it', 'A'), ('b@x.it', 'B');`

func regressMany() string {
	var b strings.Builder
	b.WriteString("create table many (a int);\n")
	for i := 0; i < 2000; i++ {
		fmt.Fprintf(&b, "insert into many values (%d);\n", i)
	}
	return b.String()
}

var regressCases = []regressCase{
	{id: "01 multi-statement", files: []string{regressUsers, `alter table users add column age int; update users set age = 1 where id = 1; create index users_email on users (email); create table posts (id bigserial primary key, user_id int references users(id), body text);`}},
	{id: "02 one big DO", files: []string{regressUsers, "do $$\ndeclare r record;\nbegin\n  for r in select id from users loop\n    update users set name = name || ';' || r.id where id = r.id;\n  end loop;\n  if not exists (select 1 from users where id = 99) then insert into users (email) values ('do@x.it'); end if;\nend\n$$;"}},
	{id: "03 plpgsql fn $$ body with ;", files: []string{regressUsers, "create function bump(n int) returns int language plpgsql as $$\nbegin\n  update users set name = name || '!' where id = n; -- ; (\n  return n;\nend;\n$$;\nselect bump(1);\ninsert into users (email) select 'f' || bump(2);"}},
	{id: "04 BEGIN ATOMIC body", files: []string{regressUsers, "create function addu(e text) returns void language sql begin atomic\n  insert into users (email, name) values (e, case when e like 'a%' then 'x;y' else 'z' end);\n  update users set name = 'atomic' where email = e;\nend;\nselect addu('q@x.it');\ncreate procedure p1() language sql begin atomic insert into users (email) values ('p1'); end;\ncall p1();"}},
	{id: "05 CREATE RULE DO ALSO (a; b)", files: []string{regressUsers, "create table log (what text);\ncreate rule r1 as on insert to users do also (insert into log values ('one'); insert into log values ('two;(x'));\ninsert into users (email) values ('rule@x.it');"}},
	{id: "06 ; in VALUES string", files: []string{`create table t (a text, b text); insert into t values ('a;b', 'c;(d'), (';', ')('), ('it''s; fine', ''';'); insert into t values ('last', ';');`}},
	{id: "07 CASE with ; and parens", files: []string{regressUsers, `update users set name = case when id = 1 then 'one;(' when id = 2 then ');two' else name end; select case when true then ';' end;`}},
	{id: "08 array literals", files: []string{`create table t (a text[]); insert into t values ('{a;b,"c;(d"}'), (array['(;', ';)']); insert into t values (array[]::text[]);`}},
	{id: "09 subquery with ;", files: []string{`create table t (a text); insert into t select x from (select ';(' as x union all select ');') s where x in (select ';(' union select ');'); insert into t values ('after');`}},
	{id: "10 unbalanced ( in COMMENT ON", files: []string{regressUsers, "comment on table users is 'the users (see wiki; old';\ncomment on column users.email is 'unique :( really';\nalter table users add column c1 int;\ninsert into users (email) values ('after-comment');"}},
	{id: "11 unbalanced ( in regex", files: []string{regressUsers, "alter table users add constraint e1 check (email !~ '^\\(' and email <> '((');\nupdate users set name = regexp_replace(name, '[(;]', '', 'g') where name ~ '\\(';\ninsert into users (email) values ('after-regex');"}},
	{id: "12 unbalanced ( in comments and dollar body", files: []string{regressUsers, "-- todo (never closed\n/* also ( here ; */\ncreate table t (a text);\ninsert into t values ($$ ( ; $$), ($q$ (( $q$);\n-- ) ;\ninsert into t values ('after');\ncreate table \"a(b\" (\"c;(\" int);\ninsert into \"a(b\" values (1);"}},
	{id: "13 trailing statement without ;", files: []string{`create table t (a int); insert into t values (1); insert into t values (2)`}},
	{id: "14 empty statements ;;", files: []string{"create table t (a int);;\n;\n ; ;insert into t values (1);;"}},
	{id: "15 comment-only file", files: []string{regressUsers, "-- nothing yet\n/* really nothing */\n"}},
	{id: "16 only SETs", files: []string{regressUsers, "set statement_timeout = 0;\nset lock_timeout = '5s';\nset client_min_messages = warning;"}},
	{id: "17 SET LOCAL search_path then unqualified (tx)", files: []string{"create schema S_b;\nset local search_path = S_b, S;\ncreate table inb (a int);\ninsert into inb values (1);\ncreate function fb() returns int language sql as 'select count(*)::int from inb';\nselect fb();"}},
	{id: "18 SET search_path then unqualified (outside)", files: []string{"-- outside a transaction\ncreate schema if not exists S_b;\nset search_path = S_b, S;\ncreate table if not exists inb (a int);\ninsert into inb values (1);\nreset search_path;"}},
	{id: "19 SET LOCAL timeouts", files: []string{regressUsers, "set local lock_timeout = '2s';\nset local statement_timeout = '30s';\nalter table users add column z int default 0;"}},
	{id: "20 SET ROLE / RESET ROLE", files: []string{"set role postgres;\ncreate table t (a int);\nreset role;\ninsert into t values (1);"}},
	{id: "21 temp table across statements", files: []string{regressUsers, "create temp table tmp_u on commit drop as select id, upper(email) e from users;\ncreate table up (id int, e text);\ninsert into up select * from tmp_u;\ndrop table tmp_u;"}},
	{id: "22 CREATE INDEX CONCURRENTLY (marked)", files: []string{regressUsers, "-- outside a transaction\ndrop index concurrently if exists users_name;\ncreate index concurrently users_name on users (name);"}},
	{id: "23 CONCURRENTLY alone, unmarked", files: []string{regressUsers, "create index concurrently users_name2 on users (name);"}},
	{id: "24 LISTEN / NOTIFY", files: []string{"listen r3chan;\nnotify r3chan, 'x;y';\nselect pg_notify('r3chan', 'z');\nunlisten r3chan;\ncreate table t (a int);"}},
	{id: "25 advisory lock taken, released later", files: []string{"select pg_advisory_lock(777001);\ncreate table t (a int);\ninsert into t values (1);\nselect pg_advisory_unlock(777001);"}},
	{id: "26 advisory lock (outside)", files: []string{"-- outside a transaction\nselect pg_advisory_lock(777002);\ncreate table if not exists t (a int);\nselect pg_advisory_unlock(777002);"}},
	{id: "27 '$1' in strings", files: []string{`create table t (a text); insert into t values ('$1'), ('cost $1 and $2'), ($$ $1 $$); select '$1'; comment on table t is 'takes $1';`}},
	{id: "28 DO body mentions $1", files: []string{"create table t (a text);\ndo $$ begin insert into t values ('$1'); execute 'insert into t values ($1)' using 'bound'; end $$;"}},
	{id: "29 DO perform $1 (invalid everywhere?)", files: []string{"create table t (a text);\ndo $$ begin perform $1; end $$;"}},
	{id: "30 sql fn 'select $1' (string body)", files: []string{"create table t (a int);\ncreate function f1(int) returns int language sql as 'select $1 + 1';\ncreate function f2(int, text) returns text language sql as $$ select $2 || $1::text $$;\ninsert into t values (f1(1));\nselect f2(1, 'x');"}},
	{id: "31 sql fn RETURN $1 (no string)", files: []string{"create table t (a int);\ncreate function g1(int) returns int language sql return $1 * 2;\ninsert into t values (g1(4));"}},
	{id: "32 sql fn BEGIN ATOMIC select $1", files: []string{"create table t (a int);\ncreate function g2(int, int) returns int language sql begin atomic select $1 + $2; end;\ninsert into t values (g2(4, 5));"}},
	{id: "33 plpgsql fn with $1 and EXECUTE USING", files: []string{"create table t (a int);\ncreate function g3(int) returns void language plpgsql as $f$ begin execute 'insert into t values ($1)' using $1; insert into t values ($1 + 1); end $f$;\nselect g3(10);"}},
	{id: "34 PREPARE p(int) AS .. $1; EXECUTE", files: []string{"create table t (a int);\nprepare r3p (int) as insert into t values ($1);\nexecute r3p(1);\nexecute r3p(2);\ndeallocate r3p;"}},
	{id: "35 PREPARE without types, $1 inferred", files: []string{"create table t (a int);\nprepare r3q as insert into t values ($1);\nexecute r3q(7);\ndeallocate r3q;"}},
	{id: "36 rows returned and discarded", files: []string{regressUsers, "insert into users (email) values ('r1'), ('r2') returning id, email;\nselect * from users;\nvalues (1), (2);\nshow server_version;\nexplain select 1;\nupdate users set name = 'n' returning *;\ntable users;"}},
	{id: "37 VACUUM / ANALYZE (outside)", files: []string{regressUsers, "-- outside a transaction\nvacuum users;\nanalyze users;\nvacuum (analyze) users;"}},
	{id: "38 BEGIN/COMMIT typed (outside)", files: []string{"-- outside a transaction\nbegin;\ncreate table if not exists t (a int);\ninsert into t values (1);\ncommit;"}},
	{id: "39 BEGIN/COMMIT typed (in tx file)", files: []string{"begin;\ncreate table t (a int);\ncommit;"}},
	{id: "40 2000 statements", files: []string{regressMany()}, conns: 1, secs: 120},
	{id: "41 DDL changes result type mid-file", files: []string{"create table c (a int);\ninsert into c values (1);\nselect * from c;\nalter table c add column b text;\nselect * from c;\nalter table c alter column a type bigint;\nselect * from c;\nalter table c drop column b;\nselect * from c;"}},
	{id: "42 pg_dump-style header", files: []string{"SET statement_timeout = 0;\nSET lock_timeout = 0;\nSET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSET check_function_bodies = false;\nSET xmloption = content;\nSET client_min_messages = warning;\nSET row_security = off;\n\nCREATE TABLE dumped (\n    id integer NOT NULL,\n    note text DEFAULT 'a;b'::text\n);\n\nALTER TABLE ONLY dumped\n    ADD CONSTRAINT dumped_pkey PRIMARY KEY (id);\n"}},
	{id: "43 scs off in the session, backslash quote", files: []string{"create table t (a text);\ninsert into t values ('it\\'s'), ('a\\\\b');"}, extra: "&standard_conforming_strings=off"},
	{id: "44 scs off in the session, no backslash", files: []string{"create table t (a text);\ninsert into t values ('plain'), (E'e\\'s');"}, extra: "&standard_conforming_strings=off"},
	{id: "45 file sets scs off then backslash string", files: []string{"create table t (a text);\nset standard_conforming_strings = off;", "insert into t values ('next file');"}},
	{id: "46 E'' U&'' and $tag$ strings", files: []string{"create table t (a text);\ninsert into t values (E'a\\';(b'), (U&'d\\0061t\\+000061;('), ($tag$ it's; ( $$ $tag$), (e'x'\n'y\\';');\ninsert into t values ('after');"}},
	{id: "47 enum add value then use (same file)", files: []string{"create type mood as enum ('a');\ncreate table t (m mood);", "alter type mood add value 'b';\ninsert into t values ('b');"}},
	{id: "48 CREATE SCHEMA with elements", files: []string{"create schema S_c create table a (x int) create view v as select x from a;\ninsert into S_c.a values (1);"}},
	{id: "49 trigger fn + trigger + fired", files: []string{regressUsers, "create table audit (what text);\ncreate function trg() returns trigger language plpgsql as $t$\nbegin\n  insert into audit values (tg_op || ';' || new.email);\n  execute $q$ insert into audit values ('dyn;(') $q$;\n  return new;\nend $t$;\ncreate trigger users_audit after insert on users for each row execute function trg();\ninsert into users (email) values ('t@x.it');"}},
	{id: "50 CRLF and BOM at byte 0", files: []string{"\ufeffcreate table t (a int);\r\n-- c\r\ninsert into t values (1);\r\ninsert into t values (2);\r\n"}},
	{id: "51 CRLF, no BOM, -- comment between", files: []string{"create table t (a int); -- one\r\ninsert into t values (1); -- two; (\r\ninsert into t\r\n  values (2);\r\n"}},
	{id: "52 CR-only line ends", files: []string{"create table t (a int);\r-- c (\rinsert into t values (1);\rinsert into t values (2);\r"}},
	{id: "53 unterminated /* at end", files: []string{"create table t (a int);\ninsert into t values (1);\n/* forgot to close"}},
	{id: "54 unterminated string at end", files: []string{"create table t (a text);\ninsert into t values ('never closed);\n"}},
	{id: "55 $ in names", files: []string{"create table a$b (x$ int, y$y text);\ninsert into a$b values (1, 'q');\nselect x$ from a$b;\ncreate table é (ñ$ int);\ninsert into é values (1);"}},
	{id: "56 string-body fn with ; and doubled quotes", files: []string{"create function q() returns text language sql as 'select ''a;b''::text; ';\ncreate table t (a text);\ninsert into t values (q());"}},
	{id: "57 add column, backfill, set not null", files: []string{regressUsers, "alter table users add column slug text;\nupdate users set slug = lower(name) || '-' || id;\nalter table users alter column slug set not null;\ncreate unique index users_slug on users (slug);"}},
	{id: "58 outside file with fn and DO", files: []string{"-- outside a transaction\ncreate table if not exists t (a int);\ncreate or replace function o1() returns int language plpgsql as $$ begin insert into t values (1); return 1; end $$;\ndo $$ begin perform o1(); end $$;\nselect o1();"}},
	{id: "59 two DO blocks, tags", files: []string{"create table t (a text);\ndo $$ begin insert into t values ('one;'); end $$ language plpgsql;\ndo $do$ begin insert into t values ($s$two; $$ ($s$); end $do$;"}},
	{id: "60 rules: instead nothing, also (notify; insert)", files: []string{"create table t (a int);\ncreate table l (a int);\ncreate rule rn as on delete to t do instead nothing;\ncreate rule ra as on update to t do also (notify r3chan; insert into l values (new.a));\ninsert into t values (1);\nupdate t set a = 2;\ndelete from t;"}},
	{id: "61 extra ) in code", files: []string{"create table t (a int);\ninsert into t values (1));\ninsert into t values (2);"}},
	{id: "62 psql meta-command", files: []string{"\\set ON_ERROR_STOP on\ncreate table t (a int);"}},
	{id: "63 nbsp in a string, tabs, form feed", files: []string{"create table t (a text);\n\tinsert\tinto t values ('a\u00a0b;');\f\ninsert into t values ('c');"}},
	{id: "64 CREATE DATABASE (outside)", files: []string{"-- outside a transaction\ncreate database borgo_migrations_regress_x;"}},
	{id: "65 second file fails: first stays", files: []string{"create table t (a int);", "insert into t values (1);\ninsert into nope values (1);"}},
	{id: "66 view, matview, refresh", files: []string{regressUsers, "create view uv as select id, email from users where email like '%;%' or name = '(';\ncreate materialized view um as select count(*) n from users;\nrefresh materialized view um;"}},
	{id: "67 generated column, identity, partition", files: []string{"create table p (id int generated always as identity, d date not null, s text generated always as ('(' || d::text || ';') stored) partition by range (d);\ncreate table p1 partition of p for values from ('2026-01-01') to ('2027-01-01');\ninsert into p (d) values ('2026-06-01');"}},
	{id: "69 COPY FROM STDIN alone, no data lines", files: []string{"create table t (a int);\ncopy t from stdin;"}, secs: 6},
	{id: "70 COPY TO STDOUT", files: []string{"create table t (a int);\ninsert into t values (1);\ncopy t to stdout;"}, secs: 6},
	{id: "68 grant/revoke/comment/extension", files: []string{regressUsers, "revoke all on users from public;\ngrant select on users to public;\ncreate extension if not exists pgcrypto;\ncomment on table users is null;"}},
}

// notNull is a not null constraint as postgres 18, which the file was recorded on, lists it
var notNull = regexp.MustCompile(`^con\t\S+ \S+ NOT NULL \S+$`)

func regressDump(db *sql.DB, schema string) []string {
	var out []string
	q := func(label, query string, args ...any) {
		rows, err := db.Query(query, args...)
		if err != nil {
			out = append(out, label+"\tERR "+err.Error())
			return
		}
		defer rows.Close()
		for rows.Next() {
			var s sql.NullString
			rows.Scan(&s)
			out = append(out, label+"\t"+strings.ReplaceAll(s.String, "\n", "\\n"))
		}
	}
	like := schema + "%"
	q("col", `select table_schema||'.'||table_name||'.'||column_name||' '||data_type||' null='||is_nullable||' def='||coalesce(column_default,'')||' gen='||coalesce(generation_expression,'') from information_schema.columns where table_schema like $1 order by 1`, like)
	q("idx", `select schemaname||' '||indexdef from pg_indexes where schemaname like $1 order by 1`, like)
	q("fn", `select n.nspname||'.'||p.proname||' '||md5(replace(pg_get_functiondef(p.oid), split_part(n.nspname, '_', 1) || '_' || split_part(n.nspname, '_', 2), 'S')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname like $1 and p.prokind in ('f','p') order by 1`, like)
	q("rule", `select schemaname||' '||definition from pg_rules where schemaname like $1 order by 1`, like)
	q("trg", `select n.nspname||' '||pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname like $1 and not t.tgisinternal order by 1`, like)
	q("view", `select schemaname||'.'||viewname||' '||definition from pg_views where schemaname like $1 order by 1`, like)
	// a not null is a constraint of its own from postgres 18 on, and only the column's
	// before it: the col lines above hold it on every version
	q("con", `select n.nspname||' '||c.conname||' '||pg_get_constraintdef(c.oid) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname like $1 and c.contype <> 'n' order by 1`, like)
	q("cmt", `select n.nspname||'.'||c.relname||' '||d.objsubid||' '||d.description from pg_description d join pg_class c on c.oid=d.objoid join pg_namespace n on n.oid=c.relnamespace where n.nspname like $1 order by 1`, like)
	q("type", `select n.nspname||'.'||t.typname||' '||(select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum where enumtypid=t.oid) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname like $1 and t.typtype='e' order by 1`, like)
	var tables []string
	rows, err := db.Query(`select quote_ident(schemaname)||'.'||quote_ident(tablename) from pg_tables where schemaname like $1 order by 1`, like)
	if err == nil {
		for rows.Next() {
			var s string
			rows.Scan(&s)
			tables = append(tables, s)
		}
		rows.Close()
	}
	for _, tb := range tables {
		if strings.HasSuffix(tb, ".schema_migrations") {
			q("applied", `select string_agg(x, ',' order by x) from (select (to_jsonb(m)->>(case when to_jsonb(m) ? 'name' then 'name' else 'version' end)) x from `+tb+` m) s`)
			continue
		}
		q("rows "+tb, `select count(*)||' '||coalesce(string_agg(t::text, ' | ' order by t::text), '') from `+tb+` t`)
	}
	return out
}

func TestOrdinaryUpOnPostgresIsWhatItWasOnTheRelease(t *testing.T) {
	raw, err := os.ReadFile("testdata/migrate_regress_release_2_0.tsv")
	if err != nil {
		t.Fatal(err)
	}
	// what the release made of each case; the text of a failure is not held
	// against this tree (here it also names the statement), and neither is
	// how many statements the driver left prepared on the session. Nor is what
	// depends on the server and not on migrate: the file was recorded on
	// postgres 18, and holds for 17 too, with any collation. pgcrypto has had
	// fips_mode since 18
	golden := map[string][]string{}
	for _, line := range strings.Split(strings.ReplaceAll(strings.TrimSpace(string(raw)), "\r", ""), "\n") {
		id, rest, _ := strings.Cut(line, "\t")
		golden[id] = append(golden[id], rest)
	}
	plain := func(lines []string) []string {
		var out []string
		for _, l := range lines {
			switch {
			case strings.HasPrefix(l, "prepared-left\t"), notNull.MatchString(l), strings.HasPrefix(l, "fn\tS.fips_mode "):
				continue
			case strings.HasPrefix(l, "result\tERR"):
				l = "result\tERR"
			case strings.HasPrefix(l, "rows "):
				// in the order of the server's own collation, which is not one everywhere
				table, rows, _ := strings.Cut(l, "\t")
				count, rows, _ := strings.Cut(rows, " ")
				each := strings.Split(rows, " | ")
				sort.Strings(each)
				l = table + "\t" + count + " " + strings.Join(each, " | ")
			}
			out = append(out, strings.ReplaceAll(l, "borgo_migreview3_x", "borgo_migrations_regress_x"))
		}
		return out
	}
	_, address := ownDatabase(t, "regress")
	admin, err := sql.Open("pgx", address)
	if err != nil {
		t.Fatal(err)
	}
	admin.SetMaxOpenConns(2)
	defer admin.Close()
	defer admin.Exec(`drop database if exists borgo_migrations_regress_x`)
	// the three places where this tree parts from the release, on purpose
	different := map[string]func(t *testing.T, err error, took time.Duration){
		// the release read 'it\'s' as the session did, with
		// standard_conforming_strings off; here a file is read with it on,
		// whatever the session says (docs/upgrading.md)
		"43": func(t *testing.T, err error, _ time.Duration) {
			if err == nil || !strings.Contains(err.Error(), "syntax error") {
				t.Errorf("a backslash quote under a session with standard_conforming_strings off: %v", err)
			}
		},
		// refused by both, on the release by postgres ("unterminated /*
		// comment"), here when the file is read
		"53": func(t *testing.T, err error, _ time.Duration) {
			if !errors.Is(err, migrate.ErrCutOff) {
				t.Errorf("a file that ends inside a comment: %v", err)
			}
		},
		// the release waited for rows until the context ended; here it is
		// refused when the file is read
		"69": func(t *testing.T, err error, took time.Duration) {
			if !errors.Is(err, migrate.ErrCopyStdin) || took > 5*time.Second {
				t.Errorf("COPY FROM STDIN: %v after %s", err, took)
			}
		},
	}
	// and with rows after it, which the release refused at the first row
	// ("syntax error at or near \"1\"") and the head before this one waited on
	cases := append(regressCases[:len(regressCases):len(regressCases)], regressCase{id: "71 COPY FROM STDIN with its rows", files: []string{"create table t (a int);\ncopy t from stdin;\n1\n2\n\\.\ninsert into t values (3);\n"}, secs: 6})
	different["71"] = different["69"]
	for i, c := range cases {
		schema := fmt.Sprintf("regress%d_%02d", os.Getpid(), i+1)
		if _, err := admin.Exec(`create schema ` + schema); err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(address)
		q := u.Query()
		q.Set("search_path", schema)
		for _, pair := range strings.Split(strings.TrimPrefix(c.extra, "&"), "&") {
			if k, v, ok := strings.Cut(pair, "="); ok {
				q.Set(k, v)
			}
		}
		u.RawQuery = q.Encode()
		db, err := sql.Open("pgx", u.String())
		if err != nil {
			t.Fatal(err)
		}
		n := c.conns
		if n == 0 {
			n = 4
		}
		db.SetMaxOpenConns(n)
		fsys := fstest.MapFS{}
		for k, body := range c.files {
			body = strings.ReplaceAll(strings.ReplaceAll(body, "S_", schema+"_"), ", S;", ", "+schema+";")
			fsys[fmt.Sprintf("%04d_f.sql", k+1)] = &fstest.MapFile{Data: []byte(body), Mode: 0o644}
		}
		secs := c.secs
		if secs == 0 {
			secs = 20
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(secs)*time.Second)
		start := time.Now()
		applied, uerr := migrate.New(db, fsys, migrate.Postgres).Up(ctx)
		took := time.Since(start)
		cancel()
		res := "ok"
		if uerr != nil {
			res = "ERR"
		}
		lines := []string{"result\t" + res, fmt.Sprintf("up-applied\t%v", applied)}
		var adv int
		var sp, scs string
		db.QueryRow(`show search_path`).Scan(&sp)
		db.QueryRow(`show standard_conforming_strings`).Scan(&scs)
		admin.QueryRow(`select count(*) from pg_locks where locktype = 'advisory' and objid in (777001, 777002)`).Scan(&adv)
		lines = append(lines, fmt.Sprintf("session\tsearch_path=%s scs=%s advisory-held=%d", strings.ReplaceAll(sp, schema, "S"), scs, adv))
		var xdb int
		admin.QueryRow(`select count(*) from pg_database where datname = 'borgo_migrations_regress_x'`).Scan(&xdb)
		if xdb > 0 {
			lines = append(lines, "database\tborgo_migrations_regress_x exists")
		}
		db.Close()
		d := regressDump(admin, schema)
		sort.Strings(d)
		for _, l := range d {
			lines = append(lines, strings.ReplaceAll(l, schema, "S"))
		}
		for _, s := range []string{schema, schema + "_b", schema + "_c"} {
			admin.Exec(`drop schema if exists ` + s + ` cascade`)
		}
		admin.Exec(`drop database if exists borgo_migrations_regress_x`)
		number, _, _ := strings.Cut(c.id, " ")
		if assert, ok := different[number]; ok {
			// refused before anything is sent, the migrations table included:
			// nothing is there to compare
			assert(t, uerr, took)
			continue
		}
		want, ok := golden[c.id]
		if !ok {
			t.Errorf("%s: the release's result is not in testdata", c.id)
			continue
		}
		if got, want := strings.Join(plain(lines), "\n"), strings.Join(plain(want), "\n"); got != want {
			t.Errorf("%s: not what release/2.0 made of it (%v)\n--- here\n%s\n--- release/2.0\n%s", c.id, uerr, cutLong(got), cutLong(want))
		}
	}
}

func cutLong(s string) string {
	var out []string
	for _, l := range strings.Split(s, "\n") {
		if len(l) > 300 {
			l = l[:300] + "..."
		}
		out = append(out, l)
	}
	return strings.Join(out, "\n")
}
