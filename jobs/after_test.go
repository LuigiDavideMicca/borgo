package jobs

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"
	"time"
)

// one row of the statement that ends a run: no job waits for this one
type awaitedRow struct{ read bool }

func (*awaitedRow) Columns() []string { return []string{"awaited"} }
func (*awaitedRow) Close() error      { return nil }
func (r *awaitedRow) Next(dest []driver.Value) error {
	if r.read {
		return io.EOF
	}
	r.read, dest[0] = true, int64(0)
	return nil
}

// the look at the table every Poll is, to the byte, the statement 1.7 sent: a
// queue no job of which waits for another pays nothing for those that can
func TestThePollIsTheStatementItWas(t *testing.T) {
	const pg = "with asked (kind) as (values ($1::text), ($2::text)) select kind from asked where (select j.id from borgo_jobs j\n" +
		"\t    where j.kind = asked.kind and j.state = 'ready' and j.run_at <= now() order by j.run_at limit 1) is not null"
	if got := postgresQueries.due(2); got != pg {
		t.Errorf("postgres:\n%s", got)
	}
	lite := strings.NewReplacer("$1::text", "?1", "$2::text", "?2", "now()", sqliteNow).Replace(pg)
	if got := sqliteQueries.due(2); got != lite {
		t.Errorf("sqlite:\n%s", got)
	}
}

// the time that does not come is the same on both, and far
func TestTheTimeOfAWaitingJobIsTheYear9999OnBoth(t *testing.T) {
	never := time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
	if sqliteNever != "253370764800000" || never.UnixMilli() != 253370764800000 {
		t.Errorf("sqlite's: %s, and the year 9999 begins at %d", sqliteNever, never.UnixMilli())
	}
	if !strings.Contains(postgresNever, never.Format("2006-01-02 15:04:05")) {
		t.Errorf("postgres's: %s", postgresNever)
	}
}

func TestTheStatementsOfWaitingAreSpelledForEachBackend(t *testing.T) {
	pg, lite := postgresQueries.after, sqliteQueries.after
	pairs := map[string][2]string{
		"enqueueID": {pg.enqueueID, lite.enqueueID}, "enqueueWaiting": {pg.enqueueWaiting, lite.enqueueWaiting}, "idOf": {pg.idOf, lite.idOf},
		"addDep": {pg.addDep, lite.addDep}, "dependants": {pg.dependants, lite.dependants}, "lock": {pg.lock, lite.lock},
		"dropMet": {pg.dropMet, lite.dropMet}, "failedDep": {pg.failedDep, lite.failedDep}, "cancelIt": {pg.cancelIt, lite.cancelIt},
		"letGo": {pg.letGo, lite.letGo}, "settleable": {pg.settleable, lite.settleable}, "rewait": {pg.rewait, lite.rewait}, "anyWaits": {pg.anyWaits, lite.anyWaits}, "orphans": {pg.orphans, lite.orphans},
		"dropDeps": {pg.dropDeps, lite.dropDeps}, "waitedFor": {pg.waitedFor, lite.waitedFor},
		"exist": {pg.exist(3), lite.exist(3)}, "waitsFor": {pg.waitsFor(3), lite.waitsFor(3)},
		"retry": {postgresQueries.retry, sqliteQueries.retry}, "sweep": {postgresQueries.sweep, sqliteQueries.sweep},
	}
	for name, p := range pairs {
		if p[0] == "" || p[1] == "" {
			t.Errorf("%s is not written", name)
		}
		if strings.Contains(p[1], "$") || strings.Contains(p[1], "now()") || strings.Contains(p[1], "for update") || strings.Contains(p[1], "timestamptz") {
			t.Errorf("%s: postgres's spelling in sqlite's: %s", name, p[1])
		}
		if strings.Contains(p[0], "?") || strings.Contains(p[0], "julianday") {
			t.Errorf("%s: sqlite's spelling in postgres's: %s", name, p[0])
		}
	}
	// a waiting job is written with the time that does not come, and no claim takes it
	for _, sq := range []queries{postgresQueries, sqliteQueries} {
		if !strings.Contains(sq.after.enqueueWaiting, "9999") && !strings.Contains(sq.after.enqueueWaiting, sqliteNever) {
			t.Errorf("a waiting job is written due: %s", sq.after.enqueueWaiting)
		}
		for name, query := range map[string]string{"claim": sq.claim, "runNow": sq.runNow} {
			if !strings.Contains(query, "waiting = 0") {
				t.Errorf("%s takes a job that waits: %s", name, query)
			}
		}
		// nor one that still has a row of what it waits for, whatever made it ready
		if !strings.Contains(sq.claim, "and not exists (select 1 from borgo_job_deps d where d.job_id = ") || strings.Index(sq.claim, "not exists") < strings.Index(sq.claim, "limit") {
			t.Errorf("the claim takes a job with a row of what it waits for: %s", sq.claim)
		}
		// whoever enqueues after a job writes nothing to it, and so holds nothing of it
		for name, query := range map[string]string{"exist": sq.after.exist(2), "enqueueWaiting": sq.after.enqueueWaiting, "addDep": sq.after.addDep} {
			if strings.Contains(query, "update borgo_jobs") || strings.Contains(query, "for update") || strings.Contains(query, "for share") {
				t.Errorf("%s holds a row of a job waited for: %s", name, query)
			}
		}
		// a job is let go by one statement, and it asks that nothing is waited for
		if !strings.Contains(sq.after.letGo, "not exists (select 1 from borgo_job_deps") || !strings.Contains(sq.after.letGo, "waiting = 1") {
			t.Errorf("letGo: %s", sq.after.letGo)
		}
	}
}

func TestTheStepsAreSortedAndACycleIsRefused(t *testing.T) {
	order, err := sorted([]Step{
		{Name: "d", After: []string{"b", "c", "b"}}, {Name: "b", After: []string{"a"}}, {Name: "c", After: []string{"a"}}, {Name: "a"},
	})
	if err != nil || len(order) != 4 || order[0] != 3 || order[3] != 0 {
		t.Fatalf("%v %v", order, err)
	}
	cycles := [][]Step{
		{{Name: "a", After: []string{"a"}}},
		{{Name: "a", After: []string{"b"}}, {Name: "b", After: []string{"a"}}},
		{{Name: "x"}, {Name: "a", After: []string{"c", "x"}}, {Name: "b", After: []string{"a"}}, {Name: "c", After: []string{"b"}}},
	}
	for i, steps := range cycles {
		if _, err := sorted(steps); !errors.Is(err, ErrCycle) {
			t.Errorf("cycle %d: %v", i, err)
		}
	}
	if _, err := sorted(cycles[2]); err == nil || strings.Contains(err.Error(), "x") || !strings.Contains(err.Error(), "a, b, c") {
		t.Errorf("the steps of the cycle are not named: %v", err)
	}
	for what, steps := range map[string][]Step{
		"no name": {{}}, "a name twice": {{Name: "a"}, {Name: "a"}}, "a name nobody has": {{Name: "a", After: []string{"b"}}},
	} {
		if _, err := sorted(steps); err == nil || errors.Is(err, ErrCycle) {
			t.Errorf("%s: %v", what, err)
		}
	}
	if got := unique([]int64{5, 2, 5, 9, 2}); len(got) != 3 || got[0] != 2 || got[1] != 5 || got[2] != 9 {
		t.Errorf("unique: %v", got)
	}
}

// refused before the table is touched: nothing is sent
func TestEnqueueAfterRefusesBeforeItWrites(t *testing.T) {
	d := &flakyDriver{}
	db := sql.OpenDB(d)
	defer db.Close()
	q := New(db)
	q.Register(Kind{Name: "mail", Run: noop})
	ctx := context.Background()
	many := make([]int64, maxAfter+1)
	for i := range many {
		many[i] = int64(i + 1)
	}
	if _, _, err := q.EnqueueAfter(ctx, nil, "nobody", "k", "", After{}); !errors.Is(err, ErrUnknownKind) {
		t.Errorf("an unknown kind: %v", err)
	}
	if _, _, err := q.EnqueueAfter(ctx, nil, "mail", "", "", After{}); err == nil {
		t.Error("no key was taken")
	}
	if _, _, err := q.EnqueueAfter(ctx, nil, "mail", "k", "", After{Jobs: many}); err == nil {
		t.Error("more jobs to wait for than the most was taken")
	}
	if _, _, err := q.EnqueueAfter(ctx, nil, "mail", "k", "", After{Jobs: []int64{3, -1}}); !errors.Is(err, ErrNoSuchJob) {
		t.Errorf("a negative id: %v", err)
	}
	if _, err := q.EnqueueGraph(ctx, nil, make([]Step, maxSteps+1)); err == nil {
		t.Error("more steps than the most were taken")
	}
	q.Seal = func(string, string, string) (string, error) { return "", errors.New("no key to seal with") }
	if _, err := q.EnqueueGraph(ctx, nil, []Step{{Name: "a", Kind: "mail", Key: "k"}}); err == nil || !strings.Contains(err.Error(), "not sealed") {
		t.Errorf("a payload that cannot be sealed: %v", err)
	}
	if d.execs != 0 {
		t.Errorf("%d statements were sent", d.execs)
	}
}

// the pass over the jobs that wait reads them a thousand at a time and asks
// one count of each, each job named looked up by its id: with exists, with a
// join, or of all of them at once, postgres read borgo_job_deps whole for
// every statement, or borgo_jobs for every waiting job
func TestThePassAsksOfAThousandWaitingJobsAtATimeByTheirKeys(t *testing.T) {
	for _, sq := range []queries{postgresQueries, sqliteQueries} {
		q := sq.after.settleable
		if !strings.Contains(q, "where waiting = 1 and id > ") || !strings.Contains(q, "order by id limit 1000)") || !strings.Contains(q, "as materialized") {
			t.Errorf("not a thousand of the waiting, by the index of the waiting: %s", q)
		}
		if strings.Contains(q, "exists") || strings.Contains(q, " join ") || !strings.Contains(q, "select count(*) = 0 or max(") || !strings.Contains(q, "where d.job_id = w.id") || !strings.Contains(q, "where a.id = d.after_id") {
			t.Errorf("not one count for each job, by its key: %s", q)
		}
	}
	// and what puts a stray back to waiting locks, on postgres, the job and
	// then its rows, so that it sees a settle that has just deleted them
	pg := postgresQueries.after.rewait
	if !strings.Contains(pg, "for update of j skip locked") || !strings.Contains(pg, "for update of d") || strings.Index(pg, "for update of j") > strings.Index(pg, "for update of d") {
		t.Errorf("postgres's rewait: %s", pg)
	}
	if first := sqliteQueries.after.first; !strings.HasPrefix(first, "update ") || postgresQueries.after.first != "" {
		t.Errorf("sqlite begins an enqueue after others with a write, and postgres with nothing: %q, %q", first, postgresQueries.after.first)
	}
}

// a table that has history and not what waiting needs, and one whose upgrade
// stopped half way: Start names the statements that table lacks, and not
// one it already has, and starts nothing
func TestStartOnATableWithoutWaitingNamesTheUpgrade(t *testing.T) {
	for lacks, says := range map[string][2]string{
		"select waiting":       {"that follow its first", "last two"},
		"borgo_job_deps limit": {"the last two statements of jobs.SchemaUpgrade", "follow"},
	} {
		db := sql.OpenDB(pickyDriver{refuse: lacks})
		q := New(db)
		q.Register(Kind{Name: "mail", Run: noop})
		err := q.Start(context.Background())
		if err == nil || !strings.Contains(err.Error(), "jobs.SchemaUpgrade") || !strings.Contains(err.Error(), "borgo_job_deps") {
			t.Errorf("%s: %v", lacks, err)
		} else if !strings.Contains(err.Error(), says[0]) || strings.Contains(err.Error(), says[1]) {
			t.Errorf("%s: the remedy is another table's: %v", lacks, err)
		}
		if q.started {
			t.Errorf("%s: started on a table it cannot work", lacks)
		}
		db.Close()
	}
}
