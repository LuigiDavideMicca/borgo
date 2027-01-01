package dbtest

import (
	"context"
	"database/sql/driver"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// postgres compiles a statement it reckons dear, and it reckons the read of
// the waiting jobs a hundred times what it is once the tables are analyzed
// with thousands of them waiting for one job: 300 ms for each thousand where
// the read takes 15. So that statement is sent with the compiler off - and
// that one alone: the connection is the app's pool's, and goes back as it came
func TestTheReadOfTheWaitingJobsIsNotCompiled(t *testing.T) {
	b := postgresBackend
	db := withJobs(t, b)
	f, over := flakyOver(t, b, db)
	f.dsn += "&jit=on" // whatever the server is set to
	over.SetMaxOpenConns(20)
	var mu sync.Mutex
	passes, others, wrong := 0, 0, ""
	f.mu.Lock()
	f.near = func(ctx context.Context, c driver.Conn, query string) {
		rows, err := c.(driver.QueryerContext).QueryContext(ctx, `show jit`, nil)
		if err != nil {
			return // the queue is stopping
		}
		is := make([]driver.Value, 1)
		err = rows.Next(is)
		rows.Close()
		if err != nil {
			return
		}
		pass, got := strings.Contains(strings.Join(strings.Fields(query), " "), passPiece), fmt.Sprint(is[0])
		mu.Lock()
		defer mu.Unlock()
		if pass {
			passes++
		} else {
			others++
		}
		if pass != (got == "off") {
			wrong = fmt.Sprintf("jit is %s for %.90s", got, strings.Join(strings.Fields(query), " "))
		}
	}
	f.mu.Unlock()
	q := quick(over, b)
	q.Register(jobs.Kind{Name: "after", Run: rvok})
	other := quick(db, b)
	other.Register(jobs.Kind{Name: "elsewhere", Run: rvok})
	rvfill(t, db, b, 2500, rvheld(t, db, b, other, "blocker"))
	start(t, q)
	eventually(t, "the waiting jobs are read twice round", func() bool { mu.Lock(); defer mu.Unlock(); return passes >= 6 && others >= 6 })
	mu.Lock()
	defer mu.Unlock()
	if wrong != "" {
		t.Error(wrong)
	}
}
