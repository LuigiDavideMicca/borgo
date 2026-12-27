package borgo

import (
	"bytes"
	"sync/atomic"
	"time"
)

// A busy topic costs writes, not words: an event is encoded once and written
// to every socket that holds the topic, a system call each. On a replica of
// piazza with 2,200 sockets on one room three quarters of the CPU went there,
// and the app kept a batching of its own in front of Deliver.

var coalesceWindow atomic.Pointer[func(topic, event string) time.Duration]

const (
	// the longest a window may be: an event held back is one a page does not
	// show, and what waits is held in memory
	coalesceMost = time.Second
	// what one batch carries, well under the largest message a socket takes
	coalesceBytes = wsMaxMessage / 2
)

// Coalesce registers the one function that says which events may reach the
// sockets a few at a time, and how long one may wait for others: zero, or
// less, is not at all, and more than a second is taken as a second.
//
// The first event of a quiet topic goes out at once. Those that follow within
// its window wait for the window's end and go out together, in one write for
// each socket. An event with no window sends what waits on its topic first,
// so the order of a topic never changes. A page notices nothing: its
// subscribe callback is called once for each event, in order.
//
// It applies to the sockets this process holds, whatever the event came by:
// Push, PushEach, Deliver or a browser. What waits goes to the sockets that
// hold the topic when it is sent, not when it was said. The function is asked
// for every event, so it should only look at the names.
//
//	borgo.Coalesce(func(topic, event string) time.Duration {
//	    if event == "message" && strings.HasPrefix(topic, "room:") {
//	        return 100 * time.Millisecond
//	    }
//	    return 0
//	})
func Coalesce(window func(topic, event string) time.Duration) {
	if window == nil {
		panic("borgo.Coalesce: nil window")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.Coalesce: registered after borgo.Serve: events are already going out; register it in init() or before calling Serve")
	}
	if !coalesceWindow.CompareAndSwap(nil, &window) {
		panic("borgo.Coalesce: a window is already registered; decide every event inside one")
	}
	// which events are merged or held back, for every socket (owners.go)
	recordOwner("coalescing window", "Coalesce", "")
}

func windowOf(topic, event string) time.Duration {
	f := coalesceWindow.Load()
	if f == nil {
		return 0
	}
	return min((*f)(topic, event), coalesceMost)
}

// wsWindow is a topic whose window is running, and what waits for its end.
// All of it under the relay's mu; a topic gone quiet has none
type wsWindow struct {
	waiting []*wsEventWriter
	size    int
	timer   *time.Timer
	length  time.Duration
	ends    time.Time
}

// sendOrHold is an event on its way to the topic's sockets, sent now or kept
// for the end of the topic's window; called with mu held
func (h *wsRelay) sendOrHold(topic string, message *wsEventWriter, window time.Duration) {
	// nobody to send to, and nothing to keep: who joins next is not owed it
	if len(h.topics[topic]) == 0 {
		return
	}
	w := h.windows[topic]
	if window <= 0 || w == nil {
		if w != nil {
			h.sendWaiting(topic, w)
		}
		h.fanFrame(topic, message.frame())
		if window > 0 {
			w = &wsWindow{length: window, ends: time.Now().Add(window)}
			w.timer = time.AfterFunc(window, func() { h.windowEnded(topic, w) })
			if h.windows == nil {
				h.windows = map[string]*wsWindow{}
			}
			h.windows[topic] = w
		}
		return
	}
	n := len(message.body())
	if w.size+n > coalesceBytes {
		h.sendWaiting(topic, w)
	}
	w.waiting = append(w.waiting, message)
	w.size += n
	// an event that may wait less than the ones before it ends it for all
	w.length = window
	if ends := time.Now().Add(window); ends.Before(w.ends) {
		w.ends = ends
		w.timer.Reset(window)
	}
}

func (h *wsRelay) windowEnded(topic string, w *wsWindow) {
	h.mu.Lock()
	defer h.mu.Unlock()
	// a timer moved while it was firing calls twice
	if h.windows[topic] != w {
		return
	}
	if len(w.waiting) == 0 {
		delete(h.windows, topic)
		return
	}
	h.sendWaiting(topic, w)
	w.ends = time.Now().Add(w.length)
	w.timer.Reset(w.length)
}

// sendWaiting sends what waits, with mu held: to a socket whose client said
// it reads them, one frame holding a json array of the events; to any other
// - a tab opened before a deploy runs the client of the release before - the
// frame each event always was, all of them in one write
func (h *wsRelay) sendWaiting(topic string, w *wsWindow) {
	waiting := w.waiting
	w.waiting, w.size = nil, 0
	if len(waiting) == 0 {
		return
	}
	if len(waiting) == 1 {
		h.fanFrame(topic, waiting[0].frame())
		return
	}
	var batch, apart []byte
	for c := range h.topics[topic] {
		if c.batches {
			if batch == nil {
				bodies := make([][]byte, len(waiting))
				for i, m := range waiting {
					bodies[i] = m.body()
				}
				batch = wsFrame(wsOpText, append(append([]byte{'['}, bytes.Join(bodies, []byte{','})...), ']'))
			}
			c.send(batch)
			continue
		}
		if apart == nil {
			for _, m := range waiting {
				apart = append(apart, m.frame()...)
			}
		}
		c.send(apart)
	}
}
