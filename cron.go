package borgo

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
)

// the jobs borgo.Cron registered, started by every Serve and ServeContext
var crons struct {
	mu      sync.Mutex
	jobs    []*cron.Job
	serving bool
	// serving was set by the boot's check, before the jobs were judged, and
	// no run has started them yet: the check's to undo (owners.go)
	byBoot bool
}

// Cron runs run on spec, under name, in the process that runs Serve or
// ServeContext: from when it starts serving to its shutdown, which gives a
// run going on the same grace as the requests in flight. spec is cron's five
// fields, "0 3 * * *", a shorthand such as @hourly, or @every 5m; see
// cron.Parse. The times are UTC unless the job's Location, or a CRON_TZ=
// before the spec, says otherwise.
//
// The job it returns is read when serving starts: set its other fields
// before - Location, Overlap (cron.Skip or cron.Queue), Missed (cron.Forget
// or cron.RunOnce), Timeout, and Store, which makes one run per time across
// every instance of the app.
//
//	nightly := borgo.Cron("0 3 * * *", "nightly-report", sendReport)
//	nightly.Store = cron.NewStore(db, cron.Postgres) // in main, once db is open
//
// It panics on a spec cron cannot read, a name taken, and once serving has
// started: a typo is cheapest at boot.
func Cron(spec, name string, run func(ctx context.Context) error) *cron.Job {
	j := &cron.Job{Name: name, Spec: spec, Run: run}
	if _, err := j.Check(); err != nil {
		panic("borgo.Cron: " + err.Error())
	}
	crons.mu.Lock()
	defer crons.mu.Unlock()
	if crons.serving {
		panic("borgo.Cron: " + name + " registered after borgo.Serve: it would never run; register it in init() or before calling Serve")
	}
	for _, taken := range crons.jobs {
		if taken.Name == name {
			panic("borgo.Cron: the job " + name + " is registered twice")
		}
	}
	crons.jobs = append(crons.jobs, j)
	recordOwner("scheduled job", name, "")
	return j
}

// startCrons starts a scheduler of the registered jobs, which the shutdown
// stops with the requests in flight, through internal/stopping
func startCrons() error {
	crons.mu.Lock()
	crons.serving, crons.byBoot = true, false
	jobs := make([]cron.Job, 0, len(crons.jobs))
	for _, j := range crons.jobs {
		jobs = append(jobs, *j)
	}
	crons.mu.Unlock()
	if len(jobs) == 0 {
		return nil
	}
	// BORGO_CRON=0: a process that serves and runs no schedule - the api
	// borgo export runs for its loaders, or an instance kept out of them
	if v := os.Getenv("BORGO_CRON"); v != "" {
		on, err := strconv.ParseBool(v)
		if err != nil {
			return fmt.Errorf(`borgo: BORGO_CRON: invalid value %q (want "1"/"true" or "0"/"false"; unset means on)`, v)
		}
		if !on {
			return nil
		}
	}
	s := cron.New()
	for _, j := range jobs {
		if err := s.Add(j); err != nil {
			return err
		}
	}
	// the Stores are read once: a table that is not there refuses the boot
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return s.Start(ctx)
}

// servingEnded lets the registered jobs be changed again, between two runs
// of ServeContext in one process
func servingEnded() {
	crons.mu.Lock()
	crons.serving, crons.byBoot = false, false
	crons.mu.Unlock()
}
