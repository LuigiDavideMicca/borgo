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

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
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
	base := processRelay.Load()
	if base == nil {
		return nil
	}
	if !tenant.On() {
		base.forget(m.From, m.Topics, readers, m.Held, m.Streams)
		return nil
	}
	// a tenant's own cut is for its relay, made when there is none so that a
	// handshake on its way finds the mark; one of no tenant is for them all
	if m.Tenant != "" {
		if tenant.Refusal(m.Tenant) != "" {
			return fmt.Errorf("borgo.DeliverForget: not a revocation as borgo.FanOutForget hands them on: its tenant does not read")
		}
		base.tenantRelay(m.Tenant, true).forget(m.From, m.Topics, readers, m.Held, m.Streams)
		return nil
	}
	for _, own := range base.everyRelay() {
		own.forget(m.From, m.Topics, readers, m.Held, m.Streams)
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
	if err := json.Unmarshal(cut, &m); err != nil || m.V != forgetMessageVersion || (len(m.Topics) == 0 && len(m.Readers) == 0 && len(m.Keys) == 0) {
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
	for i, key := range m.Keys {
		sum, err := base64.RawURLEncoding.DecodeString(key)
		if err != nil || len(sum) != sha256.Size {
			return m, nil, fmt.Errorf("borgo.DeliverForget: not a revocation as borgo.FanOutForget hands them on: key %d does not read", i)
		}
		readers = append(readers, keyedPrefix+string(sum))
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
	From string `json:"from"`
	// the tenant whose topics and readers these are; "" for every one, and
	// in an app without tenants
	Tenant  string   `json:"tenant,omitempty"`
	Topics  []string `json:"topics,omitempty"`
	Readers []string `json:"readers,omitempty"`
	// the topics the sockets of those readers held when they were closed:
	// what an instance past its bound of readers cuts in their place
	Held []string `json:"held,omitempty"`
	// the accounts whose tokens ended, each as the hash of its key, and
	// whether their streams of kept hubs are ended with their sockets
	Keys    []string `json:"keys,omitempty"`
	Streams bool     `json:"streams,omitempty"`
	// with BORGO_REALTIME_BUS_KEY: forgetMAC
	Mac string `json:"mac,omitempty"`
}

// forgetDelivered is DeliverForget for this relay
func (h *wsRelay) forgetDelivered(cut json.RawMessage) error {
	m, readers, err := readForget(cut)
	if err == nil {
		h.forget(m.From, m.Topics, readers, m.Held, m.Streams)
	}
	return err
}

// forget applies a revocation another instance made. Past this instance's
// bound of readers a mark becomes the cut of the topics the message says
// those readers' sockets held, as it was where they were closed. It was the
// cut of every history here - the receiver knew no topics - and a receiver
// holds the marks of the whole fleet, so it is past the bound first (N3 of
// the second security review)
func (h *wsRelay) forget(from string, topics, readers, held []string, streams bool) {
	if from == h.id {
		return
	}
	if len(topics) > 0 {
		h.mu.Lock()
		h.noteForget(topics)
		h.cutAt(topics)
		h.mu.Unlock()
	}
	// the sockets of those readers on this instance are closed first, as a
	// Disconnect here would have: each dials again and passes CanSubscribe.
	// Left open they read on, and were given a fresh token of after the
	// mark twelve hours later (N6 of the second security review)
	h.forgetReaders(readers, held, streams)
}

// closeReaders closes the sockets of these readers, to dial again, and
// reports how many: out of the relay before their readers are marked, so
// that none is given a token of after the mark. Called without mu
func (h *wsRelay) closeReaders(readers []string) int {
	if len(readers) == 0 {
		return 0
	}
	set := make(map[string]struct{}, len(readers))
	for _, name := range readers {
		if named(name) {
			set[name] = struct{}{}
		}
	}
	h.mu.Lock()
	var theirs []*wsConn
	for c, m := range h.members {
		if _, is := set[m.name]; is {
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
	// whether the readers' streams of kept hubs are ended too
	streams bool
}

// tell hands what was revoked to the bus, in as many messages as it takes.
// The first error is the one returned, and the rest is still sent
func (h *wsRelay) tell(cut revoked) error {
	send := forgetFanOut.Load()
	if send == nil || (len(cut.topics) == 0 && len(cut.readers) == 0) {
		return nil
	}
	var first error
	m := forgetMessage{V: forgetMessageVersion, From: h.id, Tenant: h.of, Streams: cut.streams}
	size := 0
	inHeld := map[string]bool{}
	key := forgetBusKey()
	// the readers of the message being made, by their names here
	var names []string
	flush := func() {
		m.Readers, m.Keys = nil, nil
		for _, name := range names {
			if sum, keyed := strings.CutPrefix(name, keyedPrefix); keyed {
				m.Keys = append(m.Keys, base64.RawURLEncoding.EncodeToString([]byte(sum)))
			} else {
				m.Readers = append(m.Readers, base64.RawURLEncoding.EncodeToString([]byte(strings.TrimPrefix(name, readerPrefix))))
			}
		}
		names = names[:0]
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
		m.Topics, m.Held, size = nil, nil, 0
		clear(inHeld)
	}
	// a name is 32 bytes, written as 43 characters
	const nameSize = 46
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
		named := len(names) > 0 && names[len(names)-1] == reader
		cost := 0
		if !named {
			cost += nameSize
		}
		if topic != "" && !inHeld[topic] {
			cost += sized(topic)
		}
		if size > 0 && size+cost > forgetMessageMost {
			flush()
			named = false
		}
		if !named {
			names = append(names, reader)
			size += nameSize
		}
		if topic != "" && !inHeld[topic] {
			m.Held, inHeld[topic] = append(m.Held, topic), true
			size += sized(topic)
		}
	}
	for _, reader := range cut.readers {
		topics := slices.Clone(cut.held[reader])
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
	mu sync.Mutex
	// by whose readers they are about: a tenant's, everyTenant's, or ""
	of map[string]forgetForCalls
}

type forgetForCalls struct {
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
	forgetFors.of = nil
	forgetFors.mu.Unlock()
}

// ForgetFor ends every resume token of the readers whose session match
// accepts - on every kept topic and every kept hub, whichever socket or
// stream was given them, open or not - and closes the sockets and the hub
// streams of those sessions that are open, to come back through
// CanSubscribe and the guards of their routes; it reports how many sockets.
// Call it after the change is stored.
//
//	borgo.ForgetFor(func(me Me) bool { return me.Org == suspended })
//
// It is the fallback for an app that cannot name the accounts: one that
// revokes by something a key does not say - an organisation, a role - or
// that declares no ReaderKey. Where the accounts can be named,
// ForgetReaders is the call: it is one entry for an account however often
// it is made, and reaches every instance. ForgetFor keeps a function, and a
// function can be neither merged with another nor sent:
//
//   - One call for many accounts. 256 calls of one day are remembered, each
//     asked at every handshake and stream that comes back with a token and
//     a session. The 257th ends every token given so far in the process -
//     each reader refetches once, borgo_ws_revocations_widened_total counts
//     it - so a job that suspends 300 users makes one call whose match
//     accepts them all, not 300.
//   - Never behind an action a user can repeat without a limit of the
//     app's: 257 requests would end the resume of every reader, and each
//     call sends back every handshake in flight, as a Disconnect does.
//   - In every instance. match crosses no bus: send the change on the
//     app's bus and call ForgetFor in each. The sockets it closes are
//     handed on as those of a Disconnect are.
//   - match answers from the session alone, quickly, the same for the whole
//     day it is kept, and must not panic. One that panics for a session
//     counts as accepting it - that session's resumes do not recover - and
//     is said once in the log.
//   - A session that does not decode into T is never matched, and neither
//     is a reader with no session: the call returns 0 for those as it does
//     when no socket was open. In an app whose CanSubscribe does not read
//     borgo's session, Forget is the call.
//
// T is the type the app gives SetSession, decoded as GetSession decodes it.
// A reader let back in starts from the present.
//
// In an app with tenants it revokes nothing and says so in the log:
// ForgetForIn takes the context that says whose readers.
func ForgetFor[T any](match func(session T) bool) int {
	if unnamedTenant("ForgetFor", "ForgetForIn") {
		return 0
	}
	return forgetForOf("", match)
}

func forgetForOf[T any](of string, match func(session T) bool) int {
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
	// past the clock of each relay it reaches: each gives its own words
	for _, own := range relay.relaysOf(of) {
		own.mu.Lock()
		mark = max(mark, own.markNow())
		own.mu.Unlock()
	}
	forgetFors.mu.Lock()
	theirs := forgetFors.of[of]
	// a new list each time: a handshake reads the one it took without the lock
	calls := make([]forgetFor, 0, len(theirs.calls)+1)
	// by the wall clock, which is the one a token ends by: mark may be ahead
	spent := min(mark, time.Now().UnixMilli()) - resumeTokenLife.Milliseconds()
	for _, call := range theirs.calls {
		if call.at > spent {
			calls = append(calls, call)
		}
	}
	if len(calls) >= forgetForMost {
		// more than are remembered: every token of before ends, which is
		// what each of the calls asked for and more
		calls, theirs.floor = nil, mark
		keepStats.widened.Add(1)
	} else {
		calls = append(calls, forgetFor{mark, accepts})
	}
	theirs.calls = calls
	if forgetFors.of == nil {
		forgetFors.of = map[string]forgetForCalls{}
	}
	// a tenant whose last call no token has outlived is let go of
	for id, old := range forgetFors.of {
		if old.floor <= spent && (len(old.calls) == 0 || old.calls[len(old.calls)-1].at <= spent) {
			delete(forgetFors.of, id)
		}
	}
	forgetFors.of[of] = theirs
	forgetFors.mu.Unlock()
	// their open streams of kept hubs, which come back through their guards
	endKeptStreams(func(s *keptStream) bool { return (of == everyTenant || s.of == of) && s.has && accepts(s.session) })
	// and the sockets of those sessions, which also sends back the
	// handshakes in flight: one judged before the change is not let in on it
	n := 0
	for _, own := range relay.relaysOf(of) {
		n += own.disconnect(func(raw json.RawMessage, _ []string) bool { return accepts(raw) })
	}
	return n
}

// forgottenFor is the moment up to which the tokens of this session ended
// by ForgetFor: 0 when none did. It runs the app's functions, and is called
// with no lock held
func forgottenFor(of string, session []byte, has bool) int64 {
	mark := forgottenBy(of, session, has)
	if of != "" {
		mark = max(mark, forgottenBy(everyTenant, session, has))
	}
	return mark
}

func forgottenBy(of string, session []byte, has bool) int64 {
	forgetFors.mu.Lock()
	theirs := forgetFors.of[of]
	forgetFors.mu.Unlock()
	calls, mark := theirs.calls, theirs.floor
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

// A reader's marks are filed under a name. Without a key declared the name
// is the session - the hash a token is made for - and with one it is the
// account the session says it is of
const keyedPrefix = "key:"

var readerKey atomic.Pointer[func(session json.RawMessage) (key string, ok bool)]

// ReaderKey says, once and before Serve, how a session names the account it
// belongs to - a user id - for the revocations of an app that keeps topics
// or hubs:
//
//	func init() {
//	    borgo.ReaderKey(func(me Me) string { return me.UserID })
//	}
//
// With it a revocation is of the account and not of one session: Disconnect
// and ForgetFor end the tokens of the account of each socket they close, on
// every device, and ForgetReaders ends an account's by its key alone, with
// no socket open anywhere. An account is one entry among the readers
// remembered, however many sessions it has and however often it is revoked,
// and what one reader is replayed in a minute is counted for the account.
//
// The key is hashed where it is kept and where it is sent: only the hash is
// in memory and on the bus. An empty key is a session of no account, which
// stays a reader of its own. T is the type the app gives SetSession; a
// session that does not decode into it has no account either.
//
// A resume token stays made for the session it was given to, key or no key:
// declaring a key changes no token, and a token is never good under another
// session of the same account. key must answer from the session alone, the
// same for as long as the session lives. If it panics for a session, that
// session resumes nothing - a revocation of its account could not be
// matched to it - and it is said once in the log.
//
// Declared twice, or after Serve, it panics with BORGO_E2106.
func ReaderKey[T any](key func(session T) string) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.ReaderKey: declared after borgo.Serve: sockets are already remembered by their session; declare it in init() or before calling Serve [BORGO_E2106]")
	}
	if readerKey.Load() != nil {
		panic("borgo.ReaderKey: declared twice: an account has one key; say once how a session names it [BORGO_E2106]")
	}
	var said sync.Once
	f := func(raw json.RawMessage) (name string, ok bool) {
		// no session, or one stored as null, which would decode into any T
		if len(raw) == 0 || string(raw) == "null" {
			return "", true
		}
		var session T
		if json.Unmarshal(raw, &session) != nil {
			return "", true
		}
		defer func() {
			if v := recover(); v != nil {
				name, ok = "", false
				said.Do(func() {
					log.Printf("borgo.ReaderKey: the function it was given panicked for a session, and such a session resumes nothing - a revocation of its account could not be matched to it (said once): %v", v)
				})
			}
		}()
		return key(session), true
	}
	readerKey.Store(&f)
}

// keyedName is the name the marks of an account are filed under
func keyedName(key string) string {
	sum := sha256.Sum256([]byte("borgo reader key:" + key))
	return keyedPrefix + string(sum[:])
}

// readerName is the name a reader's marks are filed under: its account's
// where a key is declared and the session has one, the session's - who -
// otherwise. broken is a key that could not be asked
func readerName(session []byte, has bool, who string) (name string, broken bool) {
	f := readerKey.Load()
	if f == nil || !has {
		return who, false
	}
	key, ok := (*f)(session)
	if !ok {
		return who, true
	}
	if key == "" {
		return who, false
	}
	return keyedName(key), false
}

// named is whether marks can be filed under this name: a session or an
// account, and not the reader that every socket without a session is
func named(name string) bool {
	return strings.HasPrefix(name, readerPrefix) || strings.HasPrefix(name, keyedPrefix)
}

// ForgetReaders ends every resume token of the accounts named, by the key
// ReaderKey gives a session - on every kept topic and every kept hub, on
// every device, with or without a socket open - and closes their sockets,
// to dial again and pass CanSubscribe, and their open streams of kept hubs,
// which come back through the guard of their route. It is the call for
// somebody who lost access: after the change is stored,
//
//	suspend(user)
//	borgo.ForgetReaders(user)
//
// and for one room, borgo.Forget("room:" + room) beside it or in its place,
// when the account keeps its other topics and the room's history must not
// be resumed by it.
//
// With a FanOutForget set, one call reaches every instance: each closes the
// sockets and streams it holds of those accounts and ends the tokens it
// gave them. The error is the bus's, and the revocation holds in this
// process whatever it says. Nobody else is touched, and no handshake but
// those accounts' is sent back.
//
// An account is one of the readers remembered for a day
// (BORGO_REALTIME_KEEP_READERS, 65,536 unset) however often it is named, so
// the call can sit behind an action a user repeats. Past the bound a name
// has no topics to cut in its place: every token given so far in the
// process ends, each reader refetches once, and
// borgo_ws_revocations_widened_total counts it.
//
// Without a ReaderKey it returns an error and does nothing; without a relay
// in the process it does nothing.
//
// In an app with tenants it is an error: ForgetReadersIn takes the context
// that says whose accounts.
func ForgetReaders(keys ...string) error {
	if err := noTenantNamed("ForgetReaders", "ForgetReadersIn"); err != nil {
		return err
	}
	return forgetReadersOf("", keys)
}

func forgetReadersOf(of string, keys []string) error {
	if readerKey.Load() == nil {
		return fmt.Errorf("borgo.ForgetReaders: no borgo.ReaderKey is declared, so no session is known by a key: declare one before Serve, or use borgo.ForgetFor")
	}
	relay := processRelay.Load()
	if relay == nil || len(keys) == 0 {
		return nil
	}
	names := make([]string, 0, len(keys))
	for _, key := range keys {
		if key != "" {
			names = append(names, keyedName(key))
		}
	}
	slices.Sort(names)
	names = slices.Compact(names)
	if of != "" && of != everyTenant {
		// made when there is none: a kept hub's words are ended by its marks,
		// and the other instances are told through it
		relay = relay.tenantRelay(of, true)
		of = ""
	}
	for _, own := range relay.relaysOf(of) {
		own.forgetReaders(names, nil, true)
	}
	if err := relay.tell(revoked{readers: names, streams: true}); err != nil {
		return fmt.Errorf("borgo.ForgetReaders: revoked in this process, and borgo.FanOutForget could not tell the other instances: %w", err)
	}
	return nil
}

// forgetReaders ends the tokens of the readers named, in this relay: their
// sockets are closed first, so that none is given a token of after its mark.
// held is what is cut in their place past the bound of readers; with none,
// every token of before ends
func (h *wsRelay) forgetReaders(names, held []string, streams bool) {
	if len(names) == 0 {
		return
	}
	h.closeReaders(names)
	h.mu.Lock()
	for _, name := range names {
		h.revoke(name, held)
	}
	h.mu.Unlock()
	if streams {
		set := make(map[string]struct{}, len(names))
		for _, name := range names {
			set[name] = struct{}{}
		}
		// the relay of no tenant revokes for them all
		endKeptStreams(func(s *keptStream) bool { _, is := set[s.name]; return is && (h.of == "" || s.of == h.of) })
	}
}
