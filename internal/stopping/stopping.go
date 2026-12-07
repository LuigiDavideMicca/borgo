// Package stopping is what borgo's own shutdown stops besides its listeners:
// work a package of the module started, such as a jobs.Queue, that has to be
// given the same grace as the requests in flight.
package stopping

import (
	"context"
	"sync"
)

type hook struct{ stop func(ctx context.Context) }

var (
	mu    sync.Mutex
	hooks = map[*hook]struct{}{}
)

// Add has Run call stop; the func it returns takes it out again.
func Add(stop func(ctx context.Context)) (remove func()) {
	h := &hook{stop: stop}
	mu.Lock()
	hooks[h] = struct{}{}
	mu.Unlock()
	return func() {
		mu.Lock()
		delete(hooks, h)
		mu.Unlock()
	}
}

// Run calls every stop added, all at once, and returns when the last has.
// ctx ends when the grace does.
func Run(ctx context.Context) {
	mu.Lock()
	now := make([]*hook, 0, len(hooks))
	for h := range hooks {
		now = append(now, h)
	}
	mu.Unlock()
	var wg sync.WaitGroup
	for _, h := range now {
		wg.Go(func() { h.stop(ctx) })
	}
	wg.Wait()
}
