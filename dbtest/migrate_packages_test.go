package dbtest

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/migrate"
)

// The migrations of a package an app mounts, on both backends: applied after
// the app's own, recorded under the package's name in the app's table.

func TestAPackagesMigrationsAreRecordedUnderItsName(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		app := files(map[string]string{"0001_a.sql": "create table a (id integer);"})
		// a database the app alone migrated, as 1.7 left it
		if _, err := up(t, b, db, app); err != nil {
			t.Fatal(err)
		}
		m := migrate.New(db, app, b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			// the same number and the same file name as the app's first
			"0001_a.sql": "create table analytics_views (id integer);\ncreate index analytics_views_id on analytics_views (id);",
		})}}
		var out bytes.Buffer
		if code := m.Command(context.Background(), []string{"up", "--dry-run"}, &out); code != 0 || !strings.Contains(out.String(), "would apply analytics/0001_a.sql") {
			t.Fatalf("dry run: %d %q", code, out.String())
		}
		applied, err := m.Up(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if len(applied) != 1 || applied[0] != "analytics/0001_a.sql" {
			t.Fatalf("applied = %v", applied)
		}
		if got := tables(t, b, db); got != "a,analytics_views,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
		if again, err := m.Up(context.Background()); err != nil || len(again) != 0 {
			t.Fatalf("a second up: %v %v", again, err)
		}
		out.Reset()
		if code := m.Command(context.Background(), []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "applied   analytics/0001_a.sql") || !strings.Contains(out.String(), "applied   0001_a.sql") || !strings.Contains(out.String(), "packages: the check of a package's migrations is advisory, not a sandbox") {
			t.Fatalf("status: %d %q", code, out.String())
		}
		// the package taken out of main.go: its record and its table stay,
		// and the app migrates on
		alone := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);", "0002_b.sql": "create table b (id integer);"}), b.migrate)
		out.Reset()
		if code := alone.Command(context.Background(), []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "removed   analytics/0001_a.sql") {
			t.Fatalf("status without the package: %d %q", code, out.String())
		}
		if applied, err := alone.Up(context.Background()); err != nil || len(applied) != 1 {
			t.Fatalf("up without the package: %v %v", applied, err)
		}
		if got := tables(t, b, db); got != "a,analytics_views,b,schema_migrations" {
			t.Fatalf("tables = %s", got)
		}
	})
}

func TestAPackageThatReachesForAnAppsTableChangesNothing(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		m := migrate.New(db, files(map[string]string{"0001_a.sql": "create table a (id integer);"}), b.migrate)
		m.Sources = []migrate.Source{{Name: "analytics", FS: files(map[string]string{
			"0001_x.sql": "create table analytics_views (id integer);\ndrop table a;",
		})}}
		if _, err := m.Up(context.Background()); !errors.Is(err, migrate.ErrSource) || !strings.Contains(err.Error(), "BORGO_E9050") {
			t.Fatalf("err = %v", err)
		}
		// refused before anything ran: not even the app's own
		if got := tables(t, b, db); got != "" {
			t.Fatalf("tables = %s", got)
		}
	})
}
