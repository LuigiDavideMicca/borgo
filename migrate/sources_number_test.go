package migrate

import (
	"errors"
	"strings"
	"testing"
)

// Sixth review: two files of one number are refused by Digest, and were
// listed by TablesOf - the build stopped at its second question. Both say it.
func TestTablesOfRefusesTwoFilesOfOneNumberAsDigestDoes(t *testing.T) {
	own := map[string]string{"0001_b.sql": "create table audit_b (id int);", "0001_c.sql": "create table audit_c (id int);"}
	_, digestErr := Digest(files(own))
	if !errors.Is(digestErr, ErrName) {
		t.Fatalf("Digest: %v", digestErr)
	}
	for _, dialect := range []Dialect{SQLite, Postgres} {
		tables, err := TablesOf("audit", files(own), dialect)
		if !errors.Is(err, ErrName) || !strings.Contains(err.Error(), "share a number") {
			t.Errorf("%s: TablesOf = %v, %v, want the refusal Digest gives: %v", dialect, tables, err, digestErr)
		}
	}
}
