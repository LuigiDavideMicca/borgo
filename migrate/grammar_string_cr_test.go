package migrate

import (
	"errors"
	"strings"
	"testing"
)

// Sixth review, L-3: a carriage return before a line feed is white space
// between tokens and in a comment, where it never reaches the database; in a
// string it does, and the digest reads CRLF as LF - so two files that store
// two different values had one digest. Inside a string it is refused.
func TestACarriageReturnInsideAStringIsRefused(t *testing.T) {
	for _, dialect := range []Dialect{SQLite, Postgres} {
		_, err := oneFile(dialect, "audit", "create table audit_x (id int, x text default 'a\r\nb');").files()
		if !errors.Is(err, ErrSource) || !strings.Contains(err.Error(), "holds a carriage return in a string") {
			t.Errorf("%s: CRLF in a string: err = %v, want the refusal of a carriage return in a string", dialect, err)
		}
		// the same value with a line feed alone is a string like any other
		if _, err := oneFile(dialect, "audit", "create table audit_x (id int, x text default 'a\nb');").files(); err != nil {
			t.Errorf("%s: LF in a string: %v", dialect, err)
		}
		// and a file checked out on windows is still read: between tokens and in a comment
		if _, err := oneFile(dialect, "audit", "-- a note\r\ncreate table audit_x (\r\n  id int,\r\n  x text default 'ab'\r\n);\r\n").files(); err != nil {
			t.Errorf("%s: CRLF between tokens and in a comment: %v", dialect, err)
		}
	}
	// so no two accepted files of different strings share a digest
	crlf, errA := Digest(files(map[string]string{"0001_x.sql": "create table audit_x (x text default 'a\r\nb');"}))
	lf, errB := Digest(files(map[string]string{"0001_x.sql": "create table audit_x (x text default 'a\nb');"}))
	if errA != nil || errB != nil || crlf != lf {
		t.Fatalf("the digest reads line ends as git stores them: %q %v, %q %v", crlf, errA, lf, errB)
	}
	if _, err := TablesOf("audit", files(map[string]string{"0001_x.sql": "create table audit_x (x text default 'a\r\nb');"}), Postgres); err == nil {
		t.Error("the build lists the tables of a file with a carriage return in a string")
	}
}
