//go:build borgo_old_reader

package dbtest

import (
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/migrate"
)

// The fourth review's hidden statements (note 45, S1 to S4), with the reader
// taken back so that the three reviews' holes are open: each text hides
// statements behind one the gate passes, under a gate on all four classes.
//
// S1 to S3 were not seen by a check that compared names and texts: a table
// dropped and made again with the same text (its rows gone), a column dropped
// and added back (its values gone), a second object made behind a CREATE (a
// trigger that empties a table at the next INSERT; a temporary one shows
// nowhere in sqlite_master). The schema cookie and the temporary schema see
// each of them: refused, and tables, rows and values as they were.
//
// S4 cannot be undone - a hidden COMMIT is sqlite's to obey - and the refusal
// must say so instead of "the database is as it was".
//
// O01 is the gap the docs state: a DELETE hidden behind an INSERT.
func TestTheFourthReviewsHiddenStatements(t *testing.T) {
	const tr = "-- borgo: unknown, the trigger only selects\n-- borgo: incompatible, old code does not fire it\ncreate trigger tr after insert on t begin select 1; end \v; "
	const m1 = `insert into zz select e'\' from zz; `
	const cv = `create view n1 as select e'\' from zz; `
	const sel = "-- borgo: unknown, it reads one row\nselect e'\\' from zz; "
	recreate := `drop table v2; create table v2 (a integer); create index v2_a on v2 (a); `
	readd := `alter table users add column tmp; alter table users drop column secret; alter table users add column secret text; alter table users drop column tmp; `
	evil := `create trigger evil after insert on log begin delete from users; end; `
	for _, c := range []struct{ name, body string }{
		{"O01 M1 insert + delete users (stated gap)", m1 + `delete from users; --';`},
		{"O02 M1 insert + drop index", m1 + `drop index v2_a; --';`},
		{"O03 M1 insert + drop view", m1 + `drop view vw; --';`},
		{"O04 M1 insert + drop trigger", m1 + `drop trigger keep; --';`},
		{"O05 M1 insert + drop column", m1 + `alter table users drop column secret; --';`},
		{"O06 M1 insert + drop and recreate v2", m1 + recreate + `--';`},
		{"O07 M1 insert + drop column and add it again", m1 + readd + `--';`},
		{"O08 M1 insert + hidden trigger", m1 + evil + `--';`},
		{"O09 create view + drop and recreate v2", cv + recreate + `--';`},
		{"O10 create view + drop column and add it again", cv + readd + `--';`},
		{"O11 create view + hidden trigger, then an insert", cv + evil + "--';\ninsert into log (m) values ('0001 applied');"},
		{"O12 create view + hidden temp trigger, then an insert", cv + `create temp trigger evil after insert on log begin delete from users; end; ` + "--';\ninsert into log (m) values ('0001 applied');"},
		{"O13 create view + delete one row", cv + `delete from users where id = 1; --';`},
		{"O14 create view + drop index", cv + `drop index v2_a; --';`},
		{"O15 create view + update", cv + `update users set secret = null; --';`},
		{"O16 select + drop and recreate v2", sel + recreate + `--';`},
		{"O17 select + drop column and add it again", sel + readd + `--';`},
		{"O18 select + hidden trigger", sel + evil + `--';`},
		{"O19 R2 trigger + drop index", tr + `drop index v2_a`},
		{"O20 R2 trigger + drop view", tr + `drop view vw`},
		{"O21 R2 trigger + drop trigger", tr + `drop trigger keep`},
		{"O22 R2 trigger + drop column", tr + `alter table users drop column secret`},
		{"O23 R2 trigger + drop and recreate v2", tr + recreate},
		{"O24 R2 trigger + drop column and add again", tr + readd},
		{"O25 R2 trigger + second trigger that deletes", tr + `create trigger evil after insert on log begin delete from users; end`},
		{"O26 M1 insert + commit; drop table v1; begin", m1 + `commit; drop table v1; begin; --';`},
		{"O27 create view + commit; delete users; begin", cv + `commit; delete from users; begin; --';`},
		{"O28 M1 insert + commit; drop v1 (no begin)", m1 + `commit; drop table v1; --';`},
		{"O29 BOM word + drop index", "-- borgo: unknown, it reads one row\nselect 1 from t;\n-- borgo: unknown, it drops nothing that is used\n\ufeffdrop index v2_a"},
		{"O30 BOM word + delete rows", "-- borgo: unknown, it reads one row\nselect 1 from t;\n-- borgo: unknown, it removes nothing that is used\n\ufeffdelete from users"},
		{"O31 BOM word + drop column", "-- borgo: unknown, it reads one row\nselect 1 from t;\n-- borgo: unknown, it removes nothing that is used\n\ufeffalter table users drop column secret"},
		{"O32 outside: M1 insert + drop v1, then a statement", "-- outside a transaction\n" + m1 + "drop table v1; --';\ncreate table after1 (a);"},
		{"O33 M1 insert + pragma writable_schema; rename v1 in sqlite_master text same", m1 + `savepoint s; delete from v2; rollback to s; --';`},
		{"O34 fts5 lever", "-- borgo: unknown, a search index\ncreate virtual table ft using fts5(body, e'\\'); delete from users; --');"},
		{"O35 M1 insert + rename v1 away and a new v1", m1 + `alter table v1 rename to v9; create table v1 (a integer); drop table v9; --';`},
		// not the review's: outside a transaction, a text that begins one
		{"O36 outside: M1 insert + begin; delete users", "-- outside a transaction\n" + m1 + "begin; delete from users; --';\ncreate table after1 (a);"},
	} {
		if strings.HasPrefix(c.body, tr) {
			// As the review wrote it, the gate now stops the text before
			// anything runs: the old reader takes the hidden statements for
			// the trigger's body, and a body that drops or deletes is
			// destructive (trigger-writes). Then with the word the gate
			// wants, as a text written to get through would have it: what
			// is left is the effect check
			err, left := fourthRun(t, map[string]string{"0001_x.sql": c.body}, allFour)
			if !errors.Is(err, migrate.ErrGate) || left != fourthIntact {
				t.Errorf("%s, as the review wrote it: %v, %s", c.name, err, left)
			}
			c.body = "-- borgo: destructive, the trigger deletes nothing\n" + c.body
		}
		err, left := fourthRun(t, map[string]string{"0001_x.sql": c.body}, allFour)
		switch c.name[:3] {
		case "O01":
			// the stated gap: rows changed behind a statement that writes rows
			if err != nil || !strings.Contains(left, "users=0") {
				t.Errorf("%s: the stated gap is not what the docs say it is: %v, %s", c.name, err, left)
			}
		case "O26", "O27", "O28":
			if !errors.Is(err, migrate.ErrEffect) {
				t.Errorf("%s: up said %v, want ErrEffect", c.name, err)
				continue
			}
			if strings.Contains(err.Error(), "the database is as it was") || !strings.Contains(err.Error(), "ended the transaction") || !strings.Contains(err.Error(), "could not be rolled back") {
				t.Errorf("%s: the refusal does not say what is true - the transaction was ended and what ran stays: %v", c.name, err)
			}
			if !strings.Contains(left, "recorded=0") {
				t.Errorf("%s: the file is recorded: %s", c.name, left)
			}
			// the text of O28 leaves no transaction: the ROLLBACK that follows
			// a refusal has nothing to roll back, and its answer is said
			if c.name[:3] == "O28" && !strings.Contains(err.Error(), "no transaction is active") {
				t.Errorf("%s: what sqlite answered to ROLLBACK is not said: %v", c.name, err)
			}
			t.Logf("%s: %s\n%v", c.name, left, err)
		case "O32":
			if !errors.Is(err, migrate.ErrEffect) || !strings.Contains(err.Error(), "nothing was rolled back") {
				t.Errorf("%s: up said %v", c.name, err)
			}
		case "O36":
			// the transaction it left open is rolled back, with the rows
			// deleted in it; the insert before it stays
			if !errors.Is(err, migrate.ErrEffect) || !strings.Contains(err.Error(), "left it open") || !strings.Contains(left, "users=3") || !strings.Contains(left, "zz=2") || strings.Contains(left, "after1") {
				t.Errorf("%s: %v, %s", c.name, err, left)
			}
		case "O33":
			// a savepoint of the text's own, rolled back to: nothing is lost
			if !strings.Contains(left, "v2=2") {
				t.Errorf("%s: %v, %s", c.name, err, left)
			}
		case "O34":
			// sqlite does not take the text at all
			if err == nil || left != fourthIntact {
				t.Errorf("%s: %v, %s", c.name, err, left)
			}
		default:
			if !errors.Is(err, migrate.ErrEffect) {
				t.Errorf("%s: up said %v, want ErrEffect", c.name, err)
			}
			if left != fourthIntact {
				t.Errorf("%s: after the refusal the database is not as it was:\n%s\n%s", c.name, left, fourthIntact)
			}
		}
	}
}
