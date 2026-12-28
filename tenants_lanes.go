package borgo

import (
	"sync"
	"time"
)

// Who may ask the app whose a name is, and when. Whether a name is invented is
// known only by its answer, so nobody is refused for asking: a name that has a
// tenant costs its asker nothing, and one that has none counts against the
// address it came from. Past its budget an address is asked for slowly, the
// newest question first, and every other address - and every name that had a
// tenant a moment ago - goes by another lane. Behind a proxy nobody declared
// the whole world is one address, and is then slow and still answered.

const (
	// questions at once: about names that had a tenant, about names never
	// seen, and for addresses over their budget
	tenantLooksKnown  = 32
	tenantLooksAtOnce = 32
	tenantLooksSlow   = 4
	// names with no tenant, in a minute from one client, before it is slow
	tenantMissesPerPeer = 120
	// a slow lane begins one question in this long
	tenantSlowEvery = 20 * time.Millisecond
	// how many wait for a place, and for how long
	tenantFreshWaiting = 2048
	tenantPlaceWait    = 8 * time.Second
	// as many as the slow lane begins in that wait: with fewer, a burst would
	// push out a name that was about to have its turn
	tenantSlowWaiting = int(tenantPlaceWait / tenantSlowEvery)
)

type tenantLane struct {
	most, room int
	every      time.Duration
	// the newest first, and the oldest given up on when there is no room: in
	// a flood what was asked just now is the likeliest to have somebody there
	newest bool

	mu      sync.Mutex
	running int
	next    time.Time
	waiting []chan bool
	timed   bool
}

// take waits for a place, false for none
func (l *tenantLane) take(wait time.Duration) bool {
	ready := make(chan bool, 1)
	l.mu.Lock()
	if len(l.waiting) >= l.room {
		if !l.newest {
			l.mu.Unlock()
			return false
		}
		l.waiting[0] <- false
		l.waiting = l.waiting[1:]
	}
	l.waiting = append(l.waiting, ready)
	l.pump()
	l.mu.Unlock()
	late := time.NewTimer(wait)
	defer late.Stop()
	select {
	case ok := <-ready:
		return ok
	case <-late.C:
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for i, other := range l.waiting {
		if other == ready {
			l.waiting = append(l.waiting[:i:i], l.waiting[i+1:]...)
			return false
		}
	}
	// given while the time ran out
	return <-ready
}

func (l *tenantLane) give() {
	l.mu.Lock()
	l.running--
	l.pump()
	l.mu.Unlock()
}

// pump gives the places there are. Called with the lock held
func (l *tenantLane) pump() {
	for l.running < l.most && len(l.waiting) > 0 && !l.timed {
		if l.every > 0 {
			now := time.Now()
			if wait := l.next.Sub(now); wait > 0 {
				l.timed = true
				time.AfterFunc(wait, func() {
					l.mu.Lock()
					l.timed = false
					l.pump()
					l.mu.Unlock()
				})
				return
			}
			l.next = now.Add(l.every)
		}
		at := 0
		if l.newest {
			at = len(l.waiting) - 1
		}
		ready := l.waiting[at]
		l.waiting = append(l.waiting[:at:at], l.waiting[at+1:]...)
		l.running++
		ready <- true
	}
}

type tenantLanes struct {
	known, fresh, slow, slowAsk *tenantLane
	misses                      *attemptLimiter
}

func newTenantLanes() tenantLanes {
	slow := func() *tenantLane {
		return &tenantLane{most: tenantLooksSlow, room: tenantSlowWaiting, every: tenantSlowEvery, newest: true}
	}
	return tenantLanes{
		known: &tenantLane{most: tenantLooksKnown, room: tenantNamesMost},
		fresh: &tenantLane{most: tenantLooksAtOnce, room: tenantFreshWaiting},
		slow:  slow(), slowAsk: slow(),
		misses: &attemptLimiter{most: tenantMissesPerPeer, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}},
	}
}

// over is whether a client has asked for too many names nobody has
func (l *tenantLanes) over(client string) bool { return client != "" && l.misses.wait(client) > 0 }

// enter waits for a turn to ask about a name; nil when there was none. slowed
// is closed when the turn is one of the slow lane
func (l *tenantLanes) enter(known bool, client string, slowed chan struct{}) *tenantLane {
	if known {
		if l.known.take(tenantPlaceWait) {
			return l.known
		}
		return nil
	}
	if !l.over(client) {
		if !l.fresh.take(tenantPlaceWait) {
			return nil
		}
		if !l.over(client) {
			return l.fresh
		}
		// its budget went while it waited
		l.fresh.give()
	}
	close(slowed)
	slow := l.slow
	if client == tenantAskClient {
		slow = l.slowAsk
	}
	if slow.take(tenantPlaceWait) {
		return slow
	}
	return nil
}

// tenantAskClient is who asks at /_tenant/ask: a lane of its own, so names
// invented at the pages' door hold up no certificate
const tenantAskClient = "ask"
