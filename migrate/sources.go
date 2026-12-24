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
// A package's files may create, alter and drop only tables and indexes whose
// names begin with its own name and an underscore - analytics_views for the
// package analytics, my_cms_entries for my-cms - and Up refuses a file that
// names another before anything runs.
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
			return nil, fmt.Errorf("%w: %q is not the name of a package - lower case letters, digits and -, a letter first [BORGO_E8051]", ErrSource, s.Name)
		}
		if seen[s.Name] {
			return nil, fmt.Errorf("%w: the package %s is among the sources twice - hand its migrations over once [BORGO_E8051]", ErrSource, s.Name)
		}
		seen[s.Name] = true
		if s.FS == nil {
			return nil, fmt.Errorf("%w: the package %s has no FS [BORGO_E8051]", ErrSource, s.Name)
		}
		own, err := readFiles(s.FS, m.Dialect)
		if err != nil {
			return nil, fmt.Errorf("package %s: %w", s.Name, err)
		}
		for i := range own {
			if err := owned(s.Name, own[i], m.Dialect); err != nil {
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

// owned refuses a file of a package that creates, alters or drops a table or
// an index that is not the package's. What is read is the statement's first
// words; a name inside a function body, a trigger's body or dynamic sql is
// not seen, and neither is what an insert, an update or a delete writes to.
func owned(pkg string, f file, dialect Dialect) error {
	prefix := strings.ToUpper(TablePrefix(pkg))
	for _, s := range split(f.body, dialect == Postgres) {
		for _, name := range touched(s.words) {
			bare := name
			if at := strings.LastIndexByte(bare, '.'); at >= 0 {
				bare = bare[at+1:]
			}
			if name == "q" || bare == "" {
				return fmt.Errorf("%w: %s/%s names a table or an index in quotes, which cannot be checked - write it bare, %s... [BORGO_E8050]", ErrSource, pkg, f.name, strings.ToLower(prefix))
			}
			if !strings.HasPrefix(bare, prefix) {
				return fmt.Errorf("%w: %s/%s touches %s in %q - a table or an index of the package %s is named %s... [BORGO_E8050]", ErrSource, pkg, f.name, strings.ToLower(bare), firstWords(s.words), pkg, strings.ToLower(prefix))
			}
		}
	}
	return nil
}

func firstWords(words []string) string {
	if len(words) > 6 {
		words = words[:6]
	}
	return strings.ToLower(strings.Join(words, " "))
}

// touched is the tables and indexes a statement creates, alters or drops, in
// upper case as the words are; "q" for a name written in quotes
func touched(words []string) []string {
	if len(words) < 3 {
		return nil
	}
	i := 1
	skip := func(any ...string) {
		for i < len(words) {
			found := false
			for _, w := range any {
				if words[i] == w {
					found = true
				}
			}
			if !found {
				return
			}
			i++
		}
	}
	name := func() string {
		skip("IF", "NOT", "EXISTS", "ONLY", "CONCURRENTLY")
		if i >= len(words) {
			return ""
		}
		w := words[i]
		if w == "Q" {
			return "q"
		}
		end := 0
		for end < len(w) && (wordByte(w[end]) || w[end] == '.') {
			end++
		}
		return w[:end]
	}
	switch words[0] {
	case "CREATE":
		skip("TEMP", "TEMPORARY", "UNLOGGED", "GLOBAL", "LOCAL", "UNIQUE", "VIRTUAL")
		if i >= len(words) {
			return nil
		}
		switch words[i] {
		case "TABLE":
			i++
			return []string{name()}
		case "INDEX":
			i++
			// create index on t (...): postgres names it after the table
			if i < len(words) && words[i] == "ON" {
				i++
				return []string{name()}
			}
			idx := name()
			i++
			for i < len(words) && words[i] != "ON" {
				i++
			}
			i++
			return []string{idx, name()}
		}
	case "ALTER", "DROP":
		if words[i] == "TABLE" || words[i] == "INDEX" {
			i++
			var out []string
			for {
				out = append(out, name())
				// drop table a, b
				if i < len(words) && strings.HasSuffix(words[i], ",") && i+1 < len(words) {
					i++
					continue
				}
				if i+1 < len(words) && words[i+1] == "," && i+2 < len(words) {
					i += 2
					continue
				}
				return out
			}
		}
	}
	return nil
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
		for _, s := range split(f.body, dialect == Postgres) {
			if len(s.words) < 3 || s.words[0] != "CREATE" {
				continue
			}
			for i, w := range s.words[:len(s.words)-1] {
				if w == "TABLE" {
					t := touched(s.words)
					if len(t) == 1 && t[0] != "q" && t[0] != "" && !seen[t[0]] {
						seen[t[0]] = true
						out = append(out, strings.ToLower(t[0]))
					}
					break
				}
				if i > 4 {
					break
				}
			}
		}
	}
	return out, nil
}
