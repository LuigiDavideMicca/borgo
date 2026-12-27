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
	"strconv"
	"strings"
	"time"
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
	// compare the content of every table too, by a checksum of its rows:
	// every row of the source and of the scratch database is read once
	Content bool
}

// BackupPostgres dumps a Postgres database with pg_dump and proves the dump
// restores: pg_restore into the scratch database the caller names, then what
// BackupReport.Compared lists is compared with the source as it was at the
// dump's own snapshot, and what it did not compare is in NotCompared.
//
// The file is a full logical backup of the database, owners and privileges
// in it. It is restored with them where the scratch role is a superuser of a
// server that has the roles the source names; anywhere else it is restored
// with --no-owner --no-privileges, and the report says so
// (RestoredWithoutOwners): the file still holds them, and they were not
// proved to restore. It needs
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
	report := BackupReport{Path: path, Compared: []string{}, NotCompared: []string{}}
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
	// empty: no table, view, sequence, function or type of anybody's, and no
	// schema but public. What an extension brought is counted too
	var holds int
	if err := target.QueryRowContext(ctx, `select
		(select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f'))
		+ (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_')
		+ (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and t.typtype in ('e', 'd', 'r'))
		+ (select count(*) from pg_namespace n where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> 'public')`).Scan(&holds); err != nil {
		return fail("read the scratch database: %v", err)
	}
	if holds > 0 {
		return fail("the scratch database is not empty (%d tables, views, sequences, functions, types or schemas): name an empty one", holds)
	}
	// can the scratch role be the owners: a superuser, of a server that has
	// every role the source's objects are owned by or granted to
	var super bool
	if err := target.QueryRowContext(ctx, `select rolsuper from pg_roles where rolname = current_user`).Scan(&super); err != nil {
		return fail("read the scratch role: %v", err)
	}
	const named = `select coalesce(string_agg(distinct r.rolname, chr(30)), '') from pg_roles r where r.oid in (
		select c.relowner from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union select p.proowner from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union select n.nspowner from pg_namespace n where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union select (aclexplode(c.relacl)).grantee from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union select (aclexplode(n.nspacl)).grantee from pg_namespace n where n.nspname <> 'information_schema' and n.nspname !~ '^pg_')`
	var roles string
	if err := m.DB.QueryRowContext(ctx, named).Scan(&roles); err != nil {
		return fail("read the source's roles: %v", err)
	}
	withOwners, whyNot := super, "the scratch role is not a superuser, and only one can make another role the owner"
	if super && roles != "" {
		var missing int
		if err := target.QueryRowContext(ctx, `select count(*) from unnest(string_to_array($1, chr(30))) as wanted(name) where not exists (select 1 from pg_roles r where r.rolname = wanted.name)`, roles).Scan(&missing); err != nil {
			return fail("read the scratch server's roles: %v", err)
		}
		if missing > 0 {
			withOwners, whyNot = false, fmt.Sprintf("the scratch server lacks %d of the roles the source's objects are owned by or granted to", missing)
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

	// a sequence is outside every snapshot: its value is read before the dump
	// and after it, and the one restored must lie between the two
	const sequences = `select coalesce(string_agg(schemaname || '.' || sequencename || chr(31) || coalesce(last_value, 0)::text, chr(30) order by schemaname, sequencename), '') from pg_sequences where schemaname <> 'information_schema' and schemaname !~ '^pg_'`
	var before, after string
	// - on the connection that holds the snapshot: a sequence's value is read
	// as it is now whatever the transaction's snapshot, and a pool of one
	// connection has no other to give
	if err := tx.QueryRowContext(ctx, sequences).Scan(&before); err != nil {
		return fail("read the sequences: %v", err)
	}

	// written under another name, and given its own when it is proved: a
	// run that is killed leaves no file that reads as a backup
	final := path
	if _, err := os.Lstat(final); err == nil {
		return fail("%s is there already: a backup is never written over a file", filepath.Base(final))
	}
	path = final + ".partial"
	made, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, os.ErrExist) {
		return fail("%s", stale(path))
	}
	if err != nil {
		return fail("%v", err)
	}
	made.Close()
	verified := false
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop, _ := removeOnSignal(path, cancel)
	defer stop()
	defer func() {
		if !verified {
			os.Remove(path)
		}
	}()
	if out, err := runTool(ctx, source, "pg_dump", "--format=custom", "--snapshot="+snapshot, "--file="+path); err != nil {
		return fail("pg_dump: %v: %s", err, out)
	}
	if err := tx.QueryRowContext(ctx, sequences).Scan(&after); err != nil {
		return fail("read the sequences: %v", err)
	}
	restore := []string{"--exit-on-error", "--single-transaction", "--dbname=" + scratch.database}
	if !withOwners {
		restore = append(restore, "--no-owner", "--no-privileges")
	}
	if out, err := runTool(ctx, scratch, "pg_restore", append(restore, path)...); err != nil {
		return fail("pg_restore: %v: %s", err, out)
	}
	report.RestoredWithoutOwners = !withOwners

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
	const owners = `
		union all select 'owner ' || n.nspname || '.' || c.relname || ' ' || pg_get_userbyid(c.relowner) || ' ' || coalesce((select string_agg(pg_get_userbyid(a.grantee) || '=' || a.privilege_type || '/' || pg_get_userbyid(a.grantor), ',' order by a.grantee, a.privilege_type, a.grantor) from aclexplode(c.relacl) a), '')
			from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm', 'S') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'`
	const schema = `select coalesce(string_agg(l, chr(30) order by l), '') from (
		select 'column ' || table_schema || '.' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as l
			from information_schema.columns where table_schema <> 'information_schema' and table_schema !~ '^pg_'
		union all select 'index ' || schemaname || '.' || indexname || ' ' || indexdef from pg_indexes where schemaname <> 'information_schema' and schemaname !~ '^pg_'
		union all select 'constraint ' || n.nspname || '.' || c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid)
			from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
			where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union all select 'view ' || schemaname || '.' || viewname || ' ' || definition from pg_views where schemaname <> 'information_schema' and schemaname !~ '^pg_'
		union all select 'matview ' || schemaname || '.' || matviewname || ' ' || definition from pg_matviews where schemaname <> 'information_schema' and schemaname !~ '^pg_'
		union all select 'function ' || n.nspname || '.' || p.proname || ' ' || pg_get_function_identity_arguments(p.oid) || ' ' || pg_get_functiondef(p.oid)
			from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.prokind in ('f', 'p') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union all select 'trigger ' || n.nspname || '.' || c.relname || ' ' || pg_get_triggerdef(t.oid)
			from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where not t.tgisinternal and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
		union all select 'enum ' || n.nspname || '.' || t.typname || ' ' || e.enumsortorder::text || ' ' || e.enumlabel
			from pg_enum e join pg_type t on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace
		union all select 'extension ' || extname || ' ' || extversion from pg_extension
		union all select 'policy ' || schemaname || '.' || tablename || ' ' || policyname || ' ' || cmd || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') from pg_policies
		%s) s`
	const tables = `select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' order by 1, 2`
	var mine, theirs string
	for _, side := range []struct {
		tx  *sql.Tx
		out *string
	}{{tx, &mine}, {restored, &theirs}} {
		if _, err := side.tx.ExecContext(ctx, `set local search_path = pg_catalog`); err != nil {
			return fail("%v", err)
		}
		// and one way of writing a value, for the checksums
		if _, err := side.tx.ExecContext(ctx, `set local datestyle = 'ISO, YMD'; set local timezone = 'UTC'; set local intervalstyle = 'postgres'; set local extra_float_digits = 3; set local bytea_output = 'hex'`); err != nil {
			return fail("%v", err)
		}
		with := ""
		if withOwners {
			with = owners
		}
		if err := side.tx.QueryRowContext(ctx, fmt.Sprintf(schema, with)).Scan(side.out); err != nil {
			return fail("read the schema: %v", err)
		}
	}
	if mine != theirs {
		return fail("the schema of what was restored is not the source's: %s", firstDifference(mine, theirs))
	}
	var restoredSequences string
	if err := restored.QueryRowContext(ctx, sequences).Scan(&restoredSequences); err != nil {
		return fail("read the sequences restored: %v", err)
	}
	if err := between(before, after, restoredSequences); err != nil {
		return fail("%v", err)
	}
	report.Compared = []string{"the migrations recorded, name and checksum", "columns, indexes and constraints", "views and materialized views, by their definition", "functions and procedures, by their definition", "triggers", "enum types, extensions and row security policies", "sequence values", "row counts of every table"}
	report.NotCompared = []string{"domains and their checks, rules, aggregates, operators, casts and collations", "partition bounds, the expressions of generated columns, identity columns, and whether row security is enabled on a table (its policies are compared)", "comments, large objects, event triggers, publications and subscriptions", "grants on functions, types and schemas, and default privileges", "roles and tablespaces, which no pg_dump of a database holds"}
	if withOwners {
		report.Compared = append(report.Compared, "owners and grants of tables, views and sequences")
	} else {
		report.NotCompared = append([]string{"owners and grants: restored without them (" + whyNot + "); the file holds them"}, report.NotCompared...)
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
		if opts.Content {
			// a sum over the rows of a hash of each, so that their order
			// does not count and none is kept in memory
			sum := `select coalesce(sum(('x' || substr(md5(t::text), 1, 16))::bit(64)::bigint::numeric), 0)::text from ` + name + ` t`
			var mine, theirs string
			if err := tx.QueryRowContext(ctx, sum).Scan(&mine); err != nil {
				return fail("checksum %s: %v", name, err)
			}
			if err := restored.QueryRowContext(ctx, sum).Scan(&theirs); err != nil {
				return fail("checksum %s in what was restored: %v", name, err)
			}
			if mine != theirs {
				return fail("%s has the source's number of rows and not their content", name)
			}
		}
		report.Tables++
		report.Rows += a
	}
	if opts.Content {
		report.Compared = append(report.Compared, "row content of every table, by a checksum of its rows")
	} else {
		report.NotCompared = append([]string{"row content: the rows were counted, not read (--content reads them)"}, report.NotCompared...)
	}
	if info, err := os.Stat(path); err == nil {
		report.Bytes = info.Size()
	}
	if err := keep(path, final); err != nil {
		return fail("%v", err)
	}
	path = final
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
// to be shown. A password is taken out where it stands as a word of its own:
// one that is also part of a longer name - of a database, say - is left
// there, since cutting it out of the name is what would show it
func mask(text string, addresses []pgAddress) string {
	for _, a := range addresses {
		if a.raw != "" {
			text = strings.ReplaceAll(text, a.raw, "***")
		}
		for _, secret := range []string{a.password, url.QueryEscape(a.password), url.PathEscape(a.password)} {
			if secret == "" {
				continue
			}
			for from := 0; ; {
				i := strings.Index(text[from:], secret)
				if i < 0 {
					break
				}
				i += from
				end := i + len(secret)
				if (i > 0 && wordByte(text[i-1])) || (end < len(text) && wordByte(text[end])) {
					from = i + 1
					continue
				}
				text = text[:i] + "***" + text[end:]
				from = i + 3
			}
		}
	}
	return text
}

// keep gives a backup that was proved its own name, and never writes over a
// file that came to be there meanwhile: a link fails where a rename would
// replace. Where the file system has no links the name is looked for first
func keep(partial, final string) error {
	if err := os.Link(partial, final); err == nil {
		return os.Remove(partial)
	} else if os.IsExist(err) {
		return fmt.Errorf("%s came to be there while the backup was written: it was not written over", filepath.Base(final))
	}
	if _, err := os.Lstat(final); err == nil {
		return fmt.Errorf("%s came to be there while the backup was written: it was not written over", filepath.Base(final))
	}
	return os.Rename(partial, final)
}

// firstDifference names the first line one schema has and the other lacks,
// shortened: which object, not the whole of it
func firstDifference(mine, theirs string) string {
	has := map[string]bool{}
	for _, l := range strings.Split(theirs, "\x1e") {
		has[l] = true
	}
	for _, l := range strings.Split(mine, "\x1e") {
		if !has[l] {
			return "the source's " + shorten(l)
		}
	}
	return "what was restored holds more than the source"
}

// between checks every sequence restored against the value read in the source
// before the dump and after it
func between(before, after, restored string) error {
	read := func(s string) map[string]string {
		out := map[string]string{}
		for _, l := range strings.Split(s, "\x1e") {
			if name, value, ok := strings.Cut(l, "\x1f"); ok {
				out[name] = value
			}
		}
		return out
	}
	lo, hi, got := read(before), read(after), read(restored)
	for name, a := range lo {
		b, still := hi[name]
		value, there := got[name]
		if !still {
			continue
		}
		if !there {
			return fmt.Errorf("the sequence %s is not in what was restored", name)
		}
		x, _ := strconv.ParseInt(a, 10, 64)
		y, _ := strconv.ParseInt(b, 10, 64)
		v, _ := strconv.ParseInt(value, 10, 64)
		if v < min(x, y) || v > max(x, y) {
			return fmt.Errorf("the sequence %s is at %s in what was restored, and was between %s and %s in the source", name, value, a, b)
		}
	}
	return nil
}

// runTool runs pg_dump or pg_restore against one address. What identifies
// the server goes in the environment; the password goes in a password file
// in a folder of this process's own, which libpq reads (PGPASSFILE) and no
// process list shows. Returns what the tool said, shortened
func runTool(ctx context.Context, a pgAddress, tool string, args ...string) (string, error) {
	// folders an earlier run left behind - a process killed while a tool ran
	// - hold a password: removed here once they are a day old
	if left, err := filepath.Glob(filepath.Join(os.TempDir(), "borgo-migrate-pass-*")); err == nil {
		for _, old := range left {
			if info, err := os.Lstat(old); err == nil && info.IsDir() && time.Since(info.ModTime()) > 24*time.Hour {
				os.RemoveAll(old)
			}
		}
	}
	dir, err := os.MkdirTemp("", "borgo-migrate-pass-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	// and an interrupt while the tool runs ends the tool and removes it
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop, _ := removeOnSignal(dir, cancel)
	defer stop()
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
	// the end of what the tool said: that is where it names what failed
	text := strings.Join(strings.Fields(mask(said.String(), []pgAddress{a})), " ")
	if len(text) > 500 {
		text = "..." + text[len(text)-500:]
	}
	return text, err
}
