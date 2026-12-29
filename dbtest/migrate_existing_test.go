package dbtest

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// R5 of the third review: the gate reads the migration, not the code the
// database already holds. A trigger or a rule on a table a pending file
// writes to runs when the file does, and nobody read it: check, with a
// database, names each one.
func TestCheckNamesTheTriggersAndRulesOnTheTablesAFileWritesTo(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		setup := `create table watched (a integer); create table plain (a integer); create table log (a integer);`
		if b.name == "postgres" {
			setup += `create function wipes() returns trigger language plpgsql as $$ begin delete from log; return new; end $$;
				create trigger watched_wipes after insert on watched for each row execute function wipes();
				create rule watched_rule as on update to watched do also delete from log;
				create table "Quoted" (a integer); create trigger quoted_wipes after insert on "Quoted" for each row execute function wipes();`
		} else {
			setup += `create trigger watched_wipes after insert on watched begin delete from log; end;`
		}
		if _, err := db.Exec(setup); err != nil {
			t.Fatal(err)
		}
		fsys := files(map[string]string{
			"0001_a.sql": "insert into plain values (1);\nINSERT INTO Watched (a) VALUES (1);\nupdate only watched set a = 2 where a = 1;",
			"0002_b.sql": `delete from plain where a = 1; create table other (a integer); insert into other values (1);`,
		})
		m := migrate.New(db, fsys, b.migrate)
		report, err := m.Check(context.Background(), migrate.CheckOptions{Try: migrate.TryNever})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, e := range report.Existing {
			got = append(got, e.File+" "+e.Table+" "+e.Kind+" "+e.Name)
		}
		want := "0001_a.sql watched trigger watched_wipes"
		if b.name == "postgres" {
			want = "0001_a.sql watched rule watched_rule, " + want
		}
		if strings.Join(got, ", ") != want {
			t.Errorf("existing: %q, want %q", strings.Join(got, ", "), want)
		}
		// and the command says it, as a note: no gate stops on it
		var out bytes.Buffer
		if code := m.Command(context.Background(), []string{"check", "--no-try", "--fail-on", "destructive,blocking,incompatible,unknown"}, &out); code != 0 {
			t.Errorf("check exits %d: %s", code, out.String())
		}
		if !strings.Contains(out.String(), "watched_wipes") || !strings.Contains(out.String(), "was not read") {
			t.Errorf("check does not name the trigger:\n%s", out.String())
		}
		// offline nothing is asked, and the report says so
		report, err = m.Check(context.Background(), migrate.CheckOptions{Offline: true})
		if err != nil || len(report.Existing) != 0 {
			t.Errorf("offline: %v %+v", err, report.Existing)
		}
	})
}
