package migrate

import "testing"

// postgres 14's sql-standard body: BEGIN ATOMIC ... END holds semicolons of its
// own and is no transaction, as a trigger's BEGIN ... END is not
func TestAFunctionWithAnAtomicBodyIsNoTransaction(t *testing.T) {
	for _, body := range []string{
		"create function add_one(n int) returns int language sql\nbegin atomic\n  select n + 1;\nend;",
		"create procedure touch(i int) language sql\nbegin atomic\n  update a set n = n + 1 where id = i;\n  insert into log (id) values (i);\nend;",
	} {
		if _, err := Names(files(map[string]string{"0001_a.sql": body}), Postgres); err != nil {
			t.Errorf("%q: %v", body, err)
		}
	}
}
