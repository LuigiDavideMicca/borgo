package borgo

// A revocation, across instances. Forget and the revocation a Disconnect
// makes change what this process honours, and a token is given by one
// process: on two instances, a member removed through one kept the word the
// other had given (M3 of the security review). The histories stay where
// they are - each instance numbers what it delivers - and what crosses the
// bus is only what was revoked: the names of the topics that were cut, and
// the readers whose tokens ended, each as the hash a socket is remembered
// by. The same two ends as FanOut and Deliver, on the same bus:
//
//	borgo.FanOutForget(func(cut json.RawMessage) error {
//		return bus.Publish("borgo-forget", cut) // to every instance
//	})
//	bus.Listen("borgo-forget", func(cut json.RawMessage) {
//		borgo.DeliverForget(cut) // revoked in this instance too
//	})
//
// Unlike a Push, a revocation is made in this process first and handed to
// the bus after: it holds here whatever the bus does, and what the bus
// brings back to the instance that sent it is passed over.

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type forgetFanOutFunc func(cut json.RawMessage) error

var forgetFanOut atomic.Pointer[forgetFanOutFunc]

// FanOutForget sets where a revocation goes when this process is one of
// several: every Forget, and every Disconnect that closed a socket, hands
// send what it revoked, after revoking it here. What send is given is for
// DeliverForget on the other instances, as it is; a Postgres NOTIFY carries
// it, since one message stays under 4,000 bytes and a larger revocation is
// sent as several. nil takes it away.
//
// An error from send is returned by Forget; Disconnect, which returns a
// count, logs it. Either way the revocation holds in this process.
//
// Without one, Forget and Disconnect revoke in the process they run in and
// in no other: a reader whose token another instance gave resumes there.
// SSEHub.Forget is not handed on - call it on every instance.
func FanOutForget(send func(cut json.RawMessage) error) {
	if send == nil {
		forgetFanOut.Store(nil)
		return
	}
	f := forgetFanOutFunc(send)
	forgetFanOut.Store(&f)
}

// DeliverForget revokes in this process what another instance revoked: what
// the listening end of a FanOutForget calls with what the bus brought. The
// topics named are cut as Forget cuts them. The readers named resume from no
// token given so far, and their sockets on this instance are closed to dial
// again and pass CanSubscribe, as after a Disconnect here; a handshake of
// one of them that is being judged is sent back. What this instance sent
// itself is passed over. Without a relay in the process it does nothing.
//
// It returns an error, and revokes nothing, for a message that is not what
// FanOutForget handed on: log it, since a revocation that did not arrive is
// a reader who may still resume here.
//
// A topic that was cut closes nobody's socket: a member taken out through
// an instance where they had no socket open is still connected to this one.
// Close them here too - ForgetReaders does, on every instance, and without
// a reader key the app calls Disconnect in each.
func DeliverForget(cut json.RawMessage) error {
	m, readers, err := readForget(cut)
	if err != nil {
		return err
	}
	if relay := processRelay.Load(); relay != nil {
		relay.forget(m.From, m.Topics, readers, m.Held)
	}
	return nil
}

// readForget is a revocation as the bus brought it, with its readers named
// as this process names them
func readForget(cut json.RawMessage) (m forgetMessage, readers []string, err error) {
	if len(cut) > forgetMessageBytesMost {
		// FanOutForget hands on nothing this long: not ours, and not read
		return m, nil, fmt.Errorf("borgo.DeliverForget: a message of %d bytes, and borgo.FanOutForget hands on none of more than %d: it is not a revocation of this app's, and nothing was revoked", len(cut), forgetMessageBytesMost)
	}
	if err := json.Unmarshal(cut, &m); err != nil || m.V != forgetMessageVersion || (len(m.Topics) == 0 && len(m.Readers) == 0) {
		return m, nil, fmt.Errorf("borgo.DeliverForget: not a revocation as borgo.FanOutForget hands them on: deliver what the bus was given, as it was")
	}
	if key := forgetBusKey(); key != nil && !hmac.Equal([]byte(forgetMAC(key, m)), []byte(m.Mac)) {
		return m, nil, fmt.Errorf("borgo.DeliverForget: the message is not signed with this instance's BORGO_REALTIME_BUS_KEY, and nothing was revoked: every instance is given the same key, and whoever else writes to the bus has none")
	}
	for i, reader := range m.Readers {
		sum, err := base64.RawURLEncoding.DecodeString(reader)
		if err != nil || len(sum) != sha256.Size {
			return m, nil, fmt.Errorf("borgo.DeliverForget: not a revocation as borgo.FanOutForget hands them on: reader %d does not read", i)
		}
		readers = append(readers, readerPrefix+string(sum))
	}
	return m, readers, nil
}

const forgetMessageVersion = 1

// how many Forgets a handshake can be judged across and still be told what
// they named, and how many topics of one are remembered by name
const (
	forgetsRemembered = 64
	forgetTopicsNamed = 64
)

// noteForget remembers that these topics were forgotten, for the handshakes
// being judged now: one that asks for any of them holds an answer of
// CanSubscribe that may be of before the change, and is sent back to be
// judged again. Only those - counted with the Disconnects, every Forget sent
// back every handshake of the process, and a user who could make the app
// call it held off all of its new sockets (L7 of the security review).
// Called with mu held
func (h *wsRelay) noteForget(topics []string) {
	serial := h.forgets.Load() + 1
	named := []string(nil)
	if len(topics) <= forgetTopicsNamed {
		named = slices.Clone(topics)
	}
	h.forgotten[serial%forgetsRemembered] = named
	h.forgets.Store(serial)
}

// forgottenSince is whether a Forget since the count seen named one of these
// topics - or may have: more Forgets than are remembered, or one of more
// topics than are named. Called with mu held
func (h *wsRelay) forgottenSince(seen uint64, topics []string) bool {
	now := h.forgets.Load()
	if now-seen > forgetsRemembered {
		return true
	}
	for serial := seen + 1; serial <= now; serial++ {
		named := h.forgotten[serial%forgetsRemembered]
		if named == nil {
			return true
		}
		for _, topic := range named {
			if slices.Contains(topics, topic) {
				return true
			}
		}
	}
	return false
}

// what the names of one message come to at most, in bytes as they are
// written: a Postgres NOTIFY carries fewer than 8,000, a message is told to
// stay under 4,000, and what it says beside its names is under 300
const forgetMessageMost = 3600

// what a message is at most, as DeliverForget takes one
const forgetMessageBytesMost = 4000

// forgetBusKey is BORGO_REALTIME_BUS_KEY: with it every revocation handed to
// the bus is signed, and DeliverForget takes none that is not. Whoever can
// write to the bus can otherwise cut any topic of any instance, as often as
// they like (N8 of the second security review) - they can read nothing by
// it, and can make every reader refetch. nil when unset
func forgetBusKey() []byte {
	if key := os.Getenv("BORGO_REALTIME_BUS_KEY"); key != "" {
		return []byte(key)
	}
	return nil
}

// forgetBusKeyRefusal is why the boot stops for the key that is set
func forgetBusKeyRefusal() error {
	if key := forgetBusKey(); key != nil && len(key) < 32 {
		return fmt.Errorf("borgo: BORGO_REALTIME_BUS_KEY is %d bytes, and a key is at least 32 (openssl rand -base64 48): the same in every instance, or unset in all [BORGO_E2105]", len(key))
	}
	return nil
}

// forgetMAC is the signature of a message: an HMAC of it as it is written
// without one
func forgetMAC(key []byte, m forgetMessage) string {
	m.Mac = ""
	written, _ := json.Marshal(m)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("borgo realtime forget v1\n"))
	mac.Write(written)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// forgetNameSize is what a name costs in a message: as JSON writes it, which
// for an ampersand or an angle bracket is six bytes, and its comma. Counted
// by its length, twenty topic names of such characters were one message of
// 15,000 bytes, which a NOTIFY refuses - and the other instances never cut
// (N7 of the second security review)
func forgetNameSize(name string) int {
	written, _ := json.Marshal(name)
	return len(written) + 1
}

type forgetMessage struct {
	V int `json:"v"`
	// the instance that revoked, which passes its own message over
	From    string   `json:"from"`
	Topics  []string `json:"topics,omitempty"`
	Readers []string `json:"readers,omitempty"`
	// the topics the sockets of those readers held when they were closed:
	// what an instance past its bound of readers cuts in their place
	Held []string `json:"held,omitempty"`
	// with BORGO_REALTIME_BUS_KEY: forgetMAC
	Mac string `json:"mac,omitempty"`
}

// forgetDelivered is DeliverForget for this relay
func (h *wsRelay) forgetDelivered(cut json.RawMessage) error {
	m, readers, err := readForget(cut)
	if err == nil {
		h.forget(m.From, m.Topics, readers, m.Held)
	}
	return err
}

// forget applies a revocation another instance made. Past this instance's
// bound of readers a mark becomes the cut of the topics the message says
// those readers' sockets held, as it was where they were closed. It was the
// cut of every history here - the receiver knew no topics - and a receiver
// holds the marks of the whole fleet, so it is past the bound first (N3 of
// the second security review)
func (h *wsRelay) forget(from string, topics, readers, held []string) {
	if from == h.id {
		return
	}
	// the sockets of those readers on this instance are closed first, as a
	// Disconnect here would have: each dials again and passes CanSubscribe.
	// Left open they read on, and were given a fresh token of after the
	// mark twelve hours later (N6 of the second security review)
	h.closeReaders(readers)
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(topics) > 0 {
		h.noteForget(topics)
		h.cutAt(topics)
	}
	for _, who := range readers {
		h.revoke(who, held)
	}
}

// closeReaders closes the sockets of these readers, to dial again, and
// reports how many: out of the relay before their readers are marked, so
// that none is given a token of after the mark. Called without mu
func (h *wsRelay) closeReaders(readers []string) int {
	if len(readers) == 0 {
		return 0
	}
	h.mu.Lock()
	var theirs []*wsConn
	for c, m := range h.members {
		if m.who != "" && m.who != readerNobody && slices.Contains(readers, m.who) {
			theirs = append(theirs, c)
		}
	}
	h.mu.Unlock()
	for _, c := range theirs {
		c.close(wsCloseTryAgainLater, wsDialAgain)
		h.leave(c)
	}
	return len(theirs)
}

// revoked is what a Forget or a Disconnect of this process revoked, for the
// other instances: the topics that were cut and the readers whose tokens
// ended
type revoked struct {
	topics, readers []string
	// by reader, the topics its closed sockets held
	held map[string][]string
}

// tell hands what was revoked to the bus, in as many messages as it takes.
// The first error is the one returned, and the rest is still sent
func (h *wsRelay) tell(cut revoked) error {
	send := forgetFanOut.Load()
	if send == nil || (len(cut.topics) == 0 && len(cut.readers) == 0) {
		return nil
	}
	var first error
	m := forgetMessage{V: forgetMessageVersion, From: h.id}
	size := 0
	inHeld := map[string]bool{}
	key := forgetBusKey()
	flush := func() {
		if m.Mac = ""; key != nil {
			m.Mac = forgetMAC(key, m)
		}
		raw, err := json.Marshal(m)
		if err == nil {
			err = (*send)(raw)
		}
		if err != nil && first == nil {
			first = err
		}
		m.Topics, m.Readers, m.Held, size = nil, nil, nil, 0
		clear(inHeld)
	}
	sized := forgetNameSize
	for _, topic := range cut.topics {
		if size > 0 && size+sized(topic) > forgetMessageMost {
			flush()
		}
		m.Topics = append(m.Topics, topic)
		size += sized(topic)
	}
	// a reader travels with the topics its sockets held: where they do not
	// fit one message, it is named again in the next with the rest
	pair := func(reader, topic string) {
		named := len(m.Readers) > 0 && m.Readers[len(m.Readers)-1] == reader
		cost := 0
		if !named {
			cost += sized(reader)
		}
		if topic != "" && !inHeld[topic] {
			cost += sized(topic)
		}
		if size > 0 && size+cost > forgetMessageMost {
			flush()
			named = false
		}
		if !named {
			m.Readers = append(m.Readers, reader)
			size += sized(reader)
		}
		if topic != "" && !inHeld[topic] {
			m.Held, inHeld[topic] = append(m.Held, topic), true
			size += sized(topic)
		}
	}
	for _, who := range cut.readers {
		reader := base64.RawURLEncoding.EncodeToString([]byte(strings.TrimPrefix(who, readerPrefix)))
		topics := slices.Clone(cut.held[who])
		slices.Sort(topics)
		topics = slices.Compact(topics)
		if len(topics) == 0 {
			pair(reader, "")
		}
		for _, topic := range topics {
			pair(reader, topic)
		}
	}
	if size > 0 {
		flush()
	}
	return first
}

// said when a Disconnect could not tell the other instances: it returns a
// count, and a revocation that stopped at this process is not to be silent
func sayForgetNotTold(err error) {
	log.Printf("borgo: Disconnect revoked in this process, and borgo.FanOutForget could not tell the other instances: %v - a reader whose token another instance gave may still resume there", err)
}

// how many ForgetFor calls of a day are remembered one by one. Each is asked
// at every handshake that comes back with a session and a position, so the
// bound is also on what such a handshake costs
var forgetForMost = 256

// the ForgetFor calls no token has outlived yet, and the moment up to which
// every token ended when there were more than are remembered
var forgetFors struct {
	mu    sync.Mutex
	calls []forgetFor
	floor int64
}

type forgetFor struct {
	// in milliseconds, as a token's times are
	at      int64
	accepts func(session json.RawMessage) bool
}

func clearForgetFors() {
	forgetFors.mu.Lock()
	forgetFors.calls, forgetFors.floor = nil, 0
	forgetFors.mu.Unlock()
}

// ForgetFor ends every resume token of the readers whose session match
// accepts - on every kept topic and every kept hub, whichever socket or
// stream was given them, open or not - and closes the sockets of those
// sessions that are open, as Disconnect does; it reports how many. It is
// the call for an account that lost access everywhere: suspended, deleted,
// or stripped of a role by a flag CanSubscribe reads, with its sessions
// left as they are. Call it after the change is stored.
//
//	suspend(user)
//	borgo.ForgetFor(func(me Me) bool { return me.UserID == user })
//
// Disconnect ends the tokens of the sessions whose sockets it finds open,
// and Forget those of the topics it is given, for everybody. Neither
// reaches a session with no socket open, on another device, on topics the
// handler cannot list. ForgetFor does: match is kept for as long as a token
// lives, a day, and asked at each handshake and each stream that comes back
// with a position - so it must answer from the session alone, quickly, and
// for the whole day. A reader let back in starts from the present.
//
// T is the type the app gives SetSession, decoded as GetSession decodes it.
// A reader with no session is never matched: in an app whose CanSubscribe
// does not read borgo's session, Forget is the call. The streams of a hub
// that are open are not ended; (*SSEHub).Forget ends them.
//
// Every handshake in flight is sent back to dial again, as after a
// Disconnect. forgetForMost calls of one day are remembered; past that,
// every token given so far in the process ends - each reader refetches
// once - and borgo_ws_revocations_widened_total counts it.
//
// It is of this process, as Disconnect is: match is a function and crosses
// no bus. With more than one instance, send the change on the app's bus and
// call it in each.
func ForgetFor[T any](match func(session T) bool) int {
	var said sync.Once
	accepts := func(raw json.RawMessage) (ended bool) {
		// no session, or one stored as null, which would decode into any T
		if len(raw) == 0 || string(raw) == "null" {
			return false
		}
		var session T
		if json.Unmarshal(raw, &session) != nil {
			return false
		}
		// match is the app's, and is asked for a day on the goroutines of
		// handshakes that were already answered: one that panicked there
		// left its socket answered and never served, at every dial (N4 of
		// the second security review). A panic is the answer yes - this
		// session's tokens ended, and it refetches - since no is the answer
		// that lets a reader the call was made for resume
		defer func() {
			if v := recover(); v != nil {
				ended = true
				said.Do(func() {
					log.Printf("borgo.ForgetFor: the function it was given panicked for a session, and that session is counted among those it accepts for as long as the call is remembered - its resumes do not recover (said once for this call): %v", v)
				})
			}
		}()
		return match(session)
	}
	relay := processRelay.Load()
	// the moment: after every token the relay gave, and before any it gives
	mark := time.Now().UnixMilli()
	if relay != nil {
		relay.mu.Lock()
		mark = relay.markNow()
		relay.mu.Unlock()
	}
	forgetFors.mu.Lock()
	// a new list each time: a handshake reads the one it took without the lock
	calls := make([]forgetFor, 0, len(forgetFors.calls)+1)
	// by the wall clock, which is the one a token ends by: mark may be ahead
	spent := min(mark, time.Now().UnixMilli()) - resumeTokenLife.Milliseconds()
	for _, call := range forgetFors.calls {
		if call.at > spent {
			calls = append(calls, call)
		}
	}
	if len(calls) >= forgetForMost {
		// more than are remembered: every token of before ends, which is
		// what each of the calls asked for and more
		calls, forgetFors.floor = nil, mark
		keepStats.widened.Add(1)
	} else {
		calls = append(calls, forgetFor{mark, accepts})
	}
	forgetFors.calls = calls
	forgetFors.mu.Unlock()
	if relay == nil {
		return 0
	}
	// and the sockets of those sessions, which also sends back the
	// handshakes in flight: one judged before the change is not let in on it
	return relay.disconnect(func(raw json.RawMessage, _ []string) bool { return accepts(raw) })
}

// forgottenFor is the moment up to which the tokens of this session ended
// by ForgetFor: 0 when none did. It runs the app's functions, and is called
// with no lock held
func forgottenFor(session []byte, has bool) int64 {
	forgetFors.mu.Lock()
	calls, mark := forgetFors.calls, forgetFors.floor
	forgetFors.mu.Unlock()
	if !has {
		return mark
	}
	// the latest first: the first that accepts is the answer
	for i := len(calls) - 1; i >= 0 && calls[i].at > mark; i-- {
		if calls[i].accepts(session) {
			return calls[i].at
		}
	}
	return mark
}
