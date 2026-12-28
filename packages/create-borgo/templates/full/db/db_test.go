package db

import (
	"bytes"
	"context"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// a test owns its database: a file in t.TempDir(), not :memory:, which is a
// database per connection of the pool

func TestOpenAppliesTheEmbeddedMigrations(t *testing.T) {
	if err := Open(context.Background(), filepath.Join(t.TempDir(), "app.db")); err != nil {
		t.Fatal(err)
	}
	defer DB.Close()
	for _, table := range []string{"users", "notes"} {
		var n int
		if err := DB.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&n); err != nil || n != 1 {
			t.Errorf("no %s table: %v", table, err)
		}
	}
}

// what the runner refuses of a file - a name with no place in the order, a
// BEGIN or COMMIT of its own - is refused here, before any database
func TestTheMigrationsAreFilesTheRunnerTakes(t *testing.T) {
	names, err := migrate.Names(mustSub(t), migrate.SQLite)
	if err != nil || len(names) == 0 {
		t.Fatalf("%v %v", names, err)
	}
}

func TestTheCommandSaysWhereEachMigrationStands(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	var out bytes.Buffer
	if code := Command(context.Background(), path, []string{"up"}, &out); code != 0 {
		t.Fatalf("up: %d %s", code, out.String())
	}
	out.Reset()
	if code := Command(context.Background(), path, []string{"status"}, &out); code != 0 || !strings.Contains(out.String(), "up to date") {
		t.Errorf("status: %d %s", code, out.String())
	}
}

func mustSub(t *testing.T) fs.FS {
	t.Helper()
	dir, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	return dir
}
