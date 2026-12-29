//go:build borgo_old_reader

package dbtest

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The proof that postgres's refusal does not lean on the reader. This file
// is built with the reader taken back to where it was before the two reviews
// (the tag borgo_old_reader, migrate/reader_old.go): every text here is one
// the old reader read as fewer statements than postgres runs, and each once
// dropped a table nobody had read a DROP of. No gate is set. The runner sends
// what the reader read as one statement, postgres finds a second command in
// it and refuses it: Up fails with ErrSeveral, and every table is still there.
//
//	go test -tags borgo_old_reader -run TestPostgresRefusesWhatTheOldReaderDidNotRead .
func TestPostgresRefusesWhatTheOldReaderDidNotRead(t *testing.T) {
	texts := []string{
		// note 39
		`create function f9() returns void language sql begin atomic end; drop table v1; drop table v2`,
		"create procedure p8() language sql begin atomic\nend\n; drop table v1",
		`create procedure p9() language sql begin atomic end; delete from v1; truncate v2; drop table v3`,
		"insert into t (e) values (e'a'\n'b\\'') ; drop table v1; insert into t (e) values ('')",
		"insert into t (e) values (e'a' -- c\n'b\\''); drop table v1; insert into t (e) values ('')",
		`insert into t (e) values (a$e'\'); drop table v1; --');`,
		"select \u00e9e'\\'; drop table v1; --';",
		// note 33, and the two the differential test found then
		`create table begin (a int); create trigger tr after insert on begin for each row execute function nothing(); drop table v1; select 1; drop table v2`,
		`create function f2( begin atomic ) returns int language sql return 1; drop table v1; select 1; drop table v2`,
	}
	for i, text := range texts {
		// the old reader does read these as fewer statements: no DROP is read
		if read := dropsRead(text, migrate.Postgres); len(read) != 0 {
			t.Errorf("%d: this build's reader reads the DROP of %v: it is not the old reader, and the test proves nothing", i, namesOf(read))
			continue
		}
		db := postgresBackend.open(t)
		setup := `create table t (a integer, e text); create domain atomic as integer; create domain a$e as text; create domain ` + "\u00e9e" + ` as text; create function nothing() returns trigger language plpgsql as $$ begin return new; end $$;`
		for v := 1; v <= 3; v++ {
			setup += fmt.Sprintf(` create table v%d (a integer); insert into v%d values (1);`, v, v)
		}
		if _, err := db.Exec(setup); err != nil {
			t.Fatal(err)
		}
		m := &migrate.Migrator{DB: db, FS: files(map[string]string{"0001_x.sql": text}), Dialect: migrate.Postgres}
		_, err := m.Up(context.Background())
		if !errors.Is(err, migrate.ErrSeveral) {
			t.Errorf("%d %q: up said %v, want ErrSeveral", i, text, err)
		}
		for v := 1; v <= 3; v++ {
			var n int
			if qerr := db.QueryRow(fmt.Sprintf(`select count(*) from v%d`, v)).Scan(&n); qerr != nil || n != 1 {
				t.Errorf("%d %q: v%d is gone or empty (%v)", i, text, v, qerr)
			}
		}
		db.Close()
	}
}
