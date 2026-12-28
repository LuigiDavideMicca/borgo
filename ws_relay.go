package borgo

// The topic relay today's bun server runs, moved into the go front: topics
// fixed by ?topics= at the handshake, {"topic","event","data"} out, a
// browser's message relayed to its own topics and echoed back to it, and
// "__count" kept current for every topic. The wire is bun's, so the client
// does not change; where this differs, the difference is written beside it.

import (
	"bytes"
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

const wsCountEvent = "__count"

// revalidateTopic carried borgo.Revalidate to the front server through 0.22,
// and is not a topic: the "$" keeps it out of the names a page may hold, and a
// push to it is refused by name so a binary of another version says why
const revalidateTopic = "$borgo/revalidate"

var wsCountEventJSON = json.RawMessage(`"` + wsCountEvent + `"`)

// one "__count" per topic per window, whatever joined or left during it. bun
// sent one on every join and every leave to every subscriber: a thousand
// sockets opening together was half a million messages in the phase 3 spike.
// What a window sends is always the count as it stands when the window closes
var wsCountWindow = 50 * time.Millisecond

type wsRelayOptions struct {
	security      *securityConfig
	trusted       []*net.IPNet
	allowNoOrigin bool
	// borgo dev: with no CanSubscribe registered every topic is open, where
	// borgo start refuses them all
	dev bool
}

type wsRelay struct {
	opts   wsRelayOptions
	window time.Duration
	// this instance among the others, in a revocation handed to a bus
	id string

	// mu also orders the fan-out: every subscriber of a topic sees its events
	// in one order, as bun's single thread gave them. Held through a publish,
	// which is cheap because a send never waits
	mu       sync.Mutex
	topics   map[string]map[*wsConn]struct{}
	changed  map[string]struct{}
	counting bool
	// who each socket is, for Disconnect
	members map[*wsConn]wsMember
	// the topics whose window is running: ws_coalesce.go
	windows map[string]*wsWindow
	// the histories of the topics borgo.Keep names: ws_keep.go
	keeper keeper
	// how many Forgets there were, and what the latest named: ws_forget.go.
	// The count is written with mu held and read anywhere
	forgets   atomic.Uint64
	forgotten [forgetsRemembered][]string
	// how many marks of readers there were: written with mu held
	marks atomic.Uint64
	// the tenant whose relay this is, "" for the process's own; and in that
	// one, the relay of each tenant (tenants_realtime.go)
	of      string
	tenants tenantRelays
}

// wsJudged counts the Disconnect calls, so a handshake that was checked
// before one and joins after it is not let in on an answer that call was
// made to revoke. Written with the relay's mu held, read anywhere
var wsJudged atomic.Uint64

func signalled(done <-chan struct{}) bool {
	select {
	case <-done:
		return true
	default:
		return false
	}
}

// the reason on a close the client is meant to redial
const wsDialAgain = "disconnected by the server: dial again"

type wsMember struct {
	// the session as the handshake read it; nil for a socket with none
	session json.RawMessage
	topics  []string
	// the reader a resume token of this socket is given to: resumeIdentity.
	// Empty in an app that keeps no topic
	who string
	// the name its reader's marks are filed under: who, or the account's
	// where borgo.ReaderKey names one
	name string
	// the topics it asked to resume
	asks []string
	// the tenant it was opened for; nil in an app with none
	of *tenant.T
	// its place in line for a fresh token, when it asked for any
	renew *list.Element
}

func newWSRelay(opts wsRelayOptions) *wsRelay {
	return &wsRelay{
		opts:    opts,
		window:  wsCountWindow,
		id:      newEpoch(),
		topics:  map[string]map[*wsConn]struct{}{},
		changed: map[string]struct{}{},
		members: map[*wsConn]wsMember{},
		keeper:  newKeeper(),
	}
}

// jsonText is a string as JSON.stringify writes it
func jsonText(s string) json.RawMessage {
	return json.RawMessage(jsQuote(s))
}

// An event is what bun's JSON.stringify wrote: "topic", "event" and "data" in
// this order, and no "data" when a browser sent none. The event is JSON text,
// not a string: a browser's event name travels as it was written, lone
// surrogate escapes included, which a go string would turn into U+FFFD.
//
// wsEventWriter writes an event once for every subscriber it goes to, in the
// buffer the socket's frame is then cut from: the envelope was a second pass
// over the data and the frame a copy of both. The first bytes are kept for
// the longest header a frame can have
type wsEventWriter struct {
	bytes.Buffer
	// for an event of a topic borgo.Keep names: the rule that keeps it, and
	// where in the buffer its number is written once the relay gives it one.
	// Neither is set for any other event, whose bytes are what they were
	rule  *keepRule
	seqAt int
}

const wsHeadRoom = 10

// begin writes the envelope up to its data. size is what the data is
// expected to take
func (b *wsEventWriter) begin(topic string, event json.RawMessage, size int) {
	b.Grow(wsHeadRoom + len(`{"topic":"","event":,"data":}`) + len(topic) + len(event) + size + 1)
	b.Write(make([]byte, wsHeadRoom))
	b.WriteString(`{"topic":`)
	b.topic(topic)
	b.WriteString(`,"event":`)
	b.Write(event)
}

// beginKept is begin for an event the rule keeps: the envelope has a "seq",
// blank until the relay numbers the event. The number is written in place
// and the room it does not take stays as spaces, which json allows there, so
// numbering moves nothing and allocates nothing
func (b *wsEventWriter) beginKept(topic string, event json.RawMessage, size int, rule *keepRule) {
	if rule == nil {
		b.begin(topic, event, size)
		return
	}
	b.begin(topic, event, size+len(`,"seq":`)+wsSeqDigits)
	b.WriteString(`,"seq":`)
	b.rule, b.seqAt = rule, b.Len()
	b.WriteString(wsSeqRoom)
}

// number writes the event's number where beginKept left room for it
func (b *wsEventWriter) number(seq uint64) {
	strconv.AppendUint(b.Bytes()[b.seqAt:b.seqAt:b.seqAt+wsSeqDigits], seq, 10)
}

// topic is the topic as encoding/json writes it with no html escaping; most
// are letters and digits, which it writes as they are
func (b *wsEventWriter) topic(topic string) {
	for i := 0; i < len(topic); i++ {
		if c := topic[i]; c < 0x20 || c > 0x7e || c == '"' || c == '\\' {
			b.value(topic)
			return
		}
	}
	b.WriteByte('"')
	b.WriteString(topic)
	b.WriteByte('"')
}

// value writes v without the html escaping encoding/json adds and
// JSON.stringify never did
func (b *wsEventWriter) value(v any) error {
	enc := json.NewEncoder(&b.Buffer)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	// the newline Encode ends with
	b.Truncate(b.Len() - 1)
	return nil
}

// body is the message written so far, without the room for a header
func (b *wsEventWriter) body() []byte { return b.Bytes()[wsHeadRoom:] }

// frame is the whole message as one text frame, in place
func (b *wsEventWriter) frame() []byte {
	head := wsFrameHead(wsOpText, len(b.body()))
	start := wsHeadRoom - len(head)
	copy(b.Bytes()[start:], head)
	return b.Bytes()[start:]
}

// wsEvent is an event from its parts, the data any json and none when nil
func wsEvent(topic string, event, data json.RawMessage) (*wsEventWriter, error) {
	return wsEventKept(topic, event, data, nil)
}

// wsEventKept is wsEvent for what somebody published: numbered when rule
// keeps the topic
func wsEventKept(topic string, event, data json.RawMessage, rule *keepRule) (*wsEventWriter, error) {
	b := &wsEventWriter{}
	b.beginKept(topic, event, len(data), rule)
	if len(data) > 0 {
		b.WriteString(`,"data":`)
		if err := json.Compact(&b.Buffer, data); err != nil {
			return nil, err
		}
	}
	b.WriteByte('}')
	return b, nil
}

func wsEventJSON(topic string, event, data json.RawMessage) ([]byte, error) {
	b, err := wsEvent(topic, event, data)
	if err != nil {
		return nil, err
	}
	return b.body(), nil
}

func wsEventFrame(topic string, event, data json.RawMessage) ([]byte, error) {
	b, err := wsEvent(topic, event, data)
	if err != nil {
		return nil, err
	}
	return b.frame(), nil
}

// ServeHTTP answers /ws in bun's order: the origin, then the topics, then the
// handshake itself.
func (h *wsRelay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !h.serveTenant(w, r) {
		h.serve(w, r, func() {})
	}
}

// serve is ServeHTTP in the relay the request is for; left is called when
// the handshake was refused, or its socket has ended
func (h *wsRelay) serve(w http.ResponseWriter, r *http.Request, left func()) {
	joined := false
	defer func() {
		if !joined {
			left()
		}
	}()
	// one check of the session for the whole handshake, whoever mounted the
	// relay: Serve's chain puts this on every request, an embedder's need
	// not, and 32 topics were 32 reads of the store behind CheckSession
	// (found by the verifier of the phase)
	judged, forgets, marks := wsJudged.Load(), h.forgets.Load(), h.marks.Load()
	r = ensureSessionOnce(r)
	handshake := wsHandshakeRefusal(r)
	if why := wsOriginRefusal(r, h.opts.trusted, h.opts.allowNoOrigin); why != "" {
		// logged: the browser is told nothing it can show
		wsRefusals.say(r, why)
		if handshake.status != 0 {
			http.Error(w, handshake.reason, handshake.status)
			return
		}
		// completed and then closed, not answered 403: a refused handshake
		// reaches a page as "connection closed" with no status at all, and a
		// close code is the one thing the client can read - 4403 is final,
		// where anything else is redialled
		c := h.upgrade(w, r)
		if c == nil {
			return
		}
		c.close(wsCloseOriginRefused, why)
		c.serve(nil, nil)
		return
	}
	topics, why := wsTopics(r.URL.RawQuery)
	// a socket asking for nothing can receive nothing and publish nothing,
	// and bun kept it open anyway; here it is a 400, so an anonymous caller
	// in production holds no goroutines for a socket that means nothing
	if why == "" && len(topics) == 0 {
		why = "no topics: a socket subscribes at its handshake, /ws?topics=a,b"
	}
	if why != "" {
		wsRefusals.say(r, why)
		http.Error(w, why, http.StatusBadRequest)
		return
	}
	if handshake.status != 0 {
		http.Error(w, handshake.reason, handshake.status)
		return
	}
	// every topic asked for is judged before the socket is taken, with the
	// request it came in on: the first refusal closes the socket with 4403
	// naming the topic, and "__count" for it is never seen either. After the
	// handshake check, since a malformed one is not worth a check that reads
	// the session
	// the checks run before the upgrade, on the request's own context - which
	// net/http cancels when the client goes away, and never on Shutdown: a
	// check blocked on it would hold the shutdown for its whole grace (found
	// by the verifier). The shutdown latch cancels it too, through a
	// goroutine that lives only while the checks do
	// a place among the sockets, taken before the checks: at the limit a
	// handshake costs a 503 and not a question to the app's store for each
	// topic. Given back here on every way out but the one that keeps the
	// socket, which gives it back when the socket ends
	// how often this client and this session open sockets, before the
	// sockets they hold: a handshake past the rate costs the app nothing
	if wait := wsHandshakes.take(r); wait > 0 {
		wsHandshakes.refuse(w, wait)
		return
	}
	if !wsSockets.take() {
		wsSockets.refuse(w)
		return
	}
	// and one client holds only so many of the process's connections
	freeClient, ok := clientConnections.take(r)
	if !ok {
		wsSockets.release()
		clientConnections.refuse(w)
		return
	}
	kept := false
	defer func() {
		if !kept {
			wsSockets.release()
			freeClient()
		}
	}()
	hctx, checksDone := context.WithCancel(r.Context())
	defer checksDone()
	// read once: a server that has begun to stop forgets its latch, and asked
	// again it would hand this socket a new one that nothing trips
	stopping := shutdownSignal(r)
	if stopping != nil {
		go func() {
			select {
			case <-stopping:
				checksDone()
			case <-hctx.Done():
			}
		}()
	}
	policy := h.policy()
	for _, topic := range topics {
		if why := policy.subscribeRefusal(r.WithContext(hctx), topic); why != "" {
			code := wsCloseOriginRefused
			if signalled(stopping) {
				// the check was let go, or its store closed under it, by this
				// process ending: no verdict on the topic. 4403 is final to a
				// browser, and the next process is a second away
				code, why = wsCloseGoingAway, wsShuttingDown
			} else {
				wsRefusals.say(r, why)
			}
			c := h.upgrade(w, r)
			if c == nil {
				return
			}
			c.close(code, why)
			c.serve(nil, nil)
			return
		}
	}
	c := h.upgrade(w, r)
	if c == nil {
		return
	}
	// the request's context is cancelled by net/http the moment the handler
	// returns, and this handler returns while the socket lives: a check on a
	// later publish would get a dead context, and a db.QueryContext in it
	// would fail at once (found by the verifier). The socket's own context
	// keeps the request's values - the server for shutdownSignal, the shared
	// session answer - and ends when the socket does, so a check waiting on
	// it is let go by a close, a shutdown, or the peer going away
	checksDone()
	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	r = r.WithContext(ctx)
	c.onEnd = cancel
	c.batches = wsTakesBatches(r.URL.RawQuery)
	// what the socket says of where it stopped, read and checked here, before
	// the relay's lock is taken: the session behind a token is the one the
	// checks above read, and the app's CheckSession is never run under mu
	var who string
	claims := wsResumes(r.URL.RawQuery, topics, func() string {
		if who == "" {
			who = wsResumeIdentity(r)
		}
		return who
	})
	// and what ForgetFor ended for this session: asked here, since it is the
	// app's function that answers
	// Only for a handshake that presents a token: a first join has nothing
	// to end
	if slices.ContainsFunc(claims, func(c resumeClaim) bool { return c.claimed }) {
		data, has := sessionData(r)
		if mark := forgottenFor(h.of, data, has); mark > 0 {
			for i := range claims {
				claims[i].revoked = claims[i].claimed && claims[i].issued <= mark
			}
		}
	}
	// every socket of an app that keeps a topic is remembered by its reader:
	// a Disconnect ends that reader's tokens, whichever socket was given them
	if who == "" && (claims != nil || keepRules.Load() != nil || readerKey.Load() != nil) {
		who = wsResumeIdentity(r)
	}
	// and by the name its marks are filed under: the session, or the account
	// it says it is of. A key that cannot be asked ends what is presented
	name := who
	if who != "" {
		data, has := sessionData(r)
		broken := false
		if name, broken = readerName(data, has, who); broken {
			for i := range claims {
				claims[i].revoked = claims[i].claimed
			}
		}
	}
	// joined before the socket is served: one that ends at once must still
	// find itself there to leave. Unless a Disconnect ran since the handshake
	// began: its checks may have read the side of a change that call was
	// made to revoke, so it is sent back to dial again and be judged afresh.
	// One pass of checks per handshake, however many Disconnects there are
	owed, judgedStill := h.joinIfJudged(c, r, topics, judged, forgets, marks, claims, who, name)
	if !judgedStill {
		c.close(wsCloseTryAgainLater, wsDialAgain)
		c.serve(nil, nil)
		return
	}
	// the tokens of the words queued for it, before anything is written
	signOwed(owed, who)
	// a refused publish is said once for the socket: a page publishing where
	// it may only read is a bug in the page, and must not flood the log
	var refusedOnce atomic.Bool
	kept, joined = true, true
	c.serveAsync(stopping,
		func(payload []byte) { topics = h.fromClient(c, r, topics, &refusedOnce, payload) },
		func() {
			h.leave(c)
			wsSockets.release()
			freeClient()
			left()
		})
}

func (h *wsRelay) policy() wsTopicPolicy { return wsTopicPolicy{dev: h.opts.dev} }

// said once per process: an embedder whose wrapper hides the hijack sees
// every socket answered 426, which a browser reads as a server down and
// redials forever, and nothing in the log said why
var wsNotHijackedSaid atomic.Bool

// a response begun in front of the relay is an app's bug met by every
// visitor: said, and not once a handshake
var wsCommittedSaid = sparseLog{every: time.Minute}

func (h *wsRelay) upgrade(w http.ResponseWriter, r *http.Request) *wsConn {
	c, err := wsUpgrade(w, r, h.opts.security)
	// any other error has the connection taken, and the response with it
	if errors.Is(err, errWSNotHijacked) {
		switch {
		case errors.Is(err, ErrCommitted):
			// something in front of the relay began the response: there is
			// no handshake left to refuse with a status of the relay's
			// choosing, and 426 would have the browser dial again for ever
			wsCommittedSaid.say(fmt.Sprintf("borgo: /ws could not open a socket: %v - a middleware in front of the relay wrote a status or a body before it", err), func(line string) { log.Print(line) })
			http.Error(w, "the response had begun before the handshake", http.StatusInternalServerError)
		case r.ProtoMajor >= 2:
			// an HTTP/2 stream has no connection to take, and this server
			// offers no websocket over HTTP/2: a browser opens its socket on
			// an HTTP/1.1 connection of its own, and never arrives here
			http.Error(w, "a websocket is opened over HTTP/1.1", http.StatusUpgradeRequired)
		default:
			if !wsNotHijackedSaid.Swap(true) {
				log.Printf("borgo: /ws answered 426: %v - a ResponseWriter wrapper in front of the relay needs an Unwrap method for the hijack (said once)", err)
			}
			http.Error(w, "upgrade required", http.StatusUpgradeRequired)
		}
	}
	return c
}

// joinIfJudged joins the socket unless a Disconnect ran since judged was
// read, or since the session was: the answer may be one a middleware in
// front of the relay took before the handshake began. Or unless a Forget
// since named one of its topics
func (h *wsRelay) joinIfJudged(c *wsConn, r *http.Request, topics []string, judged, forgets, marks uint64, claims []resumeClaim, who, name string) (owed []tokenOwed, joined bool) {
	session, _ := sessionData(r)
	payer := ""
	if claims != nil {
		payer = replayPayer(name, r)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	of := tenant.From(r.Context())
	if staleTenant(of) {
		return nil, false
	}
	now := wsJudged.Load()
	if read, shared := sessionReadAt(r); now != judged || (shared && read != now) {
		return nil, false
	}
	if h.forgets.Load() != forgets && h.forgottenSince(forgets, topics) {
		return nil, false
	}
	// or its reader was marked since: by a Disconnect of another instance,
	// which moves no count of this one. The answer it holds may be of
	// before the change that mark was made for
	if h.marks.Load() != marks && max(h.keeper.revoked[name].serial, h.keeper.floorSerial) > marks {
		return nil, false
	}
	var asks []string
	for i := range claims {
		if claims[i].asked {
			asks = append(asks, topics[i])
		}
	}
	m := wsMember{session: session, topics: topics, who: who, name: name, asks: asks, of: of}
	if len(asks) > 0 {
		m.renew = h.renewLater(c)
	}
	h.members[c] = m
	for _, topic := range topics {
		subs := h.topics[topic]
		if subs == nil {
			subs = map[*wsConn]struct{}{}
			h.topics[topic] = subs
		}
		subs[c] = struct{}{}
		h.changed[topic] = struct{}{}
		h.keptHeld(topic)
	}
	if claims != nil {
		owed = h.joinKept(c, topics, claims, name, payer)
	}
	h.countSoon()
	return owed, true
}

// sessionsOn is the session of every socket holding the topic, as each
// handshake read it: nil for a socket with none
func (h *wsRelay) sessionsOn(topic string) []json.RawMessage {
	h.mu.Lock()
	defer h.mu.Unlock()
	var sessions []json.RawMessage
	for c := range h.topics[topic] {
		sessions = append(sessions, h.members[c].session)
	}
	return sessions
}

// disconnect closes the sockets match picks, by the session each handshake
// read and the topics it holds. The close is one a browser's subscribe
// redials, so each comes back through CanSubscribe; match runs outside mu,
// since it is the app's code and may Push
func (h *wsRelay) disconnect(match func(session json.RawMessage, topics []string) bool) int {
	h.mu.Lock()
	wsJudged.Add(1)
	members := make(map[*wsConn]wsMember, len(h.members))
	for c, m := range h.members {
		members[c] = m
	}
	h.mu.Unlock()
	n := 0
	// the readers of the sockets closed, each once, with the topics its
	// sockets held
	closed := map[string][]string{}
	var order []string
	for c, m := range members {
		if match(m.session, m.topics) {
			c.close(wsCloseTryAgainLater, wsDialAgain)
			// out of the relay now, not when the peer answers the close: a
			// peer that never answers used to hold its topics, and its place
			// in Subscribers, for the whole grace of a close
			h.leave(c)
			if _, seen := closed[m.name]; !seen {
				order = append(order, m.name)
			}
			closed[m.name] = append(closed[m.name], m.topics...)
			n++
		}
	}
	// and each reader resumes across this moment on no topic: whoever is let
	// back in starts from the present. The others on its topics are not
	// touched. One mark for a reader, whatever it had open: after its
	// sockets are out, so that none is given a token of after the mark
	var told revoked
	h.mu.Lock()
	for _, who := range order {
		if h.revoke(who, closed[who]) {
			told.topics = append(told.topics, closed[who]...)
		} else if named(who) {
			told.readers = append(told.readers, who)
		}
	}
	h.mu.Unlock()
	told.held = closed
	// the other instances revoke what this one did, when there is a bus
	slices.Sort(told.topics)
	told.topics = slices.Compact(told.topics)
	if err := h.tell(told); err != nil {
		sayForgetNotTold(err)
	}
	return n
}

func (h *wsRelay) leave(c *wsConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	// already gone: Disconnect took it out before its close finished
	m, joined := h.members[c]
	if !joined {
		return
	}
	delete(h.members, c)
	if m.renew != nil {
		h.keeper.renewals.Remove(m.renew)
	}
	for _, topic := range m.topics {
		h.letGo(c, topic)
	}
	h.countSoon()
}

// letGo takes the socket off one topic; called with mu held
func (h *wsRelay) letGo(c *wsConn, topic string) {
	subs := h.topics[topic]
	delete(subs, c)
	if len(subs) == 0 {
		delete(h.topics, topic)
	}
	h.changed[topic] = struct{}{}
	h.keptLetGo(topic)
}

// leaveTopic takes the socket off one of its topics and keeps it on the
// others, which it returns: a page that shares one socket among its
// subscriptions closed one of them. With none left the socket is closed. A
// topic is only ever given up here; to hold another is a handshake's to ask
func (h *wsRelay) leaveTopic(c *wsConn, topics []string, topic string) []string {
	if !slices.Contains(topics, topic) {
		return topics
	}
	// a new slice: Disconnect may be reading the old one
	left := slices.DeleteFunc(slices.Clone(topics), func(held string) bool { return held == topic })
	h.mu.Lock()
	if m, joined := h.members[c]; joined {
		m.topics = left
		h.members[c] = m
		h.letGo(c, topic)
		h.countSoon()
	}
	h.mu.Unlock()
	if len(left) == 0 {
		c.close(wsCloseNormal, "no topics left")
	}
	return left
}

// holds is how many sockets hold the topic
func (h *wsRelay) holds(topic string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.topics[topic])
}

// countSoon arms the window, once; called with mu held
func (h *wsRelay) countSoon() {
	if h.counting || len(h.changed) == 0 {
		return
	}
	h.counting = true
	time.AfterFunc(h.window, h.sendCounts)
}

func (h *wsRelay) sendCounts() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.counting = false
	for topic := range h.changed {
		delete(h.changed, topic)
		subs := h.topics[topic]
		frame, err := wsEventFrame(topic, wsCountEventJSON, json.RawMessage(strconv.Itoa(len(subs))))
		if err != nil {
			continue
		}
		for c := range subs {
			c.send(frame)
		}
	}
}

// publish sends one event to every subscriber of the topic, the sender
// included - bun's server.publish did, and a page renders its own message
// from the echo. A subscriber that has fallen behind is closed by its send,
// never waited for.
func (h *wsRelay) publish(topic, event string, message *wsEventWriter) {
	// the app's function, asked before the lock
	window := windowOf(topic, event)
	h.mu.Lock()
	defer h.mu.Unlock()
	if message.rule != nil {
		// numbered and kept in the hold that queues it: the order of the
		// numbers is the order of the sockets. Never held for a window. The
		// words of a first event are made before that hold, which bornAhead
		// lets go of the lock for
		h.keep(topic, message, h.bornAhead(topic))
		window = 0
	}
	h.sendOrHold(topic, message, window)
}

// publishFrom is publish for what the socket c published. Not once a
// Disconnect has taken c out: CanPublish and the stamp may have answered
// before the change that call was made for, and a socket leaves by its own
// end only after its last message was handled
func (h *wsRelay) publishFrom(c *wsConn, topic, event string, message *wsEventWriter) {
	window := windowOf(topic, event)
	if message.rule != nil && window > 0 {
		sayKeepCoalesce(topic, event)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, joined := h.members[c]; joined {
		if message.rule != nil {
			words := h.bornAhead(topic)
			// the lock may have been let go of: a Disconnect that took c out
			// meanwhile is one this message is not sent past
			if _, still := h.members[c]; !still {
				return
			}
			h.keep(topic, message, words)
		}
		h.sendOrHold(topic, message, window)
	}
}

// fanFrame is one frame shared by every subscriber; called with mu held
func (h *wsRelay) fanFrame(topic string, frame []byte) {
	for c := range h.topics[topic] {
		c.send(frame)
	}
}

// fromClient relays what a browser publishes, on the topics its own socket
// holds, as bun's relay did: "topic" and "event" both strings, "data" passed
// on as it came, and anything else dropped in silence - a client sending
// garbage learns nothing from an answer. {"leave": topic} and neither of the
// two gives a topic up. What it returns are the topics the socket still holds.
func (h *wsRelay) fromClient(c *wsConn, r *http.Request, topics []string, refusedOnce *atomic.Bool, payload []byte) []string {
	// a text message is utf-8 already; a binary one was read by bun as a
	// string, with each broken sequence replaced. Relayed as it came, it would
	// reach every subscriber inside a text frame that is not utf-8, and each
	// browser would close its socket (1007) - one sender taking a topic down
	if !utf8.Valid(payload) {
		payload = wsDecodeUTF8(payload)
	}
	// a map, not a struct: struct fields would also take "TOPIC" and "Event",
	// which JSON.parse does not
	var fields map[string]json.RawMessage
	if json.Unmarshal(payload, &fields) != nil {
		return topics
	}
	topicJSON := fields["topic"]
	if topicJSON == nil && fields["event"] == nil {
		if topic, ok := jsonString(fields["leave"]); ok {
			return h.leaveTopic(c, topics, topic)
		}
	}
	topic, ok := jsonString(topicJSON)
	// half of a surrogate pair decodes to U+FFFD here and stays itself in
	// JSON.parse, so a topic spelled with one could match a held "�"
	// that bun would never have matched: no held topic contains one
	if !ok || loneSurrogate(topicJSON) || !slices.Contains(topics, topic) {
		return topics
	}
	event, ok := jsonString(fields["event"])
	// "__count" is the relay's own: a browser sending one would set every
	// other subscriber's count. bun relayed it; this does not. Nor "__joined",
	// which tells a resuming subscriber whether it recovered
	if !ok || event == wsCountEvent || event == wsJoinedEvent {
		return topics
	}
	// the topic passed CanSubscribe at the handshake; CanPublish, if any,
	// decides again for this message. Dropped, socket kept
	if !h.policy().publishAllowed(r, topic, refusedOnce) {
		if refusedOnce.CompareAndSwap(false, true) {
			log.Printf("borgo: /ws publish to %s refused by borgo.CanPublish (said once for this socket)", jsQuote(topic))
		}
		return topics
	}
	// and what it says is the stamp's, when there is one
	message, ok := stamped(r, topic, event, fields["event"], fields["data"], refusedOnce)
	if ok {
		h.publishFrom(c, topic, event, message)
	}
	return topics
}

// wsTakesBatches is whether the client said on the handshake that it reads a
// frame holding several events: batch=1, which a server of a release before
// ignores
func wsTakesBatches(rawQuery string) bool {
	return slices.Contains(strings.Split(rawQuery, "&"), "batch=1")
}

// jsonString is a JSON string value, and not anything else that would decode
func jsonString(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	var s string
	return s, json.Unmarshal(raw, &s) == nil
}

// loneSurrogate reports a \u escape in a JSON string that is half of a
// UTF-16 pair with no other half
func loneSurrogate(raw []byte) bool {
	s := string(raw)
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' {
			continue
		}
		if i+1 < len(s) && s[i+1] != 'u' {
			// an escaped character, a backslash among them
			i++
			continue
		}
		hi, ok := hex4(s, i+2)
		if !ok {
			return false
		}
		switch {
		case hi >= 0xDC00 && hi <= 0xDFFF:
			return true
		case hi >= 0xD800 && hi <= 0xDBFF:
			lo, ok := hex4(s, i+8)
			if !ok || s[i+6] != '\\' || s[i+7] != 'u' || lo < 0xDC00 || lo > 0xDFFF {
				return true
			}
			i += 11
		default:
			i += 5
		}
	}
	return false
}

func hex4(s string, at int) (uint64, bool) {
	if at < 0 || at+4 > len(s) {
		return 0, false
	}
	v, err := strconv.ParseUint(s[at:at+4], 16, 16)
	return v, err == nil
}

// wsDecodeUTF8 is a binary message read as text the way bun read it: the
// WHATWG decoder, one U+FFFD for each maximal subpart of a broken sequence.
// utf8.DecodeRune and strings.ToValidUTF8 each count them differently
func wsDecodeUTF8(b []byte) []byte {
	out := make([]byte, 0, len(b)+8)
	for i := 0; i < len(b); {
		c := b[i]
		if c < 0x80 {
			out = append(out, c)
			i++
			continue
		}
		need, lo, hi := 0, byte(0x80), byte(0xBF)
		switch {
		case c >= 0xC2 && c <= 0xDF:
			need = 1
		case c == 0xE0:
			need, lo = 2, 0xA0
		case c == 0xED:
			need, hi = 2, 0x9F
		case c >= 0xE1 && c <= 0xEF:
			need = 2
		case c == 0xF0:
			need, lo = 3, 0x90
		case c == 0xF4:
			need, hi = 3, 0x8F
		case c >= 0xF1 && c <= 0xF3:
			need = 3
		default:
			out = utf8.AppendRune(out, utf8.RuneError)
			i++
			continue
		}
		j := i + 1
		for k := 0; k < need; k++ {
			if j >= len(b) || b[j] < lo || b[j] > hi {
				break
			}
			lo, hi = 0x80, 0xBF
			j++
		}
		if j-i == need+1 {
			out = append(out, b[i:j]...)
		} else {
			// the maximal subpart is replaced whole; the byte that broke it
			// starts the next sequence
			out = utf8.AppendRune(out, utf8.RuneError)
		}
		i = j
	}
	return out
}

// publishEvent is borgo.Push's side of the relay. A topic no subscriber can
// ever hold is an error here, where bun answered 204 for anything without a
// comma and dropped the message; so is an event larger than the largest a
// client may send, which could not fit a subscriber's queue with anything
// else in it.
func (h *wsRelay) publishEvent(topic, event string, data any) error {
	_, message, err := h.encodeEvent(topic, event, data)
	if err != nil {
		return err
	}
	h.publish(topic, event, message)
	return nil
}

// encodeForEach is encodeEvent for one event on many topics: every topic is
// judged before any is told, and the size with the longest of them
func (h *wsRelay) encodeForEach(topics []string, event string, data any) (json.RawMessage, error) {
	longest := topics[0]
	for _, topic := range topics {
		if why := wsPublishTopicRefusal(topic); why != "" {
			return nil, fmt.Errorf("borgo.PushEach: %s", why)
		}
		if keepRuleOf(topic) != nil && windowOf(topic, event) > 0 {
			return nil, fmt.Errorf("borgo.PushEach: %s", keepCoalesceRefusal(topic, event))
		}
		if len(topic) > len(longest) {
			longest = topic
		}
	}
	raw, _, err := h.encodeEvent(longest, event, data)
	return raw, err
}

// publishEach is the event as encodeForEach wrote it, on every topic somebody
// holds: only the envelope is written for each
func (h *wsRelay) publishEach(topics []string, event string, raw json.RawMessage) {
	eventJSON := jsonText(event)
	for _, topic := range topics {
		// a kept topic nobody holds is still told: whoever comes back to it
		// is owed the event
		rule := keepRuleOf(topic)
		if rule == nil && h.holds(topic) == 0 {
			continue
		}
		b := &wsEventWriter{}
		b.beginKept(topic, eventJSON, len(raw), rule)
		b.WriteString(`,"data":`)
		b.Write(raw)
		b.WriteByte('}')
		h.publish(topic, event, b)
	}
}

// encodeEvent is every refusal of publishEvent without the delivery: the
// data as json, which is what a FanOut is handed, and the message a socket
// would be sent, which it lies in
func (h *wsRelay) encodeEvent(topic, event string, data any) (raw json.RawMessage, message *wsEventWriter, err error) {
	if why := wsPublishTopicRefusal(topic); why != "" {
		return nil, nil, fmt.Errorf("borgo.Push: %s", why)
	}
	// refused to a browser's publish, and here as well: it is how the
	// relay says how many are subscribed, and from anybody else it is a lie
	if event == wsCountEvent {
		return nil, nil, fmt.Errorf("borgo.Push: %s is the relay's own event, sent when a topic's subscribers change", wsCountEvent)
	}
	if event == wsJoinedEvent {
		return nil, nil, fmt.Errorf("borgo.Push: %s is the relay's own event since 2.0, sent to a subscriber that resumes to say where its topic stands - name the app's event otherwise", wsJoinedEvent)
	}
	rule := keepRuleOf(topic)
	if rule != nil && windowOf(topic, event) > 0 {
		return nil, nil, fmt.Errorf("borgo.Push: %s", keepCoalesceRefusal(topic, event))
	}
	given, isJSON := data.(json.RawMessage)
	isJSON = isJSON && given != nil
	size := 256
	if isJSON {
		size = len(given)
	}
	b := &wsEventWriter{}
	b.beginKept(topic, jsonText(event), size, rule)
	b.WriteString(`,"data":`)
	start := b.Len()
	if isJSON {
		// what a bus brought: checked and copied in one pass
		err = json.Compact(&b.Buffer, given)
	} else {
		err = b.value(data)
	}
	if err != nil {
		return nil, nil, fmt.Errorf("borgo.Push: the data for %s/%s does not encode as json: %w", topic, event, err)
	}
	end := b.Len()
	b.WriteByte('}')
	// full, so that a bus appending to it writes in memory of its own
	raw = b.Bytes()[start:end:end]
	// what the encoder writes is utf-8, except what it was handed as json
	// already - a RawMessage, a MarshalJSON of the app's: a text frame that is
	// not closes every browser it reaches, and each redials into the next
	if !utf8.Valid(raw) {
		return nil, nil, fmt.Errorf("borgo.Push: the data for %s/%s is not utf-8: every browser it reached would close its socket", topic, event)
	}
	if n := len(b.body()); n > wsMaxMessage {
		return nil, nil, fmt.Errorf("borgo.Push: the event %s/%s is %d bytes, over the %d a websocket message may be here - push an id and let the page fetch the rest", topic, event, n, wsMaxMessage)
	}
	return raw, b, nil
}

func wsPublishTopicRefusal(topic string) string {
	if topic == revalidateTopic {
		return revalidateTopic + " is not a topic: the page cache lives in the go front, where borgo.Revalidate is a local call"
	}
	if !utf8.ValidString(topic) {
		return fmt.Sprintf("topic %s is not utf-8, and a handshake naming it is refused", jsQuote(topic))
	}
	if why := wsTopicSeparatorRefusal(topic); why != "" {
		return why
	}
	if jsTrim(topic) == "" {
		return fmt.Sprintf("topic %s names nothing a page can subscribe to", jsQuote(topic))
	}
	if jsTrim(topic) != topic {
		return fmt.Sprintf("topic %s can never be subscribed to: a handshake trims the whitespace around each topic", jsQuote(topic))
	}
	if n := utf16Len(topic); n > wsMaxTopicLength {
		return fmt.Sprintf("topic %s... is %d characters, over the %d a subscriber may ask for", jsQuote(utf16Prefix(topic, 40)), n, wsMaxTopicLength)
	}
	return ""
}

// wsResumeIdentity is who a resume token of this handshake is given to and
// taken from: resumeIdentity, of the session the handshake's checks read
func wsResumeIdentity(r *http.Request) string {
	data, ok := sessionData(r)
	if !ok {
		return resumeIdentity(nil, false, "", false)
	}
	if _, as := sessionAs(r); as {
		return resumeIdentity(data, true, "", false)
	}
	payload, signed := sessionPayload(r)
	return resumeIdentity(data, true, payload, signed)
}
