// Package tagwatch is how borgotest hears which tags a handler invalidated:
// a list carried by the request, which borgo.InvalidateTags writes in. A
// request without one, every request of a served app, costs a look.
package tagwatch

import (
	"context"
	"sync"
)

// Watch is what one request's handler invalidated.
type Watch struct {
	mu   sync.Mutex
	tags []string
}

type key struct{}

// With is ctx carrying a new watch, and the watch.
func With(ctx context.Context) (context.Context, *Watch) {
	w := &Watch{}
	return context.WithValue(ctx, key{}, w), w
}

// Note adds tags to the watch ctx carries, when it carries one.
func Note(ctx context.Context, tags []string) {
	w, _ := ctx.Value(key{}).(*Watch)
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.tags = append(w.tags, tags...)
}

// Tags is what was noted so far, in order; nothing for no watch.
func (w *Watch) Tags() []string {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.tags...)
}
