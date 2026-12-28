# A background job

Since 1.4 work on a schedule is [`borgo.Cron`](cron.md): a spec, a name and a function, stopped with the server, run once across instances with a store. What follows is the shape underneath it, for a loop that is not a schedule - a watcher, a poller with a backoff of its own. A job is a goroutine started from `main`, and the one thing it needs from the framework is to know when the process is stopping. `borgo.Serve` owns the signals and tells nobody; `borgo.ServeContext` takes a context of yours, so the job and the server can share one.

```go
// every runs job at once and then every interval, until ctx ends. One run at
// a time: a run that outlasts the interval delays the next one, it does not
// overlap it.
func every(ctx context.Context, interval time.Duration, name string, job func(context.Context) error) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		runJob(ctx, name, job)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func runJob(ctx context.Context, name string, job func(context.Context) error) {
	// borgo recovers a handler that panics; a goroutine of yours is yours,
	// and a panic in it ends the process
	defer func() {
		if v := recover(); v != nil {
			log.Printf("%s: panicked: %v", name, v)
		}
	}()
	if err := job(ctx); err != nil && ctx.Err() == nil {
		log.Printf("%s: %v", name, err)
	}
}
```

`main` starts it, serves, and waits for the run in progress before it exits. It is not compiled here because it needs `os/signal`:

```go no-check
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// once the first signal has arrived, a second one ends the process:
	// what borgo.Serve does for a shutdown that takes too long
	go func() { <-ctx.Done(); stop() }()

	var jobs sync.WaitGroup
	jobs.Add(1)
	go func() {
		defer jobs.Done()
		every(ctx, time.Hour, "prune uploads", pruneUploads)
	}()

	// returns when ctx ends, after draining as Serve does
	if err := borgo.ServeContext(ctx); err != nil {
		log.Fatal(err)
	}
	stop()      // ServeContext also returns when its launcher died: end the jobs then too
	jobs.Wait() // the run in progress saw ctx end, and finishes or gives up
}
```

- **The job has to honour its context.** `jobs.Wait()` waits for as long as a run takes to notice that `ctx` ended; pass `ctx` to every query and outgoing call the job makes. The supervisor's stop grace covers the server's shutdown and the job's last run together.
- **It runs in every instance.** With [more than one](more-than-one-instance.md), each has its own ticker and the job runs once per instance per interval. Make the job safe to run twice, or let the database decide who runs it — a row claimed in a transaction, an advisory lock.
- **Under `borgo dev` it restarts with the binary**, on every Go change, and runs at once each time.
- **It is not a queue.** Nothing is kept between runs. Work that must survive a restart, be retried, or run once across instances belongs in [package `jobs`](jobs.md), a queue in Postgres or SQLite.
