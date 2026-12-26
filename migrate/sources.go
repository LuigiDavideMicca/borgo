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
// A package's files are held to a grammar of their own (grammar.go): a
// short list of tokens and a short list of statements, each on tables and
// indexes whose names begin with the package's name and an underscore -
// analytics_views for the package analytics, my_cms_entries for my-cms - and
// Up refuses a file with anything else before anything runs. The check is
// advisory, not a sandbox: see Advisory.
//
// Digest, when it is not empty, is migrate.Digest of the files the build
// read as this package's: Up computes it again over the bytes it has just
// read from FS - the same bytes it parses and sends - and refuses the
// package before anything runs when the two differ. borgo.PackageMigrations
// fills it from the list the build generated; a Source written by hand, or
// of a binary with no such list, leaves it empty and is not held.
type Source struct {
	Name   string
	FS     fs.FS
	Digest string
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
	out, err := readFiles(m.FS, m.Dialect, false)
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
		own, err := readFiles(s.FS, m.Dialect, true)
		if err != nil {
			return nil, fmt.Errorf("package %s: %w", s.Name, err)
		}
		// the files in the lock are the files that run: held here, on the
		// bytes that are parsed below and sent, and before any of it is
		if got := digestOf(own); s.Digest != "" && got != s.Digest {
			return nil, fmt.Errorf("%w: the migrations of the package %s (%s) are not the files the build read (%s): what packages.lock.json says of them - their number, their tables, their hash - describes other files, and none of these was run. A package hands m.Migrations the one directory of .sql files it embeds, as it is; if the files changed, build again [BORGO_E9077]", ErrSource, s.Name, got, s.Digest)
		}
		// in their order, which is the order they run in: what a file may
		// alter and drop is what the files before it created
		names := newCreated()
		for i := range own {
			// read once: the statements checked here are the ones Up sends
			own[i].source = s.Name
			statements, _, bad := parsePackage(own[i].body, TablePrefix(s.Name), m.Dialect, false, names)
			if bad != nil {
				return nil, refused(s.Name, own[i].name, own[i].body, bad)
			}
			own[i].statements = statements
			own[i].name = s.Name + "/" + own[i].name
			if own[i].shares != "" {
				own[i].shares = s.Name + "/" + own[i].shares
			}
		}
		out = append(out, own...)
	}
	return out, nil
}

// refused is the error for the first place of a package's file that is not
// of the grammar, with its line
func refused(pkg, name, body string, bad *refusal) error {
	at := min(bad.at, len(body))
	where := fmt.Sprintf("%s:%d", name, 1+strings.Count(body[:at], "\n"))
	if pkg != "" {
		where = pkg + "/" + where
	}
	if bad.notOwn {
		return fmt.Errorf("%w: %s: the file %s; this check is a reader, not a sandbox [BORGO_E9050]", ErrSource, where, bad.why)
	}
	return fmt.Errorf("%w: %s: the file %s - a package's migration file holds only statements of a short list of forms (create table, create index, alter table, drop table, drop index, each on the package's own tables and indexes), written in a short list of tokens and each ended by a semicolon; anything else is refused, whatever it would do, and a package that needs more - rows to write, a query, a trigger - does that work in Go. The list is in docs/packages.md; this check is a reader, not a sandbox [BORGO_E9076]", ErrSource, where, bad.why)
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

// Tables is the tables the migrations of a package in fsys create, in the
// order they are created, in lower case: what a build prints of a package.
// The files are read by the grammar of a package's migrations, and one that
// is not of it is the error Up would give.
func Tables(fsys fs.FS, dialect Dialect) ([]string, error) {
	return tablesOf("", fsys, dialect)
}

// TablesOf is Tables for the package name: a table, an index or a
// constraint that is not the package's is refused as Up refuses it, by the
// same prefix.
func TablesOf(name string, fsys fs.FS, dialect Dialect) ([]string, error) {
	if !sourceName.MatchString(name) {
		return nil, fmt.Errorf("%w: %q is not the name of a package - lower case letters, digits and -, a letter first [BORGO_E9051]", ErrSource, name)
	}
	return tablesOf(name, fsys, dialect)
}

func tablesOf(name string, fsys fs.FS, dialect Dialect) ([]string, error) {
	prefix := ""
	if name != "" {
		prefix = TablePrefix(name)
	}
	if err := checkDialect(dialect); err != nil {
		return nil, err
	}
	files, err := readFiles(fsys, dialect, true)
	if err != nil {
		return nil, err
	}
	// a package's files, as Digest reads them: two of one number have no
	// order, and the build hears it at its first question
	if name != "" {
		if err := sharedNumber(files); err != nil {
			return nil, err
		}
	}
	var out []string
	seen := map[string]bool{}
	names := newCreated()
	for _, f := range files {
		// the functions of either database: a build lists the tables
		// before it knows which database will run them
		_, tables, bad := parsePackage(f.body, prefix, dialect, true, names)
		if bad != nil {
			return nil, refused(name, f.name, f.body, bad)
		}
		for _, t := range tables {
			if !seen[t] {
				seen[t] = true
				out = append(out, t)
			}
		}
	}
	return out, nil
}
