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
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"slices"
	"strings"
	"sync/atomic"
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
// topics named are cut as Forget cuts them, and the readers named resume
// from no token given so far, as after a Disconnect - which closes no socket
// here: closing the sockets of this instance is still a Disconnect of its
// own. What this instance sent itself is passed over. Without a relay in the
// process it does nothing.
func DeliverForget(cut json.RawMessage) error {
	m, readers, err := readForget(cut)
	if err != nil {
		return err
	}
	if relay := processRelay.Load(); relay != nil {
		relay.forget(m.From, m.Topics, readers)
	}
	return nil
}

// readForget is a revocation as the bus brought it, with its readers named
// as this process names them
func readForget(cut json.RawMessage) (m forgetMessage, readers []string, err error) {
	if err := json.Unmarshal(cut, &m); err != nil || m.V != forgetMessageVersion || (len(m.Topics) == 0 && len(m.Readers) == 0) {
		return m, nil, fmt.Errorf("borgo.DeliverForget: not a revocation as borgo.FanOutForget hands them on: deliver what the bus was given, as it was")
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

// what one message names at most, in bytes: a Postgres NOTIFY carries fewer
// than 8,000, and a name written as json can be longer than it is
const forgetMessageMost = 2500

type forgetMessage struct {
	V int `json:"v"`
	// the instance that revoked, which passes its own message over
	From    string   `json:"from"`
	Topics  []string `json:"topics,omitempty"`
	Readers []string `json:"readers,omitempty"`
}

// forgetDelivered is DeliverForget for this relay
func (h *wsRelay) forgetDelivered(cut json.RawMessage) error {
	m, readers, err := readForget(cut)
	if err == nil {
		h.forget(m.From, m.Topics, readers)
	}
	return err
}

// forget applies a revocation another instance made
func (h *wsRelay) forget(from string, topics, readers []string) {
	if from == h.id {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(topics) > 0 {
		h.noteForget(topics)
		h.cutAt(topics)
	}
	for _, who := range readers {
		h.revoke(who, nil)
	}
}

// revoked is what a Forget or a Disconnect of this process revoked, for the
// other instances: the topics that were cut and the readers whose tokens
// ended
type revoked struct {
	topics, readers []string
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
	flush := func() {
		raw, err := json.Marshal(m)
		if err == nil {
			err = (*send)(raw)
		}
		if err != nil && first == nil {
			first = err
		}
		m.Topics, m.Readers, size = nil, nil, 0
	}
	add := func(list *[]string, name string) {
		if size > 0 && size+len(name) > forgetMessageMost {
			flush()
		}
		*list = append(*list, name)
		size += len(name) + 3
	}
	for _, topic := range cut.topics {
		add(&m.Topics, topic)
	}
	for _, who := range cut.readers {
		add(&m.Readers, base64.RawURLEncoding.EncodeToString([]byte(strings.TrimPrefix(who, readerPrefix))))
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
