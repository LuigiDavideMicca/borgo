package cron

import (
	"strings"
	"testing"
)

// NewStore in init(), before main opened the pool, was handed a nil
// *sql.DB and kept it: the mistake surfaced at Serve as "a Store with no
// database", far from the line that made it. It is refused at the line.
func TestNewStoreRefusesANilDatabaseWhereItIsCalled(t *testing.T) {
	for _, d := range []Dialect{Postgres, SQLite} {
		func() {
			defer func() {
				r := recover()
				msg, _ := r.(string)
				if r == nil || !strings.Contains(msg, "nil *sql.DB") || !strings.Contains(msg, "main") {
					t.Errorf("%s: NewStore(nil) did not panic with the way out: %v", d, r)
				}
			}()
			NewStore(nil, d)
		}()
	}
}
