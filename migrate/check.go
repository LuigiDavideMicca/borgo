package migrate

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// ErrGate is the refusal of a pending migration with a finding of a class
// the app's Gate names, which the file does not acknowledge.
var ErrGate = errors.New("migrate: a pending migration is of a kind this app refuses unacknowledged")

// CheckVersion is the version of the report Check returns and `migrate check
// --json` prints: a field is added without a new one, and none changes its
// meaning within one.
const CheckVersion = 1

// How Check decides whether to try the pending files.
const (
	// on sqlite, on a copy, unless the database is larger than a gibibyte;
	// on postgres, never
	TryAuto = ""
	// on sqlite whatever its size; on postgres inside a transaction that is
	// rolled back, which takes the locks the real run would take
	TryAlways = "always"
	TryNever  = "never"
)

// What a trial came to.
const (
	TrialPassed   = "passed"
	TrialFailed   = "failed"
	TrialNotTried = "not tried"
)

// the size above which a sqlite database is not copied for a trial unasked
const trialLimit = 1 << 30

// CheckOptions is what Check is asked. Provisional in 2.0.
type CheckOptions struct {
	// read no database: every file is taken as pending, or those after Since
	Offline bool
	// with Offline, the last file the database is known to have
	Since string
	// TryAuto, TryAlways or TryNever
	Try string
}

// CheckReport is what Check found. Provisional in 2.0.
type CheckReport struct {
	Version int     `json:"version"`
	Dialect Dialect `json:"dialect"`
	Offline bool    `json:"offline"`
	// the pending files, in the order Up would apply them
	Migrations []Checked `json:"migrations"`
	// what Up would refuse, and what is out of order
	Problems []Problem `json:"problems"`
	Trial    Trial     `json:"trial"`
	// the classes a gate named that were found unacknowledged; the command
	// fills it
	Failed []string `json:"failed"`
}

// Checked is one pending migration and what Classify read in it.
type Checked struct {
	Name    string `json:"name"`
	Outside bool   `json:"outside"`
	// the package the file is of, "" for the app's own. A package's file is
	// read like any other and shown, and no gate stops on it: its hash is
	// locked, so the app cannot write an acknowledgment into it, and it was
	// judged by the package grammar when the package was accepted
	Package string `json:"package,omitempty"`
	Review
}

// Problem is something about the history: Kind is "changed" or "missing",
// which Up refuses; "refused", for any other refusal of Up's; or "order", a
// pending file numbered below one already applied, which Up applies.
type Problem struct {
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Message string `json:"message"`
}

// Trial is whether the pending files apply: State is TrialPassed,
// TrialFailed or TrialNotTried, Reason says why, and Failed names the file
// that did not apply.
type Trial struct {
	State  string `json:"state"`
	Reason string `json:"reason"`
	Failed string `json:"failed,omitempty"`
}

// Refused says whether the report holds something Up would refuse.
func (r CheckReport) Refused() bool {
	for _, p := range r.Problems {
		if p.Kind != "order" {
			return true
		}
	}
	return false
}

// Check reads the pending migrations and says what they do (Classify),
// whether the history is one Up takes, and - where it can be found out
// without writing to the database - whether they apply. It changes nothing
// in the database it is given: on SQLite the files are tried on a copy the
// engine makes (VACUUM INTO) in a temporary folder that is then removed; on
// Postgres only when asked (TryAlways), in a transaction that is rolled back.
//
// An error is a database that could not be read. What Up would refuse is in
// the report, not an error.
func (m *Migrator) Check(ctx context.Context, opts CheckOptions) (CheckReport, error) {
	report := CheckReport{Version: CheckVersion, Dialect: m.Dialect, Offline: opts.Offline, Migrations: []Checked{}, Problems: []Problem{}, Failed: []string{}}
	report.Trial = Trial{State: TrialNotTried}
	if err := m.check(); err != nil {
		return report, err
	}
	files, err := m.files()
	if err != nil {
		report.Problems = append(report.Problems, Problem{Kind: "refused", Message: err.Error()})
		report.Trial.Reason = "up refuses these files"
		return report, nil
	}
	var pending []file
	if opts.Offline {
		report.Trial.Reason = "no database was read"
		from := 0
		if opts.Since != "" {
			from = -1
			for i, f := range files {
				if f.name == opts.Since {
					from = i + 1
				}
			}
			if from < 0 {
				return report, fmt.Errorf("migrate: --since %q names no migration of this build", opts.Since)
			}
		}
		if err := sharedNumber(files); err != nil {
			report.Problems = append(report.Problems, Problem{Kind: "refused", Message: err.Error()})
		}
		for _, f := range files[from:] {
			if f.source == "" {
				pending = append(pending, f)
			}
		}
	} else {
		layout, err := m.layout(ctx, m.DB)
		if err != nil {
			return report, err
		}
		applied := map[string]record{}
		if layout.exists {
			if applied, err = m.applied(ctx, m.DB, layout); err != nil {
				return report, err
			}
		}
		// the highest number applied, of the app's files and of each package's
		highest := map[string]uint64{}
		// - read from what is recorded, so that a file this build lacks counts
		for name := range applied {
			source, base := sourceOf(name), name
			if source != "" {
				base = name[len(source)+1:]
			}
			if match := migrationName.FindStringSubmatch(base); match != nil {
				if number, err := strconv.ParseUint(match[1], 10, 64); err == nil && number > highest[source] {
					highest[source] = number
				}
			}
		}
		var late []Problem
		for _, f := range files {
			r, ok := applied[f.name]
			switch {
			case !ok:
				pending = append(pending, f)
				if f.number < highest[f.source] {
					late = append(late, Problem{Kind: "order", Name: f.name, Message: "is numbered below a migration this database already has: here it runs after, on a new database before"})
				}
			case r.sum != "" && r.sum != f.sum:
				report.Problems = append(report.Problems, Problem{Kind: "changed", Name: f.name, Message: "changed after it was applied: undo it in a new file"})
			}
		}
		for _, line := range status(files, applied, m.mounted) {
			if line.State == Missing {
				report.Problems = append(report.Problems, Problem{Kind: "missing", Name: line.Name, Message: "recorded, and not in this build: a newer build migrated this database"})
			}
		}
		report.Problems = append(report.Problems, late...)
		if err := refuse(files, applied, m.mounted); err != nil && !report.Refused() {
			report.Problems = append(report.Problems, Problem{Kind: "refused", Message: err.Error()})
		}
	}
	links := symlinks(m.FS)
	loose := !opts.Offline && m.loose(ctx)
	for _, f := range pending {
		c := Checked{Name: f.name, Outside: f.outside, Package: f.source, Review: review(f, m.Dialect, links, loose)}
		if c.Ignored == nil {
			c.Ignored = []Ignored{}
		}
		if c.Findings == nil {
			c.Findings = []Finding{}
		}
		report.Migrations = append(report.Migrations, c)
	}
	if opts.Offline {
		return report, nil
	}
	switch {
	case report.Refused():
		report.Trial.Reason = "up refuses this database"
	case len(pending) == 0:
		report.Trial.Reason = "nothing is pending"
	case opts.Try == TryNever:
		report.Trial.Reason = "asked not to"
	case reaches(pending, m.Dialect) != "":
		report.Trial.Reason = "not tried: " + reaches(pending, m.Dialect)
	case m.Dialect == SQLite:
		report.Trial = m.trySQLite(ctx, opts.Try == TryAlways)
	case opts.Try != TryAlways:
		report.Trial.Reason = "on postgres only with --try: a trial takes, in a transaction that is rolled back, the locks the real run would take - for a staging copy, not for the database that serves"
	default:
		report.Trial = m.tryPostgres(ctx, pending)
	}
	return report, nil
}

// symlinks is the files at the root of fsys that are symbolic links
func symlinks(fsys fs.FS) map[string]bool {
	out := map[string]bool{}
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return out
	}
	for _, e := range entries {
		if e.Type()&fs.ModeSymlink != 0 {
			out[e.Name()] = true
		}
	}
	return out
}

// trySQLite applies the pending files to a copy of the database: VACUUM
// INTO, which reads the source and writes a file of its own, opened with the
// driver the app opened the source with. Nothing is written to the source
func (m *Migrator) trySQLite(ctx context.Context, whateverItsSize bool) Trial {
	not := func(format string, args ...any) Trial {
		return Trial{State: TrialNotTried, Reason: fmt.Sprintf(format, args...)}
	}
	if strings.Contains(m.Table, ".") {
		return not("the table of migrations is in an attached database, which a copy does not have")
	}
	conn, err := m.DB.Conn(ctx)
	if err != nil {
		return not("%v", err)
	}
	var pages, size int64
	var keys int
	if err := conn.QueryRowContext(ctx, `PRAGMA page_count`).Scan(&pages); err == nil {
		err = conn.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&size)
	}
	if err == nil {
		err = conn.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&keys)
	}
	if err != nil {
		conn.Close()
		return not("the database's size could not be read: %v", err)
	}
	if pages*size > trialLimit && !whateverItsSize {
		conn.Close()
		return not("the database is %d MiB, and a trial copies it: --try does it all the same", pages*size>>20)
	}
	// in a rollback journal a reader keeps every writer waiting, and the
	// copy reads the whole file (sqlite.org/lockingv3.html); in WAL it does not
	var mode string
	rollback := ""
	if err := conn.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&mode); err == nil && !strings.EqualFold(mode, "wal") {
		rollback = "; journal_mode is " + mode + ", not wal: writes waited, or were refused, while the copy was read"
	}
	dir, path, err := newScratch()
	if err != nil {
		conn.Close()
		return not("%v", err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop, interrupted := removeOnSignal(dir, cancel)
	defer stop()
	_, err = conn.ExecContext(ctx, `VACUUM INTO ?1`, path)
	conn.Close()
	if err != nil {
		if interrupted() {
			return not("interrupted: the copy was removed")
		}
		return not("the database could not be copied: %v", err)
	}
	scratch := sql.OpenDB(fileConnector{driver: m.DB.Driver(), path: path})
	// one connection, so that what is set on it holds for the run
	scratch.SetMaxOpenConns(1)
	defer scratch.Close()
	if keys == 1 {
		_, err = scratch.ExecContext(ctx, `PRAGMA foreign_keys = ON`)
	} else {
		err = scratch.PingContext(ctx)
	}
	if err != nil {
		return not("the driver could not open the copy by its path: %v", err)
	}
	trial := *m
	trial.DB = scratch
	trial.Logf = nil
	trial.Gate = nil
	done, err := trial.Up(ctx)
	// closed before the folder is removed: windows deletes no open file
	scratch.Close()
	if interrupted() {
		return not("interrupted: the copy was removed")
	}
	if err != nil {
		t := Trial{State: TrialFailed, Reason: err.Error()}
		// the first file that is not among those applied
		applied := map[string]bool{}
		for _, name := range done {
			applied[name] = true
		}
		plain := *m
		plain.Gate = nil
		if plan, perr := plain.Plan(ctx); perr == nil {
			for _, name := range plan {
				if !applied[name] {
					t.Failed = name
					break
				}
			}
		}
		return t
	}
	return Trial{State: TrialPassed, Reason: fmt.Sprintf("%d applied to a copy of the database, which was then removed%s", len(done), rollback)}
}

// fileConnector opens a sqlite file by its path with the driver the app's
// own database was opened with: every sqlite driver takes a plain path
type fileConnector struct {
	driver driver.Driver
	path   string
}

func (c fileConnector) Connect(context.Context) (driver.Conn, error) { return c.driver.Open(c.path) }
func (c fileConnector) Driver() driver.Driver                        { return c.driver }

// tryPostgres sends the pending files in one transaction and rolls it back.
// Only where every one of them runs in a transaction; and only when asked,
// since the locks are the real run's for as long as this lasts
func (m *Migrator) tryPostgres(ctx context.Context, pending []file) Trial {
	for _, f := range pending {
		if f.outside {
			return Trial{State: TrialNotTried, Reason: f.name + " runs outside a transaction, and nothing would roll it back"}
		}
	}
	conn, err := m.DB.Conn(ctx)
	if err != nil {
		return Trial{State: TrialNotTried, Reason: err.Error()}
	}
	// the session is ended with the trial, not handed back to the pool: a
	// rollback does not release an advisory lock a session took
	// (explicit-locking, advisory locks), and nothing a file SET is left for
	// the app's next query
	defer func() {
		conn.Raw(func(any) error { return driver.ErrBadConn })
		conn.Close()
	}()
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return Trial{State: TrialNotTried, Reason: err.Error()}
	}
	defer tx.Rollback()
	// a lock another session holds is not waited for behind the app's own
	// queries for longer than this, and no statement runs for longer than
	// that. A file that sets either itself is not tried (reaches)
	limit := m.TrialTimeout
	if limit <= 0 {
		limit = time.Minute
	}
	if _, err := tx.ExecContext(ctx, fmt.Sprintf(`set local lock_timeout = '3s'; set local statement_timeout = '%dms'`, limit.Milliseconds())); err != nil {
		return Trial{State: TrialNotTried, Reason: err.Error()}
	}
	for _, f := range pending {
		if err := send(ctx, tx, f); err != nil {
			return Trial{State: TrialFailed, Failed: f.name, Reason: fmt.Sprintf("migrate: %s: %v", f.name, err)}
		}
	}
	return Trial{State: TrialPassed, Reason: fmt.Sprintf("%d applied in a transaction that was rolled back, on a session that was then ended. Not undone: a sequence an INSERT advanced stays advanced, and what a function did outside the database - a file written, another server called - stays done", len(pending))}
}

// reaches is why the pending files are not tried, or "": a trial runs them,
// and a rollback, or the removal of a copy, undoes only what they did to the
// database they were run on.
//
// On SQLite a file that attaches or detaches a database, writes a copy with
// VACUUM INTO or loads an extension reaches a file that is not the copy. On
// Postgres setval is not undone by a rollback and nextval is not reclaimed
// (functions-sequence), a session's advisory lock outlives it, and a file
// that sets lock_timeout or statement_timeout lifts the limits the trial
// runs under.
func reaches(pending []file, d Dialect) string {
	for _, f := range pending {
		for _, st := range split(strings.TrimPrefix(f.body, bom), d == Postgres) {
			tok := cut(st.words)
			if d == SQLite {
				switch {
				case tok[0] == "ATTACH" || tok[0] == "DETACH":
					return f.name + " reaches outside the database: it attaches or detaches another"
				case tok[0] == "VACUUM" && contains(tok, "INTO"):
					return f.name + " reaches outside the database: VACUUM INTO writes a copy where the file says"
				}
			}
			for i, t := range tok {
				name := lastWord(t)
				if at(tok, i+1) != "(" && d == SQLite {
					continue
				}
				switch {
				case d == SQLite && (name == "LOAD_EXTENSION" || name == "WRITEFILE" || name == "READFILE" || name == "EDIT"):
					return f.name + " reaches outside the database: it calls " + strings.ToLower(name)
				case d == Postgres && (name == "SETVAL" || name == "NEXTVAL" || name == "PG_CATALOG.SETVAL" || name == "PG_CATALOG.NEXTVAL") && at(tok, i+1) == "(":
					return f.name + " calls " + strings.ToLower(name) + ", which a rollback does not undo: a trial would move the sequence"
				case d == Postgres && (name == "LOCK_TIMEOUT" || name == "STATEMENT_TIMEOUT" || name == "SET_CONFIG" || name == "PG_CATALOG.SET_CONFIG" || name == "TRANSACTION_TIMEOUT"):
					return f.name + " sets a timeout, or may: a trial runs under limits of its own, which the file would lift"
				case d == Postgres && strings.Contains(name, "PG_ADVISORY") || d == Postgres && strings.Contains(name, "PG_TRY_ADVISORY"):
					return f.name + " takes an advisory lock, which a rollback does not release"
				}
			}
		}
	}
	return ""
}

// loose says whether the server reads a backslash in an ordinary string as an
// escape (standard_conforming_strings = off, sql-syntax-lexical): the reader
// does not, and the two then part on where such a string ends
func (m *Migrator) loose(ctx context.Context) bool {
	if m.Dialect != Postgres || m.DB == nil {
		return false
	}
	var is string
	return m.DB.QueryRowContext(ctx, `show standard_conforming_strings`).Scan(&is) == nil && is == "off"
}

// review is Classify of a file, and whether the file is one at all: a
// symbolic link is whatever it points at when the app is built, and no line
// in what it points at acknowledges that
func review(f file, dialect Dialect, links map[string]bool, loose bool) Review {
	r := Classify([]byte(f.body), dialect)
	if loose && strings.Contains(f.body, `\\`) {
		r.Findings = append([]Finding{{Class: Unknown, Rule: "backslash", Line: 1 + strings.Count(f.body[:strings.Index(f.body, `\\`)], "\n"), Why: "this database has standard_conforming_strings off, and reads a backslash in an ordinary string as an escape: where a string of this file ends is not what the reader read. No comment acknowledges this one: write the string as E'...' or without the backslash, or turn the setting on"}}, r.Findings...)
	}
	if f.source == "" && links[f.name] {
		r.Findings = append([]Finding{{Class: Unknown, Rule: "symlink", Line: 1, Why: "the file is a symbolic link: what runs is whatever it points at when the app is built. No comment acknowledges this one: make it a file"}}, r.Findings...)
	}
	return r
}

// gate is the refusal of the pending files the app's Gate names
func (m *Migrator) gate(files []file, applied map[string]record) error {
	if len(m.Gate) == 0 {
		return nil
	}
	return gated(m.Gate, m.Dialect, files, applied, symlinks(m.FS), m.loose(context.Background()))
}

// judged is the classes a gate stops on: its own, and - for a gate on what a
// statement does - Unknown, since a statement that could not be read was not
// found free of anything
func judged(gate []Class) []Class {
	out := append([]Class{}, gate...)
	for _, c := range gate {
		if c == Unknown {
			return out
		}
	}
	if len(gate) > 0 {
		out = append(out, Unknown)
	}
	return out
}

func gated(gate []Class, dialect Dialect, files []file, applied map[string]record, links map[string]bool, loose ...bool) error {
	if len(gate) == 0 {
		return nil
	}
	var said []string
	for _, f := range files {
		if _, ok := applied[f.name]; ok {
			continue
		}
		// a package's file is not the app's to acknowledge (see Checked)
		if f.source != "" {
			continue
		}
		review := review(f, dialect, links, len(loose) > 0 && loose[0])
		for _, class := range judged(gate) {
			for _, found := range review.Findings {
				if found.Class != class || found.Acknowledged != "" {
					continue
				}
				switch {
				case found.Rule == "symlink":
					said = append(said, fmt.Sprintf("%s is a symbolic link", f.name))
				case found.Rule == "backslash" || found.Rule == "nul":
					said = append(said, fmt.Sprintf("%s, line %d: %s", f.name, found.Line, found.Why))
				case class == Unknown:
					said = append(said, fmt.Sprintf("%s, line %d, could not be read, so the gate did not judge it (%s)", f.name, found.Line, found.Statement))
				default:
					said = append(said, fmt.Sprintf("%s, line %d, is %s (%s)", f.name, found.Line, class, found.Statement))
				}
				break
			}
		}
	}
	if len(said) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %s - no migration was applied. Acknowledge each with a comment line directly above its statement, `-- borgo: <class>, <reason>` - `-- borgo: unknown, <what it does>` for one that could not be read -, or see what `migrate check` says [BORGO_E9078]", ErrGate, strings.Join(said, "; "))
}

// classesOf reads a --fail-on list
func classesOf(list string, order bool) ([]Class, bool, error) {
	var out []Class
	late := false
	for _, word := range strings.Split(list, ",") {
		switch c := Class(strings.TrimSpace(word)); {
		case c == Destructive || c == Blocking || c == Incompatible || c == Unknown:
			out = append(out, c)
		case c == "order" && order:
			late = true
		default:
			return nil, false, fmt.Errorf("--fail-on takes destructive, blocking, incompatible, unknown%s, not %q", map[bool]string{true: " and order", false: ""}[order], word)
		}
	}
	return out, late, nil
}

// failed is the classes of gate the report holds unacknowledged, and order
func (r CheckReport) failed(gate []Class, order bool) []string {
	out := []string{}
	for _, class := range judged(gate) {
		for _, c := range r.Migrations {
			if c.Package == "" && c.Has(class) {
				out = append(out, string(class))
				break
			}
		}
	}
	if order {
		for _, p := range r.Problems {
			if p.Kind == "order" {
				out = append(out, "order")
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

// newScratch is a folder of this user's own for the copy a trial is made on,
// and the empty file sqlite is to write the copy into
//
// The folder is made 0700 and the file 0600 before anything is copied into
// it: the copy is the whole database. Folders an earlier run left behind - a
// process killed where no signal could be answered - are removed here once
// they are a day old, those this user may remove
func newScratch() (dir, path string, err error) {
	if left, err := filepath.Glob(filepath.Join(os.TempDir(), scratchPrefix+"*")); err == nil {
		for _, old := range left {
			if info, err := os.Lstat(old); err == nil && info.IsDir() && time.Since(info.ModTime()) > 24*time.Hour {
				os.RemoveAll(old)
			}
		}
	}
	if dir, err = os.MkdirTemp("", scratchPrefix); err != nil {
		return "", "", err
	}
	path = filepath.Join(dir, "copy.db")
	made, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		os.RemoveAll(dir)
		return "", "", err
	}
	made.Close()
	return dir, path, nil
}

const scratchPrefix = "borgo-migrate-check-"

// removeOnSignal removes dir when the process is interrupted or told to end
// while a trial runs, and cancels the trial: the copy does not outlive a
// Ctrl-C. It does not end the process, which is the app's: the signal is
// then given back - handlers the app registered have had it too, and where
// there is none the process ends as it would have (see raise; on windows the
// trial ends and the caller goes on). stop puts the signals back as they
// were, and interrupted says whether one came
func removeOnSignal(dir string, cancel func()) (stop func(), interrupted func() bool) {
	told := make(chan os.Signal, 1)
	done := make(chan struct{})
	var came atomic.Bool
	signal.Notify(told, endSignals...)
	go func() {
		select {
		case sig := <-told:
			came.Store(true)
			cancel()
			os.RemoveAll(dir)
			signal.Stop(told)
			raise(sig)
		case <-done:
		}
	}()
	return func() {
		signal.Stop(told)
		close(done)
	}, came.Load
}
