package borgo

// A topic that is kept: its events are numbered, the last of them stay in
// memory for a while, and a socket that dials again says where it stopped
// and is sent what it missed - or is told that it cannot be. Nothing here is
// reached by a topic no Keep names: its envelope, its handshake and its cost
// are the ones of the release before.
//
// The locking, since the race detector does not run everywhere this is
// built: every history, the two lists and the byte count are read and
// written with the relay's mu held, and by nothing else. The number of an
// event is given and written into its frame inside the same hold that queues
// the frame to the topic's sockets, so the order of the numbers is the order
// every socket is sent them in; a frame is shared read-only from the moment
// mu is let go. A resume is judged, replayed and answered inside one hold, so
// nothing live can come between "__joined" and the last replayed event, and
// no event can be both replayed and sent live. The rules are written before
// Serve and read through an atomic pointer afterwards.

import (
	"container/list"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"log"
	"math/bits"
	"net/http"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	// the relay's word to a socket that asked to resume: where it stands
	wsJoinedEvent = "__joined"

	// what one topic's history may weigh unless KeepOptions.Bytes says
	keepDefaultBytes = 1 << 20
	// and the most it may be told to: a whole history is replayed to one
	// socket, whose queue takes twice this
	keepMostBytes  = wsQueueBytes / 2
	keepMostEvents = wsQueueFrames / 2
	// what the replays of one handshake carry together, whatever its topics:
	// half of what a socket may have unread, so a replay never closes the
	// socket it was asked by
	replayMostBytes  = wsQueueBytes / 2
	replayMostFrames = wsQueueFrames / 2
	// what one reader is replayed in a minute, over all its handshakes: a
	// token is good for a day, and without this one reader asked for the
	// bound of a handshake at every handshake it was allowed (L8 of the
	// security review). Four full replays: tabs that come back together
	replayAMinuteBytes  = 4 * replayMostBytes
	replayAMinuteFrames = 4 * replayMostFrames
	// how many readers a minute's replays are counted for; past it the
	// others are bounded by the handshake alone, as all were
	replayReadersMost = 1 << 16

	// BORGO_REALTIME_KEEP_BYTES and BORGO_REALTIME_KEEP_TOPICS unset
	defaultKeepBytes  = 64 << 20
	defaultKeepTopics = 10_000

	// the last number a topic gives: the largest whole number a browser holds
	// exactly. The history after it is a new one
	keepLastSeq = 1<<53 - 1
	// room for it in an envelope, written when the number is known
	wsSeqDigits = 16
	wsSeqRoom   = "                "

	// how long a resume token is honoured after it was given
	resumeTokenLife = 24 * time.Hour
	// BORGO_REALTIME_KEEP_READERS unset: how many readers whose tokens were
	// ended are remembered at once, each for as long as a token it held can
	// live. Past it a revocation cuts the topics of the sockets it closes,
	// which is wider and never narrower
	defaultMostRevoked = 65536
	// the longest position a handshake may carry for one topic
	resumeEntryMost = 128
)

// KeepOptions says how much of a topic is kept.
type KeepOptions struct {
	// Events is how many of the latest events are kept, from 1 to 8192.
	Events int
	// For is how long an event is kept, and how long a topic nobody holds
	// keeps its numbering after its last event.
	For time.Duration
	// Bytes bounds the frames kept for one topic: 1 MiB when zero, 2 MiB at
	// most. An event larger than it is delivered and numbered, and empties
	// the history.
	Bytes int
}

type keepRule struct {
	pattern string
	// what a topic starts with, or is when the pattern has no star
	prefix string
	wild   bool
	opts   KeepOptions
}

// written under routesMu before Serve; read on every push, lock-free. nil in
// an app that keeps nothing, which is what its pushes pay: one load
var keepRules atomic.Pointer[[]*keepRule]

// Keep gives every topic the pattern names a numbered history in this
// process: Push is unchanged, and a browser that subscribes with
// { resume: true } is told at each reconnect whether it was sent everything
// it missed. A pattern is a topic, or the start of one followed by a star:
// "feed", "room:*". Each topic has a history of its own, whatever pattern
// named it; where two patterns name a topic, the longer decides.
//
// What is kept is in memory, bounded by Events, Bytes and For for a topic
// and by BORGO_REALTIME_KEEP_BYTES and BORGO_REALTIME_KEEP_TOPICS for the
// process. It does not survive a restart and does not span instances: after
// either a browser is told it did not recover, and asks for the state as it
// always did.
//
// A history holds events from before some of its readers were let in, and
// what it holds is replayed to whoever comes back with the relay's token.
// That gives an app that keeps a topic one duty: wherever it stores that
// somebody may no longer read something, it ends their tokens: with
// ForgetReaders, where a ReaderKey names accounts; otherwise with Forget
// for the topics the change touches, or ForgetFor when the account lost
// access everywhere - always, since Disconnect reaches only the sockets
// that are open. And three things to decide: who may publish to a kept topic
// (CanPublish - whoever may, fills its history), which events are worth a
// place in it (send typing and the like on a topic that is not kept), and
// what happens to content the app deletes (it is replayed until For, unless
// Forget is called for its topic).
//
//	func init() {
//	    borgo.Keep("room:*", borgo.KeepOptions{Events: 256, For: 10 * time.Minute})
//	}
func Keep(pattern string, opts KeepOptions) {
	if why := keepPatternRefusal(pattern); why != "" {
		panic("borgo.Keep: " + why + " [BORGO_E2101]")
	}
	opts, why := keepOptionsChecked(opts)
	if why != "" {
		panic(fmt.Sprintf("borgo.Keep(%q): %s [BORGO_E2102]", pattern, why))
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.Keep: registered after borgo.Serve: events are already going out unnumbered; register it in init() or before calling Serve [BORGO_E2103]")
	}
	rule := &keepRule{pattern: pattern, prefix: strings.TrimSuffix(pattern, "*"), wild: strings.HasSuffix(pattern, "*"), opts: opts}
	var rules []*keepRule
	if held := keepRules.Load(); held != nil {
		rules = slices.Clone(*held)
	}
	for _, other := range rules {
		if other.pattern == pattern {
			panic(fmt.Sprintf("borgo.Keep(%q): the pattern is already kept; say once how much [BORGO_E2103]", pattern))
		}
	}
	rules = append(rules, rule)
	// a topic named whole before any pattern, and the longer start first: the
	// first that matches is the one that decides
	slices.SortStableFunc(rules, func(a, b *keepRule) int {
		if a.wild != b.wild {
			if a.wild {
				return 1
			}
			return -1
		}
		return len(b.prefix) - len(a.prefix)
	})
	keepRules.Store(&rules)
}

// keepPatternRefusal is why a pattern names no topic a history can be kept
// for, or ""
func keepPatternRefusal(pattern string) string {
	if !utf8.ValidString(pattern) {
		return fmt.Sprintf("the pattern %s is not utf-8", jsQuote(pattern))
	}
	start := strings.TrimSuffix(pattern, "*")
	if strings.Contains(start, "*") {
		return fmt.Sprintf("the pattern %s has a star that is not its last character: a pattern is a topic, or the start of one followed by one star, as \"room:*\"", jsQuote(pattern))
	}
	if start == "" {
		// every topic of the app, the ones written for one person among them
		return fmt.Sprintf("the pattern %s names every topic or none: say which topics by how they start, as \"room:*\"", jsQuote(pattern))
	}
	if why := wsPublishTopicRefusal(start); why != "" {
		return "the pattern " + jsQuote(pattern) + " names no topic: " + why
	}
	return ""
}

func keepOptionsChecked(opts KeepOptions) (KeepOptions, string) {
	if opts.Events < 1 || opts.Events > keepMostEvents {
		return opts, fmt.Sprintf("Events is %d: from 1 to %d events are kept for a topic", opts.Events, keepMostEvents)
	}
	if opts.For <= 0 {
		return opts, fmt.Sprintf("For is %s: say how long an event is kept, as 10 * time.Minute", opts.For)
	}
	if opts.Bytes < 0 || opts.Bytes > keepMostBytes {
		return opts, fmt.Sprintf("Bytes is %d: from 1 to %d bytes are kept for a topic, and 0 is %d", opts.Bytes, keepMostBytes, keepDefaultBytes)
	}
	if opts.Bytes == 0 {
		opts.Bytes = keepDefaultBytes
	}
	return opts, ""
}

// keepRuleOf is the rule that keeps the topic, nil for one that is not kept
func keepRuleOf(topic string) *keepRule {
	rules := keepRules.Load()
	if rules == nil {
		return nil
	}
	for _, rule := range *rules {
		if rule.wild {
			if strings.HasPrefix(topic, rule.prefix) {
				return rule
			}
		} else if topic == rule.prefix {
			return rule
		}
	}
	return nil
}

// keepBoundFromEnv reads one of the two bounds of the process: unset is the
// default, 0 is no bound
func keepBoundFromEnv(name string, fallback int64) (int64, error) {
	v := os.Getenv(name)
	if v == "" {
		return fallback, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < 0 {
		return fallback, fmt.Errorf("borgo: %s: invalid value %q (want a whole number; 0 means no bound, unset is %d) [BORGO_E2104]", name, v, fallback)
	}
	return n, nil
}

func keepEnvRefusal() error {
	if _, err := keepBoundFromEnv("BORGO_REALTIME_KEEP_BYTES", defaultKeepBytes); err != nil {
		return err
	}
	if _, err := keepBoundFromEnv("BORGO_REALTIME_KEEP_TOPICS", defaultKeepTopics); err != nil {
		return err
	}
	if _, err := keepBoundFromEnv("BORGO_REALTIME_KEEP_READERS", defaultMostRevoked); err != nil {
		return err
	}
	return forgetBusKeyRefusal()
}

// what /metrics says of the histories; counted wherever they change
var keepStats struct {
	topics, bytes                               atomic.Int64
	recovered, tooOld, epoch, token, cut, large atomic.Int64
	// the same of the event streams of a kept hub: sse_keep.go
	sseRecovered, sseReset                      atomic.Int64
	replayedEvents, replayedBytes               atomic.Int64
	evictedTopics, evictedBytes, broken, reborn atomic.Int64
	// revocations that could not be kept by reader, and cut a topic instead
	widened atomic.Int64
}

type keptEvent struct {
	frame []byte
	at    int64
	// the bytes of every frame this history kept before this one
	before uint64
}

// what a kept event takes beside its frame: its place in the ring. Counted
// with the frame in a topic's bytes and the process's - for small events it
// is a third of what is held - and pinned to the struct by a test
const keptSlotBytes = 40

// topicHistory is one kept topic. All of it under the relay's mu
type topicHistory struct {
	topic string
	rule  *keepRule
	// made with the history: a position of another history of this topic,
	// one of before a restart among them, is never taken for one of this
	epoch string
	// the number of the latest event, 0 before the first
	seq uint64
	// how many times the history was cut: a Disconnect, or Forget, made to
	// take somebody out. A token names the count it was given under, and one
	// of before a cut bounds nothing
	gen uint64
	// the latest events, the oldest at head; grown to rule.opts.Events
	ring  []keptEvent
	head  int
	n     int
	bytes int
	// the bytes of every frame it ever kept
	written uint64
	// the last event, or the last socket leaving
	last int64
	// among the histories nobody holds, and among those of its size that
	// hold events
	idle, active *list.Element
	class        int
	// among all of them, in the order the sweep reads them
	all *list.Element
}

func (t *topicHistory) at(i int) *keptEvent { return &t.ring[(t.head+i)%len(t.ring)] }

// bytesOfLast is what the frames of the latest events weigh together, read
// from two sums: a handshake of 32 topics counted 8192 frames for each under
// the relay's lock, to be refused (L8 of the security review)
func (t *topicHistory) bytesOfLast(missed int) int {
	if missed == 0 {
		return 0
	}
	return int(t.written - t.at(t.n-missed).before)
}

// keepMetrics is what /metrics says of the histories
func keepMetrics(gauge, counter func(name, help string, value int64), labelled func(name, help, label string, values map[string]int64)) {
	gauge("borgo_ws_kept_topics", "topics borgo.Keep holds a history for now", keepStats.topics.Load())
	gauge("borgo_ws_kept_bytes", "bytes of events kept for them, against BORGO_REALTIME_KEEP_BYTES", keepStats.bytes.Load())
	labelled("borgo_ws_resumes_total", "subscriptions that came back with a position, by how it ended: recovered, or not - too_old (the history no longer holds it), epoch (another history: a restart, another instance, a topic aged out), token (not this reader's word), cut (a Disconnect of this reader, or a Forget of the topic, since), too_large (more than one handshake is sent)", "result", map[string]int64{
		resumeRecovered: keepStats.recovered.Load(), resumeTooOld: keepStats.tooOld.Load(), resumeEpoch: keepStats.epoch.Load(),
		resumeRefused: keepStats.token.Load(), resumeCut: keepStats.cut.Load(), resumeTooLarge: keepStats.large.Load(),
	})
	counter("borgo_ws_replayed_events_total", "kept events sent again to subscriptions that recovered", keepStats.replayedEvents.Load())
	counter("borgo_ws_replayed_bytes_total", "and their bytes", keepStats.replayedBytes.Load())
	counter("borgo_ws_kept_evicted_topics_total", "histories nobody held that were dropped to keep those within BORGO_REALTIME_KEEP_TOPICS", keepStats.evictedTopics.Load())
	counter("borgo_ws_kept_evicted_bytes_total", "bytes of kept events let go of to stay within BORGO_REALTIME_KEEP_BYTES", keepStats.evictedBytes.Load())
	counter("borgo_ws_revocations_widened_total", "revocations that could not be kept for one reader - a socket with no session, or more readers revoked in a day than are remembered - and cut the history for every reader instead", keepStats.widened.Load())
	labelled("borgo_sse_resumes_total", "event streams of a kept hub that came back with a Last-Event-ID, by how it ended", "result", map[string]int64{
		"recovered": keepStats.sseRecovered.Load(), "reset": keepStats.sseReset.Load(),
	})
}

// keeper is the relay's histories; a relay of an app that keeps nothing has
// an empty one. Under the relay's mu
type keeper struct {
	kept map[string]*topicHistory
	// every one of them, the oldest first, and where the sweep stands among
	// them: a pass is made of several holds of the lock, and passAt is the
	// next history it reads, passLeft how many it still may
	all      list.List
	passAt   *list.Element
	passLeft int
	// nobody holds them, the longest quiet first: what a full table drops
	idle *list.List
	// they hold events, by size - a list for each power of two of bytes, the
	// longest without a new event first: what a full memory empties, from the
	// largest down
	bySize    [keepSizeClasses]list.List
	bytes     int64
	mostBytes int64
	mostTopic int64
	sweeping  bool
	// the readers a Disconnect closed, and the moment of each: no token given
	// to one of them at or before it is honoured, on any topic. A reader is
	// let go of when no token of before its mark can still be alive
	revoked map[string]mark
	// the moment up to which every token ended: a name revoked past the
	// bound of readers, with no topics to cut in its place
	floor       int64
	floorSerial uint64
	revocations []revocation
	mostRevoked int64
	// the moment of the latest token and of the latest mark, in milliseconds:
	// the sockets that asked to resume, the first to be given a fresh token
	// first
	renewals list.List
	// what each reader was replayed in this minute
	replayMinute int64
	replays      map[string]replayed
	// a token is always of after every mark there is, and a mark of after
	// every token, whatever the clock does between two of them
	issued, marked int64
}

// the moment a reader's tokens ended, and the count of marks it was made at
type mark struct {
	at     int64
	serial uint64
}

type revocation struct {
	who string
	at  int64
}

func newKeeper() keeper {
	bytes, _ := keepBoundFromEnv("BORGO_REALTIME_KEEP_BYTES", defaultKeepBytes)
	topics, _ := keepBoundFromEnv("BORGO_REALTIME_KEEP_TOPICS", defaultKeepTopics)
	readers, _ := keepBoundFromEnv("BORGO_REALTIME_KEEP_READERS", defaultMostRevoked)
	return keeper{idle: list.New(), mostBytes: bytes, mostTopic: topics, mostRevoked: readers, replays: map[string]replayed{}}
}

// a history of 2 MiB is of the largest size there is
const keepSizeClasses = 24

// sizeClass is the list a history of so many bytes is in: 0 for none
func sizeClass(bytes int) int { return min(bits.Len(uint(bytes)), keepSizeClasses-1) }

// sized puts a history in the list of its size after its bytes changed, at
// the end of it when an event was written. Called with mu held
func (h *wsRelay) sized(t *topicHistory, wrote bool) {
	k := &h.keeper
	class := sizeClass(t.bytes)
	if t.n == 0 {
		class = 0
	}
	if t.active != nil && class != t.class {
		k.bySize[t.class].Remove(t.active)
		t.active = nil
	}
	switch {
	case class == 0:
	case t.active == nil:
		t.active, t.class = k.bySize[class].PushBack(t), class
	case wrote:
		k.bySize[class].MoveToBack(t.active)
	}
}

// how many of the histories written last, and of the ones longest quiet, of
// the largest size held, are looked at for the one to empty: the walk is
// under the relay's lock
const largestAmong = 64

// largest is the history a full memory empties: of the largest size held,
// among the ones written last and the ones longest quiet, the one that
// holds most - and of two that hold the same, the one longer quiet. One
// that holds much is what filling the memory takes, and a quiet room of a
// few events is not: emptying the quietest let an account that keeps a few
// dozen fat topics fresh push every quiet room out, for good (L1 of the
// security review). And among the largest, emptying the one longest without
// an event did the same to an established room of that size, since the
// account that writes its topics in turn is always the freshest (N11 of the
// second review): what it holds decides, and being written last protects
// nobody. Where they hold the same to the byte it is the longest quiet that
// goes, which among rooms alike is the one fewest will come back to.
//
// It cannot tell whose a topic is. A room that is both among the largest and
// busy goes with the rest of them; what keeps an account from filling the
// memory at all is CanPublish on the kept patterns, and Bytes sized so that
// the topics an app expects fit BORGO_REALTIME_KEEP_BYTES. Called with mu held
func (h *wsRelay) largest() *topicHistory {
	k := &h.keeper
	for class := keepSizeClasses - 1; class > 0; class-- {
		var most *topicHistory
		weigh := func(t *topicHistory) {
			if most == nil || t.bytes > most.bytes || (t.bytes == most.bytes && t.last < most.last) {
				most = t
			}
		}
		seen := 0
		for e := k.bySize[class].Front(); e != nil && seen < largestAmong; e, seen = e.Next(), seen+1 {
			weigh(e.Value.(*topicHistory))
		}
		seen = 0
		for e := k.bySize[class].Back(); e != nil && seen < largestAmong; e, seen = e.Prev(), seen+1 {
			weigh(e.Value.(*topicHistory))
		}
		if most != nil {
			return most
		}
	}
	return nil
}

// an epoch is 12 random bytes, written in 16 characters
const epochLength = 16

func newEpoch() string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("borgo: no random bytes for a history's epoch: " + err.Error())
	}
	return base64.RawURLEncoding.EncodeToString(b[:])
}

// historyOf is the topic's history, made when it has none; called with mu held
func (h *wsRelay) historyOf(topic string, rule *keepRule, now int64) *topicHistory {
	if t := h.keeper.kept[topic]; t != nil {
		return t
	}
	k := &h.keeper
	if k.kept == nil {
		k.kept = map[string]*topicHistory{}
	}
	t := &topicHistory{topic: topic, rule: rule, epoch: newEpoch(), last: now}
	k.kept[topic] = t
	t.all = k.all.PushBack(t)
	if len(h.topics[topic]) == 0 {
		h.roomAmongIdle(1)
		t.idle = k.idle.PushBack(t)
	}
	keepStats.topics.Add(1)
	h.sweepSoon()
	return t
}

// roomAmongIdle makes room for so many more histories nobody holds: past
// BORGO_REALTIME_KEEP_TOPICS the one quiet the longest goes. The bound is of
// those alone. A history sockets hold is never dropped - its numbers would
// start again under them - and is bounded by the sockets; counted against
// the bound, as many held as the bound dropped every other history at each
// new one (M2 of the security review). Called with mu held
func (h *wsRelay) roomAmongIdle(more int) {
	k := &h.keeper
	for k.mostTopic > 0 && int64(k.idle.Len()+more) > k.mostTopic && k.idle.Len() > 0 {
		h.dropHistory(k.idle.Front().Value.(*topicHistory))
		keepStats.evictedTopics.Add(1)
	}
}

// dropHistory forgets a topic, numbering included; called with mu held
func (h *wsRelay) dropHistory(t *topicHistory) {
	k := &h.keeper
	h.emptyHistory(t)
	if t.idle != nil {
		k.idle.Remove(t.idle)
		t.idle = nil
	}
	if k.passAt == t.all {
		// where the sweep stands: it goes on from the one after
		k.passAt = t.all.Next()
	}
	k.all.Remove(t.all)
	delete(k.kept, t.topic)
	keepStats.topics.Add(-1)
}

// emptyHistory lets go of a topic's events and keeps its numbering
func (h *wsRelay) emptyHistory(t *topicHistory) {
	k := &h.keeper
	k.bytes -= int64(t.bytes)
	keepStats.bytes.Add(-int64(t.bytes))
	// the ring goes with what it held: an emptied history of 8192 events kept
	// a quarter of a megabyte that nothing counted (L2 of the security review)
	t.ring, t.head, t.n, t.bytes = nil, 0, 0, 0
	h.sized(t, false)
}

// dropOldest lets go of the oldest event a topic holds
func (h *wsRelay) dropOldest(t *topicHistory) {
	e := t.at(0)
	size := cap(e.frame) + keptSlotBytes
	*e = keptEvent{}
	t.head = (t.head + 1) % len(t.ring)
	t.n--
	t.bytes -= size
	h.keeper.bytes -= int64(size)
	keepStats.bytes.Add(-int64(size))
	if t.n == 0 {
		t.ring, t.head = nil, 0
	}
	h.sized(t, false)
}

// expire lets go of the events older than the rule keeps them
func (h *wsRelay) expire(t *topicHistory, now int64) {
	oldest := now - int64(t.rule.opts.For)
	for t.n > 0 && t.at(0).at < oldest {
		h.dropOldest(t)
	}
}

// keep numbers an event of a kept topic and puts its frame in the history;
// called with mu held, before the frame is queued to anybody. words is what
// bornAhead made for the topic's first event, nil when it made nothing
func (h *wsRelay) keep(topic string, message *wsEventWriter, words *bornWords) {
	now := time.Now().UnixNano()
	k := &h.keeper
	t := k.kept[topic]
	if t == nil {
		t = h.historyOf(topic, message.rule, now)
		if words != nil {
			// the history the words were made for
			t.epoch = words.epoch
		}
		h.sayBorn(topic, t, words)
	}
	if t.seq == keepLastSeq {
		// the numbers are spent. The history is another from here: whoever
		// holds the topic is sent back to dial again and learn so, and whoever
		// comes back with a position of the old one did not recover
		h.emptyHistory(t)
		t.epoch, t.seq = newEpoch(), 0
		keepStats.reborn.Add(1)
		for c := range h.topics[topic] {
			c.close(wsCloseTryAgainLater, wsDialAgain)
		}
	}
	t.seq++
	message.number(t.seq)
	t.last = now
	if t.idle != nil {
		k.idle.MoveToBack(t.idle)
	}
	frame := message.frame()
	size := cap(frame) + keptSlotBytes
	opts := &t.rule.opts
	if size > opts.Bytes || (k.mostBytes > 0 && int64(size) > k.mostBytes) {
		// delivered, and too large to keep: what was kept before it no longer
		// reaches the present, and a resume is whole or not at all
		if t.n > 0 {
			keepStats.broken.Add(1)
		}
		h.emptyHistory(t)
		return
	}
	h.expire(t, now)
	for t.n > 0 && (t.n == opts.Events || t.bytes+size > opts.Bytes) {
		h.dropOldest(t)
	}
	if t.n == len(t.ring) {
		// grown as the topic is used, so a topic of one event is not charged
		// a full ring
		grown := make([]keptEvent, min(max(2*len(t.ring), 4), opts.Events))
		for i := 0; i < t.n; i++ {
			grown[i] = *t.at(i)
		}
		t.ring, t.head = grown, 0
	}
	*t.at(t.n) = keptEvent{frame: frame, at: now, before: t.written}
	t.written += uint64(len(frame))
	t.n++
	t.bytes += size
	k.bytes += int64(size)
	keepStats.bytes.Add(int64(size))
	h.sized(t, true)
	// past what the process keeps, the largest histories are emptied first -
	// this one among them, when it is
	for k.mostBytes > 0 && k.bytes > k.mostBytes {
		most := h.largest()
		if most == nil {
			break
		}
		keepStats.evictedBytes.Add(int64(most.bytes))
		keepStats.broken.Add(1)
		h.emptyHistory(most)
	}
}

// held and letGone keep the list of topics nobody holds; called with mu
// held, after the topic's sockets changed
func (h *wsRelay) keptHeld(topic string) {
	if len(h.keeper.kept) == 0 {
		return
	}
	if t := h.keeper.kept[topic]; t != nil && t.idle != nil {
		h.keeper.idle.Remove(t.idle)
		t.idle = nil
	}
}

func (h *wsRelay) keptLetGo(topic string) {
	if len(h.keeper.kept) == 0 || len(h.topics[topic]) != 0 {
		return
	}
	if t := h.keeper.kept[topic]; t != nil && t.idle == nil {
		t.last = time.Now().UnixNano()
		t.idle = h.keeper.idle.PushBack(t)
		// a socket that lets go of 32 topics is 32 more nobody holds
		h.roomAmongIdle(0)
	}
}

// cutAt cuts the history of every kept topic among these: its events are let
// go of, and the tokens given so far are of before the cut, so no resume
// crosses it - whatever position it gives, the one the cut was made at
// included, since what follows that one was said while its reader may have
// been out. The numbering goes on: the sockets still on the topic read no
// gap. Called with mu held
func (h *wsRelay) cutAt(topics []string) {
	if len(h.keeper.kept) == 0 {
		return
	}
	for _, topic := range topics {
		if t := h.keeper.kept[topic]; t != nil {
			t.gen++
			h.emptyHistory(t)
		}
	}
}

// revoke ends every token the reader of a closed socket was given so far, on
// every topic: what Disconnect does to the histories. The others who read the
// same topics keep theirs - the cut of a whole topic, which this was before,
// let one account that left a room void the resume of everybody on every
// topic its socket held (M1 of the security review). A socket with no session
// is "nobody", which is every such socket: for it, and past the bound of
// readers remembered, the topics are cut as before. Called with mu held
//
// It returns whether the topics were cut, which is what the other instances
// are told. For a reader another instance closed, topics are the ones the
// message carried
func (h *wsRelay) revoke(who string, topics []string) (cut bool) {
	k := &h.keeper
	if who == "" || (len(k.kept) == 0 && !named(who)) {
		// a socket of an app that keeps nothing, which is remembered by no
		// name; or nobody, with no history to cut
		return false
	}
	now := h.markNow()
	// a reader whose last token has ended needs no mark. A token ends by the
	// wall clock, and now is the relay's own, which a wall clock that ran
	// ahead once leaves ahead: by it alone a mark of an hour ago was let go
	// of as a day old, with the tokens it ended still alive (N9 of the
	// second security review)
	spent := min(now, time.Now().UnixMilli()) - resumeTokenLife.Milliseconds()
	for len(k.revocations) > 0 && k.revocations[0].at <= spent {
		old := k.revocations[0]
		k.revocations = k.revocations[1:]
		if k.revoked[old.who].at == old.at {
			delete(k.revoked, old.who)
		}
	}
	last, marked := k.revoked[who]
	if marked && last.at == now {
		// marked at this very moment, with no token given since: one reader
		// is one mark, however many of its sockets a Disconnect closes
		return false
	}
	// the bound is on readers. It was also on entries, one for each socket
	// closed: one account with a few tabs, taken out of a room again and
	// again, filled it, and every Disconnect of anybody was a cut of its
	// topics from then on (N1 of the second security review)
	if !named(who) || (!marked && k.mostRevoked > 0 && int64(len(k.revoked)) >= k.mostRevoked) {
		if named(who) {
			keepStats.widened.Add(1)
		}
		if len(topics) > 0 {
			// and a handshake that asks for one of them is judged again, as
			// one of this reader would have been
			h.noteForget(topics)
			h.cutAt(topics)
		} else if named(who) {
			// an account named by its key, with no socket whose topics
			// could be cut in its place: every token given so far ends, and
			// every handshake in flight is judged again
			k.floor, k.floorSerial = now, h.marks.Add(1)
		}
		return true
	}
	if k.revoked == nil {
		k.revoked = map[string]mark{}
	}
	// counted, for the handshakes of this reader that are being judged now:
	// joinIfJudged sends back one that began before its reader's mark
	k.revoked[who] = mark{now, h.marks.Add(1)}
	k.revocations = append(k.revocations, revocation{who, now})
	if len(k.revocations) > 2*len(k.revoked)+64 {
		// a reader marked again left its entry of before behind: let go of
		// the ones that are no longer the reader's mark
		live := k.revocations[:0]
		for _, r := range k.revocations {
			if k.revoked[r.who].at == r.at {
				live = append(live, r)
			}
		}
		clear(k.revocations[len(live):])
		k.revocations = live
	}
	return false
}

// endedAt is the moment up to which the tokens of this reader ended, 0 for
// none: for a kept hub, whose ids are tokens of the same readers
func (h *wsRelay) endedAt(name string) int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return max(h.keeper.revoked[name].at, h.keeper.floor)
}

// markNow is the moment of a revocation: after every token given so far
func (h *wsRelay) markNow() int64 {
	k := &h.keeper
	k.marked = max(time.Now().UnixMilli(), k.issued, k.marked)
	return k.marked
}

// issueNow is the moment a token is given at: after every revocation so far
func (h *wsRelay) issueNow() time.Time {
	k := &h.keeper
	now := time.Now()
	if ms := now.UnixMilli(); ms <= k.marked {
		now = time.UnixMilli(k.marked + 1)
	}
	k.issued = max(k.issued, now.UnixMilli())
	return now
}

// Forget cuts the history of the topics named: the events kept for them are
// let go of, and nobody resumes across this moment - every subscriber that
// reconnects is told it did not recover, once, and asks for the state.
//
// Disconnect ends the tokens of the readers whose sockets it closes, and
// sees no other: a member taken out of a room holds the word they were given
// on every device they are signed in on, with a socket open or not. So call
// Forget at every revocation, always, where the change is stored and with
// the topics the change touches - or ForgetFor, when the account lost access
// everywhere. It is also how content the app deleted stops being replayed:
//
//	removeMember(room, user)
//	borgo.Disconnect(func(me Me, _ []string) bool { return me.UserID == user })
//	borgo.Forget("room:" + room)
//
// A handshake that is being judged when Forget runs, and asks for one of
// the topics named, is sent back to dial again and be judged afresh, as
// after a Disconnect; the others are not touched. A topic nothing keeps, or
// with no history, has nothing to cut. Without a relay in the process it
// does nothing.
//
// The cut is of this process. With more than one instance, FanOutForget
// hands it to the app's bus and DeliverForget makes it in the others; the
// error is the bus's, and the cut holds here whatever it says. Without a bus
// a reader that another instance gave its token to resumes there.
func Forget(topics ...string) error {
	h := processRelay.Load()
	if err := noTenantNamed("Forget", "ForgetIn"); err != nil {
		return err
	}
	if h == nil || len(topics) == 0 {
		return nil
	}
	return h.forgetTopics(topics)
}

func (h *wsRelay) forgetTopics(topics []string) error {
	h.mu.Lock()
	h.noteForget(topics)
	h.cutAt(topics)
	h.mu.Unlock()
	// here first, and then the other instances: the bus is not asked under
	// the relay's lock, and what it fails to carry is still revoked here
	if err := h.tell(revoked{topics: topics}); err != nil {
		return fmt.Errorf("borgo.Forget: revoked in this process, and borgo.FanOutForget could not tell the other instances: %w", err)
	}
	return nil
}

// how long a socket or a stream holds a token before it is given another:
// half of what one lives, so that one that stays open never holds a word
// that has ended (L6 of the security review)
var resumeRenewAfter = resumeTokenLife / 2

// how many sockets are given a fresh token in one look at the histories: the
// sockets of a deploy all come due together, and each topic of each is a
// frame queued under the relay's lock
const renewAtOnce = 256

type renewal struct {
	c *wsConn
	// in milliseconds
	due int64
}

// renewLater puts a socket that asked to resume in line for a fresh token;
// called with mu held, when it joins
func (h *wsRelay) renewLater(c *wsConn) *list.Element {
	return h.keeper.renewals.PushBack(renewal{c, time.Now().Add(resumeRenewAfter).UnixMilli()})
}

// a token to be said again to a socket: where its topic stood when the
// socket came due
type renewalOwed struct {
	c             *wsConn
	who           string
	topic, epoch  string
	gen, admitted uint64
	issued        time.Time
}

// renewalsDue is the tokens owed to the sockets whose own is half spent, for
// each topic they asked to resume that has a history. Called with mu held;
// the HMACs are made by renew, without it
func (h *wsRelay) renewalsDue(now time.Time) (owed []renewalOwed) {
	k := &h.keeper
	for n := 0; n < renewAtOnce; n++ {
		front := k.renewals.Front()
		if front == nil || front.Value.(renewal).due > now.UnixMilli() {
			break
		}
		c := k.renewals.Remove(front).(renewal).c
		m, joined := h.members[c]
		if !joined {
			continue
		}
		issued := h.issueNow()
		for _, topic := range m.asks {
			if t := k.kept[topic]; t != nil && slices.Contains(m.topics, topic) {
				owed = append(owed, renewalOwed{c, m.who, topic, t.epoch, t.gen, t.seq, issued})
			}
		}
		m.renew = h.renewLater(c)
		h.members[c] = m
	}
	return owed
}

// renew says the relay's word again to the sockets renewalsDue named: where
// the topic stands when the word is queued, which is where such a socket has
// read to when it reaches it, and a token of where the topic stood when the
// socket came due - it held the topic then, and has since. A socket that
// left, a topic it let go of, and a history cut or made again in between
// are passed over. Called without mu: the HMACs are made before it is taken
func (h *wsRelay) renew(owed []renewalOwed) {
	key := resumeKey()
	tokens := make([]string, len(owed))
	for i, o := range owed {
		tokens[i] = resumeToken(key, "ws", o.topic, o.epoch, o.gen, o.admitted, o.issued, o.who)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for i, o := range owed {
		m, joined := h.members[o.c]
		t := h.keeper.kept[o.topic]
		if !joined || t == nil || t.epoch != o.epoch || t.gen != o.gen || !slices.Contains(m.topics, o.topic) {
			continue
		}
		o.c.send(joinedFrame(o.topic, t, tokens[i], false))
	}
}

// how often the histories are looked over for what has aged out, and how
// many of them the sweep reads in one hold of the relay's lock. Read by the
// sweep of every relay there is and written by nothing but a test, which may
// run while the sweep of an earlier test's relay is still going: atomic, for
// the race detector's sake
var keepSweepEvery, sweepAtOnce atomic.Int64

func init() {
	keepSweepEvery.Store(int64(5 * time.Second))
	sweepAtOnce.Store(1024)
}

func (h *wsRelay) sweepSoon() {
	if h.keeper.sweeping || len(h.keeper.kept) == 0 {
		return
	}
	h.keeper.sweeping = true
	time.AfterFunc(time.Duration(keepSweepEvery.Load()), h.sweep)
}

// sweep lets go of the events that aged out, and of the topics nobody holds
// that have been quiet for as long as their rule keeps an event. One pass
// over every history, in as many holds of the lock as it takes: read in one,
// a third of a million histories - what the sockets of a full process can
// hold - kept every push and every handshake waiting, every five seconds
// (L8 of the security review)
func (h *wsRelay) sweep() {
	for !h.sweepSome() {
		// whoever waited for the lock goes first
		runtime.Gosched()
	}
}

// sweepSome is one hold of a pass, and whether the pass ended with it. The
// histories a pass reads are the ones there were when it began: one made
// since is at the end of the list, and is the next pass's
func (h *wsRelay) sweepSome() (done bool) {
	h.mu.Lock()
	k := &h.keeper
	if k.passLeft == 0 {
		k.passAt, k.passLeft = k.all.Front(), k.all.Len()
	}
	now := time.Now().UnixNano()
	for n, atOnce := int64(0), sweepAtOnce.Load(); n < atOnce && k.passAt != nil && k.passLeft > 0; n++ {
		t := k.passAt.Value.(*topicHistory)
		k.passAt, k.passLeft = k.passAt.Next(), k.passLeft-1
		h.expire(t, now)
		if t.idle != nil && now-t.last >= int64(t.rule.opts.For) {
			h.dropHistory(t)
		}
	}
	if k.passAt != nil && k.passLeft > 0 {
		h.mu.Unlock()
		return false
	}
	k.passAt, k.passLeft = nil, 0
	k.sweeping = false
	owed := h.renewalsDue(time.Now())
	h.sweepSoon()
	h.mu.Unlock()
	if len(owed) > 0 {
		h.renew(owed)
	}
	return true
}

// --- the resume token ---

// A position is the client's claim, and a history holds events from before
// some of its readers were let in. The token is the server's own word on
// where a reader started: an HMAC over the topic, the history's epoch, how
// many times it was cut, the first position this reader may resume from,
// when the token ends, and who the reader is - the session the handshake read, so a token is of no use
// under another session, after a sign-out, or after the session was written
// again. When it ends also says when it was given, a day before, which is what
// a Disconnect of its reader is compared with. It is not what admits a socket:
// CanSubscribe judges every handshake, a resuming one as any other, and the
// token only bounds how far back an admitted socket is sent.
const resumeTokenVersion = "1"

var resumeKeyed struct {
	sync.Once
	key []byte
}

// resumeKey is the key tokens are made with: 32 random bytes of this
// process, made when the first is asked for and held nowhere else. A token
// vouches for a place in a history, and a history does not outlive the
// process, so neither does the key: it is not derived from SESSION_SECRET,
// is shared with no other instance, and a restart - which is what a change
// of any secret takes - ends every token there was
func resumeKey() []byte {
	resumeKeyed.Do(func() {
		resumeKeyed.key = make([]byte, 32)
		if _, err := rand.Read(resumeKeyed.key); err != nil {
			panic("borgo: no random bytes for a resume key: " + err.Error())
		}
	})
	return resumeKeyed.key
}

// resumeMAC is the 16 bytes a token ends with. Every part is written with
// its length or at a fixed width, so no two sets of parts are one message
func resumeMAC(key []byte, purpose, topic, epoch string, gen, admitted uint64, expires int64, identity string) [16]byte {
	mac := hmac.New(sha256.New, key)
	var n [8]byte
	part := func(s string) {
		binary.BigEndian.PutUint64(n[:], uint64(len(s)))
		mac.Write(n[:])
		mac.Write([]byte(s))
	}
	part("borgo realtime resume v" + resumeTokenVersion)
	part(purpose)
	part(topic)
	part(epoch)
	binary.BigEndian.PutUint64(n[:], gen)
	mac.Write(n[:])
	binary.BigEndian.PutUint64(n[:], admitted)
	mac.Write(n[:])
	binary.BigEndian.PutUint64(n[:], uint64(expires))
	mac.Write(n[:])
	part(identity)
	var out [16]byte
	copy(out[:], mac.Sum(nil))
	return out
}

// resumeToken is "1.<epoch>.<cuts>.<admitted>.<expires>.<mac>", every part
// of letters, digits, "-" and "_": it travels in an address as it is. expires
// is in milliseconds
func resumeToken(key []byte, purpose, topic, epoch string, gen, admitted uint64, now time.Time, identity string) string {
	expires := now.Add(resumeTokenLife).UnixMilli()
	mac := resumeMAC(key, purpose, topic, epoch, gen, admitted, expires, identity)
	return resumeTokenUnsigned(epoch, gen, admitted, expires) + base64.RawURLEncoding.EncodeToString(mac[:])
}

// resumeTokenUnsigned is a token up to where its HMAC goes
func resumeTokenUnsigned(epoch string, gen, admitted uint64, expires int64) string {
	return resumeTokenVersion + "." + epoch + "." + strconv.FormatUint(gen, 10) + "." + strconv.FormatUint(admitted, 10) + "." + strconv.FormatInt(expires, 10) + "."
}

// resumeClaim is a position as a client gave it back, read and checked
// against everything but the history itself
type resumeClaim struct {
	// the socket asked to be told where it stands
	asked bool
	// and said where it stopped, well or not
	claimed bool
	// the token is one this process gave this reader for this topic, and has
	// not ended
	signed   bool
	epoch    string
	seq      uint64
	gen      uint64
	admitted uint64
	// when the token was given, in milliseconds
	issued int64
	// its reader was closed by a Disconnect since
	revoked bool
}

// positionNumber reads a number as a position is written: digits only, no
// sign, no more of them than the last number has
func positionNumber(s string) (uint64, bool) {
	if s == "" || len(s) > wsSeqDigits {
		return 0, false
	}
	var n uint64
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		n = n*10 + uint64(s[i]-'0')
	}
	return n, n <= keepLastSeq
}

// readResume reads "<seq>.<token>", seven parts between dots. Whatever is wrong with it, the answer is
// a claim that is not signed: a client learns from a refusal that it did not
// recover, and never why
func readResume(key []byte, purpose, topic, entry, identity string, now time.Time) resumeClaim {
	claim := resumeClaim{asked: true, claimed: true}
	if len(entry) > resumeEntryMost {
		return claim
	}
	parts := strings.Split(entry, ".")
	if len(parts) != 7 || parts[1] != resumeTokenVersion {
		return claim
	}
	seq, ok := positionNumber(parts[0])
	gen, ok1 := positionNumber(parts[3])
	admitted, ok2 := positionNumber(parts[4])
	expires, ok3 := positionNumber(parts[5])
	given, err := base64.RawURLEncoding.DecodeString(parts[6])
	epoch := parts[2]
	if !ok || !ok1 || !ok2 || !ok3 || err != nil || len(epoch) != epochLength {
		return claim
	}
	// computed for every token that reads, and compared in constant time,
	// before anything is decided by what it says
	want := resumeMAC(key, purpose, topic, epoch, gen, admitted, int64(expires), identity)
	signed := hmac.Equal(want[:], given)
	claim.epoch, claim.seq, claim.gen, claim.admitted = epoch, seq, gen, admitted
	claim.issued = int64(expires) - resumeTokenLife.Milliseconds()
	claim.signed = signed && now.UnixMilli() <= int64(expires)
	return claim
}

// the reader of every socket with no session, and what the name of every
// other begins with
const (
	readerNobody = "nobody"
	readerPrefix = "reader:"
)

// resumeIdentity is who a token is given to: the session this request
// carries, as the handshake's checks read it - the signed cookie itself,
// which is written again at every sign-in, or what the app's middleware said
// the session is. A request without one is "nobody": a token given to nobody
// is honoured for nobody, which is every socket without a session. Of a
// session it is a hash: every socket is remembered by it, for Disconnect, and
// a cookie is not held a second time for that
func resumeIdentity(data []byte, ok bool, payload string, signed bool) string {
	var sum [sha256.Size]byte
	switch {
	case !ok:
		return readerNobody
	case signed:
		sum = sha256.Sum256([]byte("cookie:" + payload))
	default:
		sum = sha256.Sum256(append([]byte("session:"), data...))
	}
	return readerPrefix + string(sum[:])
}

// wsResumes reads the resume= pair of a handshake: one entry for each topic,
// in the topics' order - "-" for a topic that does not ask, "0" for one that
// asks and has no position, "<seq>.<token>" for one that has. nil when the
// handshake does not ask at all, which is every client of the release before
func wsResumes(rawQuery string, topics []string, identify func() string) []resumeClaim {
	raw, found := "", false
	for _, pair := range strings.Split(rawQuery, "&") {
		if strings.HasPrefix(pair, "resume=") {
			raw, found = strings.TrimPrefix(pair, "resume="), true
			break
		}
	}
	if !found {
		return nil
	}
	claims := make([]resumeClaim, len(topics))
	entries := strings.Split(raw, ",")
	if len(raw) > len(topics)*(resumeEntryMost+1) || len(entries) != len(topics) {
		// not written by the client this server ships: every topic is told
		// where it stands, and none is sent anything
		for i := range claims {
			claims[i] = resumeClaim{asked: true, claimed: raw != ""}
		}
		return claims
	}
	var key []byte
	identity := ""
	now := time.Now()
	for i, entry := range entries {
		switch entry {
		case "-", "":
		case "0":
			claims[i] = resumeClaim{asked: true}
		default:
			if key == nil {
				key, identity = resumeKey(), identify()
			}
			claims[i] = readResume(key, "ws", topics[i], entry, identity, now)
		}
	}
	return claims
}

// what a resume came to, in the words /metrics counts them by
const (
	resumeRecovered = "recovered"
	resumeTooOld    = "too_old"
	resumeEpoch     = "epoch"
	resumeRefused   = "token"
	resumeCut       = "cut"
	resumeTooLarge  = "too_large"
)

// judgeResume decides one claim against the history as it stands: whole, or
// not at all. frames and bytes are what is left of the handshake's replay
func judgeResume(t *topicHistory, claim *resumeClaim, frames, bytes int) (result string, missed, size int) {
	switch {
	case claim.epoch != "" && claim.epoch != t.epoch:
		// a history of before: a restart, or the topic aged out and came back
		return resumeEpoch, 0, 0
	case !claim.signed || claim.seq < claim.admitted || claim.seq > t.seq:
		// not this reader's token, or a position from before the reader was
		// let in, or one this history never gave
		return resumeRefused, 0, 0
	case claim.gen != t.gen || claim.revoked:
		// its own token, of before a cut of the topic, or of before its reader
		// was disconnected: what the history holds is not handed on
		return resumeCut, 0, 0
	}
	behind := t.seq - claim.seq
	if behind > uint64(t.n) {
		return resumeTooOld, 0, 0
	}
	missed = int(behind)
	if missed > frames {
		return resumeTooLarge, 0, 0
	}
	if size = t.bytesOfLast(missed); size > bytes {
		return resumeTooLarge, 0, 0
	}
	return resumeRecovered, missed, size
}

// what a reader was replayed in the minute
type replayed struct{ frames, bytes int }

// replayPayer is who a replay is counted for: the reader, or the address of
// a socket whose reader is nobody
//
// A reader is the name its marks are filed under: the account, where the
// app names accounts with ReaderKey, and the session otherwise. Counted by
// the session alone, an account had a minute for each time it signed in
// (N10 of the second security review) - which, without a key, it still has
func replayPayer(name string, r *http.Request) string {
	if named(name) {
		return name
	}
	return "client:" + ByClient(r)
}

// tokenOwed is a token given in a frame that is queued already, with its
// HMAC still to be made: the places for it are in the frame. Made by
// signOwed once the relay's lock is let go of, and before the socket's
// writer starts
type tokenOwed struct {
	mac           []byte
	topic, epoch  string
	gen, admitted uint64
	expires       int64
}

var resumeMACPlaces = base64.RawURLEncoding.EncodedLen(16)

// signOwed makes the HMACs joinKept left to be made. A handshake of 32
// topics made 32 under the relay's lock (L8 of the security review). The
// frames are in the socket's queue and nowhere else: nothing reads the queue
// before the socket is served, which is after this
func signOwed(owed []tokenOwed, who string) {
	if len(owed) == 0 {
		return
	}
	key := resumeKey()
	for _, o := range owed {
		mac := resumeMAC(key, "ws", o.topic, o.epoch, o.gen, o.admitted, o.expires, who)
		base64.RawURLEncoding.Encode(o.mac, mac[:])
	}
}

func countResume(result string) {
	switch result {
	case resumeRecovered:
		keepStats.recovered.Add(1)
	case resumeTooOld:
		keepStats.tooOld.Add(1)
	case resumeEpoch:
		keepStats.epoch.Add(1)
	case resumeCut:
		keepStats.cut.Add(1)
	case resumeTooLarge:
		keepStats.large.Add(1)
	default:
		keepStats.token.Add(1)
	}
}

// joinKept answers the topics of a socket that asked to resume: for each,
// "__joined" first - where the topic stands, the token to come back with,
// and whether what was missed follows - and then what was missed, whole. A
// topic with no history is answered that it has none.
// Called with mu held, after the socket joined and before it is served, so
// nothing live is queued before these and nothing is queued twice
func (h *wsRelay) joinKept(c *wsConn, topics []string, claims []resumeClaim, name, payer string) (owed []tokenOwed) {
	now, wall := h.issueNow(), time.Now().UnixNano()
	k := &h.keeper
	// what the reader has left of the minute bounds the handshake too
	if minute := wall / int64(time.Minute); minute != k.replayMinute {
		k.replayMinute = minute
		clear(k.replays)
	}
	spent, counted := k.replays[payer]
	frames, bytes := min(replayMostFrames, replayAMinuteFrames-spent.frames), min(replayMostBytes, replayAMinuteBytes-spent.bytes)
	expires := now.Add(resumeTokenLife).UnixMilli()
	// the reader's mark, or the moment every token ended
	last, revoked := k.revoked[name]
	revokedAt := max(last.at, k.floor)
	revoked = revoked || k.floor > 0
	for i, topic := range topics {
		claim := &claims[i]
		if !claim.asked {
			continue
		}
		t := h.keeper.kept[topic]
		if t == nil {
			// asked of a topic nothing keeps, or of one nothing was written
			// to yet: told so, since a client waits for this word before it
			// says it is open. A name is given no history by being asked
			// for - 32 a socket, held for as long as the socket (M2 of the
			// security review); sayBorn tells this socket where the topic
			// stands when its first event makes one
			if claim.claimed && keepRuleOf(topic) != nil {
				if claim.epoch != "" {
					countResume(resumeEpoch)
				} else {
					countResume(resumeRefused)
				}
			}
			c.send(wsFrame(wsOpText, []byte(`{"topic":`+jsQuote(topic)+`,"event":"`+wsJoinedEvent+`","relay":1,"data":{"recovered":false}}`)))
			continue
		}
		// by the wall clock: the moment of a token is the relay's own, which
		// a clock that ran ahead once leaves ahead
		h.expire(t, wall)
		from, missed, recovered := t.seq, 0, false
		if claim.claimed {
			claim.revoked = claim.revoked || (revoked && claim.issued <= revokedAt)
			result, n, size := judgeResume(t, claim, frames, bytes)
			countResume(result)
			if result == resumeRecovered {
				from, missed, recovered = claim.seq, n, true
				frames, bytes = frames-n, bytes-size
				spent.frames, spent.bytes = spent.frames+n, spent.bytes+size
				keepStats.replayedEvents.Add(int64(n))
				keepStats.replayedBytes.Add(int64(size))
			}
		}
		// the token names where this reader may come back from: where it
		// stopped when it recovered, so a replay cut short is asked for
		// again; the present otherwise, so nothing from before is. Its HMAC
		// is made by signOwed, when the lock is let go of: the frame is
		// queued here, in its place among the events, with room for it
		frame := joinedFrame(topic, t, resumeTokenUnsigned(t.epoch, t.gen, from, expires)+strings.Repeat("A", resumeMACPlaces), recovered)
		end := len(frame) - len(joinedFrameEnd(recovered))
		owed = append(owed, tokenOwed{mac: frame[end-resumeMACPlaces : end], topic: topic, epoch: t.epoch, gen: t.gen, admitted: from, expires: expires})
		c.send(frame)
		for i := t.n - missed; i < t.n; i++ {
			c.send(t.at(i).frame)
		}
	}
	if spent.frames > 0 && (counted || len(k.replays) < replayReadersMost) {
		k.replays[payer] = spent
	}
	return owed
}

// joinedFrame is the relay's word on a topic that has a history. "relay":1,
// beside the name and outside the data, is what makes it the relay's: an
// event somebody published is written again from its topic, event and data
// and carries nothing else, by this relay or by one of 1.x - which relays the
// name "__joined" like any other, so the name alone proved nothing to a
// client during an upgrade (L3 of the security review)
func joinedFrame(topic string, t *topicHistory, token string, recovered bool) []byte {
	return wsFrame(wsOpText, []byte(`{"topic":`+jsQuote(topic)+`,"event":"`+wsJoinedEvent+`","relay":1,"data":{"epoch":"`+t.epoch+`","seq":`+strconv.FormatUint(t.seq, 10)+
		`,"resume":"`+token+joinedFrameEnd(recovered)))
}

// joinedFrameEnd is what a word's frame says after its token
func joinedFrameEnd(recovered bool) string {
	return `","recovered":` + strconv.FormatBool(recovered) + `}}`
}

// sayBorn tells the sockets that asked to resume a topic before it had a
// history where it stands now that it has one: the word they would have been
// given at the handshake, ahead of the event that made the history, so each
// has a place to come back from. Called with mu held, by the first event.
//
// The token of each is the one bornAhead made, where it made one and the
// reader was not marked since: a token of before a mark is ended, and a
// socket that is still here was left open by whatever made the mark. The
// others are made here - the few bornAhead left, and the sockets that joined
// while it was signing
func (h *wsRelay) sayBorn(topic string, t *topicHistory, words *bornWords) {
	subs := h.topics[topic]
	if len(subs) == 0 {
		return
	}
	k := &h.keeper
	var now time.Time
	for c := range subs {
		m := h.members[c]
		if !slices.Contains(m.asks, topic) {
			continue
		}
		token := ""
		if words != nil && max(k.revoked[m.name].at, k.floor) < words.issued.UnixMilli() {
			token = words.tokens[c]
		}
		if token == "" {
			if now.IsZero() {
				now = h.issueNow()
			}
			token = resumeToken(resumeKey(), "ws", topic, t.epoch, t.gen, t.seq, now, m.who)
		}
		c.send(joinedFrame(topic, t, token, false))
	}
}

// how many words of a topic's first event are signed under the relay's lock:
// past it they are made ahead, by bornAhead
var bornUnderLock = 32

// how many times bornAhead lets go of the lock for one event: sockets go on
// joining while it signs, and a push is not held for them
const bornRounds = 2

// bornWords is the tokens of a topic's first event, made before the event
// has its number: for the history that event makes, of the epoch here
type bornWords struct {
	epoch  string
	issued time.Time
	tokens map[*wsConn]string
}

// bornAhead makes the tokens a topic's first event owes - one for each
// socket that holds the topic and asked to resume it - without the relay's
// lock, which it is called with and returns with: it lets go of it to sign.
// They were made by sayBorn, in the hold that numbers the event: a topic ten
// thousand sockets wait on was ten thousand HMACs with every push and every
// handshake of the process waiting (L8 of the security review).
//
// nil when the topic has a history, or when so few are owed that the lock
// is not worth letting go of. Whoever calls it reads again whatever it read
// under the lock before: another push may have made the history meanwhile,
// and then these words are nobody's - keep is handed them and does not look
func (h *wsRelay) bornAhead(topic string) *bornWords {
	type owedWord struct {
		c   *wsConn
		who string
	}
	var words *bornWords
	for round := 0; round < bornRounds; round++ {
		if h.keeper.kept[topic] != nil {
			return nil
		}
		var owed []owedWord
		for c := range h.topics[topic] {
			if m := h.members[c]; slices.Contains(m.asks, topic) {
				if words != nil && words.tokens[c] != "" {
					continue
				}
				owed = append(owed, owedWord{c, m.who})
			}
		}
		if len(owed) <= bornUnderLock {
			return words
		}
		if words == nil {
			// the moment is taken here, under the lock: a mark made while
			// the tokens are being signed is of after it, and sayBorn sees it
			words = &bornWords{epoch: newEpoch(), issued: h.issueNow(), tokens: make(map[*wsConn]string, len(owed))}
		}
		h.mu.Unlock()
		key := resumeKey()
		for _, o := range owed {
			words.tokens[o.c] = resumeToken(key, "ws", topic, words.epoch, 0, 0, words.issued, o.who)
		}
		h.mu.Lock()
	}
	if h.keeper.kept[topic] != nil {
		return nil
	}
	return words
}

// said once per process: an event of a kept topic that Coalesce would hold
var keepCoalesceSaid atomic.Bool

func keepCoalesceRefusal(topic, event string) string {
	return fmt.Sprintf("the topic %s is kept by borgo.Keep and borgo.Coalesce gives its event %s a window: events that go out together have no position each - answer 0 for the topics Keep names, or do not keep this one", shownTopic(topic, 40), jsQuote(event))
}

func sayKeepCoalesce(topic, event string) {
	if keepCoalesceSaid.CompareAndSwap(false, true) {
		log.Printf("borgo: a browser's publish dropped: %s (said once)", keepCoalesceRefusal(topic, event))
	}
}
