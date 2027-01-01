package dbtest

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// An app may give its database one connection (examples/tasks does). The
// runner holds that one for the whole of Up; anything that then asks the pool
// for another waits for good. Every entry point, on a pool of one, each under
// a deadline of its own.
func TestEveryEntryPointReturnsOnAPoolOfOneConnection(t *testing.T) {
	within := func(t *testing.T, what string, fn func(ctx context.Context) error) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		done := make(chan error, 1)
		go func() { done <- fn(ctx) }()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("%s: %v", what, err)
			}
		case <-time.After(25 * time.Second):
			t.Fatalf("%s did not return in 25 seconds, 5 past its own deadline: it waits for a second connection", what)
		}
	}
	all := []migrate.Class{migrate.Destructive, migrate.Blocking, migrate.Incompatible, migrate.Unknown}
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		db.SetMaxOpenConns(1)
		fsys := files(map[string]string{"0001_a.sql": `create table ok1 (a integer);`})
		within(t, "up with no gate", func(ctx context.Context) error {
			_, err := migrate.New(db, fsys, b.migrate).Up(ctx)
			return err
		})
		fsys["0002_b.sql"] = fileOf(`create table ok2 (a integer);`)
		within(t, "plan with a gate", func(ctx context.Context) error {
			m := migrate.New(db, fsys, b.migrate)
			m.Gate = all
			_, err := m.Plan(ctx)
			return err
		})
		within(t, "check", func(ctx context.Context) error {
			_, err := migrate.New(db, fsys, b.migrate).Check(ctx, migrate.CheckOptions{})
			return err
		})
		within(t, "check with a trial", func(ctx context.Context) error {
			r, err := migrate.New(db, fsys, b.migrate).Check(ctx, migrate.CheckOptions{Try: migrate.TryAlways})
			if err == nil && r.Trial.State != migrate.TrialPassed {
				t.Errorf("the trial: %+v", r.Trial)
			}
			return err
		})
		within(t, "up with a gate", func(ctx context.Context) error {
			m := migrate.New(db, fsys, b.migrate)
			m.Gate = all
			_, err := m.Up(ctx)
			return err
		})
		fsys["0003_c.sql"] = fileOf("-- outside a transaction\ncreate table ok3 (a integer);")
		within(t, "up with a gate, a file outside a transaction", func(ctx context.Context) error {
			m := migrate.New(db, fsys, b.migrate)
			m.Gate = all
			_, err := m.Up(ctx)
			return err
		})
		within(t, "status", func(ctx context.Context) error {
			_, err := migrate.New(db, fsys, b.migrate).Status(ctx)
			return err
		})
		if b.name == "sqlite" {
			within(t, "backup", func(ctx context.Context) error {
				r, err := migrate.New(db, fsys, b.migrate).Backup(ctx, filepath.Join(t.TempDir(), "one.db"))
				if err == nil && !r.Verified {
					t.Errorf("the backup: %+v", r)
				}
				return err
			})
			// and on a pool of two with one in use: the backup wants a second
			// connection to hold the source still, and does without it
			// sooner than wait for it
			db.SetMaxOpenConns(2)
			busy, err := db.Conn(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			defer busy.Close()
			within(t, "backup on a pool of two, one in use", func(ctx context.Context) error {
				r, err := migrate.New(db, fsys, b.migrate).Backup(ctx, filepath.Join(t.TempDir(), "two.db"))
				if err == nil && (!r.Verified || r.Held) {
					t.Errorf("the backup: %+v", r)
				}
				return err
			})
		}
	})
	// postgres's backup, which holds a snapshot open while it reads more
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Logf("%s is not on PATH: the postgres backup is not tried on a pool of one", tool)
			return
		}
	}
	if os.Getenv("DATABASE_URL") == "" {
		return
	}
	source, sourceURL := ownDatabase(t, "one")
	_, scratchURL := ownDatabase(t, "onedst")
	source.SetMaxOpenConns(1)
	fsys := files(map[string]string{"0001_a.sql": `create table a (id serial primary key, name text); insert into a (name) values ('x');`})
	within(t, "up before the backup", func(ctx context.Context) error {
		_, err := migrate.New(source, fsys, migrate.Postgres).Up(ctx)
		return err
	})
	within(t, "the postgres backup", func(ctx context.Context) error {
		r, err := migrate.New(source, fsys, migrate.Postgres).BackupPostgres(ctx, filepath.Join(t.TempDir(), "one.dump"), migrate.PostgresBackup{Source: sourceURL, RestoreInto: scratchURL})
		if err == nil && !r.Verified {
			t.Errorf("the backup: %+v", r)
		}
		return err
	})
}
