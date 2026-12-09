// Package exposition is what a package of the module adds to /metrics
// besides borgo's own series: the cron package's, which cannot be written by
// the root package without the root importing what imports it.
package exposition

import (
	"strings"
	"sync"
)

var (
	mu      sync.Mutex
	writers []func(b *strings.Builder)
)

// Add has Write call w, from now on.
func Add(w func(b *strings.Builder)) {
	mu.Lock()
	writers = append(writers, w)
	mu.Unlock()
}

// Write is every writer added, in the order they were.
func Write(b *strings.Builder) {
	mu.Lock()
	now := append([]func(*strings.Builder){}, writers...)
	mu.Unlock()
	for _, w := range now {
		w(b)
	}
}
