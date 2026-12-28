package migrate_test

import (
	"fmt"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The order Up applies the files in, and what it refuses before it reads
// the database: a test of the app's own can hold its migrations to it.
func ExampleNames() {
	fsys := fstest.MapFS{
		"0001_init.sql":     {Data: []byte("create table notes (id integer primary key, body text);")},
		"0002_tags.sql":     {Data: []byte("alter table notes add column tags text;")},
		"10_notes_body.sql": {Data: []byte("drop index concurrently if exists notes_body;\ncreate index concurrently notes_body on notes (body);")},
		".DS_Store":         {Data: nil},
	}
	names, err := migrate.Names(fsys, migrate.Postgres)
	fmt.Println(names, err)

	fsys["0003_oops.sql"] = &fstest.MapFile{Data: []byte("create table a (id int);\ncommit;")}
	_, err = migrate.Names(fsys, migrate.Postgres)
	fmt.Println(err)
	// Output:
	// [0001_init.sql 0002_tags.sql 10_notes_body.sql] <nil>
	// migrate: the runner owns the transaction: 0003_oops.sql holds "COMMIT"
}
