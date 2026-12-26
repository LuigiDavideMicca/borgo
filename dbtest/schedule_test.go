package dbtest

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/jobs"
)

// What 2.0 added to the queue, on both backends: a job for later, the states
// a waiting job is shown in, the history of its failed runs, the table 1.x
// left, and what an admin page asks.

func counted(t *testing.T, q *jobs.Queue) map[string]int {
	t.Helper()
	counts, err := q.Counts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]int{}
	for _, c := range counts {
		out[c.Kind+"/"+c.State] = c.N
	}
	return out
}

func idOf(t *testing.T, b backend, db *sql.DB, kind, key string) int64 {
	t.Helper()
	var id int64
	if err := db.QueryRow(b.q(`select id from borgo_jobs where kind = $1 and key = $2`), kind, key).Scan(&id); err != nil {
		t.Fatalf("%s %s: %v", kind, key, err)
	}
	return id
}

func TestAJobForLaterIsNotRunBeforeItsTime(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var ranAt atomic.Int64
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error {
			ranAt.Store(time.Now().UnixMilli())
			return nil
		}})
		ctx := context.Background()
		start(t, q)
		began := time.Now()
		if fresh, err := q.EnqueueIn(ctx, db, "mail", "later", "p", 1200*time.Millisecond); err != nil || !fresh {
			t.Fatalf("%v %v", fresh, err)
		}
		if fresh, err := q.EnqueueIn(ctx, db, "mail", "later", "p", time.Hour); err != nil || fresh {
			t.Fatalf("the same key for later, twice: %v %v", fresh, err)
		}
		// many looks at the table pass, and none takes it
		time.Sleep(500 * time.Millisecond)
		if r := read(t, b, db, "mail", "later"); r.state != "ready" || r.attempts != 0 || ranAt.Load() != 0 {
			t.Fatalf("before its time: %+v, ran at %d", r, ranAt.Load())
		}
		if c := counted(t, q); c["mail/scheduled"] != 1 || c["mail/ready"] != 0 {
			t.Fatalf("a job for later is counted as %v", c)
		}
		eventually(t, "the job is done once due", func() bool { return read(t, b, db, "mail", "later").state == "done" })
		if waited := time.UnixMilli(ranAt.Load()).Sub(began); waited < 1100*time.Millisecond {
			t.Fatalf("run %v after it was enqueued for 1.2s later", waited)
		}
	})
}

func TestEnqueueAtTakesATimeAndThePastIsNow(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var runs atomic.Int32
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { runs.Add(1); return nil }})
		ctx := context.Background()
		if _, err := q.EnqueueAt(ctx, db, "mail", "past", "", time.Now().Add(-time.Hour)); err != nil {
			t.Fatal(err)
		}
		at := time.Now().Add(time.Hour)
		if _, err := q.EnqueueAt(ctx, db, "mail", "future", "", at); err != nil {
			t.Fatal(err)
		}
		// in a transaction, as Enqueue: rolled back, it was never there
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := q.EnqueueAt(ctx, tx, "mail", "never", "", at); err != nil {
			t.Fatal(err)
		}
		tx.Rollback()
		if n := count(db, "key = 'never'"); n != 0 {
			t.Fatalf("a job of a transaction rolled back is there: %d", n)
		}
		start(t, q)
		eventually(t, "the past one is done", func() bool { return read(t, b, db, "mail", "past").state == "done" })
		time.Sleep(200 * time.Millisecond)
		if r := read(t, b, db, "mail", "future"); r.state != "ready" || runs.Load() != 1 {
			t.Fatalf("an hour early: %+v, %d runs", r, runs.Load())
		}
		id := idOf(t, b, db, "mail", "future")
		d, found, err := q.Get(ctx, id)
		if err != nil || !found || d.State != jobs.StateScheduled || d.RunAt.Sub(at).Abs() > time.Second || d.MaxAttempts != 5 {
			t.Fatalf("%+v %v %v", d, found, err)
		}
		// run-now is for a job that waits: twice, the second finds none
		if ok, err := q.RunNow(ctx, id); err != nil || !ok {
			t.Fatalf("run now: %v %v", ok, err)
		}
		eventually(t, "the future one is done", func() bool { return read(t, b, db, "mail", "future").state == "done" })
		if ok, err := q.RunNow(ctx, id); err != nil || ok {
			t.Fatalf("run now, of a job that is done: %v %v", ok, err)
		}
		if ok, err := q.RunNow(ctx, 1<<40); err != nil || ok {
			t.Fatalf("run now, of no job: %v %v", ok, err)
		}
	})
}

func TestTheRunsThatFailedAreKept(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "hook", Attempts: 3, Backoff: time.Millisecond, MaxBackoff: time.Millisecond, Run: func(_ context.Context, j jobs.Job) error {
			return errors.New("refused at https://hooks.example.com/secret/path try " + strconv.Itoa(j.Attempt))
		}})
		q.Register(jobs.Kind{Name: "slow", Attempts: 3, Backoff: time.Hour, MaxBackoff: time.Hour, Run: func(context.Context, jobs.Job) error {
			return errors.New("not yet")
		}})
		ctx := context.Background()
		q.Enqueue(ctx, db, "hook", "h1", "payload")
		q.Enqueue(ctx, db, "slow", "s1", "")
		start(t, q)
		eventually(t, "the hook is dead", func() bool { return read(t, b, db, "hook", "h1").state == "dead" })
		eventually(t, "the slow one waits", func() bool {
			return read(t, b, db, "slow", "s1").attempts == 1 && read(t, b, db, "slow", "s1").state == "ready"
		})
		d, found, err := q.Get(ctx, idOf(t, b, db, "hook", "h1"))
		if err != nil || !found || d.State != jobs.StateDead || d.MaxAttempts != 3 || len(d.History) != 3 || d.FinishedAt.IsZero() {
			t.Fatalf("%+v %v %v", d, found, err)
		}
		for i, a := range d.History {
			if a.Attempt != i+1 || a.Error != "refused at https://hooks.example.com/… try "+strconv.Itoa(i+1) || time.Since(a.At) > time.Minute || a.At.IsZero() {
				t.Fatalf("run %d was kept as %+v", i+1, a)
			}
		}
		raw, _ := json.Marshal(d)
		if strings.Contains(string(raw), "payload") {
			t.Fatalf("the detail carries what the job carries: %s", raw)
		}
		// a failed run that waits for the next is retrying, not ready
		c := counted(t, q)
		if c["slow/retrying"] != 1 || c["hook/dead"] != 1 || c["slow/ready"] != 0 || c["slow/scheduled"] != 0 {
			t.Fatalf("%v", c)
		}
		s, _, _ := q.Get(ctx, idOf(t, b, db, "slow", "s1"))
		if s.State != jobs.StateRetrying || len(s.History) != 1 || s.RunAt.Before(time.Now().Add(20*time.Minute)) {
			t.Fatalf("%+v", s)
		}
		// retried by an admin, a dead job keeps what happened before
		if ok, _ := q.Retry(ctx, d.ID); !ok {
			t.Fatal("not retried")
		}
		eventually(t, "dead again", func() bool {
			again, _, _ := q.Get(ctx, d.ID)
			return again.State == jobs.StateDead && len(again.History) == 6
		})
		if _, found, err := q.Get(ctx, 1<<40); err != nil || found {
			t.Fatalf("no job: %v %v", found, err)
		}
	})
}

func TestARunWhoseProcessDiedIsInTheHistory(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Attempts: 2, Run: func(context.Context, jobs.Job) error { return nil }})
		// as a process that died left it: claimed, on its second and last run,
		// the hold long over
		if _, err := db.Exec(`insert into borgo_jobs (kind, key, state, attempts, claim, locked_until) values ('mail', 'orphan', 'running', 2, 'gone', ` + b.ago(time.Minute) + `)`); err != nil {
			t.Fatal(err)
		}
		start(t, q)
		eventually(t, "the orphan is dead", func() bool { return read(t, b, db, "mail", "orphan").state == "dead" })
		d, _, err := q.Get(context.Background(), idOf(t, b, db, "mail", "orphan"))
		if err != nil || len(d.History) != 1 || d.History[0].Attempt != 2 || !strings.Contains(d.History[0].Error, "stopped before it finished") || time.Since(d.History[0].At) > time.Minute {
			t.Fatalf("%+v %v", d, err)
		}
	})
}

// the stability page's rule for data at rest: a table 1.x wrote is migrated
// by a step the guide names, and what was in it is run
func TestATableOf1xIsRefusedByNameThenUpgradedAndItsJobsRun(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := b.open(t)
		old := strings.Replace(b.jobsSchema, "    history      text not null default '',\n    waiting      integer not null default 0,\n    awaited      integer not null default 0,\n", "", 1)
		if old == b.jobsSchema {
			t.Fatal("the schema has no history line to take out: this test no longer builds a 1.x table")
		}
		// nor the index of the waiting and the table of what is waited for
		old = old[:strings.Index(old, "create index borgo_jobs_waiting")]
		if strings.Contains(old, "wait") || strings.Contains(old, "borgo_job_deps") || !strings.HasSuffix(old, "where state in ('done', 'dead');\n") {
			t.Fatalf("this is not 1.x's table:\n%s", old)
		}
		if _, err := db.Exec(old); err != nil {
			t.Fatal(err)
		}
		// as 1.7 wrote them: one waiting, one that failed once, one dead
		for _, row := range []string{
			`insert into borgo_jobs (kind, key, payload) values ('mail', 'waiting', 'the words')`,
			`insert into borgo_jobs (kind, key, payload, attempts, last_error) values ('mail', 'failed-once', 'x', 1, 'refused')`,
			`insert into borgo_jobs (kind, key, payload, state, attempts, last_error, finished_at) values ('mail', 'dead', 'x', 'dead', 5, 'gave up', ` + b.ago(time.Hour) + `)`,
		} {
			if _, err := db.Exec(row); err != nil {
				t.Fatal(err)
			}
		}
		newQueue := func() (*jobs.Queue, *atomic.Int32) {
			q := quick(db, b)
			var runs atomic.Int32
			q.Register(jobs.Kind{Name: "mail", Attempts: 5, Backoff: time.Millisecond, MaxBackoff: time.Millisecond, Run: func(_ context.Context, j jobs.Job) error {
				runs.Add(1)
				if j.Key == "failed-once" && j.Attempt == 2 {
					return errors.New("refused again")
				}
				return nil
			}})
			return q, &runs
		}
		q, runs := newQueue()
		upgrade, name := jobs.SchemaUpgrade, "jobs.SchemaUpgrade "
		if b.name == "sqlite" {
			upgrade, name = jobs.SchemaUpgradeSQLite, "jobs.SchemaUpgradeSQLite "
		}
		err := q.Start(context.Background())
		if err == nil || !strings.Contains(err.Error(), name) {
			q.Stop(context.Background())
			t.Fatalf("on a 1.x table: %v", err)
		}
		time.Sleep(100 * time.Millisecond)
		if runs.Load() != 0 || read(t, b, db, "mail", "waiting").state != "ready" {
			t.Fatal("a queue that refused to start ran a job")
		}
		// 1.x goes on enqueueing while the table is upgraded under it: the
		// statement it sends still works after
		if _, err := db.Exec(upgrade); err != nil {
			t.Fatalf("the upgrade: %v", err)
		}
		if _, err := db.Exec(b.q(`insert into borgo_jobs (kind, key, payload) values ($1, $2, $3) on conflict (kind, key) do nothing`), "mail", "from-1x-after", "y"); err != nil {
			t.Fatalf("1.x's enqueue on the upgraded table: %v", err)
		}
		q, runs = newQueue()
		start(t, q)
		for _, key := range []string{"waiting", "failed-once", "from-1x-after"} {
			eventually(t, key+" is done", func() bool { return read(t, b, db, "mail", key).state == "done" })
		}
		d, _, err := q.Get(context.Background(), idOf(t, b, db, "mail", "failed-once"))
		if err != nil || d.Attempts != 3 || len(d.History) != 1 || d.History[0].Attempt != 2 || d.History[0].Error != "refused again" {
			t.Fatalf("a job 1.x had begun: %+v %v", d, err)
		}
		if r := read(t, b, db, "mail", "dead"); r.state != "dead" || r.lastError != "gave up" || r.payload != "x" {
			t.Fatalf("the dead job of 1.x: %+v", r)
		}
		if ok, err := q.Retry(context.Background(), idOf(t, b, db, "mail", "dead")); err != nil || !ok {
			t.Fatalf("retry of 1.x's dead job: %v %v", ok, err)
		}
		eventually(t, "1.x's dead job is done", func() bool { return read(t, b, db, "mail", "dead").state == "done" })
		// and on the upgraded table a job waits for another, which a 1.x
		// process sharing the table would not take: its claim, as 1.7 sent it
		// on each backend, finds nothing while the job waits
		ctx := context.Background()
		first, _, err := q.EnqueueAfter(ctx, nil, "mail", "first", "", jobs.After{})
		if err != nil {
			t.Fatal(err)
		}
		db.Exec(b.q(`update borgo_jobs set state = 'running', claim = 'theirs', locked_until = `+b.ago(-time.Hour)+` where id = $1`), first)
		if _, _, err := q.EnqueueAfter(ctx, nil, "mail", "second", "", jobs.After{Jobs: []int64{first}}); err != nil {
			t.Fatal(err)
		}
		claim17 := `update borgo_jobs set state = 'running', attempts = attempts + 1, claim = 'old' where id in
		    (select id from borgo_jobs where state = 'ready' and kind = 'mail' and run_at <= ` + b.ago(0) + ` order by run_at, id limit 5)`
		res, err := db.Exec(claim17)
		if err != nil {
			t.Fatal(err)
		}
		if n, _ := res.RowsAffected(); n != 0 {
			t.Fatalf("1.x's claim took %d jobs, and the only one ready waits for another", n)
		}
	})
}

func TestTheJobsAreListedByStateAPageAtATime(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { return nil }})
		q.Register(jobs.Kind{Name: "push", Run: func(context.Context, jobs.Job) error { return nil }})
		ctx := context.Background()
		// not started: what is enqueued stays as it is
		for i := 0; i < 7; i++ {
			q.Enqueue(ctx, db, "mail", "now-"+strconv.Itoa(i), "secret words")
		}
		for i := 0; i < 3; i++ {
			q.EnqueueIn(ctx, db, "mail", "later-"+strconv.Itoa(i), "", time.Hour)
		}
		q.EnqueueIn(ctx, db, "push", "later", "", time.Hour)
		db.Exec(`update borgo_jobs set state = 'dead', attempts = 5, last_error = 'gave up' where key = 'now-0'`)
		db.Exec(`update borgo_jobs set attempts = 2, run_at = ` + strings.Replace(b.ago(-time.Hour), "- -", "+ ", 1) + ` where key = 'now-1'`)

		keys := func(o jobs.ListOptions) (string, int64) {
			t.Helper()
			page, err := q.List(ctx, o)
			if err != nil {
				t.Fatal(err)
			}
			var out []string
			for _, j := range page.Jobs {
				if j.CreatedAt.IsZero() || j.RunAt.IsZero() || j.ID == 0 {
					t.Fatalf("%+v", j)
				}
				out = append(out, j.Key)
			}
			return strings.Join(out, " "), page.Next
		}
		if got, next := keys(jobs.ListOptions{State: jobs.StateScheduled}); got != "later later-2 later-1 later-0" || next != 0 {
			t.Fatalf("scheduled: %q %d", got, next)
		}
		if got, _ := keys(jobs.ListOptions{State: jobs.StateScheduled, Kind: "push"}); got != "later" {
			t.Fatalf("scheduled, of a kind: %q", got)
		}
		if got, _ := keys(jobs.ListOptions{State: jobs.StateRetrying}); got != "now-1" {
			t.Fatalf("retrying: %q", got)
		}
		if got, _ := keys(jobs.ListOptions{State: jobs.StateDead}); got != "now-0" {
			t.Fatalf("dead: %q", got)
		}
		if got, _ := keys(jobs.ListOptions{State: jobs.StateRunning}); got != "" {
			t.Fatalf("running: %q", got)
		}
		// ready, two at a time: every one once, none twice
		var seen []string
		before := int64(0)
		for pages := 0; ; pages++ {
			got, next := keys(jobs.ListOptions{State: jobs.StateReady, Limit: 2, Before: before})
			seen = append(seen, got)
			if next == 0 {
				break
			}
			if pages > 5 {
				t.Fatal("the pages do not end")
			}
			before = next
		}
		if got := strings.Join(seen, " | "); got != "now-6 now-5 | now-4 now-3 | now-2" {
			t.Fatalf("ready, by pages: %q", got)
		}
		if got, _ := keys(jobs.ListOptions{}); len(strings.Fields(got)) != 11 {
			t.Fatalf("all: %q", got)
		}
		if _, err := q.List(ctx, jobs.ListOptions{State: "ready' or 1=1 --"}); !errors.Is(err, jobs.ErrUnknownState) {
			t.Fatalf("a state that is none: %v", err)
		}
		// a kind is an argument, never text of the statement
		if got, _ := keys(jobs.ListOptions{Kind: "mail' or '1'='1"}); got != "" {
			t.Fatalf("a kind with a quote in it: %q", got)
		}
		// cancel: a job no run has in hand, and only that
		if ok, err := q.Cancel(ctx, idOf(t, b, db, "mail", "later-0")); err != nil || !ok {
			t.Fatalf("cancel: %v %v", ok, err)
		}
		if ok, err := q.Cancel(ctx, idOf(t, b, db, "mail", "now-0")); err != nil || ok {
			t.Fatalf("cancel of a dead job: %v %v", ok, err)
		}
		db.Exec(`update borgo_jobs set state = 'running', claim = 'c' where key = 'now-2'`)
		if ok, err := q.Cancel(ctx, idOf(t, b, db, "mail", "now-2")); err != nil || ok {
			t.Fatalf("cancel of a running job: %v %v", ok, err)
		}
		if fresh, err := q.Enqueue(ctx, db, "mail", "later-0", ""); err != nil || !fresh {
			t.Fatalf("the key of a cancelled job is not free: %v %v", fresh, err)
		}
	})
}

func TestTheAdminHandlersLetInOnlyWhoAllowSays(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { return nil }})
		ctx := context.Background()
		q.Enqueue(ctx, db, "mail", "ready", "secret words")
		q.EnqueueIn(ctx, db, "mail", "later", "", time.Hour)
		q.EnqueueIn(ctx, db, "mail", "cancelled", "", time.Hour)
		q.Enqueue(ctx, db, "mail", "dead", "")
		q.Enqueue(ctx, db, "mail", "dead-2", "")
		db.Exec(`update borgo_jobs set state = 'dead', attempts = 5 where key like 'dead%'`)
		id := func(key string) string { return strconv.FormatInt(idOf(t, b, db, "mail", key), 10) }

		admin := &jobs.Admin{Queue: q, Allow: func(r *http.Request) bool { return r.Header.Get("X-Admin") == "yes" }}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /jobs", admin.List)
		mux.HandleFunc("GET /jobs/counts", admin.Counts)
		mux.HandleFunc("GET /jobs/{id}", admin.Job)
		mux.HandleFunc("/jobs/{id}/retry", admin.Retry)
		mux.HandleFunc("POST /jobs/{id}/discard", admin.Discard)
		mux.HandleFunc("POST /jobs/{id}/cancel", admin.Cancel)
		mux.HandleFunc("POST /jobs/{id}/run-now", admin.RunNow)
		call := func(h http.Handler, method, path string, allowed bool) *httptest.ResponseRecorder {
			r := httptest.NewRequest(method, path, nil)
			if allowed {
				r.Header.Set("X-Admin", "yes")
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			return w
		}
		paths := [][2]string{{"GET", "/jobs"}, {"GET", "/jobs/counts"}, {"GET", "/jobs/" + id("ready")}, {"POST", "/jobs/" + id("dead") + "/retry"},
			{"POST", "/jobs/" + id("dead") + "/discard"}, {"POST", "/jobs/" + id("later") + "/cancel"}, {"POST", "/jobs/" + id("later") + "/run-now"}}
		// nobody is let in who is not allowed, and with no Allow at all nobody is
		closed := http.NewServeMux()
		none := &jobs.Admin{Queue: q}
		closed.HandleFunc("GET /jobs", none.List)
		closed.HandleFunc("GET /jobs/counts", none.Counts)
		closed.HandleFunc("GET /jobs/{id}", none.Job)
		closed.HandleFunc("POST /jobs/{id}/retry", none.Retry)
		closed.HandleFunc("POST /jobs/{id}/discard", none.Discard)
		closed.HandleFunc("POST /jobs/{id}/cancel", none.Cancel)
		closed.HandleFunc("POST /jobs/{id}/run-now", none.RunNow)
		panics := &jobs.Admin{Queue: q, Allow: func(*http.Request) bool { panic("the session store is away") }}
		for _, p := range paths {
			if w := call(mux, p[0], p[1], false); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"forbidden"`) {
				t.Fatalf("%s %s without leave: %d %s", p[0], p[1], w.Code, w.Body)
			}
			if w := call(closed, p[0], p[1], true); w.Code != http.StatusForbidden {
				t.Fatalf("%s %s with no Allow set: %d", p[0], p[1], w.Code)
			}
		}
		if w := call(http.HandlerFunc(panics.List), "GET", "/jobs", true); w.Code != http.StatusForbidden {
			t.Fatalf("an Allow that panics: %d", w.Code)
		}
		if n := count(db, "1 = 1"); n != 5 {
			t.Fatalf("a refused request changed the table: %d rows", n)
		}

		w := call(mux, "GET", "/jobs?state=scheduled&limit=1", true)
		var page jobs.Page
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 || len(page.Jobs) != 1 || page.Next == 0 || page.Jobs[0].State != "scheduled" {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		if w.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
			t.Fatalf("%v", w.Header())
		}
		if w := call(mux, "GET", "/jobs", true); strings.Contains(w.Body.String(), "secret words") {
			t.Fatalf("the list carries what a job carries: %s", w.Body)
		}
		for _, bad := range []string{"/jobs?state=nope", "/jobs?limit=0", "/jobs?limit=x", "/jobs?before=-1", "/jobs?before=x"} {
			if w := call(mux, "GET", bad, true); w.Code != http.StatusBadRequest {
				t.Fatalf("%s: %d", bad, w.Code)
			}
		}
		if w := call(mux, "GET", "/jobs/counts", true); w.Code != 200 || !strings.Contains(w.Body.String(), `"scheduled"`) {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		if w := call(mux, "GET", "/jobs/"+id("dead"), true); w.Code != 200 || !strings.Contains(w.Body.String(), `"history":[]`) || !strings.Contains(w.Body.String(), `"maxAttempts":5`) {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		for _, missing := range []string{"/jobs/999999", "/jobs/abc", "/jobs/-1", "/jobs/0"} {
			if w := call(mux, "GET", missing, true); w.Code != http.StatusNotFound {
				t.Fatalf("%s: %d", missing, w.Code)
			}
		}
		// a change is a POST, however it was mounted
		if w := call(mux, "GET", "/jobs/"+id("dead")+"/retry", true); w.Code != http.StatusMethodNotAllowed || read(t, b, db, "mail", "dead").state != "dead" {
			t.Fatalf("a GET retried a job: %d", w.Code)
		}
		// each change applies to the states it names, and 404 to the rest
		for _, c := range []struct {
			path string
			want int
		}{
			{"/jobs/" + id("ready") + "/retry", 404}, {"/jobs/" + id("ready") + "/discard", 404}, {"/jobs/" + id("ready") + "/run-now", 404},
			{"/jobs/" + id("dead") + "/cancel", 404}, {"/jobs/" + id("dead") + "/run-now", 404},
			{"/jobs/" + id("dead") + "/retry", 204}, {"/jobs/" + id("dead-2") + "/discard", 204},
			{"/jobs/" + id("cancelled") + "/cancel", 204}, {"/jobs/" + id("later") + "/run-now", 204}, {"/jobs/999999/retry", 404},
		} {
			if w := call(mux, "POST", c.path, true); w.Code != c.want {
				t.Fatalf("POST %s: %d, want %d (%s)", c.path, w.Code, c.want, w.Body)
			}
		}
		if n := count(db, "key in ('dead-2', 'cancelled')"); n != 0 {
			t.Fatalf("discarded and cancelled, %d are left", n)
		}
		if c := counted(t, q); c["mail/ready"] != 3 || c["mail/scheduled"] != 0 || c["mail/dead"] != 0 {
			t.Fatalf("%v", c)
		}
	})
}
