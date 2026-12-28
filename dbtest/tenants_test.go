package dbtest

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/tenantpg"
)

type noConfig struct{}

// whose are the tenants the app has, by id
var whose struct {
	sync.Mutex
	gone map[string]bool
	down bool
}

// once for the binary: an app has one function, and it stays
var withTenants = sync.OnceFunc(func() {
	of := func(_ context.Context, id string) (borgo.Tenant[noConfig, string], error) {
		whose.Lock()
		defer whose.Unlock()
		if whose.down {
			return borgo.Tenant[noConfig, string]{}, errors.New("away")
		}
		if whose.gone[id] {
			return borgo.Tenant[noConfig, string]{}, borgo.ErrNoTenant
		}
		return borgo.Tenant[noConfig, string]{ID: id, Private: "secret of " + id}, nil
	}
	borgo.HandleTenants(of)
	borgo.HandleTenantsByID(of)
})

// tenanted is for a test of an app with tenants: the others of this module are
// of an app with none, and some serve, after which nothing is registered. So
// the test runs in a process of its own, and false is what the first one gets
func tenanted(t *testing.T) bool {
	t.Helper()
	if os.Getenv("DBTEST_TENANTS") == "" {
		only := "^" + strings.ReplaceAll(t.Name(), "/", "$/^") + "$"
		cmd := exec.Command(os.Args[0], "-test.run", only, "-test.v", "-test.timeout", "3m")
		cmd.Env = append(os.Environ(), "DBTEST_TENANTS=1")
		out, err := cmd.CombinedOutput()
		switch {
		case err != nil:
			t.Fatalf("%v\n%s", err, out)
		case strings.Contains(string(out), "--- SKIP"):
			t.Skipf("%s", out)
		case !strings.Contains(string(out), "--- PASS"):
			t.Fatalf("nothing ran:\n%s", out)
		}
		return false
	}
	withTenants()
	tenant.Set(true)
	whose.Lock()
	whose.gone, whose.down = map[string]bool{}, false
	whose.Unlock()
	t.Cleanup(func() { tenant.Set(false) })
	return true
}

func in(t *testing.T, id string) context.Context {
	t.Helper()
	ctx, err := borgo.InTenant(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	return ctx
}

func TestAJobRunsWithTheTenantItWasQueuedWith(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if !tenanted(t) {
			return
		}
		db := withJobs(t, b)
		q := quick(db, b)
		var mu sync.Mutex
		var ran []string
		q.Seal = func(kind, key, payload string) (string, error) { return key + "|" + payload, nil }
		q.Open = func(kind, key, stored string) (string, error) {
			payload, ok := strings.CutPrefix(stored, key+"|")
			if !ok {
				return "", errors.New("sealed for another job")
			}
			return payload, nil
		}
		q.Register(jobs.Kind{Name: "mail", Attempts: 1, Run: func(ctx context.Context, j jobs.Job) error {
			of, _ := borgo.TenantFrom(ctx)
			secret, _ := borgo.TenantSecrets[string](ctx)
			mu.Lock()
			defer mu.Unlock()
			ran = append(ran, j.Tenant+" "+of.ID+" "+j.Key+" "+j.Payload+" "+secret)
			return nil
		}})
		ctxA, ctxB := in(t, "a"), in(t, "b")
		for _, ctx := range []context.Context{ctxA, ctxB} {
			if fresh, err := q.Enqueue(ctx, db, "mail", "invoice-7", "p"); err != nil || !fresh {
				t.Fatalf("%v %v", fresh, err)
			}
		}
		if fresh, _ := q.Enqueue(ctxA, db, "mail", "invoice-7", "p"); fresh {
			t.Error("one tenant's key twice")
		}
		if _, err := q.Enqueue(context.Background(), db, "mail", "x", "p"); !errors.Is(err, borgo.ErrTenantMissing) {
			t.Errorf("a job for no tenant: %v", err)
		}
		if fresh, err := q.Enqueue(borgo.AcrossTenants(context.Background(), "a report of them all"), db, "mail", "all", "p"); err != nil || !fresh {
			t.Errorf("across: %v %v", fresh, err)
		}
		start(t, q)
		eventually(t, "three runs", func() bool { mu.Lock(); defer mu.Unlock(); return len(ran) == 3 })
		slices.Sort(ran)
		if want := []string{"*  all p ", "a a invoice-7 p secret of a", "b b invoice-7 p secret of b"}; !slices.Equal(ran, want) {
			t.Errorf("%q", ran)
		}
	})
}

func TestAnAdminOfOneTenantTouchesItsJobsAlone(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if !tenanted(t) {
			return
		}
		db := withJobs(t, b)
		q := quick(db, b)
		q.Register(jobs.Kind{Name: "mail", Run: func(context.Context, jobs.Job) error { return nil }})
		ctxA, ctxB := in(t, "a"), in(t, "ab")
		far := time.Now().Add(time.Hour)
		for _, ctx := range []context.Context{ctxA, ctxB} {
			if _, err := q.EnqueueAt(ctx, db, "mail", "k", "", far); err != nil {
				t.Fatal(err)
			}
		}
		page, err := q.List(ctxA, jobs.ListOptions{})
		if err != nil || len(page.Jobs) != 1 || page.Jobs[0].Key != "k" || page.Jobs[0].Tenant != "a" {
			t.Fatalf("%+v %v", page, err)
		}
		id := page.Jobs[0].ID
		if counts, err := q.Counts(ctxA); err != nil || len(counts) != 1 || counts[0].N != 1 {
			t.Errorf("counts %+v %v", counts, err)
		}
		if _, found, err := q.Get(ctxB, id); found || err != nil {
			t.Errorf("get: %v %v", found, err)
		}
		if ok, err := q.RunNow(ctxB, id); ok || err != nil {
			t.Errorf("run now: %v %v", ok, err)
		}
		if ok, err := q.Cancel(ctxB, id); ok || err != nil {
			t.Errorf("cancel: %v %v", ok, err)
		}
		if _, _, err := q.EnqueueAfter(ctxB, nil, "mail", "next", "", jobs.After{Jobs: []int64{id}}); !errors.Is(err, jobs.ErrNoSuchJob) {
			t.Errorf("after another tenant's job: %v", err)
		}
		if _, fresh, err := q.EnqueueAfter(ctxA, nil, "mail", "next", "", jobs.After{Jobs: []int64{id}}); !fresh || err != nil {
			t.Errorf("after its own: %v %v", fresh, err)
		}
		if _, err := q.EnqueueGraph(ctxB, nil, []jobs.Step{{Name: "x", Kind: "mail", Key: "gx"}, {Name: "y", Kind: "mail", Key: "gy", After: []string{"x"}}}); err != nil {
			t.Errorf("a graph: %v", err)
		}
		if _, err := db.Exec(b.q(`update borgo_jobs set state = 'dead' where id = $1`), id); err != nil {
			t.Fatal(err)
		}
		if dead, err := q.Dead(ctxB, 10); err != nil || len(dead) != 0 {
			t.Errorf("dead: %+v %v", dead, err)
		}
		if ok, _ := q.Retry(ctxB, id); ok {
			t.Error("retried by another")
		}
		if ok, _ := q.Discard(ctxB, id); ok {
			t.Error("discarded by another")
		}
		if dead, err := q.Dead(ctxA, 10); err != nil || len(dead) != 1 || dead[0].Key != "k" {
			t.Errorf("its own dead: %+v %v", dead, err)
		}
		if _, err := q.List(context.Background(), jobs.ListOptions{}); !errors.Is(err, borgo.ErrTenantMissing) {
			t.Errorf("a list for no tenant: %v", err)
		}
		all, err := q.List(borgo.AcrossTenants(context.Background(), "the operator's page"), jobs.ListOptions{})
		if err != nil || len(all.Jobs) != 5 {
			t.Errorf("across: %d %v", len(all.Jobs), err)
		}
	})
}

func TestAJobOfATenantThatIsGoneIsNotRun(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if !tenanted(t) {
			return
		}
		db := withJobs(t, b)
		q := quick(db, b)
		ran := make(chan string, 9)
		q.Register(jobs.Kind{Name: "mail", Attempts: 50, Backoff: time.Millisecond, MaxBackoff: 2 * time.Millisecond, Run: func(ctx context.Context, j jobs.Job) error { ran <- j.Tenant; return nil }})
		for _, id := range []string{"a", "b"} {
			if _, err := q.Enqueue(in(t, id), db, "mail", "k", ""); err != nil {
				t.Fatal(err)
			}
		}
		whose.Lock()
		whose.gone["a"], whose.down = true, true
		whose.Unlock()
		start(t, q)
		// the store away: neither runs, neither dies
		time.Sleep(200 * time.Millisecond)
		if n := count(db, "state = 'dead'"); n != 0 || len(ran) != 0 {
			t.Errorf("%d dead and %d run while nothing could be decided", n, len(ran))
		}
		whose.Lock()
		whose.down = false
		whose.Unlock()
		eventually(t, "one dead", func() bool { return count(db, "state = 'dead' and last_error like '%no longer there%'") == 1 })
		eventually(t, "one done", func() bool { return count(db, "state = 'done'") == 1 })
		if got := <-ran; got != "b" || len(ran) != 0 {
			t.Errorf("ran for %q", got)
		}
	})
}

// a process built without the app's tenants does not run a tenant's work as
// everybody's; and a key an app with none has always written is only a key
func TestTheKeysOfAnAppWithoutTenantsAreItsOwn(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if !tenanted(t) {
			return
		}
		db := withJobs(t, b)
		q := quick(db, b)
		ran := make(chan string, 9)
		q.Register(jobs.Kind{Name: "mail", Attempts: 1, Run: func(ctx context.Context, j jobs.Job) error { ran <- j.Key; return nil }})
		if _, err := q.Enqueue(in(t, "a"), db, "mail", "k", ""); err != nil {
			t.Fatal(err)
		}
		tenant.Set(false)
		if _, err := q.Enqueue(context.Background(), db, "mail", "tenant:acme/invoice-3", ""); err != nil {
			t.Fatal(err)
		}
		start(t, q)
		eventually(t, "one dead", func() bool { return count(db, "state = 'dead'") == 1 })
		if got := <-ran; got != "tenant:acme/invoice-3" || len(ran) != 0 {
			t.Errorf("ran %q", got)
		}
	})
}

func TestARowSecurityPolicyReadsTheTransactionsTenant(t *testing.T) {
	if !tenanted(t) {
		return
	}
	db := postgresBackend.open(t)
	ctx := context.Background()
	exec := func(q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`create table invoices (tenant_id text not null, number int not null, total int not null, primary key (tenant_id, number))`)
	exec(`insert into invoices values ('a', 1, 10), ('b', 1, 20)`)
	if err := tenantpg.Check(ctx, db, "invoices", "nowhere"); err == nil || !strings.Contains(err.Error(), "enable row level security") || !strings.Contains(err.Error(), "no table nowhere") {
		t.Errorf("%v", err)
	}
	exec(`alter table invoices enable row level security`)
	exec(`alter table invoices force row level security`)
	exec(`create policy tenant on invoices using (tenant_id = current_setting('borgo.tenant', true)) with check (tenant_id = current_setting('borgo.tenant', true))`)
	// the lab's role is a superuser, whom no policy binds: the app's would not be
	role := "borgo_app_" + strings.ReplaceAll(t.Name(), "/", "_")
	role = strings.ToLower(role[:min(len(role), 60)])
	db.Exec(`drop role if exists ` + role)
	exec(`create role ` + role)
	defer func() { db.Exec(`drop owned by ` + role); db.Exec(`drop role ` + role) }()
	var schema string
	db.QueryRow(`select current_schema()`).Scan(&schema)
	exec(`grant usage on schema ` + schema + ` to ` + role)
	exec(`grant select, insert on invoices to ` + role)
	sum := func(ctx context.Context) (n int, err error) {
		err = tenantpg.Tx(ctx, db, func(tx *sql.Tx) error {
			if _, err := tx.Exec(`set local role ` + role); err != nil {
				return err
			}
			// the query that forgot its tenant_id
			return tx.QueryRow(`select coalesce(sum(total), 0) from invoices`).Scan(&n)
		})
		return n, err
	}
	for id, want := range map[string]int{"a": 10, "b": 20, "c": 0} {
		if n, err := sum(in(t, id)); err != nil || n != want {
			t.Errorf("%s: %d %v, want %d", id, n, err, want)
		}
	}
	err := tenantpg.Tx(in(t, "a"), db, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`set local role ` + role); err != nil {
			return err
		}
		_, err := tx.Exec(`insert into invoices values ('b', 2, 5)`)
		return err
	})
	if err == nil {
		t.Error("a wrote a row of b's")
	}
	if _, err := sum(ctx); !errors.Is(err, borgo.ErrTenantMissing) {
		t.Errorf("for no tenant: %v", err)
	}
	if _, err := sum(borgo.AcrossTenants(ctx, "x")); err == nil {
		t.Error("across tenants a transaction was opened")
	}
	// and the connection goes back knowing nobody
	db.SetMaxOpenConns(1)
	sum(in(t, "a"))
	var left sql.NullString
	if err := db.QueryRow(`select current_setting('borgo.tenant', true)`).Scan(&left); err != nil || left.String != "" {
		t.Errorf("left on the connection: %q %v", left.String, err)
	}
}
