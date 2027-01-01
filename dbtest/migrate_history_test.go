package dbtest

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// docs/migrate.md, "From an older runner": the full template's table is read
// as it is, "the files and the table stay as they are". The template's runner
// (db/migrate.go before 1.4) ordered files by name and took two with one
// number - 0002_tags.sql and 0002_users.sql, as two branches merged leave
// them - and both are applied and recorded in such an app
func TestAnAppOfTheOldTemplateWithTwoFilesOfOneNumber(t *testing.T) {
	b := sqliteBackend
	db := b.open(t)
	if _, err := db.Exec(`create table schema_migrations (name text primary key, checksum text not null, applied_at timestamp not null default current_timestamp)`); err != nil {
		t.Fatal(err)
	}
	bodies := map[string]string{
		"0001_init.sql":  "create table a (id integer);",
		"0002_tags.sql":  "create table tags (id integer);",
		"0002_users.sql": "create table users (id integer);",
	}
	for name, body := range bodies {
		if _, err := db.Exec(body); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`insert into schema_migrations (name, checksum) values (?1, ?2)`, name, migrate.Checksum([]byte(body))); err != nil {
			t.Fatal(err)
		}
	}
	done, err := migrate.New(db, files(bodies), migrate.SQLite).Up(context.Background())
	if err != nil {
		t.Errorf("the app's own history, applied and unchanged, is refused at boot: %v", err)
	}
	if len(done) != 0 {
		t.Errorf("applied again: %s", strings.Join(done, ","))
	}
}

// and only such a history: a file that has not run and shares its number
// with another is refused as before, before anything is applied
func TestANewFileThatSharesANumberIsRefused(t *testing.T) {
	db := sqliteBackend.open(t)
	ctx := context.Background()
	first := map[string]string{"0001_init.sql": "create table a (id integer);", "0002_tags.sql": "create table tags (id integer);"}
	if _, err := migrate.New(db, files(first), migrate.SQLite).Up(ctx); err != nil {
		t.Fatal(err)
	}
	first["0002_users.sql"] = "create table users (id integer);"
	done, err := migrate.New(db, files(first), migrate.SQLite).Up(ctx)
	if !errors.Is(err, migrate.ErrName) || len(done) != 0 {
		t.Errorf("applied %v, err %v", done, err)
	}
	if _, err := db.Exec(`select 1 from users`); err == nil {
		t.Error("the file that shares a number ran")
	}
}
