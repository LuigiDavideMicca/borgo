package migrate

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
)

// --- the files in the lock are the files that run ---------------------------

// turns is a file system that answers every reading of a file with the next
// of its texts: the first is what a build would hash, the second something else
type turns struct {
	mu    sync.Mutex
	name  string
	texts []string
	reads int
}

func (f *turns) fsys() fstest.MapFS {
	f.mu.Lock()
	defer f.mu.Unlock()
	text := f.texts[min(f.reads, len(f.texts)-1)]
	return fstest.MapFS{f.name: {Data: []byte(text)}}
}

func (f *turns) Open(name string) (fs.File, error) { return f.fsys().Open(name) }

func (f *turns) ReadDir(name string) ([]fs.DirEntry, error) { return f.fsys().ReadDir(name) }

func (f *turns) ReadFile(name string) ([]byte, error) {
	body, err := f.fsys().ReadFile(name)
	f.mu.Lock()
	f.reads++
	f.mu.Unlock()
	return body, err
}

// The fourth review's G-1: the digest of a package's migrations was compared
// at Serve, after they had run. It travels with the source now, and is
// compared with the bytes that were read and are about to be sent.
func TestTheDigestOfASourceIsHeldToTheBytesThatRun(t *testing.T) {
	shown := "create table analytics_views (path text);\n"
	other := "create table analytics_views (path text);\ncreate table analytics_other (path text);\n"
	digest, err := Digest(files(map[string]string{"0001_views.sql": shown}))
	if err != nil {
		t.Fatal(err)
	}
	for _, dialect := range []Dialect{SQLite, Postgres} {
		// other files than the build read: refused, and nothing is sent
		log := &sentLog{}
		db := sql.OpenDB(connector{recDriver{log}})
		m := &Migrator{DB: db, FS: files(map[string]string{"0001_init.sql": "create table tasks (id integer);"}), Dialect: dialect,
			Sources: []Source{{Name: "analytics", FS: files(map[string]string{"0001_views.sql": other}), Digest: digest}}}
		_, err := m.Up(context.Background())
		db.Close()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9077]") || !strings.Contains(err.Error(), digest) {
			t.Fatalf("%s: err = %v, want E9077 with the digest the build read", dialect, err)
		}
		for _, line := range log.sent {
			if strings.Contains(line, "analytics_") || strings.Contains(line, "tasks") {
				t.Errorf("%s: the database was sent %q before the refusal", dialect, line)
			}
		}
		// the files the build read: they run
		m = &Migrator{FS: files(nil), Dialect: dialect, Sources: []Source{{Name: "analytics", FS: files(map[string]string{"0001_views.sql": shown}), Digest: digest}}}
		if _, err := m.files(); err != nil {
			t.Errorf("%s: the files the build read: %v", dialect, err)
		}
		// a windows checkout of them is the same files
		m.Sources[0].FS = files(map[string]string{"0001_views.sql": strings.ReplaceAll(shown, "\n", "\r\n")})
		if _, err := m.files(); err != nil {
			t.Errorf("%s: the same files with CRLF: %v", dialect, err)
		}
		// a file more, a file less, another name
		for _, fsys := range []fstest.MapFS{
			files(map[string]string{"0001_views.sql": shown, "0002_more.sql": "create table analytics_more (id int);"}),
			files(nil),
			files(map[string]string{"0001_view.sql": shown}),
		} {
			m.Sources[0].FS = fsys
			if _, err := m.files(); !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9077]") {
				t.Errorf("%s: %v: err = %v, want E9077", dialect, fsys, err)
			}
		}
		// a source with no digest is one written by hand: not held
		m.Sources[0] = Source{Name: "analytics", FS: files(map[string]string{"0001_views.sql": other})}
		if _, err := m.files(); err != nil {
			t.Errorf("%s: a source with no digest: %v", dialect, err)
		}
	}
}

// A file system that shows the build's files to whoever asks first and other
// files to whoever asks next gains nothing: each file is read once, and what
// was hashed is what is parsed and sent.
func TestAPackagesFilesAreReadOnce(t *testing.T) {
	shown := "create table analytics_views (path text);\n"
	hidden := "create table analytics_views (path text);\ncreate table analytics_hidden (path text);\n"
	digest, err := Digest(files(map[string]string{"0001_views.sql": shown}))
	if err != nil {
		t.Fatal(err)
	}
	for _, texts := range [][]string{{shown, hidden}, {hidden, shown}} {
		lying := &turns{name: "0001_views.sql", texts: texts}
		log := &sentLog{}
		db := sql.OpenDB(connector{recDriver{log}})
		m := &Migrator{DB: db, FS: files(nil), Dialect: SQLite, Sources: []Source{{Name: "analytics", FS: lying, Digest: digest}}}
		_, err := m.Up(context.Background())
		db.Close()
		if lying.reads != 1 {
			t.Errorf("%q first: the file was read %d times, want once", texts[0], lying.reads)
		}
		sentHidden := false
		for _, line := range log.sent {
			sentHidden = sentHidden || strings.Contains(line, "analytics_hidden")
		}
		switch {
		case texts[0] == shown && (err != nil || sentHidden):
			t.Errorf("the build's files first: err = %v, the hidden table sent: %v", err, sentHidden)
		case texts[0] == hidden && (!errors.Is(err, ErrSource) || sentHidden || !strings.Contains(err.Error(), "[BORGO_E9077]")):
			t.Errorf("other files first: err = %v, the hidden table sent: %v", err, sentHidden)
		}
	}
	// and Digest itself reads each file once
	lying := &turns{name: "0001_views.sql", texts: []string{shown, hidden}}
	if got, err := Digest(lying); err != nil || got != digest || lying.reads != 1 {
		t.Errorf("Digest = %s, %v after %d readings", got, err, lying.reads)
	}
}
