// Package migrate keeps an app's database schema current: ordered SQL files,
// usually from an embed.FS, each applied once, in its own transaction, with
// the row that records it. It is the runner piazza and the full template
// ran in production, made a package so that a fix reaches every app.
//
// A migration that ran is history. A file whose bytes changed after it was
// applied is refused, and so is a database that records a file this build
// does not have - an older build started against a newer database. There is
// no down: a mistake is undone by a new file, forward.
//
// Two dialects, Postgres and SQLite, through database/sql and whatever
// driver the app opened. On Postgres one process migrates at a time, under
// an advisory lock; on SQLite each migration takes the database's write lock
// with BEGIN IMMEDIATE. A file that builds an index CONCURRENTLY, which
// Postgres refuses inside a transaction, runs statement by statement.
package migrate

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/fnv"
	"io/fs"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Dialect is the database a Migrator speaks to.
type Dialect string

const (
	Postgres Dialect = "postgres"
	SQLite   Dialect = "sqlite"
)

// Outside is the first line of a migration that runs outside a transaction,
// a statement at a time, each committed as it ends. A file whose statements
// all build or drop an index CONCURRENTLY runs that way without it.
const Outside = "-- outside a transaction"

var (
	// ErrName is the refusal of a file with no place in the order: not
	// named NNNN_what.sql, or sharing its number with another
	ErrName = errors.New("migrate: a migration is named for its place in the order, NNNN_what.sql")
	// ErrChanged is the refusal of a file whose bytes changed after it was
	// applied
	ErrChanged = errors.New("migrate: a migration that ran is history; undo it in a new file")
	// ErrAhead is the refusal of a database that records a migration this
	// build does not have
	ErrAhead = errors.New("migrate: the database was migrated by a newer build")
	// ErrTransaction is the refusal of a file that begins or ends a
	// transaction of its own
	ErrTransaction = errors.New("migrate: the runner owns the transaction")
	// ErrConcurrently is the refusal of a file that mixes a statement built
	// CONCURRENTLY with statements that need a transaction
	ErrConcurrently = errors.New("migrate: postgres refuses CONCURRENTLY inside a transaction")
	// ErrCopyStdin is the refusal of a file that holds COPY .. FROM STDIN
	ErrCopyStdin = errors.New("migrate: COPY FROM STDIN has no rows to read in a migration")
	// ErrCutOff is the refusal of a file that ends inside a comment
	ErrCutOff = errors.New("migrate: a migration ends inside a /* comment that is never closed")
)

// a migration is a file named for its place in the order: 0001_init.sql,
// 0002_add_tags.sql. Applied in the order of the number, so 10_x.sql comes
// after 9_x.sql however wide the numbers are
var migrationName = regexp.MustCompile(`^([0-9]+)_[A-Za-z0-9_]+\.sql$`)

var identifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$`)

// Migrator applies the files of FS to DB. Set its fields before Up.
type Migrator struct {
	DB *sql.DB
	// the migrations at its root: fs.Sub(embedded, "migrations")
	FS      fs.FS
	Dialect Dialect
	// the table that records what ran; schema_migrations. One kept by an
	// older runner is taken as it is: its column of names may be version
	// (piazza's) or name (the full template's), and a checksum column it
	// lacks is added, filled in by the next Up
	Table string
	// the Postgres advisory lock every process migrating this database
	// takes; 0 derives one from Table. A runner this one replaces held a
	// number of its own: set it here, so that an old build and a new one
	// started together still take turns
	Lock int64
	// told what is applied and what is waited for; nothing when nil
	Logf func(format string, args ...any)
	// the migrations of the packages the app mounts, applied after the
	// app's own and recorded as <name>/<file>: borgo.PackageMigrations()
	Sources []Source
	// the classes of finding (Classify) Up refuses a pending file for,
	// before anything is applied, unless the file acknowledges them:
	// ErrGate. Nothing when empty, which is how 1.x ran. Provisional in 2.0
	Gate []Class
	// TrialTimeout is how long one statement of a trial on Postgres may run
	// (migrate check --try). Zero is a minute.
	TrialTimeout time.Duration
}

// New is a Migrator of the files at the root of fsys, for db.
func New(db *sql.DB, fsys fs.FS, dialect Dialect) *Migrator {
	return &Migrator{DB: db, FS: fsys, Dialect: dialect, Table: "schema_migrations"}
}

// Up applies every migration of fsys the database has not seen: New(db,
// fsys, dialect).Up(ctx).
func Up(ctx context.Context, db *sql.DB, fsys fs.FS, dialect Dialect) error {
	_, err := New(db, fsys, dialect).Up(ctx)
	return err
}

// State is where one migration stands.
type State string

const (
	// recorded, with the checksum of the file as it is
	Applied State = "applied"
	// in this build and not yet applied
	Pending State = "pending"
	// recorded with a checksum this file no longer has: Up refuses
	Changed State = "changed"
	// recorded, and not in this build: Up refuses
	Missing State = "missing"
	// recorded by a runner that kept no checksum: Up records this file's
	Unchecked State = "unchecked"
)

// Migration is one line of Status.
type Migration struct {
	Name  string
	State State
	// when it was applied; zero when it was not, or the table cannot say
	AppliedAt time.Time
	// runs outside a transaction, a statement at a time
	Outside bool
}

// file is a migration of this build
type file struct {
	name    string
	number  uint64
	body    string
	sum     string
	outside bool
	// the statements, for a file run outside a transaction
	statements []statement
	// another file of the same number: refused, unless both were applied
	// by a runner that took them (refuse)
	shares string
	// the package it is a file of, "" for the app's own. A package's file
	// always carries its statements: the ones that were checked are the ones
	// that are sent (send)
	source string
	// a package's file as it was read, for the digest of what is about to run
	raw []byte
}

type record struct {
	sum string
	at  time.Time
}

func (m *Migrator) logf(format string, args ...any) {
	if m.Logf != nil {
		m.Logf(format, args...)
	}
}

func (m *Migrator) check() error {
	if m.DB == nil || m.FS == nil {
		return errors.New("migrate: a Migrator needs a DB and an FS")
	}
	if err := checkDialect(m.Dialect); err != nil {
		return err
	}
	if m.Table == "" {
		m.Table = "schema_migrations"
	}
	if !identifier.MatchString(m.Table) {
		return fmt.Errorf("migrate: table %q is not a plain name", m.Table)
	}
	return nil
}

func checkDialect(d Dialect) error {
	if d != Postgres && d != SQLite {
		return fmt.Errorf("migrate: dialect %q is neither migrate.Postgres nor migrate.SQLite", d)
	}
	return nil
}

// readFiles reads fsys: every migration, in order, read and checked, before
// anything is sent to the database. The files of a package (pkg) are only
// read here, once: what they hold is judged by the grammar of a package's
// migrations and by nothing else
func readFiles(fsys fs.FS, dialect Dialect, pkg bool) ([]file, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("migrate: %w", err)
	}
	var out []file
	numbers := map[uint64]string{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() {
			continue
		}
		// what an editor or a file manager leaves beside the files is not a
		// migration that failed to be named: .DS_Store, .gitkeep, and the ._
		// twin macOS writes of every file on a shared or exFAT volume. A
		// hidden .sql is one, and is refused below
		if strings.HasPrefix(name, "._") || (strings.HasPrefix(name, ".") && !strings.HasSuffix(strings.ToLower(name), ".sql")) {
			continue
		}
		match := migrationName.FindStringSubmatch(name)
		if match == nil {
			return nil, fmt.Errorf("%w: %s is not", ErrName, name)
		}
		number, err := strconv.ParseUint(match[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%w: %s has a number too large", ErrName, name)
		}
		// two files of one number have no place between them. Not refused
		// here: the runner the full template had before 1.4 ordered by name
		// and applied both, and such a history is read as it is (refuse)
		other, shared := numbers[number]
		numbers[number] = name
		raw, err := fs.ReadFile(fsys, name)
		if err != nil {
			return nil, fmt.Errorf("migrate: %w", err)
		}
		var f file
		if pkg {
			f = file{name: name, number: number, body: strings.TrimPrefix(string(raw), bom), sum: Checksum(raw), raw: raw}
		} else if f, err = read(dialect, name, number, raw); err != nil {
			return nil, err
		}
		if shared {
			f.shares = other
			for i := range out {
				if out[i].name == other {
					out[i].shares = name
				}
			}
		}
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].number != out[j].number {
			return out[i].number < out[j].number
		}
		return out[i].name < out[j].name
	})
	return out, nil
}

// sharedNumber is the refusal of two files of one number
func sharedNumber(files []file) error {
	for _, f := range files {
		if f.shares != "" {
			a, b := f.name, f.shares
			if b < a {
				a, b = b, a
			}
			return fmt.Errorf("%w: %s and %s share a number, so neither has a place", ErrName, a, b)
		}
	}
	return nil
}

// Checksum is what Up records of a file: the sha256 of its text, in hex,
// with CRLF read as LF - a windows checkout and a linux build embed one file
// with either, and must agree it is the one that ran.
func Checksum(body []byte) string {
	digest := sha256.Sum256(bytes.ReplaceAll(body, []byte("\r\n"), []byte("\n")))
	return hex.EncodeToString(digest[:])
}

func read(dialect Dialect, name string, number uint64, raw []byte) (file, error) {
	// the sql, without the mark: sqlite reads past it and postgres does not.
	// The checksum is of the file as it is, which is what earlier runs kept
	body := strings.TrimPrefix(string(raw), bom)
	f := file{name: name, number: number, body: body, sum: Checksum(raw)}
	statements, cutOff := splitWhole(body, dialect == Postgres)
	f.outside = strings.EqualFold(strings.TrimSpace(firstLine(body)), Outside)
	if cutOff && !oldReader {
		return f, fmt.Errorf("%w: %s. Close the comment, or take it out [BORGO_E9081]", ErrCutOff, name)
	}
	if dialect == Postgres && !oldReader {
		for _, s := range statements {
			if copiesFromStdin(s) {
				return f, fmt.Errorf("%w: %s holds %q. The rows after such a line are psql's to send, and a runner that is not psql sends none: the server would wait for them. Write the rows as INSERT statements, or COPY them FROM a file the server can read [BORGO_E9080]", ErrCopyStdin, name, shorten(s.text))
			}
		}
	}
	if line := ownsTransaction(statements); line != "" {
		return f, fmt.Errorf("%w: %s holds %q", ErrTransaction, name, line)
	}
	if dialect == Postgres && !f.outside {
		built := 0
		var first string
		for _, s := range statements {
			if concurrent(s) {
				built++
				if first == "" {
					first = strings.Join(s.words, " ")
				}
			}
		}
		switch {
		case built > 0 && built == len(statements):
			// nothing in it needs a transaction, and postgres would refuse one
			f.outside = true
		case built > 0:
			return f, fmt.Errorf("%w: %s holds %q beside statements that need a transaction - move it to a file of its own, or begin the file with %q and write it to survive a second run", ErrConcurrently, name, first, Outside)
		}
	}
	// postgres is sent the statements the reader read, one at a time (send),
	// and so is sqlite under a gate (sendChecked)
	f.statements = statements
	return f, nil
}

// what an editor on windows may put before the first line
const bom = "\xef\xbb\xbf"

func firstLine(s string) string {
	s = strings.TrimLeft(s, " \t\r\n")
	line, _, _ := strings.Cut(s, "\n")
	return line
}

// Status is every migration of this build and every one the database
// records, in order, with where each stands. It reads the table and changes
// nothing: a table that is not there yet is every file pending.
func (m *Migrator) Status(ctx context.Context) ([]Migration, error) {
	if err := m.check(); err != nil {
		return nil, err
	}
	files, err := m.files()
	if err != nil {
		return nil, err
	}
	layout, err := m.layout(ctx, m.DB)
	if err != nil {
		return nil, err
	}
	applied := map[string]record{}
	if layout.exists {
		if applied, err = m.applied(ctx, m.DB, layout); err != nil {
			return nil, err
		}
	}
	return status(files, applied, m.mounted), nil
}

func status(files []file, applied map[string]record, mounted func(string) bool) []Migration {
	var out []Migration
	have := map[string]bool{}
	for _, f := range files {
		have[f.name] = true
		r, ok := applied[f.name]
		line := Migration{Name: f.name, Outside: f.outside, AppliedAt: r.at}
		switch {
		case !ok:
			line.State = Pending
		case r.sum == "":
			line.State = Unchecked
		case r.sum != f.sum:
			line.State = Changed
		default:
			line.State = Applied
		}
		out = append(out, line)
	}
	var missing []string
	for name := range applied {
		if !have[name] {
			missing = append(missing, name)
		}
	}
	sort.Strings(missing)
	for _, name := range missing {
		state := Missing
		if !mounted(name) {
			state = Removed
		}
		out = append(out, Migration{Name: name, State: state, AppliedAt: applied[name].at})
	}
	return out
}

// Up applies, in order, every migration the database has not seen, and
// returns their names. It refuses - before anything is applied - a file
// with no place in the order, one that begins or ends a transaction of its
// own, one that changed after it ran, and a database that records a file
// this build does not have. A migration that fails is rolled back, unless
// it runs outside a transaction, and is not recorded; those before it stay
// applied.
func (m *Migrator) Up(ctx context.Context) ([]string, error) {
	return m.up(ctx, false)
}

// Plan is what Up would apply, in order, with the refusals Up would make;
// it changes nothing.
func (m *Migrator) Plan(ctx context.Context) ([]string, error) {
	return m.up(ctx, true)
}

func (m *Migrator) up(ctx context.Context, dry bool) ([]string, error) {
	if err := m.check(); err != nil {
		return nil, err
	}
	files, err := m.files()
	if err != nil {
		return nil, err
	}
	if dry {
		layout, err := m.layout(ctx, m.DB)
		if err != nil {
			return nil, err
		}
		applied := map[string]record{}
		if layout.exists {
			if applied, err = m.applied(ctx, m.DB, layout); err != nil {
				return nil, err
			}
		}
		if err := refuse(files, applied, m.mounted); err != nil {
			return nil, err
		}
		if err := m.gate(ctx, m.DB, files, applied); err != nil {
			return nil, err
		}
		var pending []string
		for _, f := range files {
			if _, ok := applied[f.name]; !ok {
				pending = append(pending, f.name)
			}
		}
		return pending, nil
	}
	// one connection for the whole run: the lock is the session's on
	// postgres, and sqlite's pragmas are the connection's
	conn, err := m.DB.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("migrate: %w", err)
	}
	defer conn.Close()
	if m.Dialect == Postgres {
		return m.upPostgres(ctx, conn, files)
	}
	return m.upSQLite(ctx, conn, files)
}

// refuse is every refusal that needs the table: what changed and what is
// missing
func refuse(files []file, applied map[string]record, mounted func(string) bool) error {
	have := map[string]bool{}
	for _, f := range files {
		have[f.name] = true
		// two files of one number are a history only where both already
		// ran, in the order of their names; a new one is given a number
		if f.shares != "" {
			if _, ran := applied[f.name]; !ran {
				return sharedNumber(files)
			}
			if _, ran := applied[f.shares]; !ran {
				return sharedNumber(files)
			}
		}
		if r, ok := applied[f.name]; ok && r.sum != "" && r.sum != f.sum {
			return fmt.Errorf("%w: %s changed after it was applied", ErrChanged, f.name)
		}
	}
	var ahead []string
	for name := range applied {
		// what a package no longer mounted left is no newer build's: its
		// records and its tables stay
		if !have[name] && mounted(name) {
			ahead = append(ahead, name)
		}
	}
	if len(ahead) > 0 {
		sort.Strings(ahead)
		return fmt.Errorf("%w: it records %s, which this build does not have - run that build, or restore the backup taken before the upgrade", ErrAhead, strings.Join(ahead, ", "))
	}
	return nil
}

// LockKey is the advisory lock a Migrator on table takes when Lock is 0.
func LockKey(table string) int64 {
	h := fnv.New64a()
	h.Write([]byte("borgo/migrate:" + table))
	return int64(h.Sum64() & (1<<63 - 1))
}

type querier interface {
	PrepareContext(ctx context.Context, query string) (*sql.Stmt, error)
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func (m *Migrator) upPostgres(ctx context.Context, conn *sql.Conn, files []file) ([]string, error) {
	key := m.Lock
	if key == 0 {
		key = LockKey(m.Table)
	}
	// one at a time: two instances started together would both find a
	// migration unapplied and both run it. A session lock, on this
	// connection, let go when the run is done or the process dies
	var got bool
	if err := conn.QueryRowContext(ctx, `select pg_try_advisory_lock($1)`, key).Scan(&got); err != nil {
		return nil, fmt.Errorf("migrate: lock: %w", err)
	}
	if !got {
		m.logf("migrate: another process is migrating this database; waiting for it")
		if _, err := conn.ExecContext(ctx, `select pg_advisory_lock($1)`, key); err != nil {
			return nil, fmt.Errorf("migrate: lock: %w", err)
		}
	}
	defer func() {
		if _, err := conn.ExecContext(context.Background(), `select pg_advisory_unlock($1)`, key); err != nil {
			// a lock that cannot be let go is let go with the connection
			conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	// created under the lock: two create table if not exists at once can
	// both fail on the catalogue's unique index
	if _, err := conn.ExecContext(ctx, `create table if not exists `+m.Table+` (
		version    text primary key,
		checksum   text,
		applied_at timestamptz not null default now()
	)`); err != nil {
		return nil, fmt.Errorf("migrate: %s: %w", m.Table, err)
	}
	layout, err := m.layout(ctx, conn)
	if err != nil {
		return nil, err
	}
	if err := m.adopt(ctx, conn, &layout); err != nil {
		return nil, err
	}
	applied, err := m.applied(ctx, conn, layout)
	if err != nil {
		return nil, err
	}
	if err := refuse(files, applied, m.mounted); err != nil {
		return nil, err
	}
	if err := m.gate(ctx, conn, files, applied); err != nil {
		return nil, err
	}
	var done []string
	for _, f := range files {
		r, ok := applied[f.name]
		if ok {
			if r.sum == "" {
				if err := m.fill(ctx, conn, layout, f); err != nil {
					return done, err
				}
			}
			continue
		}
		if f.outside {
			err = m.runOutside(ctx, conn, layout, f)
		} else {
			err = m.runInTransaction(ctx, conn, layout, f)
		}
		if err != nil {
			return done, err
		}
		m.logf("migrate: applied %s", f.name)
		done = append(done, f.name)
	}
	return done, nil
}

func (m *Migrator) runInTransaction(ctx context.Context, conn *sql.Conn, layout layout, f file) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("migrate: %s: %w", f.name, err)
	}
	defer tx.Rollback()
	if err := send(ctx, tx, f, m.Dialect); err != nil {
		return fmt.Errorf("migrate: %s: %w", f.name, err)
	}
	if err := m.record(ctx, tx, layout, f); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("migrate: %s: %w", f.name, err)
	}
	return nil
}

// runOutside runs a file a statement at a time, each committed as it ends.
// Nothing rolls it back: if it stops half way it is not recorded, and runs
// again from its first statement next time. The file is written to survive
// that - it begins by dropping what a failed run may have left: an index
// CONCURRENTLY that failed stays behind, invalid
func (m *Migrator) runOutside(ctx context.Context, conn *sql.Conn, layout layout, f file) error {
	if m.Dialect == Postgres {
		// the strings are read as the reader read them (see send), for this
		// file and no longer: the session goes back to the pool
		if _, err := conn.ExecContext(ctx, `set standard_conforming_strings = on`); err != nil {
			return fmt.Errorf("migrate: %s: %w", f.name, err)
		}
		defer conn.ExecContext(context.Background(), `reset standard_conforming_strings`)
	}
	if m.Dialect == SQLite && len(m.Gate) > 0 && f.source == "" {
		if err := sendChecked(ctx, conn, f, false); err != nil {
			return fmt.Errorf("migrate: %s, outside a transaction: %w", f.name, err)
		}
		return m.record(ctx, conn, layout, f)
	}
	for _, s := range f.statements {
		var err error
		if f.source != "" || m.Dialect == Postgres {
			err = sendOne(ctx, conn, s.text)
		} else {
			_, err = conn.ExecContext(ctx, s.text)
		}
		if err != nil {
			if isSeveral(err) {
				return fmt.Errorf("migrate: %s, outside a transaction: %w", f.name, several(f, s))
			}
			return fmt.Errorf("migrate: %s, outside a transaction, at %q: %w", f.name, shorten(s.text), err)
		}
		if m.Dialect == Postgres && settles(s) {
			if _, err := conn.ExecContext(ctx, `set standard_conforming_strings = on`); err != nil {
				return fmt.Errorf("migrate: %s: %w", f.name, err)
			}
		}
	}
	return m.record(ctx, conn, layout, f)
}

// ErrSeveral is postgres finding more than one command in what the reader
// read as one statement. Nothing of that statement ran.
var ErrSeveral = errors.New("migrate: the database reads more than one command where borgo read one statement")

// send runs a file in the transaction its caller holds.
//
// On Postgres every file is sent as the statements the reader read, one at a
// time and each prepared first: postgres refuses to prepare a text that holds
// two commands ("cannot insert multiple commands into a prepared statement"),
// so wherever the reader and the database part on where a statement ends - a
// quote, a comment or a body one of them ends sooner - the database refuses
// the text instead of running a statement nobody read. Sent whole, as 1.x
// sent the app's own files, the statements that ran were the ones the
// database's reader found. The refusal is the database's: it holds whether or
// not the reader is right.
//
// And the strings are read as the reader reads them: the runner turns
// standard_conforming_strings on for the file, again after a statement that
// may have set it, and looks before the file is recorded.
//
// On SQLite the app's own file is sent whole, as it always was: no driver
// refuses a second statement in a text - one runs them all, another stops
// after the first and says nothing - so there the reader's cut is the only
// barrier, and sending by it would add none. A package's file is sent by the
// statements its grammar checked.
func send(ctx context.Context, ex querier, f file, d Dialect) error {
	return sendWithin(ctx, ex, f, d, 0)
}

// strict is how postgres reads a backslash in an ordinary string: as itself
const strict = `set local standard_conforming_strings = on`

// sendWithin is send with a limit on each statement, kept by this process:
// when it passes, the context ends and the driver cancels the query, whatever
// the session was told about its own timeouts
func sendWithin(ctx context.Context, ex querier, f file, d Dialect, limit time.Duration) error {
	if f.source == "" && d != Postgres {
		_, err := ex.ExecContext(ctx, f.body)
		return err
	}
	one := func(text string) error {
		if limit <= 0 {
			return sendOne(ctx, ex, text)
		}
		within, cancel := context.WithTimeout(ctx, limit)
		defer cancel()
		err := sendOne(within, ex, text)
		if err != nil && within.Err() != nil && ctx.Err() == nil {
			return fmt.Errorf("it ran for longer than the limit of %s and was cancelled: %w", limit, err)
		}
		return err
	}
	if d == Postgres {
		if _, err := ex.ExecContext(ctx, strict); err != nil {
			return err
		}
	}
	for _, s := range f.statements {
		if err := one(s.text); err != nil {
			if isSeveral(err) {
				return several(f, s)
			}
			return fmt.Errorf("at %q: %w", shorten(s.text), err)
		}
		if d == Postgres && settles(s) {
			if _, err := ex.ExecContext(ctx, strict); err != nil {
				return err
			}
		}
	}
	if d == Postgres {
		var is string
		if err := ex.QueryRowContext(ctx, `show standard_conforming_strings`).Scan(&is); err != nil {
			return err
		}
		if is != "on" {
			return fmt.Errorf("the file left standard_conforming_strings %s: the statements after that were read by the database as the reader did not read them", is)
		}
	}
	return nil
}

// settles says whether a statement may have changed a setting of the session:
// it sets or resets one, runs code the reader does not read, or calls a
// function that is not on the reader's list
func settles(s statement) bool {
	switch s.words[0] {
	case "SET", "RESET", "DISCARD", "DO", "CALL", "SELECT", "LOAD", "EXECUTE":
		return true
	}
	return unlisted(cut(s.words), Postgres, nil) != ""
}

// isSeveral says whether err is postgres refusing to prepare a text that
// holds more than one command. The server says so in the language of its
// lc_messages, which only a superuser sets, so the text is the last thing
// looked at: first what the server sends whatever its language - the
// SQLSTATE, 42601, which every syntax error has, and the routine that raised
// it, exec_parse_message, which raises no other 42601. A driver hands these
// over as fields of its error (pgx: PgError.Code and .Routine; lib/pq:
// Error.Code and .Routine); they are read by name, since this package
// imports no driver.
func isSeveral(err error) bool {
	for e := err; e != nil; e = errors.Unwrap(e) {
		v := reflect.ValueOf(e)
		if v.Kind() == reflect.Pointer && !v.IsNil() {
			v = v.Elem()
		}
		if v.Kind() != reflect.Struct {
			continue
		}
		code, routine := v.FieldByName("Code"), v.FieldByName("Routine")
		if code.IsValid() && routine.IsValid() && code.Kind() == reflect.String && routine.Kind() == reflect.String {
			if code.String() == "42601" && routine.String() == "exec_parse_message" {
				return true
			}
		}
	}
	return strings.Contains(err.Error(), "multiple commands into a prepared statement")
}

// several is ErrSeveral for the statement s of f
func several(f file, s statement) error {
	line := 1
	if at := strings.Index(f.body, s.text); at >= 0 {
		line += strings.Count(f.body[:at], "\n")
	}
	return fmt.Errorf("%w: %s, at the statement that begins on line %d (%q). It was not run. borgo sends a migration to postgres one statement at a time, and postgres found a second command in this one: the two read the text differently, most likely at a quote, a comment or a function body on or after that line. Write it so that both read it alike - a string closed on the line it opens on, one statement per semicolon - and report the text to borgo, whose reader is wrong here [BORGO_E9079]", ErrSeveral, f.name, line, shorten(s.text))
}

// sendOne runs one statement, prepared first: postgres refuses to prepare a
// text that holds two commands, so a text the reader read as one statement
// and the database reads as two is an error there, not a second statement. (A
// sqlite driver may stop at the first statement or run them all; there the
// reader's own cut is the whole of the barrier.)
func sendOne(ctx context.Context, ex querier, text string) error {
	stmt, err := ex.PrepareContext(ctx, text)
	if err != nil {
		return err
	}
	defer stmt.Close()
	_, err = stmt.ExecContext(ctx)
	return err
}

func shorten(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 80 {
		return s[:77] + "..."
	}
	return s
}

func (m *Migrator) record(ctx context.Context, ex querier, layout layout, f file) error {
	if _, err := ex.ExecContext(ctx, m.param(`insert into `+m.Table+` (`+layout.name+`, checksum) values ($1, $2)`), f.name, f.sum); err != nil {
		return fmt.Errorf("migrate: record %s: %w", f.name, err)
	}
	return nil
}

// fill writes the checksum a runner that kept none did not: the file as it
// is now is taken as the one that ran
func (m *Migrator) fill(ctx context.Context, ex querier, layout layout, f file) error {
	if _, err := ex.ExecContext(ctx, m.param(`update `+m.Table+` set checksum = $1 where `+layout.name+` = $2 and checksum is null`), f.sum, f.name); err != nil {
		return fmt.Errorf("migrate: record the checksum of %s: %w", f.name, err)
	}
	m.logf("migrate: %s was applied by a runner that kept no checksum; this file's is recorded", f.name)
	return nil
}

// param spells $1 as sqlite's ?1, a number either reads the same way
func (m *Migrator) param(q string) string {
	if m.Dialect != SQLite {
		return q
	}
	return strings.ReplaceAll(strings.ReplaceAll(q, "$1", "?1"), "$2", "?2")
}

func (m *Migrator) upSQLite(ctx context.Context, conn *sql.Conn, files []file) ([]string, error) {
	// a second process migrating at the same moment waits for the write
	// lock instead of failing at once: five seconds, unless the app opened
	// the database with a wait of its own
	var wait int
	if err := conn.QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&wait); err == nil && wait == 0 {
		conn.ExecContext(ctx, `PRAGMA busy_timeout = 5000`)
		// the connection goes back to the app's pool as it came
		defer conn.ExecContext(context.Background(), `PRAGMA busy_timeout = 0`)
	}
	// foreign keys off for the migrations: the table rebuild sqlite
	// documents (create, copy, drop, rename) would otherwise cascade the
	// drop through every child table and delete their rows in silence. The
	// pragma is a no-op inside a transaction, hence before it; the keys are
	// checked before each commit instead, and set back as they were before
	// the connection returns to the pool - or it never returns
	var keys int
	if err := conn.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&keys); err != nil {
		return nil, fmt.Errorf("migrate: %w", err)
	}
	if keys == 1 {
		if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
			return nil, fmt.Errorf("migrate: %w", err)
		}
		defer func() {
			if _, err := conn.ExecContext(context.Background(), `PRAGMA foreign_keys = ON`); err != nil {
				conn.Raw(func(any) error { return driver.ErrBadConn })
			}
		}()
	}
	var layout layout
	err := m.immediate(ctx, conn, func() error {
		if _, err := conn.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS `+m.Table+` (
			version    TEXT PRIMARY KEY,
			checksum   TEXT,
			applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
		)`); err != nil {
			return fmt.Errorf("migrate: %s: %w", m.Table, err)
		}
		var err error
		if layout, err = m.layout(ctx, conn); err != nil {
			return err
		}
		if err := m.adopt(ctx, conn, &layout); err != nil {
			return err
		}
		applied, err := m.applied(ctx, conn, layout)
		if err != nil {
			return err
		}
		if err := refuse(files, applied, m.mounted); err != nil {
			return err
		}
		return m.gate(ctx, conn, files, applied)
	})
	if err != nil {
		return nil, err
	}
	var done []string
	for _, f := range files {
		ran := false
		if f.outside {
			// sqlite's VACUUM and its kind: no lock is held across them, so
			// a second process may run the same file; write it to survive that
			applied, err := m.applied(ctx, conn, layout)
			if err != nil {
				return done, err
			}
			if _, ok := applied[f.name]; ok {
				continue
			}
			if err := m.runOutside(ctx, conn, layout, f); err != nil {
				return done, err
			}
			ran = true
		} else {
			err := m.immediate(ctx, conn, func() error {
				// read again under the write lock: another process may have
				// applied it since
				applied, err := m.applied(ctx, conn, layout)
				if err != nil {
					return err
				}
				if r, ok := applied[f.name]; ok {
					if r.sum == "" {
						return m.fill(ctx, conn, layout, f)
					}
					return nil
				}
				// under a gate the app's file is sent a statement at a time
				// and each statement's effect held against its kind
				if len(m.Gate) > 0 && f.source == "" {
					if err := sendChecked(ctx, conn, f, true); err != nil {
						return fmt.Errorf("migrate: %s: %w", f.name, err)
					}
				} else if err := send(ctx, conn, f, m.Dialect); err != nil {
					return fmt.Errorf("migrate: %s: %w", f.name, err)
				}
				if keys == 1 {
					rows, err := conn.QueryContext(ctx, `PRAGMA foreign_key_check`)
					if err != nil {
						return fmt.Errorf("migrate: %s: %w", f.name, err)
					}
					dangling := rows.Next()
					rows.Close()
					if dangling {
						return fmt.Errorf("migrate: %s leaves rows referring to rows that do not exist (see PRAGMA foreign_key_check)", f.name)
					}
				}
				ran = true
				return m.record(ctx, conn, layout, f)
			})
			if err != nil {
				return done, err
			}
		}
		if ran {
			m.logf("migrate: applied %s", f.name)
			done = append(done, f.name)
		}
	}
	return done, nil
}

// immediate runs fn in a transaction that holds sqlite's write lock from its
// first statement: what fn reads is still so when it writes
func (m *Migrator) immediate(ctx context.Context, conn *sql.Conn, fn func() error) error {
	if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		return fmt.Errorf("migrate: take the write lock: %w", err)
	}
	if err := fn(); err != nil {
		return undone(conn, err)
	}
	if _, err := conn.ExecContext(ctx, `COMMIT`); err != nil {
		return undone(conn, fmt.Errorf("migrate: commit: %w", err))
	}
	return nil
}

// undone rolls the transaction back after err and says so when sqlite did
// not: a failure that is said to have left the database as it was, and did
// not, is worse than the failure. sqlite ends a transaction itself on some
// errors (sqlite.org/lang_transaction.html, "Response To Errors Within A
// Transaction"), and a text that held a COMMIT ended it too: then there is
// nothing to roll back, and what ran before stays.
func undone(conn *sql.Conn, err error) error {
	if _, back := conn.ExecContext(context.Background(), `ROLLBACK`); back != nil {
		return fmt.Errorf("%w. And the transaction was not rolled back - sqlite answered ROLLBACK with %q: do not take the database to be as it was before", err, back.Error())
	}
	return err
}

// layout is what the table of records looks like
type layout struct {
	exists bool
	// the column of names: version, or name in the full template's table
	name        string
	hasChecksum bool
	hasAt       bool
}

func (m *Migrator) layout(ctx context.Context, q querier) (layout, error) {
	var there bool
	var err error
	if m.Dialect == Postgres {
		err = q.QueryRowContext(ctx, `select to_regclass($1) is not null`, m.Table).Scan(&there)
	} else {
		schema, table := "main", m.Table
		if before, after, ok := strings.Cut(m.Table, "."); ok {
			schema, table = before, after
		}
		err = q.QueryRowContext(ctx, `select count(*) > 0 from `+schema+`.sqlite_master where type = 'table' and name = ?1`, table).Scan(&there)
	}
	if err != nil {
		return layout{}, fmt.Errorf("migrate: look for %s: %w", m.Table, err)
	}
	if !there {
		// not there yet: what Status reads as every file pending, and what
		// Up creates first
		return layout{name: "version"}, nil
	}
	// the columns from the catalogue, not from a select *: postgres refuses
	// a prepared select * whose columns changed since, and a pooled
	// connection keeps one from before Up added the checksum
	var rows *sql.Rows
	if m.Dialect == Postgres {
		rows, err = q.QueryContext(ctx, `select a.attname from pg_attribute a
			where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped`, m.Table)
	} else {
		schema, table := "main", m.Table
		if before, after, ok := strings.Cut(m.Table, "."); ok {
			schema, table = before, after
		}
		rows, err = q.QueryContext(ctx, `select name from pragma_table_info(?1, ?2)`, table, schema)
	}
	if err != nil {
		return layout{}, fmt.Errorf("migrate: %s: %w", m.Table, err)
	}
	var cols []string
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			rows.Close()
			return layout{}, fmt.Errorf("migrate: %s: %w", m.Table, err)
		}
		cols = append(cols, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return layout{}, fmt.Errorf("migrate: %s: %w", m.Table, err)
	}
	l := layout{exists: true}
	for _, c := range cols {
		switch strings.ToLower(c) {
		case "version":
			l.name = "version"
		case "name":
			if l.name == "" {
				l.name = "name"
			}
		case "checksum":
			l.hasChecksum = true
		case "applied_at":
			l.hasAt = true
		}
	}
	if l.name == "" {
		return l, fmt.Errorf("migrate: %s has neither a version nor a name column: it is not a table of migrations this runner can read", m.Table)
	}
	return l, nil
}

// adopt adds the checksum column a runner that kept none did not have
func (m *Migrator) adopt(ctx context.Context, q querier, l *layout) error {
	if l.hasChecksum {
		return nil
	}
	if _, err := q.ExecContext(ctx, `alter table `+m.Table+` add column checksum text`); err != nil {
		return fmt.Errorf("migrate: add a checksum column to %s: %w", m.Table, err)
	}
	l.hasChecksum = true
	return nil
}

func (m *Migrator) applied(ctx context.Context, q querier, l layout) (map[string]record, error) {
	sum := "''"
	if l.hasChecksum {
		sum = "coalesce(checksum, '')"
	}
	at := "null"
	if l.hasAt {
		at = "applied_at"
	}
	rows, err := q.QueryContext(ctx, `select `+l.name+`, `+sum+`, `+at+` from `+m.Table)
	if err != nil {
		return nil, fmt.Errorf("migrate: read %s: %w", m.Table, err)
	}
	defer rows.Close()
	out := map[string]record{}
	for rows.Next() {
		var name, checksum string
		var when any
		if err := rows.Scan(&name, &checksum, &when); err != nil {
			return nil, fmt.Errorf("migrate: read %s: %w", m.Table, err)
		}
		out[name] = record{sum: checksum, at: timeOf(when)}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("migrate: read %s: %w", m.Table, err)
	}
	return out, nil
}

// timeOf reads applied_at however the driver hands it over: a time, or
// sqlite's text
func timeOf(v any) time.Time {
	switch t := v.(type) {
	case time.Time:
		return t
	case []byte:
		return timeOf(string(t))
	case string:
		for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999Z07:00", "2006-01-02 15:04:05.999999999", "2006-01-02T15:04:05.999999999"} {
			if parsed, err := time.Parse(layout, t); err == nil {
				return parsed
			}
		}
	case int64:
		return time.Unix(t, 0).UTC()
	}
	return time.Time{}
}

// Names is the migrations of fsys in the order Up applies them, refusing
// what Up refuses of a file before it reads the database.
func Names(fsys fs.FS, dialect Dialect) ([]string, error) {
	if err := checkDialect(dialect); err != nil {
		return nil, err
	}
	files, err := readFiles(fsys, dialect, false)
	if err != nil {
		return nil, err
	}
	if err := sharedNumber(files); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(files))
	for _, f := range files {
		names = append(names, f.name)
	}
	return names, nil
}

// Digest is what a build and a boot say of the migrations in fsys, to be
// compared: sha256 over each file's name, a line feed, its text and a NUL,
// in the order the files are applied. Line ends are read as git stores them,
// so that a checkout on Windows and one on Linux say the same. The build
// writes it into packages.lock.json and into the generated list of what the
// app mounts; the boot computes it again over the fs.FS the package handed
// to its Mounter - and the migrator computes it once more over the bytes it
// has read and is about to run (Source.Digest), which is the comparison that
// counts: the one made before anything is sent.
func Digest(fsys fs.FS) (string, error) {
	files, err := readFiles(fsys, SQLite, true)
	if err != nil {
		return "", err
	}
	if err := sharedNumber(files); err != nil {
		return "", err
	}
	return digestOf(files), nil
}

// digestOf is Digest of files that were read: of those bytes, not of a
// second reading of where they came from
func digestOf(files []file) string {
	h := sha256.New()
	for _, f := range files {
		h.Write([]byte(f.name + "\n"))
		h.Write(bytes.ReplaceAll(f.raw, []byte("\r\n"), []byte("\n")))
		h.Write([]byte{0})
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil))
}
