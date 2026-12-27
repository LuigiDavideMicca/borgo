package migrate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strings"
	"time"
)

// Command is `migrate status` and `migrate up` for an app's own binary,
// which is the one that holds the migrations and the driver. args are what
// follows "migrate"; what it says is written to out, and the exit code is
// returned:
//
//	if len(os.Args) > 1 && os.Args[1] == "migrate" {
//		os.Exit(migrations.Command(ctx, os.Args[2:], os.Stdout))
//	}
//
// status lists every migration and where it stands, and exits 1 when Up
// would refuse the database: a file changed after it ran, or one the
// database records and this build does not have. up applies what is
// pending; up --dry-run says what it would apply. 2 is a misuse. `borgo
// migrate` runs the app with these arguments.
//
// Provisional in 2.0: check says what the pending files do and whether they
// apply (Check), and exits 1 when up would refuse the database or the trial
// failed, 3 when --fail-on names a class that was found unacknowledged; up
// --fail-on refuses as a Gate does; backup <file> is Backup, 0 only for a
// backup that was proved to restore.
func (m *Migrator) Command(ctx context.Context, args []string, out io.Writer) int {
	usage := func(problem string) int {
		fmt.Fprintf(out, "migrate: %s\nusage: %s\n", problem, usageLine)
		return 2
	}
	if len(args) == 0 {
		return usage("missing subcommand")
	}
	switch args[0] {
	case "status":
		if len(args) > 1 {
			return usage(fmt.Sprintf("unexpected argument %q", args[1]))
		}
		lines, err := m.Status(ctx)
		if err != nil {
			fmt.Fprintln(out, err)
			return 1
		}
		width := 0
		for _, l := range lines {
			width = max(width, len(l.Name))
		}
		code := 0
		pending := 0
		for _, l := range lines {
			note := ""
			switch l.State {
			case Applied, Unchecked:
				if !l.AppliedAt.IsZero() {
					note = l.AppliedAt.UTC().Format(time.DateTime)
				}
				if l.State == Unchecked {
					note = strings.TrimSpace(note + " no checksum yet: up records it")
				}
			case Pending:
				pending++
			case Changed:
				note = "changed after it was applied: undo it in a new file"
				code = 1
			case Removed:
				note = strings.TrimSpace(note + " of a package this build does not mount: left as it is")
			case Missing:
				note = "recorded, and not in this build: a newer build migrated this database"
				code = 1
			}
			if l.Outside {
				note = strings.TrimSpace(note + " (outside a transaction)")
			}
			fmt.Fprintf(out, "%-9s %-*s  %s\n", l.State, width, l.Name, note)
		}
		switch {
		case len(lines) == 0:
			fmt.Fprintln(out, "no migrations")
		case code != 0:
			fmt.Fprintln(out, "up refuses this database")
		case pending > 0:
			fmt.Fprintf(out, "%d pending\n", pending)
		default:
			fmt.Fprintln(out, "up to date")
		}
		if len(m.Sources) > 0 {
			fmt.Fprintln(out, "packages: "+Advisory)
		}
		return code
	case "check":
		return m.checkCommand(ctx, args[1:], out, usage)
	case "backup":
		return m.backupCommand(ctx, args[1:], out, usage)
	case "up":
		dry := false
		for i := 1; i < len(args); i++ {
			switch a := args[i]; a {
			case "--dry-run":
				dry = true
			case "--fail-on":
				if i+1 >= len(args) {
					return usage("--fail-on needs a list of classes")
				}
				i++
				gate, _, err := classesOf(args[i], false)
				if err != nil {
					return usage(err.Error())
				}
				gated := *m
				gated.Gate = append(append([]Class{}, m.Gate...), gate...)
				m = &gated
			default:
				return usage(fmt.Sprintf("unknown option %q", a))
			}
		}
		var names []string
		var err error
		if dry {
			names, err = m.Plan(ctx)
		} else {
			names, err = m.Up(ctx)
		}
		verb := "applied"
		if dry {
			verb = "would apply"
		}
		for _, n := range names {
			fmt.Fprintf(out, "%s %s\n", verb, n)
		}
		if err != nil {
			fmt.Fprintln(out, err)
			return 1
		}
		if len(names) == 0 {
			fmt.Fprintln(out, "up to date")
		}
		return 0
	default:
		return usage(fmt.Sprintf("unknown subcommand %q", args[0]))
	}
}

const usageLine = "migrate status | migrate up [--dry-run] [--fail-on <classes>] | migrate check [--json] [--fail-on <classes>] [--try|--no-try] [--offline [--since <file>]] | migrate backup <file> [--json] [--content] [--restore-into <url|env:NAME> [--source <url|env:NAME>]]"

func (m *Migrator) checkCommand(ctx context.Context, args []string, out io.Writer, usage func(string) int) int {
	var opts CheckOptions
	var gate []Class
	asJSON, order, since := false, false, false
	for i := 0; i < len(args); i++ {
		switch a := args[i]; a {
		case "--json":
			asJSON = true
		case "--offline":
			opts.Offline = true
		case "--try", "--no-try":
			if opts.Try != TryAuto {
				return usage("--try and --no-try are said once, and not together")
			}
			opts.Try = map[string]string{"--try": TryAlways, "--no-try": TryNever}[a]
		case "--since", "--fail-on":
			if i+1 >= len(args) {
				return usage(a + " needs a value")
			}
			i++
			if a == "--since" {
				opts.Since, since = args[i], true
				continue
			}
			more, late, err := classesOf(args[i], true)
			if err != nil {
				return usage(err.Error())
			}
			gate, order = append(gate, more...), order || late
		default:
			return usage(fmt.Sprintf("unknown option %q", a))
		}
	}
	if since && !opts.Offline {
		return usage("--since is for --offline: with a database, what is pending is read from it")
	}
	if opts.Offline && opts.Try != TryAuto {
		return usage("--offline reads no database, so there is nothing to try on")
	}
	report, err := m.Check(ctx, opts)
	if err != nil {
		if since && strings.Contains(err.Error(), "--since") {
			return usage(err.Error())
		}
		if asJSON {
			body, _ := json.MarshalIndent(struct {
				Version int    `json:"version"`
				Error   string `json:"error"`
			}{CheckVersion, err.Error()}, "", "  ")
			fmt.Fprintln(out, string(body))
			return 1
		}
		fmt.Fprintln(out, err)
		return 1
	}
	report.Failed = report.failed(gate, order)
	code := 0
	switch {
	case report.Refused() || report.Trial.State == TrialFailed:
		code = 1
	case len(report.Failed) > 0:
		code = 3
	}
	if asJSON {
		body, err := json.MarshalIndent(report, "", "  ")
		if err != nil {
			fmt.Fprintln(out, err)
			return 1
		}
		fmt.Fprintln(out, string(body))
		return code
	}
	for _, p := range report.Problems {
		fmt.Fprintln(out, strings.TrimSpace(p.Kind+" "+p.Name+"  "+p.Message))
	}
	for _, c := range report.Migrations {
		note := ""
		if c.Outside {
			note = "  (outside a transaction)"
		}
		if c.Package != "" {
			note += "  (of the package " + c.Package + ": judged when the package was accepted, and no gate stops on it)"
		}
		fmt.Fprintf(out, "pending %s%s\n", c.Name, note)
		for _, f := range c.Findings {
			class := string(f.Class)
			if f.Class == Unknown {
				class = "could not tell"
			}
			if f.Acknowledged != "" {
				fmt.Fprintf(out, "  %-15s line %d  %s\n    acknowledged in the file: %s\n", class, f.Line, f.Statement, f.Acknowledged)
				continue
			}
			fmt.Fprintf(out, "  %-15s line %d  %s\n    %s\n", class, f.Line, f.Statement, f.Why)
		}
		for _, l := range c.Ignored {
			fmt.Fprintf(out, "  %-15s line %d  %s\n    it acknowledges nothing: %s\n", "note", l.Line, l.Text, l.Why)
		}
	}
	if report.Functions != "" && report.Functions != "checked" && len(report.Migrations) > 0 {
		fmt.Fprintf(out, "functions %s. A name the database gives to a function of the app's - hash(), list(), a length(int) - is then read as a keyword or as the engine's own\n", report.Functions)
	}
	for _, e := range report.Existing {
		fmt.Fprintf(out, "note %s writes to %s, which has the %s %s in this database: what that does when a row is written was not read, and no gate stops on it\n", e.File, e.Table, e.Kind, e.Name)
	}
	if !opts.Offline {
		fmt.Fprintf(out, "trial: %s", report.Trial.State)
		if report.Trial.Failed != "" {
			fmt.Fprintf(out, " at %s", report.Trial.Failed)
		}
		fmt.Fprintf(out, " - %s\n", report.Trial.Reason)
	}
	switch {
	case report.Refused():
		fmt.Fprintln(out, "up refuses this database")
	case report.Trial.State == TrialFailed:
		fmt.Fprintln(out, "the pending migrations do not apply")
	case len(report.Failed) > 0:
		fmt.Fprintf(out, "found, and not acknowledged: %s\n", strings.Join(report.Failed, ", "))
	case len(report.Migrations) == 0:
		fmt.Fprintln(out, "nothing is pending")
	default:
		fmt.Fprintf(out, "%d pending\n", len(report.Migrations))
	}
	return code
}

func (m *Migrator) backupCommand(ctx context.Context, args []string, out io.Writer, usage func(string) int) int {
	path, asJSON := "", false
	source, into, content := "env:DATABASE_URL", "", false
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--json":
			asJSON = true
		case a == "--content":
			content = true
		case a == "--source" || a == "--restore-into":
			if i+1 >= len(args) {
				return usage(a + " needs an address, or env:NAME for the variable that holds it")
			}
			i++
			if a == "--source" {
				source = args[i]
			} else {
				into = args[i]
			}
			// an address written out is in the process list and the shell's
			// history, password and all
			if u, err := url.Parse(args[i]); err == nil && u.User != nil {
				if _, has := u.User.Password(); has && !asJSON {
					fmt.Fprintf(out, "note: the address given to %s holds a password, and an argument is in the process list and the shell's history: env:NAME takes it from a variable\n", a)
				}
			}
		case strings.HasPrefix(a, "--"):
			return usage(fmt.Sprintf("unknown option %q", a))
		case path != "":
			return usage(fmt.Sprintf("unexpected argument %q", a))
		default:
			path = a
		}
	}
	if path == "" {
		return usage("backup needs the path of a file to write")
	}
	if m.Dialect != Postgres && (into != "" || source != "env:DATABASE_URL") {
		return usage("--source and --restore-into are for postgres: a sqlite backup is verified where it is written")
	}
	var report BackupReport
	var err error
	if m.Dialect == Postgres && into != "" {
		// an address may be given as the name of the variable that holds it,
		// which keeps it out of the shell's history and the process list
		fromEnv := func(v string) string {
			if name, ok := strings.CutPrefix(v, "env:"); ok {
				return os.Getenv(name)
			}
			return v
		}
		report, err = m.BackupPostgres(ctx, path, PostgresBackup{Source: fromEnv(source), RestoreInto: fromEnv(into), Content: content})
	} else {
		report, err = m.Backup(ctx, path, BackupOptions{Content: content})
	}
	if asJSON {
		said := struct {
			Version int `json:"version"`
			BackupReport
			Error string `json:"error,omitempty"`
		}{Version: CheckVersion, BackupReport: report}
		if err != nil {
			said.Error = err.Error()
		}
		body, _ := json.MarshalIndent(said, "", "  ")
		fmt.Fprintln(out, string(body))
	}
	switch {
	case errors.Is(err, ErrNotVerified):
		if !asJSON {
			if into != "" {
				fmt.Fprintln(out, err)
			}
			fmt.Fprintln(out, "not verified: "+PostgresByHand)
		}
		return 1
	case err != nil:
		if !asJSON {
			fmt.Fprintln(out, err)
			fmt.Fprintln(out, "not verified: nothing was kept")
		}
		return 1
	}
	if !asJSON {
		how := "sqlite's integrity check passed"
		if m.Dialect == Postgres {
			how = "pg_restore took it into the scratch database, which is left as restored"
		}
		fmt.Fprintf(out, "verified %s: %d bytes, %s; %d tables (%d rows) and %d migrations\n", report.Path, report.Bytes, how, report.Tables, report.Rows, report.Migrations)
		fmt.Fprintf(out, "compared with the source and the same: %s\n", strings.Join(report.Compared, "; "))
		fmt.Fprintf(out, "not compared: %s\n", strings.Join(report.NotCompared, "; "))
		if report.RestoredWithoutOwners {
			fmt.Fprintln(out, "restored without owners and grants; not compared")
		}
		if !report.Held && m.Dialect != Postgres {
			fmt.Fprintln(out, "the pool had no second connection free, so the source was not held still while it was compared")
		}
		fmt.Fprintln(out, "this is one backup, at one moment: not a schedule, and not a copy kept elsewhere")
	}
	return 0
}
