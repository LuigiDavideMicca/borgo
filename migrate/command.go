package migrate

import (
	"context"
	"fmt"
	"io"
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
func (m *Migrator) Command(ctx context.Context, args []string, out io.Writer) int {
	usage := func(problem string) int {
		fmt.Fprintf(out, "migrate: %s\nusage: migrate status | migrate up [--dry-run]\n", problem)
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
	case "up":
		dry := false
		for _, a := range args[1:] {
			if a != "--dry-run" {
				return usage(fmt.Sprintf("unknown option %q", a))
			}
			dry = true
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
