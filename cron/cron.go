// Package cron runs work on a schedule: "0 3 * * *", @hourly, @every 5m.
// borgo.Cron is its front door; a Scheduler of its own is for a program that
// does not run borgo.Serve.
//
// A job runs in the process that registered it. With a Store - a table in
// the app's Postgres or SQLite - every instance of the app registers the
// same jobs and each time of the schedule is run by one of them only, and a
// run still going in one instance counts as running in all of them.
//
// Without a Store each process runs every job on its own.
package cron

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"regexp"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/stopping"
)

// Overlap is what happens when a run's time comes and the job's previous
// run has not finished.
type Overlap int

const (
	// the time is skipped, and counted on /metrics; the default
	Skip Overlap = iota
	// the run waits for the one before it, and starts when it ends. One
	// waits at most: a third time that comes meanwhile is skipped
	Queue
)

// Missed is what happens to the times that passed while nothing could run
// them: the process was down - known only with a Store - or asleep, or so
// late to a time that later ones came too.
type Missed int

const (
	// they are counted on /metrics and not run; the next run is the next
	// time of the schedule. The default
	Forget Missed = iota
	// one run is made at once for all of them, as the latest
	RunOnce
)

// a time reached later than this is late: missed, not run on time
const late = time.Minute

// the longest a job sleeps before it looks at the clock again: under late, so
// that a time never passes for missed because of the sleep
const look = 30 * time.Second

// Job is one thing done on a schedule. Its fields are read by Add.
type Job struct {
	// what it is called in the logs, on /metrics and in the Store: letters,
	// digits, and _ . : -
	Name string
	// when: see Parse
	Spec string
	// the time zone of Spec's times; nil is UTC, which is the same on every
	// machine. A spec that begins with CRON_TZ= names its own
	Location *time.Location
	Overlap  Overlap
	Missed   Missed
	// how long one run may take before its context is done; 0 is no limit
	Timeout time.Duration
	// the table shared by the instances, for one run per time across all of
	// them; nil runs it in this process alone
	Store *Store
	Run   func(ctx context.Context) error
}

var jobName = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,100}$`)

// Check parses j's Spec and checks its fields, as Add does.
func (j Job) Check() (*Spec, error) {
	if !jobName.MatchString(j.Name) {
		return nil, fmt.Errorf("cron: %q is not a name for a job (letters, digits and _ . : -, at most 100)", j.Name)
	}
	if j.Run == nil {
		return nil, fmt.Errorf("cron: %s has no Run", j.Name)
	}
	if j.Overlap != Skip && j.Overlap != Queue {
		return nil, fmt.Errorf("cron: %s: Overlap is cron.Skip or cron.Queue", j.Name)
	}
	if j.Missed != Forget && j.Missed != RunOnce {
		return nil, fmt.Errorf("cron: %s: Missed is cron.Forget or cron.RunOnce", j.Name)
	}
	if j.Timeout < 0 {
		return nil, fmt.Errorf("cron: %s: a Timeout below zero", j.Name)
	}
	spec, err := Parse(j.Spec, j.Location)
	if err != nil {
		return nil, fmt.Errorf("%w (the job %s)", err, j.Name)
	}
	return spec, nil
}

// Scheduler runs the jobs added to it, from Start to Stop.
type Scheduler struct {
	// told when a run fails, a time is skipped or missed, and the Store
	// cannot be read; log.Printf
	Logf func(format string, args ...any)

	clock clock

	mu       sync.Mutex
	entries  []*entry
	started  bool
	stopping bool
	stopped  chan struct{}
	stop     chan struct{}
	loops    sync.WaitGroup
	runs     sync.WaitGroup
	// every run's context comes from this one, cancelled when the grace is over
	runCtx     context.Context
	cancelRuns context.CancelFunc
	unhook     func()
}

type entry struct {
	job   Job
	spec  *Spec
	stats *stats
	// running: a run of it is going, or waiting for the Store's lease
	running bool
	// a time that waits for the run going, under Queue
	pending time.Time
	holder  string
	// the last time this process took in the Store
	took time.Time
	// woken when a run ends
	done chan struct{}
}

// New is a scheduler with no jobs.
func New() *Scheduler {
	return &Scheduler{Logf: log.Printf, clock: realClock{}}
}

// Add checks j and adds it. A name added twice, and an Add after Start, are
// refused.
func (s *Scheduler) Add(j Job) error {
	spec, err := j.Check()
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started {
		return fmt.Errorf("cron: %s added after Start", j.Name)
	}
	for _, e := range s.entries {
		if e.job.Name == j.Name {
			return fmt.Errorf("cron: the job %s is added twice", j.Name)
		}
	}
	s.entries = append(s.entries, &entry{job: j, spec: spec, done: make(chan struct{}, 1)})
	return nil
}

// Start reads every Store once, to refuse a table that is not there, and
// then runs the jobs until Stop - or until borgo.Serve or ServeContext shuts
// down, which stops the scheduler with the requests in flight.
func (s *Scheduler) Start(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started {
		return errors.New("cron: Start called twice")
	}
	for _, e := range s.entries {
		if e.job.Store != nil {
			if err := e.job.Store.check(ctx); err != nil {
				return err
			}
		}
	}
	for _, e := range s.entries {
		if e.job.Store != nil {
			if err := e.job.Store.add(ctx, e.job.Name); err != nil {
				return err
			}
		}
	}
	if s.Logf == nil {
		s.Logf = func(string, ...any) {}
	}
	if s.clock == nil {
		s.clock = realClock{}
	}
	s.started = true
	s.stop = make(chan struct{})
	s.stopped = make(chan struct{})
	s.runCtx, s.cancelRuns = context.WithCancel(context.Background())
	s.unhook = stopping.Add(s.Stop)
	for _, e := range s.entries {
		e.stats = statsOf(e.job.Name)
		s.loops.Add(1)
		go s.loop(e)
	}
	return nil
}

// Stop starts nothing more and waits, until ctx is done, for the runs going
// on to finish. A run still going then has its context cancelled and is
// waited for two seconds more; what it held in the Store is let go. Stop
// after Stop, or before Start, does nothing.
func (s *Scheduler) Stop(ctx context.Context) {
	s.mu.Lock()
	if !s.started {
		s.mu.Unlock()
		return
	}
	if s.stopping {
		s.mu.Unlock()
		select {
		case <-s.stopped:
		case <-ctx.Done():
		}
		return
	}
	defer close(s.stopped)
	s.stopping = true
	close(s.stop)
	s.unhook()
	s.mu.Unlock()
	s.loops.Wait()

	finished := make(chan struct{})
	go func() { s.runs.Wait(); close(finished) }()
	select {
	case <-finished:
		return
	case <-ctx.Done():
	}
	s.cancelRuns()
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		s.Logf("borgo cron: a run did not stop when its context was cancelled; let go")
	}
	// a run let go keeps nothing: its lease is given back for the next time
	s.mu.Lock()
	type lease struct {
		store        *Store
		name, holder string
	}
	var held []lease
	for _, e := range s.entries {
		if e.holder != "" && e.job.Store != nil {
			held = append(held, lease{e.job.Store, e.job.Name, e.holder})
		}
	}
	s.mu.Unlock()
	for _, h := range held {
		h.store.release(h.name, h.holder)
	}
}

func (s *Scheduler) quitting() bool {
	select {
	case <-s.stop:
		return true
	default:
		return false
	}
}

// loop is one job's: it waits for each time, and fires it
func (s *Scheduler) loop(e *entry) {
	defer s.loops.Done()
	// Round takes the monotonic reading off: what is compared here is the wall
	seen := s.clock.Now().Round(0)
	cursor := seen
	// whether cursor is a time this loop ran, and not where it began
	ran := false
	if e.job.Store != nil {
		// what the instances last ran: the times after it that passed while
		// none was up are missed
		last, err := e.job.Store.last(context.Background(), e.job.Name)
		if err != nil {
			s.Logf("borgo cron: %s: read the last run: %v", e.job.Name, err)
		} else if !last.IsZero() {
			cursor = last
		}
	}
schedule:
	for {
		next := e.spec.Next(cursor)
		if next.IsZero() {
			return
		}
		e.stats.setNext(next)
		// a timer counts the time the machine was awake, and the schedule is the
		// clock's on the wall: after a suspend, or a clock set right, the two are
		// apart, so the wall is looked at again every so often
		for {
			now := s.clock.Now().Round(0)
			back := now.Before(seen)
			seen = now
			if back {
				if at := s.setBack(e, cursor, ran, now); !at.Equal(cursor) {
					cursor, ran = at, false
					continue schedule
				}
			}
			wait := next.Sub(now)
			if wait <= 0 {
				break
			}
			select {
			case <-s.stop:
				return
			case <-s.clock.After(min(wait, look)):
			}
		}
		if s.quitting() {
			return
		}
		now := seen
		// the latest time that has come: the ones before it are missed
		slot, missed := latest(e.spec, next, now)
		ran = now.Sub(slot) <= late || e.job.Missed == RunOnce
		if now.Sub(slot) > late {
			missed++
			if e.job.Missed == RunOnce {
				missed--
				s.fire(e, slot)
			}
		} else {
			s.fire(e, slot)
		}
		if missed > 0 {
			e.stats.skip("missed", missed)
			s.Logf("borgo cron: %s: %d time(s) missed, the latest %s", e.job.Name, missed, slot.Format(time.RFC3339))
		}
		cursor = slot
	}
}

// setBack is where the schedule goes on from when the clock on the wall was
// put back to now: from cursor, or from an earlier time.
//
// The wall will pass again over times it has passed. If it went back over them
// by no more than a minute, or the only one that will come again is the one
// that ran last, the schedule goes on after cursor: nothing runs twice for the
// few seconds a clock is put right by, nor a daily job for a few hours, and
// what is waited for is a minute, or one turn of the schedule, more than
// usual. Beyond that the clock was wrong and not a little fast, and a job that
// waited for it to catch up would be silent for as long as it was wrong by - a
// machine that boots in 2031 until the network tells it the year. Its schedule
// goes on from now, and the times that ran on the wrong clock run again as
// they come.
func (s *Scheduler) setBack(e *entry, cursor time.Time, ran bool, now time.Time) time.Time {
	if cursor.Sub(now) <= late || (ran && e.spec.Next(now).Equal(cursor)) {
		return cursor
	}
	// it may have been put back a look ago, and a time come since
	from := now.Add(-look)
	s.mu.Lock()
	took := e.took
	s.mu.Unlock()
	if e.job.Store != nil && took.After(now) {
		// what this process took by the wrong clock would refuse every time
		// before it, to every instance
		if err := e.job.Store.back(e.job.Name, took, from); err != nil {
			s.Logf("borgo cron: %s: the clock was set back, and %s stays taken: %v", e.job.Name, took.Format(time.RFC3339), err)
		}
	}
	return from
}

// counted one by one up to this many; past it, a store that last ran a
// minutely job a year ago is not walked through half a million times
const countMost = 10000

// latest is the last time of spec at or before now, from first, which has
// come, and how many came between them
func latest(spec *Spec, first, now time.Time) (time.Time, int) {
	slot, between := first, 0
	for between < countMost {
		after := spec.Next(slot)
		if after.IsZero() || after.After(now) {
			return slot, between
		}
		slot = after
		between++
	}
	// too many to count: look back from now, a window twice as wide each
	// time, for a time that has come, and walk forward from there
	for window := time.Minute; ; window *= 2 {
		from := spec.Next(now.Add(-window))
		if from.IsZero() || window > horizon {
			return slot, between
		}
		if from.After(now) {
			continue
		}
		for {
			after := spec.Next(from)
			if after.IsZero() || after.After(now) {
				return from, between
			}
			from = after
		}
	}
}

// fire runs the time slot of e, unless its last run is still going
func (s *Scheduler) fire(e *entry, slot time.Time) {
	s.mu.Lock()
	if e.running {
		if e.job.Overlap == Queue && e.pending.IsZero() {
			e.pending = slot
			s.mu.Unlock()
			return
		}
		s.mu.Unlock()
		e.stats.skip("overlap", 1)
		s.Logf("borgo cron: %s: the run of %s is skipped, the one before it still going", e.job.Name, slot.Format(time.RFC3339))
		return
	}
	e.running = true
	s.runs.Add(1)
	s.mu.Unlock()
	go s.run(e, slot)
}

func (s *Scheduler) run(e *entry, slot time.Time) {
	defer s.runs.Done()
	for {
		s.once(e, slot)
		s.mu.Lock()
		slot = e.pending
		e.pending = time.Time{}
		if slot.IsZero() || s.stopping {
			e.running = false
			s.mu.Unlock()
			return
		}
		s.mu.Unlock()
	}
}

// how long a time is asked for again when the database does not answer,
// doubling from the first of these to the second
const (
	askAgain     = 250 * time.Millisecond
	askAgainMost = 10 * time.Second
)

// take makes the time slot this instance's to run, with the lease under
// holder, or says that it is not: another instance's, or skipped. A database
// that does not answer is asked again while the time is of use: a minute, as
// for any time reached late, or for RunOnce until the next one, which is
// never kept waiting for this. After that the time is missed.
func (s *Scheduler) take(e *entry, slot time.Time, holder string) bool {
	store, at := e.job.Store, slot.Format(time.RFC3339)
	asked := s.clock.Now()
	pause, unsure := askAgain, false
	defer func() {
		// a claim whose answer was lost may have left the lease behind
		if unsure {
			store.release(e.job.Name, holder)
		}
	}()
	for {
		got, err := store.take(s.runCtx, e.job.Name, slot, holder, e.job.Overlap == Skip, unsure)
		wait := pause
		switch {
		case err != nil:
			if !unsure {
				s.Logf("borgo cron: %s: claim %s: %v", e.job.Name, at, err)
			}
			unsure = true
			useful := late
			if next := e.spec.Next(asked); !next.IsZero() && (e.job.Missed == RunOnce || next.Sub(asked) < late) {
				useful = next.Sub(asked)
			}
			if s.clock.Now().Add(pause).Sub(asked) >= useful {
				e.stats.skip("missed", 1)
				s.Logf("borgo cron: %s: the run of %s is missed, the database did not answer", e.job.Name, at)
				return false
			}
			pause = min(2*pause, askAgainMost)
		case got == ours:
			unsure = false
			return true
		case got == taken:
			return false
		case e.job.Overlap == Skip:
			e.stats.skip("overlap", 1)
			s.Logf("borgo cron: %s: the run of %s is skipped, another instance's still going", e.job.Name, at)
			return false
		default:
			// Queue: the time is left as it is until the run going in
			// another instance ends, for whichever asks first then
			asked, pause, wait = s.clock.Now(), askAgain, time.Second
		}
		select {
		case <-s.stop:
			return false
		case <-s.clock.After(wait):
		}
	}
}

func (s *Scheduler) once(e *entry, slot time.Time) {
	ctx := s.runCtx
	if store := e.job.Store; store != nil {
		holder := token()
		if !s.take(e, slot, holder) {
			return
		}
		s.mu.Lock()
		e.holder, e.took = holder, slot
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			e.holder = ""
			s.mu.Unlock()
			store.release(e.job.Name, holder)
		}()
		var cancel context.CancelFunc
		ctx, cancel = context.WithCancel(ctx)
		defer cancel()
		beat := make(chan struct{})
		defer close(beat)
		go func() {
			for {
				select {
				case <-beat:
					return
				case <-s.clock.After(leaseFor / 3):
				}
				ok, err := store.renew(e.job.Name, holder)
				if err != nil {
					s.Logf("borgo cron: %s: renew the lease: %v", e.job.Name, err)
					continue
				}
				if !ok {
					// the lease ran out and another instance may have taken
					// the job: this run is no longer the only one
					s.Logf("borgo cron: %s: the lease was lost; the run is cancelled", e.job.Name)
					cancel()
					return
				}
			}
		}()
	}
	if e.job.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, e.job.Timeout)
		defer cancel()
	}
	ctx = context.WithValue(ctx, scheduledKey{}, slot)
	e.stats.begin()
	began := time.Now()
	err := safely(ctx, e.job.Run)
	e.stats.end(err == nil, time.Since(began), s.clock.Now())
	if err != nil {
		s.Logf("borgo cron: %s: the run of %s failed: %v", e.job.Name, slot.Format(time.RFC3339), err)
	}
}

type scheduledKey struct{}

// Scheduled is the time of the schedule a run was started for, from the
// context its Run is given: 03:00 for the nightly run, whenever it began.
// It names the period the run is about - a report of the day before it, a
// key that makes a second run of the same time harmless. Zero outside a
// run.
func Scheduled(ctx context.Context) time.Time {
	t, _ := ctx.Value(scheduledKey{}).(time.Time)
	return t
}

func safely(ctx context.Context, run func(context.Context) error) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("it panicked: %v", p)
		}
	}()
	return run(ctx)
}

func token() string {
	b := make([]byte, 12)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// clock is time, for the tests to move
type clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }
