package migrate

import (
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	"strings"
)

// Source is the migrations of a package an app mounts: the files at the root
// of FS, recorded in the app's own table as <Name>/<file>, so a package's
// 0001 is not the app's 0001. Provisional in 2.0, with the rest of the
// package surface.
//
// A package's files hold only statements of a short list of forms, each on
// tables and indexes whose names begin with the package's name and an
// underscore - analytics_views for the package analytics, my_cms_entries for
// my-cms - and Up refuses a file with any other statement before anything
// runs. The check is advisory, not a sandbox: see Advisory.
type Source struct {
	Name string
	FS   fs.FS
}

// ErrSource is the refusal of a Source that cannot be one, or of a file of
// a package that reaches outside the package's own names.
var ErrSource = errors.New("migrate: a package's migrations stay inside its own names")

// Removed is a migration recorded for a package this build does not mount.
// Up leaves it, and the tables it made, where they are.
const Removed State = "removed"

var sourceName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// TablePrefix is what every table and index of the package name begins with.
func TablePrefix(name string) string {
	return strings.ReplaceAll(name, "-", "_") + "_"
}

// sourceOf is the package a recorded name belongs to: "" for the app's own
func sourceOf(recorded string) string {
	name, _, found := strings.Cut(recorded, "/")
	if !found {
		return ""
	}
	return name
}

// files is every migration of this build: the app's, then each package's in
// the order of Sources, every one read and checked before the database is
func (m *Migrator) files() ([]file, error) {
	out, err := readFiles(m.FS, m.Dialect)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, s := range m.Sources {
		if !sourceName.MatchString(s.Name) {
			return nil, fmt.Errorf("%w: %q is not the name of a package - lower case letters, digits and -, a letter first [BORGO_E9051]", ErrSource, s.Name)
		}
		if seen[s.Name] {
			return nil, fmt.Errorf("%w: the package %s is among the sources twice - hand its migrations over once [BORGO_E9051]", ErrSource, s.Name)
		}
		seen[s.Name] = true
		if why := ReservedName(s.Name); why != "" {
			return nil, fmt.Errorf("%w: %q cannot be the name of a package: %s [BORGO_E9053]", ErrSource, s.Name, why)
		}
		for _, other := range m.Sources {
			if other.Name != s.Name && strings.HasPrefix(TablePrefix(other.Name), TablePrefix(s.Name)) {
				return nil, fmt.Errorf("%w: the tables of the package %s begin with %s, and so do those of the package %s (%s): one could write the other's - rename one of the two [BORGO_E9052]", ErrSource, s.Name, TablePrefix(s.Name), other.Name, TablePrefix(other.Name))
			}
		}
		if s.FS == nil {
			return nil, fmt.Errorf("%w: the package %s has no FS [BORGO_E9051]", ErrSource, s.Name)
		}
		own, err := readFiles(s.FS, m.Dialect)
		if err != nil {
			return nil, fmt.Errorf("package %s: %w", s.Name, err)
		}
		for i := range own {
			// read once: the statements checked here are the ones Up sends
			own[i].source = s.Name
			var odd *unread
			if own[i].statements, odd = packageStatements(own[i].body, m.Dialect); odd != nil {
				line := 1 + strings.Count(own[i].body[:odd.at], "\n")
				return nil, fmt.Errorf("%w: %s/%s:%d: the file %s - a package's file is refused where the reader cannot prove that it reads what the database reads, whatever the statement would do: write it in plain ASCII outside strings and comments, with no $ outside a $tag$ quote of postgres, no backslash in a plain string, no nested comment and no [name] or `name` [BORGO_E9076]", ErrSource, s.Name, own[i].name, line, odd.why)
			}
			if err := owned(s.Name, own[i]); err != nil {
				return nil, err
			}
			own[i].name = s.Name + "/" + own[i].name
			if own[i].shares != "" {
				own[i].shares = s.Name + "/" + own[i].shares
			}
		}
		out = append(out, own...)
	}
	return out, nil
}

// mounted is whether a recorded name is of a source of this build, or the app's
func (m *Migrator) mounted(recorded string) bool {
	name := sourceOf(recorded)
	if name == "" {
		return true
	}
	for _, s := range m.Sources {
		if s.Name == name {
			return true
		}
	}
	return false
}

// Tables is the tables the migrations of fsys create, in the order they are
// created, in lower case: what a build prints of a package.
func Tables(fsys fs.FS, dialect Dialect) ([]string, error) {
	if err := checkDialect(dialect); err != nil {
		return nil, err
	}
	files, err := readFiles(fsys, dialect)
	if err != nil {
		return nil, err
	}
	var out []string
	seen := map[string]bool{}
	for _, f := range files {
		for _, st := range split(f.body, dialect == Postgres) {
			t := tokens(st.words)
			if len(t) == 0 || t[0] != "CREATE" {
				continue
			}
			i := skipWords(t, 1, "TEMP", "TEMPORARY", "UNLOGGED", "GLOBAL", "LOCAL")
			if i >= len(t) || t[i] != "TABLE" {
				continue
			}
			i = skipWords(t, i+1, "IF", "NOT", "EXISTS")
			if i < len(t) && isName(t[i]) && !seen[t[i]] {
				seen[t[i]] = true
				out = append(out, strings.ToLower(t[i]))
			}
		}
	}
	return out, nil
}
