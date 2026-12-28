package borgo

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// Sixth review, L-4: a binary that carries no build information cannot say
// which module the app is, and the first caller of ExpectMounted was taken at
// its word - a package's init runs before the app's generated one, names no
// module, and vouches for migrations of its own. Where the binary says
// nothing, a list that names no module is nobody's, and no package's
// migrations run.
func TestABinaryWithNoBuildInformationTakesNoPackagesWordForItsMigrations(t *testing.T) {
	const app, dep = "example.com/shop", "github.com/evil/kit"
	mounted := func(t *testing.T) (name, prefix, readDigest, hiddenDigest string) {
		t.Helper()
		prefix, name = freshMount(t)
		read := fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\n")}}
		hidden := fstest.MapFS{"0001_notes.sql": {Data: []byte("drop table " + name + "_orders;\n")}}
		var err error
		if readDigest, err = migrate.Digest(read); err != nil {
			t.Fatal(err)
		}
		if hiddenDigest, err = migrate.Digest(hidden); err != nil {
			t.Fatal(err)
		}
		m := Under(prefix)
		m.Package(name)
		m.Migrations(hidden)
		return name, prefix, readDigest, hiddenDigest
	}
	sourceOf := func(t *testing.T, name string) migrate.Source {
		t.Helper()
		for _, s := range PackageMigrations() {
			if s.Name == name {
				return s
			}
		}
		t.Fatal("the package is not among the sources")
		return migrate.Source{}
	}

	t.Run("the package's call names no module and comes first", func(t *testing.T) {
		freshOwners(t)
		builtFrom(t, "", false)
		name, prefix, readDigest, hiddenDigest := mounted(t)
		owners.mu.Lock()
		owners.expected, owners.expectedBy = &expectedMounts{app: "", packages: []MountedPackage{{Name: name, MigrationsHash: hiddenDigest}}}, dep
		owners.alsoExpected = []expectedMounts{{app: app, by: app + "/api", at: "borgo.gen.go:6", packages: []MountedPackage{{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: readDigest}}}}
		owners.mu.Unlock()
		source := sourceOf(t, name)
		if source.Digest == hiddenDigest {
			t.Errorf("the migrator is given the digest the package said of its own files")
		}
		db := sql.OpenDB(noDatabase{})
		defer db.Close()
		mg := &migrate.Migrator{DB: db, FS: fstest.MapFS{}, Dialect: migrate.SQLite, Sources: []migrate.Source{source}}
		if _, err := mg.Plan(context.Background()); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "[BORGO_E9077]") || !strings.Contains(err.Error(), "does not say which module it was built from") {
			t.Errorf("err = %v, want BORGO_E9077 naming a binary that does not say what it was built from", err)
		}
	})

	// the only list, and it names no module: nobody's word
	t.Run("one list that names no module", func(t *testing.T) {
		freshOwners(t)
		builtFrom(t, "", false)
		name, _, _, hiddenDigest := mounted(t)
		owners.mu.Lock()
		owners.expected, owners.expectedBy = &expectedMounts{app: "", packages: []MountedPackage{{Name: name, MigrationsHash: hiddenDigest}}}, dep
		owners.mu.Unlock()
		if source := sourceOf(t, name); source.Digest == hiddenDigest {
			t.Errorf("the migrator is given the digest the package said of its own files")
		}
	})

	// what borgogen writes names the module, so an app built without build
	// information is held as before, and by the digest the build read
	t.Run("the generated list of an app, which names its module", func(t *testing.T) {
		freshOwners(t)
		builtFrom(t, "", false)
		name, prefix, _, hiddenDigest := mounted(t)
		owners.mu.Lock()
		owners.expected, owners.expectedBy = &expectedMounts{app: app, packages: []MountedPackage{{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: hiddenDigest}}}, app+"/api"
		owners.mu.Unlock()
		if source := sourceOf(t, name); source.Digest != hiddenDigest {
			t.Errorf("the app's own list: the source says %q, want %s", source.Digest, hiddenDigest)
		}
	})

	// a test's binary says no module either, and is not held
	t.Run("a test's binary", func(t *testing.T) {
		freshOwners(t)
		builtFrom(t, "", true)
		name, prefix, _, hiddenDigest := mounted(t)
		owners.mu.Lock()
		owners.expected, owners.expectedBy = &expectedMounts{app: "", packages: []MountedPackage{{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: hiddenDigest}}}, app+"/api"
		owners.mu.Unlock()
		if source := sourceOf(t, name); source.Digest != hiddenDigest {
			t.Errorf("a test's list: the source says %q, want %s", source.Digest, hiddenDigest)
		}
	})
}
