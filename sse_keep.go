package borgo

// A hub that is kept: its events are numbered, the last of them stay in
// memory for a while, and every frame carries an id. A browser's EventSource
// sends the last id it read back by itself when it reconnects
// (Last-Event-ID), and is sent what it missed - or one "borgo-reset" event,
// which says that it cannot be and that the page asks for the state. A hub
// no Keep was called on takes none of this: its frames are the ones of the
// release before.
//
// The history is the queue. A stream of a kept hub has no channel of its
// own: it holds the number it last wrote and reads on from the history, so
// one that does not keep up is never skipped past in silence - it reads late,
// or is told it fell behind. Publish wakes the streams and waits for none.
// All of it under the hub's mu.
//
// An id is "<epoch>.<seq>.<cuts>.<admitted>.<expires>.<mac>": where the event
// stands, and the hub's word on where this reader may resume from - the token
// of ws_keep.go, made for an event stream, under the same key and for the
// session the request carries. The word is one for the whole stream; only
// the number changes from frame to frame.

import (
	"crypto/hmac"
	"encoding/base64"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// the event a kept hub sends a stream it cannot bring up to date
const sseResetEvent = "borgo-reset"

// the longest Last-Event-ID that is read at all
const sseLastIDMost = 160

type hubHistory struct {
	opts  KeepOptions
	epoch string
	// the number of the latest event, and how many times Forget cut
	seq, gen uint64
	// the latest events, the oldest at head, without their id line
	ring  []keptEvent
	head  int
	n     int
	bytes int
	// the streams, each woken when there is something to read
	streams map[chan struct{}]struct{}
	// a timer is set to let go of what ages out with nobody asking
	aging bool
}

func (k *hubHistory) at(i int) *keptEvent { return &k.ring[(k.head+i)%len(k.ring)] }

func (k *hubHistory) dropOldest() {
	e := k.at(0)
	k.bytes -= len(e.frame)
	*e = keptEvent{}
	k.head = (k.head + 1) % len(k.ring)
	k.n--
	if k.n == 0 {
		k.ring, k.head = nil, 0
	}
}

// empty lets go of the events and of the ring that held them
func (k *hubHistory) empty() {
	k.ring, k.head, k.n, k.bytes = nil, 0, 0, 0
}

func (k *hubHistory) expire(now int64) {
	oldest := now - int64(k.opts.For)
	for k.n > 0 && k.at(0).at < oldest {
		k.dropOldest()
	}
}

// Keep gives the hub a numbered history in this process: every event it
// publishes carries an id, and a browser that reconnects - EventSource does,
// by itself, with the last id it read - is sent what it missed, in order. A
// stream that cannot be brought up to date is sent one "borgo-reset" event:
// the moment to ask for the state.
//
//	var feed = borgo.NewSSEHub()
//
//	func init() { feed.Keep(borgo.KeepOptions{Events: 256, For: 10 * time.Minute}) }
//
// What is kept is bounded by Events, Bytes and For, in memory; it does not
// survive a restart and does not span instances - after either, a stream is
// reset once. A stream that does not keep up is no longer skipped past: it
// reads late, or is reset when the hub no longer holds what it missed.
//
// Call it once, before the hub publishes or serves.
func (h *SSEHub) Keep(opts KeepOptions) {
	opts, why := keepOptionsChecked(opts)
	if why != "" {
		panic(fmt.Sprintf("borgo: SSEHub.Keep: %s [BORGO_E2102]", why))
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.kept != nil {
		panic("borgo: SSEHub.Keep: the hub is already kept; say once how much [BORGO_E2103]")
	}
	if h.began {
		panic("borgo: SSEHub.Keep: called after the hub published or served: events are already going out unnumbered; call it where the hub is made [BORGO_E2103]")
	}
	h.kept = &hubHistory{opts: opts, epoch: newEpoch(), streams: map[chan struct{}]struct{}{}}
}

// Forget cuts the hub's history and ends the streams that are open: what it
// holds is let go of, and no id given so far is honoured. Every reader's
// EventSource comes back by itself, through the route that serves the hub and
// whatever guards it, and is reset once - so the guard decides, now, who
// reads on. For the moment somebody stops being allowed the stream: store the
// change, then call it. A hub has no way to end one reader's stream, so all
// of them come back.
//
// The cut is of this process: with more than one instance, call it on each.
// On a hub that is not kept it does nothing.
func (h *SSEHub) Forget() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if k := h.kept; k != nil {
		k.gen++
		k.empty()
		k.wake()
	}
}

func (k *hubHistory) wake() {
	for ch := range k.streams {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// publishKept numbers the frame and keeps it; called with h.mu held
func (h *SSEHub) publishKept(frame []byte) {
	k := h.kept
	now := time.Now().UnixNano()
	if k.seq == keepLastSeq {
		// the numbers are spent: another history from here, which every stream
		// learns by being ended and coming back
		k.empty()
		k.epoch, k.seq = newEpoch(), 0
	}
	k.seq++
	k.expire(now)
	// the latest event stays whatever its size: it is the app's own, and a
	// stream reads from here
	for k.n > 0 && (k.n == k.opts.Events || k.bytes+len(frame) > k.opts.Bytes) {
		k.dropOldest()
	}
	if k.n == len(k.ring) {
		grown := make([]keptEvent, min(max(2*len(k.ring), 4), k.opts.Events))
		for i := 0; i < k.n; i++ {
			grown[i] = *k.at(i)
		}
		k.ring, k.head = grown, 0
	}
	*k.at(k.n) = keptEvent{frame: frame, at: now}
	k.n++
	k.bytes += len(frame)
	if !k.aging {
		k.aging = true
		time.AfterFunc(k.opts.For+time.Millisecond, h.age)
	}
	k.wake()
}

// age lets go of what is older than For when nobody asked since
func (h *SSEHub) age() {
	h.mu.Lock()
	defer h.mu.Unlock()
	k := h.kept
	k.aging = false
	now := time.Now().UnixNano()
	k.expire(now)
	if k.n > 0 {
		k.aging = true
		time.AfterFunc(time.Duration(k.at(0).at+int64(k.opts.For)-now)+time.Millisecond, h.age)
	}
}

// hubClaim is a Last-Event-ID, read and checked against everything but the
// history itself
type hubClaim struct {
	signed             bool
	epoch              string
	seq, gen, admitted uint64
	// when its word was given, in milliseconds
	issued int64
}

// readLastEventID reads an id as the hub writes them. Whatever is wrong with
// it the answer is a claim that is not signed: the stream is reset, and never
// told why
func readLastEventID(key []byte, id, identity string, now time.Time) hubClaim {
	var claim hubClaim
	if len(id) > sseLastIDMost {
		return claim
	}
	parts := strings.Split(id, ".")
	if len(parts) != 6 || len(parts[0]) != epochLength {
		return claim
	}
	seq, ok := positionNumber(parts[1])
	gen, ok1 := positionNumber(parts[2])
	admitted, ok2 := positionNumber(parts[3])
	expires, ok3 := positionNumber(parts[4])
	given, err := base64.RawURLEncoding.DecodeString(parts[5])
	if !ok || !ok1 || !ok2 || !ok3 || err != nil {
		return claim
	}
	want := resumeMAC(key, "sse", "", parts[0], gen, admitted, int64(expires), identity)
	signed := hmac.Equal(want[:], given)
	claim.epoch, claim.seq, claim.gen, claim.admitted = parts[0], seq, gen, admitted
	claim.issued = int64(expires) - resumeTokenLife.Milliseconds()
	claim.signed = signed && now.UnixMilli() <= int64(expires)
	return claim
}

// hubWord is what follows the number in every id of one stream
func hubWord(key []byte, epoch string, gen, admitted uint64, now time.Time, identity string) string {
	token := resumeToken(key, "sse", "", epoch, gen, admitted, now, identity)
	return strings.TrimPrefix(token, resumeTokenVersion+"."+epoch)
}

func hubID(epoch string, seq uint64, word string) []byte {
	b := make([]byte, 0, 8+len(epoch)+wsSeqDigits+len(word))
	b = append(b, "id: "...)
	b = append(b, epoch...)
	b = append(b, '.')
	b = strconv.AppendUint(b, seq, 10)
	b = append(b, word...)
	return append(b, '\n')
}

// serveKept is one stream of a kept hub, until it ends
func (h *SSEHub) serveKept(stream *SSEStream, r *http.Request) {
	// read before the hub's lock is taken: the session may ask the app's
	// CheckSession
	key, who, now := resumeKey(), wsResumeIdentity(r), time.Now()
	lastID, came := "", false
	if given := r.Header.Values("Last-Event-ID"); len(given) > 0 {
		lastID, came = given[0], true
	}
	var claim hubClaim
	if came {
		claim = readLastEventID(key, lastID, who, now)
		// a word of before a ForgetFor that accepts this session is nobody's
		if data, has := sessionData(r); claim.signed && claim.issued <= forgottenFor(data, has) {
			claim.signed = false
		}
	}
	wake := make(chan struct{}, 1)

	h.mu.Lock()
	if h.shut {
		h.mu.Unlock()
		return
	}
	k := h.kept
	k.expire(now.UnixNano())
	// whole or not at all: this reader's own word, of this history, since the
	// last cut, from a position it was given and that the hub still reaches
	// the present from
	recovered := came && claim.signed && claim.epoch == k.epoch && claim.gen == k.gen &&
		claim.seq >= claim.admitted && claim.seq <= k.seq && k.seq-claim.seq <= uint64(k.n)
	cursor := k.seq
	if recovered {
		cursor = claim.seq
	}
	epoch, gen := k.epoch, k.gen
	k.streams[wake] = struct{}{}
	closed := h.closedChan()
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(k.streams, wake)
	}()

	// the stream's first word: where it stands, so that a browser that drops
	// before any event comes back with a place. An id with no data fires
	// nothing in the page and is kept as the last id all the same
	word := hubWord(key, epoch, gen, cursor, now, who)
	first := hubID(epoch, cursor, word)
	switch {
	case !came:
		first = append(first, '\n')
	case recovered:
		keepStats.sseRecovered.Add(1)
		first = append(first, '\n')
	default:
		keepStats.sseReset.Add(1)
		first = append(first, "event: "+sseResetEvent+"\ndata: {}\n\n"...)
	}
	if stream.write(first) != nil {
		return
	}

	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	// a stream that stays open is given another word before its own ends
	renew := time.NewTicker(resumeRenewAfter)
	defer renew.Stop()
	var burst [2 * sseQueued][]byte
	for {
		for {
			n, size, lost := 0, 0, false
			h.mu.Lock()
			k.expire(time.Now().UnixNano())
			if k.epoch != epoch || k.gen != gen {
				// the numbers were spent, or Forget cut the hub: ended, and
				// told so when it is back. After a Forget that is through the
				// route again and whatever guards it - a stream that stayed
				// open was read to its end by whoever held it, allowed or not
				// (L5 of the security review)
				h.mu.Unlock()
				return
			}
			if behind := k.seq - cursor; behind > uint64(k.n) {
				// what it has not read is no longer held: told once, and on
				// from the present, with a word of now
				lost, cursor = true, k.seq
			} else {
				for i := k.n - int(behind); i < k.n && n < len(burst) && size < wsBurstBytes; i++ {
					cursor++
					frame := k.at(i).frame
					burst[n], burst[n+1] = hubID(epoch, cursor, word), frame
					n, size = n+2, size+len(frame)
				}
			}
			at := cursor
			h.mu.Unlock()
			if lost {
				word = hubWord(key, epoch, gen, at, time.Now(), who)
				reset := append(hubID(epoch, at, word), "event: "+sseResetEvent+"\ndata: {}\n\n"...)
				if stream.write(reset) != nil {
					return
				}
				continue
			}
			if n == 0 {
				break
			}
			if stream.write(burst[:n]...) != nil {
				return
			}
			clear(burst[:n])
		}
		select {
		case <-stream.Done():
			return
		case <-closed:
			return
		case <-ping.C:
			if stream.Ping() != nil {
				return
			}
		case <-renew.C:
			// an id and no event: nothing fires in the page, and the browser
			// holds it as the last id it read. Everything up to cursor has
			// been written, so that is where the stream stands (L6 of the
			// security review)
			word = hubWord(key, epoch, gen, cursor, time.Now(), who)
			if stream.write(append(hubID(epoch, cursor, word), '\n')) != nil {
				return
			}
		case <-wake:
		}
	}
}
