package borgo

import (
	"sync"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/internal/tenant"
)

// A tenant's answer and what outlives the moment it was given: a page being
// rendered, a socket about to join, a stream open since yesterday. Each
// ForgetTenant has a number, an answer remembers the one before it was asked
// for, and whatever is about to keep something for longer than a request asks
// first whether its tenant was forgotten since. Forgetting puts the number up
// before it goes through what is open: a thing that was not there yet finds
// the number, and one that was is found.
var tenantAges tenantAgesOf

type tenantAgesOf struct {
	serial atomic.Uint64
	mu     sync.Mutex
	// by id and by host name, when each was last forgotten; past the bound
	// they go, and every answer of before the floor is old
	last  map[string]uint64
	floor uint64
	// the streams open for a tenant, and what ends each
	streams map[*SSEStream]*tenant.T
}

// age is the number an answer that is about to be asked for is given
func tenantAge() uint64 { return tenantAges.serial.Load() }

func ageTenant(name string) {
	a := &tenantAges
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.serial.Add(1)
	if a.last == nil || len(a.last) >= tenantNamesMost {
		if a.last != nil {
			a.floor = now
		}
		a.last = map[string]uint64{}
	}
	a.last[name] = now
}

// staleTenant is whether t was forgotten since it was asked for
func staleTenant(t *tenant.T) bool {
	a := &tenantAges
	if t == nil || a.serial.Load() == t.Age {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.stale(t)
}

func (a *tenantAgesOf) stale(t *tenant.T) bool {
	return a.floor > t.Age || a.last[t.ID] > t.Age || a.last[t.Host] > t.Age
}

// watchTenant ends the stream when its tenant is forgotten, at once if it was.
// The function takes the stream off
func watchTenant(s *SSEStream, t *tenant.T) func() {
	a := &tenantAges
	a.mu.Lock()
	if a.stale(t) {
		a.mu.Unlock()
		s.Close()
		return func() {}
	}
	if a.streams == nil {
		a.streams = map[*SSEStream]*tenant.T{}
	}
	a.streams[s] = t
	a.mu.Unlock()
	return func() {
		a.mu.Lock()
		delete(a.streams, s)
		a.mu.Unlock()
	}
}

// endForgotten closes what is open for an answer that was forgotten. The
// browser opens each again, and is judged as whoever has the name now
func endForgotten() {
	a := &tenantAges
	a.mu.Lock()
	var over []*SSEStream
	for s, t := range a.streams {
		if a.stale(t) {
			over = append(over, s)
		}
	}
	a.mu.Unlock()
	for _, s := range over {
		s.Close()
	}
	for _, own := range processRelay.Load().relaysOf(everyTenant) {
		own.closeForgotten()
	}
}

func (h *wsRelay) closeForgotten() {
	h.mu.Lock()
	var over []*wsConn
	for c, m := range h.members {
		if staleTenant(m.of) {
			over = append(over, c)
		}
	}
	h.mu.Unlock()
	for _, c := range over {
		c.close(wsCloseTryAgainLater, wsDialAgain)
		h.leave(c)
	}
}
