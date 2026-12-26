package migrate

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// PostgresBackup is what BackupPostgres needs that a Migrator does not have:
// two addresses. Provisional in 2.0.
type PostgresBackup struct {
	// the address of the database the Migrator is connected to, for pg_dump:
	// postgres://user:password@host:port/database
	Source string
	// the address of a scratch database to restore into: empty, and not the
	// source. Nothing in it is dropped, before or after
	RestoreInto string
	// restore into a scratch database that already holds something
	AllowNotEmpty bool
}

// BackupPostgres dumps a Postgres database with pg_dump and proves the dump
// restores: pg_restore into the scratch database the caller names, then the
// schema, the number of rows of every table and the table of migrations are
// compared with the source as it was at the dump's own snapshot. It needs
// pg_dump and pg_restore on PATH, and returns ErrNotVerified without them.
//
// It refuses a scratch database that is the source, under whatever spelling
// of its address, and one that is not empty. The passwords reach the tools
// in a password file only this process's user can read, removed afterwards -
// never on a command line - and no error it returns holds an address or a
// password. The dump is written with mode 0600, never over a file that
// exists, and removed when a check fails. The scratch database is left as
// the restore made it: dropping it is the caller's.
//
// It verifies one backup at one moment.
func (m *Migrator) BackupPostgres(ctx context.Context, path string, opts PostgresBackup) (BackupReport, error) {
	report := BackupReport{Path: path}
	if err := m.check(); err != nil {
		return report, err
	}
	if m.Dialect != Postgres {
		return report, errors.New("migrate: BackupPostgres is for a Migrator on postgres; Backup is sqlite's")
	}
	source, err := parseAddress(opts.Source, "the source")
	if err != nil {
		return report, err
	}
	scratch, err := parseAddress(opts.RestoreInto, "the scratch database")
	if err != nil {
		return report, err
	}
	secrets := []pgAddress{source, scratch}
	fail := func(format string, args ...any) (BackupReport, error) {
		return report, errors.New(mask(fmt.Sprintf("migrate: backup: "+format, args...), secrets))
	}
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, err := exec.LookPath(tool); err != nil {
			return report, fmt.Errorf("%w: %s is not on PATH", ErrNotVerified, tool)
		}
	}
	if path == "" || strings.IndexByte(path, 0) >= 0 {
		return report, errors.New("migrate: a backup needs the path of a file to write")
	}
	// absolute, so that no name is read by a tool as an option
	if path, err = filepath.Abs(path); err != nil {
		return fail("%v", err)
	}

	// three connections: the app's own, one by the source's address - which
	// must be the same database, or the dump is of another - and the scratch
	byAddress := sql.OpenDB(fileConnector{driver: m.DB.Driver(), path: opts.Source})
	defer byAddress.Close()
	target := sql.OpenDB(fileConnector{driver: m.DB.Driver(), path: opts.RestoreInto})
	defer target.Close()
	here, err := identity(ctx, m.DB)
	if err != nil {
		return fail("%v", err)
	}
	dumped, err := identity(ctx, byAddress)
	if err != nil {
		return fail("the source's address does not connect: %v", err)
	}
	if dumped != here {
		return fail("the source's address is not the database this app is connected to")
	}
	there, err := identity(ctx, target)
	if err != nil {
		return fail("the scratch database does not connect: %v", err)
	}
	if there == here || source.same(scratch) {
		return fail("the scratch database is the database the backup is taken of: nothing is restored over it")
	}
	if !opts.AllowNotEmpty {
		var holds int
		if err := target.QueryRowContext(ctx, `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`).Scan(&holds); err != nil {
			return fail("read the scratch database: %v", err)
		}
		if holds > 0 {
			return fail("the scratch database is not empty (%d tables, views or sequences): name an empty one, or say that it may hold something", holds)
		}
	}

	// the source as one snapshot: the dump is taken of it, and so is what the
	// restore is compared with, whatever is written meanwhile
	conn, err := m.DB.Conn(ctx)
	if err != nil {
		return fail("%v", err)
	}
	defer conn.Close()
	tx, err := conn.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return fail("%v", err)
	}
	defer tx.Rollback()
	var snapshot string
	if err := tx.QueryRowContext(ctx, `select pg_export_snapshot()`).Scan(&snapshot); err != nil {
		return fail("export a snapshot: %v", err)
	}

	made, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fail("%v", err)
	}
	made.Close()
	verified := false
	defer func() {
		if !verified {
			os.Remove(path)
		}
	}()
	if out, err := runTool(ctx, source, "pg_dump", "--format=custom", "--no-owner", "--no-privileges", "--snapshot="+snapshot, "--file="+path); err != nil {
		return fail("pg_dump: %v: %s", err, out)
	}
	if out, err := runTool(ctx, scratch, "pg_restore", "--no-owner", "--no-privileges", "--exit-on-error", "--dbname="+scratch.database, path); err != nil {
		return fail("pg_restore: %v: %s", err, out)
	}

	restored, err := target.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fail("%v", err)
	}
	defer restored.Rollback()
	// the migrations first, while each session still finds the table by its
	// own search path
	layout, err := m.layout(ctx, tx)
	if err != nil {
		return fail("%v", err)
	}
	if layout.exists {
		sum := "''"
		if layout.hasChecksum {
			sum = "coalesce(checksum, '')"
		}
		records := `select count(*), coalesce(string_agg(l, chr(30) order by l), '') from (select ` + layout.name + ` || chr(31) || ` + sum + ` as l from ` + m.Table + `) s`
		var a, b int
		var mine, theirs string
		if err := tx.QueryRowContext(ctx, records).Scan(&a, &mine); err != nil {
			return fail("read %s: %v", m.Table, err)
		}
		if err := restored.QueryRowContext(ctx, records).Scan(&b, &theirs); err != nil {
			return fail("read %s in what was restored: %v", m.Table, err)
		}
		if a != b || mine != theirs {
			return fail("the migrations recorded in what was restored are not the source's")
		}
		report.Migrations = a
	}
	// then every name in full, the same way in both sessions
	const schema = `select coalesce(string_agg(l, chr(30) order by l), '') from (
		select 'column ' || table_schema || '.' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as l
			from information_schema.columns where table_schema <> 'information_schema' and table_schema !~ '^pg_'
		union all select 'index ' || schemaname || '.' || indexname || ' ' || indexdef from pg_indexes where schemaname <> 'information_schema' and schemaname !~ '^pg_'
		union all select 'constraint ' || n.nspname || '.' || c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid)
			from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
			where n.nspname <> 'information_schema' and n.nspname !~ '^pg_') s`
	const tables = `select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' order by 1, 2`
	var mine, theirs string
	for _, side := range []struct {
		tx  *sql.Tx
		out *string
	}{{tx, &mine}, {restored, &theirs}} {
		if _, err := side.tx.ExecContext(ctx, `set local search_path = pg_catalog`); err != nil {
			return fail("%v", err)
		}
		if err := side.tx.QueryRowContext(ctx, schema).Scan(side.out); err != nil {
			return fail("read the schema: %v", err)
		}
	}
	if mine != theirs {
		return fail("the schema of what was restored is not the source's")
	}
	rows, err := tx.QueryContext(ctx, tables)
	if err != nil {
		return fail("%v", err)
	}
	var names []string
	for rows.Next() {
		var s, t string
		if err := rows.Scan(&s, &t); err != nil {
			rows.Close()
			return fail("%v", err)
		}
		names = append(names, `"`+strings.ReplaceAll(s, `"`, `""`)+`"."`+strings.ReplaceAll(t, `"`, `""`)+`"`)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fail("%v", err)
	}
	for _, name := range names {
		var a, b int64
		if err := tx.QueryRowContext(ctx, `select count(*) from `+name).Scan(&a); err != nil {
			return fail("count %s: %v", name, err)
		}
		if err := restored.QueryRowContext(ctx, `select count(*) from `+name).Scan(&b); err != nil {
			return fail("count %s in what was restored: %v", name, err)
		}
		if a != b {
			return fail("%s has %d rows in the source and %d in what was restored", name, a, b)
		}
		report.Tables++
		report.Rows += a
	}
	if info, err := os.Stat(path); err == nil {
		report.Bytes = info.Size()
	}
	report.Path = path
	report.Held = true
	report.Verified = true
	verified = true
	return report, nil
}

// identity is which database of which server a connection reached
func identity(ctx context.Context, db *sql.DB) (string, error) {
	var system, name string
	if err := db.QueryRowContext(ctx, `select (select system_identifier::text from pg_control_system()), current_database()`).Scan(&system, &name); err != nil {
		return "", err
	}
	return system + "/" + name, nil
}

// pgAddress is a postgres:// address taken apart, so that its password is
// handed to a tool in a file and never in an argument
type pgAddress struct {
	raw                                  string
	host, port, user, password, database string
	query                                url.Values
}

func parseAddress(raw, what string) (pgAddress, error) {
	// no error here quotes the address: it may hold a password
	if raw == "" {
		return pgAddress{}, fmt.Errorf("migrate: backup: %s has no address", what)
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Hostname() == "" {
		return pgAddress{}, fmt.Errorf("migrate: backup: the address of %s is not a postgres://user:password@host:port/database one", what)
	}
	a := pgAddress{raw: raw, host: u.Hostname(), port: u.Port(), user: u.User.Username(), database: strings.TrimPrefix(u.Path, "/"), query: u.Query()}
	a.password, _ = u.User.Password()
	if a.port == "" {
		a.port = "5432"
	}
	if a.database == "" || strings.HasPrefix(a.database, "-") || strings.ContainsAny(a.database, "=/ ") {
		return pgAddress{}, fmt.Errorf("migrate: backup: the address of %s names no database", what)
	}
	return a, nil
}

// same says whether two addresses spell one database of one server, as far
// as the text can say; the servers are asked as well (identity)
func (a pgAddress) same(b pgAddress) bool {
	local := func(h string) string {
		switch strings.ToLower(h) {
		case "localhost", "127.0.0.1", "::1":
			return "localhost"
		}
		return strings.ToLower(h)
	}
	return local(a.host) == local(b.host) && a.port == b.port && a.database == b.database
}

// mask takes every address and every password out of a text that is about
// to be shown
func mask(text string, addresses []pgAddress) string {
	for _, a := range addresses {
		for _, secret := range []string{a.raw, a.password, url.QueryEscape(a.password), url.PathEscape(a.password)} {
			if secret != "" {
				text = strings.ReplaceAll(text, secret, "***")
			}
		}
	}
	return text
}

// runTool runs pg_dump or pg_restore against one address. What identifies
// the server goes in the environment; the password goes in a password file
// in a folder of this process's own, which libpq reads (PGPASSFILE) and no
// process list shows. Returns what the tool said, shortened
func runTool(ctx context.Context, a pgAddress, tool string, args ...string) (string, error) {
	dir, err := os.MkdirTemp("", "borgo-migrate-pass-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	env := []string{}
	for _, kv := range os.Environ() {
		// nothing of the caller's own libpq settings reaches the tool
		if !strings.HasPrefix(strings.ToUpper(kv), "PG") {
			env = append(env, kv)
		}
	}
	env = append(env, "PGHOST="+a.host, "PGPORT="+a.port, "PGDATABASE="+a.database)
	if a.user != "" {
		env = append(env, "PGUSER="+a.user)
	}
	for param, name := range map[string]string{"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT", "sslkey": "PGSSLKEY", "connect_timeout": "PGCONNECT_TIMEOUT"} {
		if v := a.query.Get(param); v != "" {
			env = append(env, name+"="+v)
		}
	}
	if a.password != "" {
		// host:port:database:user:password, a colon or a backslash escaped
		escaped := strings.NewReplacer(`\`, `\\`, `:`, `\:`).Replace(a.password)
		file := filepath.Join(dir, "pgpass")
		if err := os.WriteFile(file, []byte("*:*:*:*:"+escaped+"\n"), 0o600); err != nil {
			return "", err
		}
		env = append(env, "PGPASSFILE="+file)
	}
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Env = env
	var said bytes.Buffer
	cmd.Stdout, cmd.Stderr = &said, &said
	err = cmd.Run()
	return shorten(mask(said.String(), []pgAddress{a})), err
}
