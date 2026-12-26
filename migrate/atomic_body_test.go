package migrate

import (
	"errors"
	"testing"
)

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

// The fourth review's F-1, for the app's own files: a table with a column
// called function and one of the type atomic is no function with a body, and
// the commit after it is the runner's transaction ended half way
func TestATableWithTheWordsOfABodyIsNoBody(t *testing.T) {
	for _, body := range []string{
		"create table t(\n function int, begin atomic\n);\ncommit;\ncreate table u (id int);",
		"create table function (begin atomic);\ncommit;",
		"create temp table function (begin atomic);\nsavepoint do;\nrelease do;",
		"create index function on t (begin, atomic);\nend;",
	} {
		for _, dialect := range []Dialect{SQLite, Postgres} {
			if _, err := readOne(dialect, body); !errors.Is(err, ErrTransaction) {
				t.Errorf("%s %q: err = %v, want ErrTransaction", dialect, body, err)
			}
		}
	}
	// and a function is still one, with or replace too
	for _, body := range []string{
		"create or replace function add_one(n int) returns int language sql\nbegin atomic\n  select n + 1;\nend;",
		"create or replace procedure touch(i int) language sql\nbegin atomic\n  update a set n = n + 1 where id = i;\nend;",
	} {
		if _, err := readOne(Postgres, body); err != nil {
			t.Errorf("%q: %v", body, err)
		}
	}
}
