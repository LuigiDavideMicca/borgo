package borgo

import (
	"container/list"
	"sync"
	"sync/atomic"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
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
	// by id and by host name, when each was last forgotten, the oldest first.
	// Past the bound the oldest goes and leaves its number as the floor: an
	// answer of before that may be of the name nobody remembers, and is old
	last  map[string]*list.Element
	order *list.List
	floor uint64
	// the streams open for a tenant, and what ends each
	streams map[*SSEStream]*tenant.T
}

type tenantAged struct {
	name string
	at   uint64
}

// tenantAge is the number an answer that is about to be asked for is given
func tenantAge() uint64 { return tenantAges.serial.Load() }

// ageTenant makes every answer about a name old, and says with which number
func ageTenant(name string) uint64 {
	a := &tenantAges
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.serial.Add(1)
	if a.last == nil {
		a.last, a.order = map[string]*list.Element{}, list.New()
	}
	if e := a.last[name]; e != nil {
		e.Value = tenantAged{name, now}
		a.order.MoveToBack(e)
		return now
	}
	a.last[name] = a.order.PushBack(tenantAged{name, now})
	if a.order.Len() > tenantNamesMost {
		gone := a.order.Remove(a.order.Front()).(tenantAged)
		delete(a.last, gone.name)
		a.floor = gone.at
	}
	return now
}

func (a *tenantAgesOf) at(name string) uint64 {
	if e := a.last[name]; e != nil {
		return e.Value.(tenantAged).at
	}
	return 0
}

// staleTenant is whether t was forgotten since it was asked for, or may have
// been: for what is about to be let in or kept, which asks again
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
	return a.floor > t.Age || a.at(t.ID) > t.Age || a.at(t.Host) > t.Age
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

// endForgotten closes what is open for a name that was just forgotten, with
// the number ageTenant gave. The browser opens each again, and is judged as
// whoever has the name now. It asks about that name and not staleTenant: what
// is open for anybody else is no older for a name that went to make room
func endForgotten(name string, at uint64) {
	is := func(t *tenant.T) bool { return t != nil && t.Age < at && (t.ID == name || t.Host == name) }
	a := &tenantAges
	a.mu.Lock()
	var over []*SSEStream
	for s, t := range a.streams {
		if is(t) {
			over = append(over, s)
		}
	}
	a.mu.Unlock()
	for _, s := range over {
		s.Close()
	}
	for _, own := range processRelay.Load().relaysOf(everyTenant) {
		own.closeForgotten(is)
	}
}

func (h *wsRelay) closeForgotten(is func(*tenant.T) bool) {
	h.mu.Lock()
	var over []*wsConn
	for c, m := range h.members {
		if is(m.of) {
			over = append(over, c)
		}
	}
	h.mu.Unlock()
	for _, c := range over {
		c.close(wsCloseTryAgainLater, wsDialAgain)
		h.leave(c)
	}
}
