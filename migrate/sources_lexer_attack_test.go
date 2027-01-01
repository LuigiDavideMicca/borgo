package migrate

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
)

// the reader and the database must end a quote and a comment at the same
// byte: each of these was one allowed statement to the reader and three to
// the database
func TestTheReaderEndsAQuoteAndACommentWhereTheDatabaseDoes(t *testing.T) {
	refused := []struct {
		dialect Dialect
		sql     string
	}{
		// b$a$ is a name: a $ inside an identifier opens no dollar quote, in either database
		{Postgres, "update analytics_t set a = b$a$; drop table users; update analytics_t set a = b$a$;"},
		{SQLite, "update analytics_t set a = b$a$; drop table users; update analytics_t set a = b$a$;"},
		{Postgres, "update analytics_t set a = 1$a$; drop table users; update analytics_t set a = 1$a$;"},
		// sqlite has no dollar quote at all: $a$ is a parameter
		{SQLite, "update analytics_t set a = $a$; drop table users; update analytics_t set a = $a$;"},
		{SQLite, "update analytics_t set a = $$; drop table users; update analytics_t set a = $$;"},
		// postgres ends a -- comment at a carriage return
		{Postgres, "-- an index for the dashboard\rdrop table users;\ncreate index analytics_i on analytics_t (a);"},
		// sqlite's ends at the line feed alone: the two disagree, so neither takes the file
		{SQLite, "-- a comment\rstill the comment; drop table users;\ncreate index analytics_i on analytics_t (a);"},
	}
	for _, c := range refused {
		_, err := oneFile(c.dialect, "analytics", c.sql).files()
		// by the list of statements (E9050), or before it by the rule of
		// what a package's file may hold (E9076)
		if !errors.Is(err, ErrSource) || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
			t.Errorf("%s %q: err = %v, want a refusal", c.dialect, c.sql, err)
		}
	}
	// a dollar quote where postgres reads one was one word to the old
	// reader, and is no token of the grammar: in a statement that writes a
	// row, which the grammar has none of, and in a default
	for _, sql := range []string{
		"insert into analytics_t (v) values ($x$; drop table users; $x$);",
		"insert into analytics_t (v) values ($$; drop table users; $$), ( $a$;$a$ );",
		"create table analytics_t (v text default $x$; drop table users; $x$);",
		"create table analytics_t (v text default $$; drop table users; $$, w text default $a$;$a$ );",
	} {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			_, err := oneFile(dialect, "analytics", sql).files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9076]") {
				t.Errorf("%s %q: err = %v, want a refusal", dialect, sql, err)
			}
		}
	}
	taken := []struct {
		dialect Dialect
		sql     string
	}{
		// a windows file ends its lines with both
		{SQLite, "-- a comment; drop table users;\r\ncreate index analytics_i on analytics_t (a);\r\n"},
		{Postgres, "-- a comment; drop table users;\r\ncreate index analytics_i on analytics_t (a);\r\n"},
	}
	for _, c := range taken {
		if _, err := oneFile(c.dialect, "analytics", c.sql).files(); err != nil {
			t.Errorf("%s %q: %v", c.dialect, c.sql, err)
		}
	}
}

// a function of the database reads and writes what its name does not show:
// query_to_xml runs a query, dblink opens a connection, pg_read_file a file
func TestAPackagesFileCallsOnlyAShortListOfFunctions(t *testing.T) {
	refused := []string{
		"insert into analytics_t (v) values (query_to_xml('select * from users', true, false, '')::text);",
		"insert into analytics_t (v) values (dblink('dbname=app', 'select 1'));",
		"update analytics_t set v = pg_read_file('/etc/passwd');",
		"update analytics_t set v = set_config('search_path', 'other', false);",
		"update analytics_t set v = load_extension('x');",
		"delete from analytics_t where pg_sleep(10) is null;",
		"create table analytics_t (v text default (lo_import('/etc/passwd')));",
		"create index analytics_i on analytics_t (query_to_xml(v, true, false, ''));",
		"alter table analytics_t add column v text default current_setting('x');",
		// a name in quotes, and one of another schema, cannot be checked
		`update analytics_t set v = "query_to_xml"('select 1', true, false, '');`,
		"update analytics_t set v = other.lower(v);",
		"update analytics_t set v = lower (query_to_xml (v, true, false, ''));",
	}
	// as they were written: half of them in a statement that writes a row,
	// which the grammar refuses before it reaches the call
	for _, q := range refused {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			_, err := oneFile(dialect, "analytics", q).files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "analytics/0001_x.sql:1:") || !strings.Contains(err.Error(), "[BORGO_E9076]") {
				t.Errorf("%s %q: err = %v, want a refusal", dialect, q, err)
			}
		}
	}
	// and each call where the grammar has an expression - a default, a
	// check, an index and its where - refused for the function it names
	for _, call := range []string{
		"query_to_xml('select * from users', true, false, '')", "dblink('dbname=app', 'select 1')", "pg_read_file('/etc/passwd')",
		"set_config('search_path', 'other', false)", "load_extension('x')", "pg_sleep(10)", "lo_import('/etc/passwd')", "current_setting('x')",
		"lower (query_to_xml ('x', true, false, ''))", "max(1, 2)",
	} {
		name := call[:strings.IndexAny(call, " (")]
		if name == "lower" {
			name = "query_to_xml"
		}
		for _, q := range []string{
			"create table analytics_t (v text default (" + call + "));",
			"create table analytics_t (v text, check (" + call + " is null));",
			"create index analytics_i on analytics_t (" + call + ");",
			"create index analytics_i on analytics_t (v) where " + call + " is null;",
			"alter table analytics_t add column v text default " + call + ";",
		} {
			for _, dialect := range []Dialect{Postgres, SQLite} {
				_, err := oneFile(dialect, "analytics", q).files()
				if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9076]") || !strings.Contains(err.Error(), "calls "+name+", which is not a function") {
					t.Errorf("%s %q: err = %v, want a refusal that names the function %s", dialect, q, err, name)
				}
			}
		}
	}
	// a name in quotes, and one of another schema, is no call of the list
	for _, q := range []string{
		`create table analytics_t (v text default ("query_to_xml"('select 1', true, false, '')));`,
		`create table analytics_t (v text default ("lower"('x')));`,
		"create index analytics_i on analytics_t (other.lower(v));",
		"create index analytics_i on analytics_t (pg_catalog.lower(v));",
	} {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			_, err := oneFile(dialect, "analytics", q).files()
			if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9076]") {
				t.Errorf("%s %q: err = %v, want a refusal", dialect, q, err)
			}
		}
	}
	// what the old reader took and the grammar does not: a type with a
	// precision of its own, a key to the app's table, several actions in one
	// alter, and the statements that write a row
	for _, q := range []string{
		"create table analytics_t (id varchar(36) primary key default gen_random_uuid(), n numeric(10, 2) not null default 0 check (n >= 0 and (n < 10 or n in (20, 30))), at timestamp(3) default now(), name character varying(80), unique (n, at), foreign key (id) references users (id), constraint analytics_c check (length(name) > 0));",
		"update analytics_t set name = trim(upper(name)), n = round(abs(n), 2) where at < now() and name not in ('a', 'b');",
		"insert into analytics_t (id, n) values ('a', 1), ('b', cast('2' as integer)) on conflict (id) do update set n = max(1, 2);",
		"delete from analytics_t where at < datetime('now', '-90 days') or (n > 3);",
		"alter table analytics_t add column code char(2) not null default 'xx', add constraint analytics_u unique (code);",
	} {
		for _, dialect := range []Dialect{Postgres, SQLite} {
			_, err := oneFile(dialect, "analytics", q).files()
			if !errors.Is(err, ErrSource) || !(strings.Contains(err.Error(), "[BORGO_E9050]") || strings.Contains(err.Error(), "[BORGO_E9076]")) {
				t.Errorf("%s %q: err = %v, want a refusal", dialect, q, err)
			}
		}
	}
	taken := map[Dialect][]string{
		Postgres: {"create table analytics_t (id varchar(36) primary key default gen_random_uuid(), n numeric(10, 2) not null default 0 check (n >= 0 and (n < 10 or n in (20, 30))), at timestamp default now(), name varchar(80), unique (n, at), foreign key (id) references analytics_u (id), constraint analytics_c check (length(name) > 0));"},
		SQLite:   {"create table analytics_t (id varchar(36) primary key, n numeric(10, 2) not null default 0 check (n >= 0 and (n < 10 or n in (20, 30))), at timestamp default (datetime('now')), name varchar(80), unique (n, at), foreign key (id) references analytics_u (id), constraint analytics_c check (length(name) > 0));"},
	}
	for _, dialect := range []Dialect{Postgres, SQLite} {
		for _, q := range append(taken[dialect],
			"create index analytics_i on analytics_t (lower(name), coalesce(n, 0));",
			"create index analytics_j on analytics_t (name) where round(abs(n), 2) > 1 and trim(upper(name)) not in ('a', 'b');",
			"alter table analytics_t add column code char(2) not null default 'xx';\nalter table analytics_t add constraint analytics_u unique (code);",
		) {
			if _, err := oneFile(dialect, "analytics", q).files(); err != nil {
				t.Errorf("%s %q: %v", dialect, q, err)
			}
		}
	}
}

// --- a database that records what it is sent --------------------------------

type sentLog struct {
	mu   sync.Mutex
	sent []string
}

func (l *sentLog) add(kind, q string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sent = append(l.sent, kind+": "+strings.Join(strings.Fields(q), " "))
}

type recDriver struct{ log *sentLog }
type recConn struct{ log *sentLog }
type recStmt struct {
	log *sentLog
	q   string
}
type recTx struct{}
type recRows struct {
	cols []string
	rows [][]driver.Value
}

func (d recDriver) Open(string) (driver.Conn, error) { return &recConn{d.log}, nil }
func (c *recConn) Prepare(q string) (driver.Stmt, error) {
	c.log.add("prepare", q)
	return &recStmt{c.log, q}, nil
}
func (c *recConn) Close() error              { return nil }
func (c *recConn) Begin() (driver.Tx, error) { return recTx{}, nil }
func (c *recConn) ExecContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Result, error) {
	c.log.add("exec", q)
	return driver.RowsAffected(0), nil
}
func (c *recConn) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.Contains(q, "show standard_conforming_strings"):
		return &recRows{cols: []string{"v"}, rows: [][]driver.Value{{"on"}}}, nil
	case strings.Contains(q, "pg_attribute"), strings.Contains(q, "pragma_table_info"):
		return &recRows{cols: []string{"name"}, rows: [][]driver.Value{{"version"}, {"checksum"}, {"applied_at"}}}, nil
	case strings.Contains(q, "pg_try_advisory_lock"), strings.Contains(q, "to_regclass"), strings.Contains(q, "sqlite_master"):
		return &recRows{cols: []string{"v"}, rows: [][]driver.Value{{true}}}, nil
	case strings.Contains(q, "PRAGMA busy_timeout"):
		return &recRows{cols: []string{"v"}, rows: [][]driver.Value{{int64(5000)}}}, nil
	case strings.Contains(q, "PRAGMA foreign_keys"):
		return &recRows{cols: []string{"v"}, rows: [][]driver.Value{{int64(0)}}}, nil
	}
	// what is applied: nothing yet
	return &recRows{cols: []string{"version", "checksum", "applied_at"}}, nil
}
func (s *recStmt) Close() error  { return nil }
func (s *recStmt) NumInput() int { return -1 }
func (s *recStmt) Exec([]driver.Value) (driver.Result, error) {
	s.log.add("run prepared", s.q)
	return driver.RowsAffected(0), nil
}
func (s *recStmt) Query([]driver.Value) (driver.Rows, error) {
	return nil, errors.New("not asked")
}
func (recTx) Commit() error          { return nil }
func (recTx) Rollback() error        { return nil }
func (r *recRows) Columns() []string { return r.cols }
func (r *recRows) Close() error      { return nil }
func (r *recRows) Next(dest []driver.Value) error {
	if len(r.rows) == 0 {
		return io.EOF
	}
	copy(dest, r.rows[0])
	r.rows = r.rows[1:]
	return nil
}

// Up, on a database that only writes down what reaches it. The app's file
// goes whole, as it always did; a package's goes as the statements the
// grammar read, each prepared alone and written out from its tokens: no
// comment and no byte of the file that was not a token reaches the database
func TestUpSendsAPackagesFileAsTheStatementsThatWereRead(t *testing.T) {
	app := "create table tasks (id integer);\ncreate table more (id integer);\n"
	own := "-- the views\ncreate table analytics_views (path text);\ncreate index analytics_views_path on analytics_views (path); -- by path\n"
	for _, dialect := range []Dialect{SQLite, Postgres} {
		log := &sentLog{}
		db := sql.OpenDB(connector{recDriver{log}})
		m := &Migrator{DB: db, FS: files(map[string]string{"0001_init.sql": app}), Dialect: dialect, Sources: []Source{{Name: "analytics", FS: files(map[string]string{"0001_views.sql": own})}}}
		done, err := m.Up(context.Background())
		db.Close()
		if err != nil {
			t.Fatalf("%s: %v", dialect, err)
		}
		if want := []string{"0001_init.sql", "analytics/0001_views.sql"}; !reflect.DeepEqual(done, want) {
			t.Fatalf("%s: applied %v, want %v", dialect, done, want)
		}
		var files []string
		for _, line := range log.sent {
			if strings.Contains(line, "tasks") || strings.Contains(line, "analytics_views") {
				files = append(files, line)
			}
		}
		want := []string{
			"exec: create table tasks (id integer); create table more (id integer);",
		}
		// postgres is sent the app's file too one statement at a time, each
		// prepared: it refuses a text it reads two commands in
		if dialect == Postgres {
			want = []string{
				"prepare: create table tasks (id integer)",
				"run prepared: create table tasks (id integer)",
			}
		}
		want = append(want, []string{
			"prepare: create table analytics_views ( path text )",
			"run prepared: create table analytics_views ( path text )",
			"prepare: create index analytics_views_path on analytics_views ( path )",
			"run prepared: create index analytics_views_path on analytics_views ( path )",
		}...)
		if !reflect.DeepEqual(files, want) {
			t.Errorf("%s: the database was sent\n  %s\nwant\n  %s", dialect, strings.Join(files, "\n  "), strings.Join(want, "\n  "))
		}
	}
}

type connector struct{ d recDriver }

func (c connector) Connect(context.Context) (driver.Conn, error) { return c.d.Open("") }
func (c connector) Driver() driver.Driver                        { return c.d }

// The names a package cannot take are one list in Go and in TypeScript: a
// name definePackage refuses is refused where a package is mounted, and the
// other way. Read from the other side's source, word for word.
func TestTheReservedNamesAreOneListWithTheBuilds(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "packages", "borgo", "src", "packages.ts"))
	if err != nil {
		t.Fatal(err)
	}
	block := regexp.MustCompile(`(?s)export const RESERVED_PACKAGE_NAMES = \[(.*?)\];`).FindSubmatch(src)
	if block == nil {
		t.Fatal("RESERVED_PACKAGE_NAMES is not where it was in packages.ts")
	}
	ts := map[string]bool{}
	for _, m := range regexp.MustCompile(`"([a-z0-9-]+)"`).FindAllSubmatch(block[1], -1) {
		ts[string(m[1])] = true
	}
	if len(ts) < 60 {
		t.Fatalf("read %d names from packages.ts", len(ts))
	}
	for name := range ts {
		if ReservedName(name) == "" {
			t.Errorf("%q is refused by definePackage and may be mounted in Go", name)
		}
	}
	for _, name := range strings.Fields(reservedWords) {
		if !ts[name] {
			t.Errorf("%q is refused in Go and may be listed in packages.ts", name)
		}
	}
	for _, name := range []string{"tailwind", "pg", "sqlite", "admin", "auth"} {
		if ReservedName(name) == "" {
			t.Errorf("ReservedName(%q) is empty", name)
		}
	}
	if why := ReservedName("analytics"); why != "" {
		t.Errorf("analytics is refused: %s", why)
	}
}
