package migrate

import (
	"context"
	"database/sql/driver"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ErrNotVerified is Backup's answer where it takes no backup it could prove:
// on Postgres.
var ErrNotVerified = errors.New("migrate: not verified")

// PostgresByHand is what Backup says on Postgres: the commands that take a
// backup and prove it restores, to be run by a person, with the addresses
// in variables and never in the text.
const PostgresByHand = `on postgres a backup is taken and proved only with pg_dump and pg_restore on PATH and a scratch database to restore into: migrate backup <file> --restore-into env:RESTORE_CHECK_URL (the source's address is read from $DATABASE_URL, or --source env:NAME). By hand, with the addresses in variables:
  pg_dump --format=custom --file=backup.dump "$DATABASE_URL"
  createdb restore_check        # an empty database, on a server that is not the one that serves
  pg_restore --no-owner --exit-on-error --dbname="$RESTORE_CHECK_URL" backup.dump
  psql "$RESTORE_CHECK_URL" -c 'select count(*) from schema_migrations'
then compare the tables and their rows with the source, and drop restore_check.`

// BackupReport is what Backup proved of the file it wrote. Provisional in
// 2.0.
type BackupReport struct {
	Path string `json:"path"`
	// the backup was opened, passed the engine's integrity check, and holds
	// the schema, the rows of every table and the migrations the source held
	Verified bool `json:"verified"`
	// the source was held still - its write lock taken - from before the
	// backup to after the comparison. False for a pool of one connection:
	// there a write that came between reads as a difference
	Held bool `json:"held"`
	// tables compared, the rows in them, and the migrations recorded
	Tables     int   `json:"tables"`
	Rows       int64 `json:"rows"`
	Migrations int   `json:"migrations"`
	Bytes      int64 `json:"bytes"`
	// what was compared with the source and found the same, and what was
	// not compared: Verified is said of the first list and of nothing else
	Compared    []string `json:"compared"`
	NotCompared []string `json:"notCompared"`
	// postgres: the scratch role could not be the owners, so the file was
	// restored with --no-owner --no-privileges. It holds them all the same
	RestoredWithoutOwners bool `json:"restoredWithoutOwners,omitempty"`
}

// BackupOptions is what a backup may be asked besides its path. Provisional
// in 2.0.
type BackupOptions struct {
	// compare the content of every table too, row for row: every row of the
	// source and of the file is read, under the write lock
	Content bool
}

// Backup writes a backup of a SQLite database to path and proves that it
// restores: the file is made by the engine (VACUUM INTO, its snapshot of a
// live database), opened, checked with PRAGMA integrity_check, and compared
// with the source - the schema, the number of rows of every table and the
// table of migrations. path must not exist; the file is created with mode
// 0600, and removed again when a check fails. While it runs, writers to the
// source wait.
//
// It verifies one backup at one moment. It is not a schedule, nor a copy
// kept somewhere else.
//
// On Postgres it writes nothing and returns ErrNotVerified: PostgresByHand
// is how.
func (m *Migrator) Backup(ctx context.Context, path string, options ...BackupOptions) (BackupReport, error) {
	report := BackupReport{Path: path, Compared: []string{}, NotCompared: []string{}}
	var opts BackupOptions
	if len(options) > 0 {
		opts = options[0]
	}
	if err := m.check(); err != nil {
		return report, err
	}
	if m.Dialect != SQLite {
		return report, ErrNotVerified
	}
	if path == "" || strings.IndexByte(path, 0) >= 0 {
		return report, errors.New("migrate: a backup needs the path of a file to write")
	}
	// made here, so that it is this process's and nobody else's to read, and
	// so that a file that is there is never written over: sqlite takes an
	// empty file as it would none
	//
	// Under another name, and given its own when it is proved: a run that is
	// killed leaves no file that reads as a backup
	final := path
	if _, err := os.Lstat(final); err == nil {
		return report, fmt.Errorf("migrate: backup: %s is there already: a backup is never written over a file", filepath.Base(final))
	}
	path = final + ".partial"
	made, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, os.ErrExist) {
		return report, fmt.Errorf("migrate: backup: %s", stale(path))
	}
	if err != nil {
		return report, fmt.Errorf("migrate: backup: %w", err)
	}
	made.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop, _ := removeOnSignal(path, cancel)
	defer stop()
	if err := m.backupSQLite(ctx, path, &report, opts); err != nil {
		os.Remove(path)
		report.Verified = false
		return report, err
	}
	if info, err := os.Stat(path); err == nil {
		report.Bytes = info.Size()
	}
	if err := keep(path, final); err != nil {
		os.Remove(path)
		return report, fmt.Errorf("migrate: backup: %w", err)
	}
	report.Compared = []string{"sqlite's integrity check of the file", "the schema: every table, index, view and trigger as sqlite_master states it", "row counts of every table", "the migrations recorded, name and checksum"}
	if opts.Content {
		report.Compared = append(report.Compared, "row content of every table, row for row")
	} else {
		report.NotCompared = []string{"row content: the rows were counted, not read (--content reads them)"}
	}
	report.NotCompared = append(report.NotCompared, "foreign keys, which the integrity check does not look at", "user_version, application_id and the other values of the file's header")
	report.Verified = true
	return report, nil
}

func (m *Migrator) backupSQLite(ctx context.Context, path string, report *BackupReport, opts BackupOptions) error {
	// the connection that does the work first: the backup needs no other
	conn, err := m.DB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("migrate: backup: %w", err)
	}
	defer conn.Close()
	// with a second connection the source is held still by it. A pool of
	// one has none to spare, and a pool whose others are all in use has none
	// now: it is asked for a second and no more, and the backup goes on
	// without it - VACUUM INTO cannot run inside a transaction of its own
	// connection, so one connection cannot do both
	if m.DB.Stats().MaxOpenConnections != 1 {
		wait, cancel := context.WithTimeout(ctx, time.Second)
		holder, err := m.DB.Conn(wait)
		cancel()
		if err == nil {
			defer holder.Close()
			if _, err := holder.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
				return fmt.Errorf("migrate: backup: take the write lock: %w", err)
			}
			defer holder.ExecContext(context.Background(), `ROLLBACK`)
			report.Held = true
		} else if ctx.Err() != nil {
			return fmt.Errorf("migrate: backup: %w", ctx.Err())
		}
	}
	if _, err := conn.ExecContext(ctx, `VACUUM INTO ?1`, path); err != nil {
		return fmt.Errorf("migrate: backup: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `ATTACH DATABASE ?1 AS borgo_backup`, path); err != nil {
		return fmt.Errorf("migrate: backup: open what was written: %w", err)
	}
	// the connection goes back to the app's pool as it came, or not at all
	defer func() {
		if _, err := conn.ExecContext(context.Background(), `DETACH DATABASE borgo_backup`); err != nil {
			conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()

	rows, err := conn.QueryContext(ctx, `PRAGMA borgo_backup.integrity_check`)
	if err != nil {
		return fmt.Errorf("migrate: backup: integrity check: %w", err)
	}
	var said []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			rows.Close()
			return fmt.Errorf("migrate: backup: integrity check: %w", err)
		}
		said = append(said, line)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("migrate: backup: integrity check: %w", err)
	}
	if len(said) != 1 || said[0] != "ok" {
		return fmt.Errorf("migrate: backup: the file written fails sqlite's integrity check: %s", shorten(strings.Join(said, "; ")))
	}

	// the schema, as each database states it
	const schema = `select coalesce(group_concat(type || char(31) || name || char(31) || tbl_name || char(31) || coalesce(sql, ''), char(30)), '') from (select * from %s.sqlite_master order by type, name)`
	var here, there string
	if err := conn.QueryRowContext(ctx, fmt.Sprintf(schema, "main")).Scan(&here); err != nil {
		return fmt.Errorf("migrate: backup: read the schema: %w", err)
	}
	if err := conn.QueryRowContext(ctx, fmt.Sprintf(schema, "borgo_backup")).Scan(&there); err != nil {
		return fmt.Errorf("migrate: backup: read the backup's schema: %w", err)
	}
	if here != there {
		return errors.New("migrate: backup: the schema of the file written is not the source's")
	}

	names, err := conn.QueryContext(ctx, `select name from main.sqlite_master where type = 'table' order by name`)
	if err != nil {
		return fmt.Errorf("migrate: backup: %w", err)
	}
	var tables []string
	for names.Next() {
		var name string
		if err := names.Scan(&name); err != nil {
			names.Close()
			return fmt.Errorf("migrate: backup: %w", err)
		}
		tables = append(tables, name)
	}
	names.Close()
	if err := names.Err(); err != nil {
		return fmt.Errorf("migrate: backup: %w", err)
	}
	for _, name := range tables {
		quoted := `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
		var a, b int64
		if err := conn.QueryRowContext(ctx, `select count(*) from main.`+quoted).Scan(&a); err != nil {
			return fmt.Errorf("migrate: backup: count %s: %w", name, err)
		}
		if err := conn.QueryRowContext(ctx, `select count(*) from borgo_backup.`+quoted).Scan(&b); err != nil {
			return fmt.Errorf("migrate: backup: count %s in the backup: %w", name, err)
		}
		if a != b {
			return fmt.Errorf("migrate: backup: %s has %d rows in the source and %d in the file written", name, a, b)
		}
		if opts.Content {
			// with its rowid a row is one of a kind, so that two sets that
			// are the same are the same rows; a table WITHOUT ROWID has a
			// primary key that makes it so
			differ := -1
			for _, columns := range []string{"rowid, *", "*"} {
				if err = conn.QueryRowContext(ctx, `select count(*) from (select `+columns+` from main.`+quoted+` except select `+columns+` from borgo_backup.`+quoted+`)`).Scan(&differ); err == nil {
					break
				}
			}
			if err != nil {
				return fmt.Errorf("migrate: backup: compare the rows of %s: %w", name, err)
			}
			if differ != 0 {
				return fmt.Errorf("migrate: backup: %s has the source's number of rows and %d of them are not in the file written", name, differ)
			}
		}
		report.Tables++
		report.Rows += a
	}

	// the migrations recorded: names and checksums, row for row
	if strings.Contains(m.Table, ".") {
		return nil
	}
	layout, err := m.layout(ctx, conn)
	if err != nil {
		return err
	}
	if !layout.exists {
		return nil
	}
	sum := "''"
	if layout.hasChecksum {
		sum = "coalesce(checksum, '')"
	}
	const records = `select count(*), coalesce(group_concat(line, char(30)), '') from (select %s || char(31) || %s as line from %s.%s order by 1)`
	var count, backed int
	if err := conn.QueryRowContext(ctx, fmt.Sprintf(records, layout.name, sum, "main", m.Table)).Scan(&count, &here); err != nil {
		return fmt.Errorf("migrate: backup: read %s: %w", m.Table, err)
	}
	if err := conn.QueryRowContext(ctx, fmt.Sprintf(records, layout.name, sum, "borgo_backup", m.Table)).Scan(&backed, &there); err != nil {
		return fmt.Errorf("migrate: backup: read %s in the backup: %w", m.Table, err)
	}
	if count != backed || here != there {
		return fmt.Errorf("migrate: backup: the migrations recorded in the file written are not the source's")
	}
	report.Migrations = count
	return nil
}

// stale is what is said of a .partial file that is there already
func stale(partial string) string {
	return filepath.Base(partial) + " is there already: it is what a backup that did not finish - one that was killed, or one that is running now - wrote so far, and no backup. If no backup is running, remove it and run this again"
}
