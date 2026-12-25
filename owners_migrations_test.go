package borgo

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/migrate"
)

// The third review, T-5: the build hashed the directory of .sql files it
// found beside the package, and the boot kept whatever fs.FS the package
// handed to m.Migrations - another directory, files built in code - so the
// lock's count, tables and hash described files that are not the ones run.
// The digest of what was handed over is now compared with the build's.
func TestTheMigrationsAPackageHandsOverAreTheOnesTheBuildRead(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	read := fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\n")}}
	digest, err := migrate.Digest(read)
	if err != nil || !strings.HasPrefix(digest, "sha256:") {
		t.Fatalf("digest = %q, %v", digest, err)
	}
	// a checkout on windows and one on linux embed the same file
	if crlf, _ := migrate.Digest(fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\r\n")}}); crlf != digest {
		t.Fatalf("CRLF: %s, LF: %s", crlf, digest)
	}
	m := Under(prefix)
	m.Package(name)
	// built in code: one file, the same name, another text
	m.Migrations(fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\ncreate table " + name + "_more (id integer);\n")}})
	var others []MountedPackage
	for _, p := range MountedPackages() {
		if p.Name != name {
			others = append(others, p)
		}
	}
	set := func(p MountedPackage) {
		owners.mu.Lock()
		owners.expected = &expectedMounts{packages: append(append([]MountedPackage(nil), others...), p)}
		owners.mu.Unlock()
	}
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest})
	err = checkRegistrations("")
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") || !strings.Contains(err.Error(), name) {
		t.Fatalf("err = %v, want the refusal of migrations the build did not read", err)
	}
	// a generated file of before, which says migrations and no digest: built again, not taken on trust
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true})
	if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") {
		t.Fatalf("no digest in the generated list: err = %v", err)
	}
	// the files the build read
	mounts.mu.Lock()
	m.migrations = read
	mounts.mu.Unlock()
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest})
	if err := checkRegistrations(""); err != nil {
		t.Fatalf("the files the build read, and refused: %v", err)
	}
	// a file more, a file renamed: each is another digest
	for _, other := range []fstest.MapFS{
		{"0001_notes.sql": read["0001_notes.sql"], "0002_more.sql": {Data: []byte("create table " + name + "_more (id integer);\n")}},
		{"0001_other.sql": read["0001_notes.sql"]},
		{},
	} {
		mounts.mu.Lock()
		m.migrations = other
		mounts.mu.Unlock()
		if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") {
			t.Fatalf("%v: err = %v", other, err)
		}
	}
}

// The fourth review, G-1: that comparison is made at Serve, and the app
// migrates before it serves - `./app migrate up` never serves at all. The
// digest the build read goes with the source to the migrator, which holds
// it to the bytes it is about to send.
func TestTheBuildsDigestGoesWithTheSourceToTheMigrator(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	read := fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\n")}}
	digest, err := migrate.Digest(read)
	if err != nil {
		t.Fatal(err)
	}
	m := Under(prefix)
	m.Package(name)
	other := fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\ncreate table " + name + "_more (id integer);\n")}}
	m.Migrations(other)
	source := func() migrate.Source {
		t.Helper()
		for _, s := range PackageMigrations() {
			if s.Name == name {
				return s
			}
		}
		t.Fatal("the package is not among the sources")
		return migrate.Source{}
	}
	up := func(s migrate.Source) error {
		// Plan reads and checks every file, and stops before the database
		// when a package's is refused: the database is never asked
		db := sql.OpenDB(noDatabase{})
		defer db.Close()
		mg := &migrate.Migrator{DB: db, FS: fstest.MapFS{}, Dialect: migrate.SQLite, Sources: []migrate.Source{s}}
		_, err := mg.Plan(context.Background())
		return err
	}
	// no generated list: a test's binary, or a Source written by hand - not held
	if s := source(); s.Digest != "" {
		t.Fatalf("with no generated list the source says the digest %q", s.Digest)
	}
	// the list a build wrote: its digest goes with the source, and files
	// built in code are refused by the migrator, before Serve and without it
	owners.mu.Lock()
	owners.expected = &expectedMounts{packages: []MountedPackage{{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest}}}
	owners.mu.Unlock()
	s := source()
	if s.Digest != digest {
		t.Fatalf("the source says %q, and the build read %s", s.Digest, digest)
	}
	if err := up(s); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9077]") || !strings.Contains(err.Error(), name) {
		t.Fatalf("files built in code: err = %v, want BORGO_E9077 from the migrator", err)
	}
	// a second generated file linked in names the package: the same
	owners.mu.Lock()
	owners.expected = &expectedMounts{}
	owners.alsoExpected = []expectedMounts{{packages: []MountedPackage{{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest}}}}
	owners.mu.Unlock()
	if s := source(); s.Digest != digest {
		t.Fatalf("a second generated list: the source says %q", s.Digest)
	}
	// a list that does not name the package, or names it with no digest:
	// the build read no such files, and none runs
	for _, listed := range [][]MountedPackage{nil, {{Name: name, Prefix: prefix, Migrations: true}}, {{Name: name, Prefix: prefix}}} {
		owners.mu.Lock()
		owners.expected, owners.alsoExpected = &expectedMounts{packages: listed}, nil
		owners.mu.Unlock()
		s := source()
		if s.Digest == "" || s.Digest == digest {
			t.Fatalf("%v: the source says the digest %q", listed, s.Digest)
		}
		if err := up(s); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9077]") {
			t.Fatalf("%v: err = %v, want BORGO_E9077", listed, err)
		}
	}
}

// noDatabase is a database nothing may reach
type noDatabase struct{}

func (noDatabase) Connect(context.Context) (driver.Conn, error) {
	return nil, errors.New("the database was asked")
}
func (noDatabase) Driver() driver.Driver { return nil }

// shopBinary builds an app of the module named, from files, with borgo
// replaced by this tree and nothing resolved from the network, and returns
// how to run it: what the binary said, with env added to the environment
func shopBinary(t *testing.T, module string, files map[string]string) func(env ...string) string {
	t.Helper()
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	write := func(path, text string) {
		t.Helper()
		full := filepath.Join(dir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mod, err := os.ReadFile(filepath.Join(root, "go.mod"))
	if err != nil {
		t.Fatal(err)
	}
	sum, _ := os.ReadFile(filepath.Join(root, "go.sum"))
	// borgo's own requirements, so that nothing is resolved from the network
	var requires []string
	goVersion := "1.24"
	for _, line := range strings.Split(strings.ReplaceAll(string(mod), "\r\n", "\n"), "\n") {
		f := strings.Fields(line)
		switch {
		case len(f) == 2 && f[0] == "go":
			goVersion = f[1]
		case len(f) >= 2 && strings.Contains(f[0], ".") && strings.HasPrefix(f[1], "v"):
			requires = append(requires, "\t"+f[0]+" "+f[1])
		case len(f) >= 3 && f[0] == "require" && strings.HasPrefix(f[2], "v"):
			requires = append(requires, "\t"+f[1]+" "+f[2])
		}
	}
	write("go.mod", "module "+module+"\n\ngo "+goVersion+"\n\nrequire (\n\t"+borgoImport+" v0.0.0\n"+strings.Join(requires, "\n")+"\n)\n\nreplace "+borgoImport+" => "+filepath.ToSlash(root)+"\n")
	write("go.sum", string(sum))
	for path, text := range files {
		write(path, strings.ReplaceAll(strings.ReplaceAll(text, "BORGO", borgoImport), "MODULE", module))
	}
	bin := filepath.Join(dir, "shop.exe")
	build := exec.Command("go", "build", "-o", bin, ".")
	build.Dir = dir
	build.Env = append(os.Environ(), "GOFLAGS=-mod=mod", "GOPROXY=off", "GOWORK=off")
	if out, err := build.CombinedOutput(); err != nil {
		t.Skipf("the fixture does not build here (no network, or a module missing from the cache): %v\n%s", err, out)
	}
	return func(env ...string) string {
		cmd := exec.Command(bin)
		cmd.Dir = dir
		// the loopback and a port of the system's choosing, should it get as far as listening
		cmd.Env = append(append(os.Environ(), "BORGO_HOST=127.0.0.1", "API_PORT=0", "PORT=0", "SESSION_SECRET="+strings.Repeat("s", 40)), env...)
		out, _ := cmd.CombinedOutput()
		return string(out)
	}
}

const shopKit = `package kit

import (
	"embed"
	"io/fs"
	"os"
	"testing/fstest"

	"BORGO"
)

//go:embed migrations/*.sql
var embedded embed.FS

func Mount(m *borgo.Mounter) {
	m.Package("kit")
	files, _ := fs.Sub(embedded, "migrations")
	if os.Getenv("KIT_OTHER") == "1" {
		files = fstest.MapFS{"0001_notes.sql": {Data: []byte("create table kit_notes (id integer);\ncreate table kit_more (id integer);\n")}}
	}
	m.Migrations(files)
}
`

const shopMain = `package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"BORGO"
	IMPORTS
)

func main() {
	kit.Mount(borgo.Under("/api/kit"))
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err := borgo.ServeContext(ctx)
	fmt.Println("serve:", err)
	if err != nil {
		os.Exit(3)
	}
}
`

// The same in a binary of its own, through Serve: an app that mounts a
// package of its module, with the generated list a build would have written
// for the directory the package embeds. Handed those files the app gets past
// the check; handed files built in code, it does not start.
func TestABinaryWhosePackageHandsOverOtherMigrationsDoesNotServe(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	const sql = "create table kit_notes (id integer);\n"
	digest, err := migrate.Digest(fstest.MapFS{"0001_notes.sql": {Data: []byte(sql)}})
	if err != nil {
		t.Fatal(err)
	}
	run := shopBinary(t, "example.com/shop", map[string]string{
		"kit/migrations/0001_notes.sql": sql,
		"kit/kit.go":                    shopKit,
		// as borgogen writes it for this app
		"api/borgo.gen.go": "package api\n\nimport \"BORGO\"\n\nfunc init() {\n\tborgo.ExpectMounted(\"MODULE\",\n\t\tborgo.MountedPackage{Name: \"kit\", Prefix: \"/api/kit\", Import: \"MODULE/kit\", Migrations: true, MigrationsHash: \"" + digest + "\"},\n\t)\n}\n",
		"main.go":          strings.ReplaceAll(shopMain, "IMPORTS", "_ \"MODULE/api\"\n\t\"MODULE/kit\""),
	})
	if out := run("KIT_OTHER=1"); !strings.Contains(out, "[BORGO_E9077]") || !strings.Contains(out, "kit") {
		t.Errorf("files built in code: the binary said\n%s\nwant BORGO_E9077", out)
	}
	// the embedded directory the build read: not refused for its migrations, nor for its mounting
	if out := run("KIT_OTHER=0"); strings.Contains(out, "BORGO_E9077") || strings.Contains(out, "BORGO_E906") {
		t.Errorf("the files the build read: the binary said\n%s", out)
	}
}

// The third review, T-8: a binary was a test's when the path of its main
// package ended in ".test" - and shop.test is a name people give a local
// module. Such an app, mounting a package with no generated list, started.
func TestAnAppWhoseModuleIsNamedLikeATestIsNotATest(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	run := shopBinary(t, "shop.test", map[string]string{
		"kit/migrations/0001_notes.sql": "create table kit_notes (id integer);\n",
		"kit/kit.go":                    shopKit,
		// no api/borgo.gen.go: the mounting was read by no build
		"main.go": strings.ReplaceAll(shopMain, "IMPORTS", "\"MODULE/kit\""),
	})
	if out := run(); !strings.Contains(out, "[BORGO_E9068]") || !strings.Contains(out, "kit") {
		t.Errorf("a mount the build did not read, in the module shop.test: the binary said\n%s\nwant BORGO_E9068", out)
	}
}

// an allowance names a module, and on the hosts where a module is
// host/owner/repository an owner alone is every repository of theirs
func TestAnAllowanceOnAForgeNamesARepository(t *testing.T) {
	freshOwners(t)
	for _, wide := range []string{"github.com/acme", "gitlab.com/group", "bitbucket.org/team", "codeberg.org/someone", "gitea.com/org", "git.sr.ht/~user"} {
		if msg := panicOf(func() { AllowRegistrations(wide) }); !strings.Contains(msg, "[BORGO_E9069]") || !strings.Contains(msg, "repositor") {
			t.Errorf("AllowRegistrations(%q): panic = %q, want a refusal that asks for the repository", wide, msg)
		}
	}
	AllowRegistrations("github.com/acme/health", "gitlab.com/group/sub/project", "gopkg.in/yaml.v3", "example.com/dep", "go.uber.org/zap", "git.sr.ht/~user/repo")
}
