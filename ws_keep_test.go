package borgo

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"
)

// keepOnly makes the patterns given the only ones kept, for one test:
// registration is once per process in production, so tests take turns
func keepOnly(t *testing.T, patterns ...string) {
	t.Helper()
	prev := keepRules.Swap(nil)
	t.Cleanup(func() { keepRules.Store(prev) })
	for _, pattern := range patterns {
		Keep(pattern, KeepOptions{Events: 8, For: time.Minute})
	}
}

func keepWith(t *testing.T, pattern string, opts KeepOptions) {
	t.Helper()
	prev := keepRules.Swap(nil)
	t.Cleanup(func() { keepRules.Store(prev) })
	Keep(pattern, opts)
}

type joinedWord struct {
	Epoch     string `json:"epoch"`
	Seq       uint64 `json:"seq"`
	Resume    string `json:"resume"`
	Recovered bool   `json:"recovered"`
}

type keptFrame struct {
	Topic string          `json:"topic"`
	Event string          `json:"event"`
	Seq   uint64          `json:"seq"`
	Data  json.RawMessage `json:"data"`
}

func readKept(t *testing.T, frame string) keptFrame {
	t.Helper()
	var f keptFrame
	if err := json.Unmarshal([]byte(frame), &f); err != nil {
		t.Fatalf("%s is not an event: %v", frame, err)
	}
	return f
}

// joined reads the relay's first word on a topic to a socket that asked
func (p *wsPeer) joined(topic string) joinedWord {
	p.t.Helper()
	frame := p.nextEvent(3 * time.Second)
	f := readKept(p.t, frame)
	if f.Topic != topic || f.Event != wsJoinedEvent {
		p.t.Fatalf("the first word on %s was %s", topic, frame)
	}
	var word joinedWord
	if err := json.Unmarshal(f.Data, &word); err != nil {
		p.t.Fatal(err)
	}
	return word
}

func at(seq uint64, word joinedWord) string {
	return fmt.Sprintf("%d.%s", seq, word.Resume)
}

// seqs is the numbers of the frames, which must all be events of the topic
func seqs(t *testing.T, topic string, frames []string) []uint64 {
	t.Helper()
	var out []uint64
	for _, frame := range frames {
		f := readKept(t, frame)
		if f.Topic != topic || f.Event == wsJoinedEvent {
			t.Fatalf("unexpected on %s: %s", topic, frame)
		}
		out = append(out, f.Seq)
	}
	return out
}

func pushN(t *testing.T, relay *wsRelay, topic string, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		if err := relay.publishEvent(topic, "message", i); err != nil {
			t.Fatal(err)
		}
	}
}

// born gives a topic its history before anything is written to it, which
// is where a test wants to begin: a socket that joins is told at once where
// the topic stands. Outside a test a history is made by the first event
func born(relay *wsRelay, topics ...string) {
	relay.mu.Lock()
	defer relay.mu.Unlock()
	for _, topic := range topics {
		relay.historyOf(topic, keepRuleOf(topic), time.Now().UnixNano())
	}
}

func historyOfTopic(relay *wsRelay, topic string) (seq uint64, n int, epoch string, ok bool) {
	relay.mu.Lock()
	defer relay.mu.Unlock()
	h := relay.keeper.kept[topic]
	if h == nil {
		return 0, 0, "", false
	}
	return h.seq, h.n, h.epoch, true
}

const quiet = 150 * time.Millisecond

// --- what must not change ---

// A topic no Keep names, in an app that keeps others: the bytes a socket is
// sent are the ones of the release before, recorded here as they were read
// off release/2.0 before this file existed - the envelope, the count, and
// nothing said at the join. And a socket that does not ask to resume is told
// nothing new on a kept topic either: only the number in the envelope
func TestATopicThatIsNotKeptIsByteForByteWhatItWas(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	p := joinRelay(t, base, "topics=plain,room:1")
	p.awaitCount("room:1", 1, 2*time.Second)
	if err := relay.publishEvent("plain", "message", map[string]any{"a": 1, "b": "<x>"}); err != nil {
		t.Fatal(err)
	}
	p.publish(`{"topic":"plain","event":"typing","data":{"who":"ada"}}`)
	p.publish(`{"topic":"plain","event":"bare"}`)
	got := p.framesOf(3, quiet)
	relay.publishEach([]string{"plain"}, "each", json.RawMessage(`[1,2]`))
	got = append(got, p.framesOf(1, quiet)...)
	want := []string{
		`{"topic":"plain","event":"message","data":{"a":1,"b":"<x>"}}`,
		`{"topic":"plain","event":"typing","data":{"who":"ada"}}`,
		`{"topic":"plain","event":"bare"}`,
		`{"topic":"plain","event":"each","data":[1,2]}`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("an unkept topic's frames changed:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	// the frame itself, header included, against the encoder of before
	_, message, err := relay.encodeEvent("plain", "message", "x")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(message.frame()), "\x81\x2e"+`{"topic":"plain","event":"message","data":"x"}`; got != want {
		t.Fatalf("frame %q, want %q", got, want)
	}
	if message.rule != nil || message.seqAt != 0 {
		t.Fatal("an unkept event carries a rule")
	}
	if _, _, _, kept := historyOfTopic(relay, "plain"); kept {
		t.Fatal("a history was made for a topic nothing keeps")
	}
}

// and at equal cost: a push to an unkept topic allocates what it did with no
// Keep in the app at all, which is what release/2.0 measured (19 a push of
// the bench's event, BenchmarkPush) - the only new work is the look at the
// rules
func TestAnUnkeptPushCostsWhatItDid(t *testing.T) {
	if raceEnabled {
		// measured on Linux under -race: 23 with rules and 22 without
		t.Skip("the race detector allocates on its own account, and not the same in the two measures")
	}
	relay := newWSRelay(wsRelayOptions{dev: true})
	letsGoOfItsHistories(t, relay)
	prev := keepRules.Swap(nil)
	t.Cleanup(func() { keepRules.Store(prev) })
	push := func() {
		if err := relay.publishEvent("plain", "message", benchEvent); err != nil {
			t.Fatal(err)
		}
	}
	before := testing.AllocsPerRun(200, push)
	Keep("room:*", KeepOptions{Events: 8, For: time.Minute})
	Keep("feed", KeepOptions{Events: 8, For: time.Minute})
	after := testing.AllocsPerRun(200, push)
	if after != before {
		t.Fatalf("an unkept push allocates %v with rules in the app and %v without", after, before)
	}
}

// numbering an event and keeping its frame allocate nothing once the topic's
// ring has grown: the number is written into room the envelope already has,
// and the frame is the one the sockets share
func TestNumberingAndKeepingAllocateNothing(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 16, For: time.Minute})
	relay := newWSRelay(wsRelayOptions{dev: true})
	letsGoOfItsHistories(t, relay)
	const runs = 300
	messages := make([]*wsEventWriter, 0, runs+32)
	for i := 0; i < cap(messages); i++ {
		_, m, err := relay.encodeEvent("room:1", "message", i)
		if err != nil {
			t.Fatal(err)
		}
		messages = append(messages, m)
	}
	relay.mu.Lock()
	defer relay.mu.Unlock()
	i := 0
	for ; i < 20; i++ {
		relay.keep("room:1", messages[i], nil)
	}
	allocs := testing.AllocsPerRun(runs, func() {
		relay.keep("room:1", messages[i], nil)
		i++
	})
	if allocs != 0 {
		t.Fatalf("keeping an event allocates %v times", allocs)
	}
}

func BenchmarkKeep(b *testing.B) {
	prev := keepRules.Swap(nil)
	b.Cleanup(func() { keepRules.Store(prev) })
	Keep("room:*", KeepOptions{Events: 256, For: time.Minute})
	relay := newWSRelay(wsRelayOptions{dev: true})
	_, m, _ := relay.encodeEvent("room:1", "message", benchEvent)
	relay.mu.Lock()
	defer relay.mu.Unlock()
	b.ReportAllocs()
	for b.Loop() {
		relay.keep("room:1", m, nil)
	}
}

// --- order ---

// Eight goroutines pushing at once: the numbers a subscriber reads are 1 to
// the last with none missing, none twice and none out of order, and the
// history holds the last of them in the same order. The order is given by
// the relay's lock, which the number is taken under
func TestConcurrentPushesAreNumberedWithoutAGapOrADuplicate(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 64, For: time.Minute})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	p.joined("room:1")
	const writers, each = 8, 1000
	var wg sync.WaitGroup
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < each; i++ {
				if err := relay.publishEvent("room:1", "message", i); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}
	var next uint64 = 1
	for next <= writers*each {
		f := readKept(t, p.nextEvent(5*time.Second))
		if f.Seq != next {
			t.Fatalf("read %d where %d was due", f.Seq, next)
		}
		next++
	}
	wg.Wait()
	relay.mu.Lock()
	defer relay.mu.Unlock()
	h := relay.keeper.kept["room:1"]
	if h.seq != writers*each || h.n != 64 {
		t.Fatalf("the history stands at %d with %d events", h.seq, h.n)
	}
	for i := 0; i < h.n; i++ {
		if got, want := readKept(t, string(h.at(i).frame[2:])).Seq, h.seq-uint64(h.n)+1+uint64(i); got != want {
			t.Fatalf("the ring holds %d at %d, want %d", got, i, want)
		}
	}
}

// --- resume ---

func TestAResumeIsSentExactlyWhatWasMissedInOrderBeforeAnythingLive(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	if first.Recovered || first.Seq != 0 || len(first.Epoch) != 16 || first.Resume == "" {
		t.Fatalf("the first join said %+v", first)
	}
	pushN(t, relay, "room:1", 3)
	if got := seqs(t, "room:1", p.framesOf(3, quiet)); fmt.Sprint(got) != "[1 2 3]" {
		t.Fatalf("read %v", got)
	}
	p.conn.Close()
	pushN(t, relay, "room:1", 5)

	q := joinRelay(t, base, "topics=room:1&resume="+at(3, first))
	word := q.joined("room:1")
	if !word.Recovered || word.Seq != 8 || word.Epoch != first.Epoch {
		t.Fatalf("the resume said %+v", word)
	}
	pushN(t, relay, "room:1", 1)
	if got := seqs(t, "room:1", q.framesOf(6, quiet)); fmt.Sprint(got) != "[4 5 6 7 8 9]" {
		t.Fatalf("resumed to %v", got)
	}
	// a replayed frame is the frame the others were sent, byte for byte
	q.conn.Close()
	r := joinRelay(t, base, "topics=room:1&resume="+at(8, word))
	if again := r.joined("room:1"); !again.Recovered {
		t.Fatalf("the token of a resume does not resume: %+v", again)
	}
	if got := r.framesOf(1, quiet); len(got) != 1 || !strings.HasPrefix(got[0], `{"topic":"room:1","event":"message","seq":9`) {
		t.Fatalf("got %v", got)
	}
}

// a resume is whole or not at all: one event more than the history holds,
// and nothing is replayed - not the part that is still there
func TestAGapLongerThanTheHistoryIsNotRecoveredAndNothingIsReplayed(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 4, For: time.Minute})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 5)
	q := joinRelay(t, base, "topics=room:1&resume="+at(0, first))
	if word := q.joined("room:1"); word.Recovered || word.Seq != 5 {
		t.Fatalf("said %+v", word)
	}
	if got := q.frames(quiet); len(got) != 0 {
		t.Fatalf("part of a gap was replayed: %v", got)
	}
	// and exactly as much as it holds is
	r := joinRelay(t, base, "topics=room:1&resume="+at(1, first))
	if word := r.joined("room:1"); !word.Recovered {
		t.Fatalf("said %+v", word)
	}
	if got := seqs(t, "room:1", r.framesOf(4, quiet)); fmt.Sprint(got) != "[2 3 4 5]" {
		t.Fatalf("got %v", got)
	}
}

// attack 6 of the design: somebody who may publish to the topic pushes the
// events another reader missed out of the ring before that reader is back.
// The reader is told it did not recover - never handed the tail as if it
// were everything
func TestAPublisherFloodingTheRingMakesAResumeFailNotLie(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 4, For: time.Minute})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	victim := joinRelay(t, base, "topics=room:1&resume=0")
	first := victim.joined("room:1")
	victim.conn.Close()
	pushN(t, relay, "room:1", 1)
	flood := joinRelay(t, base, "topics=room:1")
	flood.awaitCount("room:1", 1, 2*time.Second)
	for i := 0; i < 6; i++ {
		flood.publish(`{"topic":"room:1","event":"noise"}`)
	}
	if got := seqs(t, "room:1", flood.framesOf(6, quiet)); fmt.Sprint(got) != "[2 3 4 5 6 7]" {
		t.Fatalf("a browser's events were numbered %v", got)
	}
	back := joinRelay(t, base, "topics=room:1&resume="+at(0, first))
	if word := back.joined("room:1"); word.Recovered {
		t.Fatal("recovered across events that are gone")
	}
	if got := back.frames(quiet); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// --- reading back in time ---

// attack 1: a new member claims position 0, or 1, with no token, a made-up
// one, or its own token with an earlier number. It is sent nothing from
// before it was let in. The relay here is a dev one with no CanSubscribe -
// every topic open - and the history is still no archive: what dev exposes
// is the present, as before
func TestANewMemberIsNeverSentWhatCameBeforeItWasAdmitted(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	pushN(t, relay, "room:1", 5)
	_, _, epoch, _ := historyOfTopic(relay, "room:1")

	p := joinRelay(t, base, "topics=room:1&resume=0")
	mine := p.joined("room:1")
	if mine.Recovered || mine.Seq != 5 {
		t.Fatalf("said %+v", mine)
	}
	if got := p.frames(quiet); len(got) != 0 {
		t.Fatalf("a first join was sent history: %v", got)
	}
	expires := fmt.Sprint(time.Now().Add(time.Hour).Unix())
	forged := []string{
		"0", "1",
		"0." + mine.Resume, "1." + mine.Resume, "4." + mine.Resume,
		"0.1." + epoch + ".0.0." + expires + ".AAAAAAAAAAAAAAAAAAAAAA",
		"0.1." + epoch + ".0.0." + expires + ".",
		"0.1." + epoch + ".0.0." + expires,
		"0.1." + epoch + ".0." + expires + ".AAAAAAAAAAAAAAAAAAAAAA",
		"0.2." + strings.TrimPrefix(mine.Resume, "1."),
		"0.none." + strings.TrimPrefix(mine.Resume, "1."),
		// the parts of its own token, with the admission moved back
		"0." + strings.Replace(mine.Resume, ".0.5.", ".0.0.", 1),
		"3." + strings.Replace(mine.Resume, ".0.5.", ".0.3.", 1),
	}
	for _, entry := range forged {
		q := joinRelay(t, base, "topics=room:1&resume="+entry)
		if word := q.joined("room:1"); word.Recovered {
			t.Fatalf("resume=%s recovered", entry)
		}
		if got := q.frames(quiet); len(got) != 0 {
			t.Fatalf("resume=%s was sent %v", entry, got)
		}
		q.conn.Close()
	}
	// and its own position, honestly given, is honoured
	pushN(t, relay, "room:1", 1)
	q := joinRelay(t, base, "topics=room:1&resume="+at(5, mine))
	if word := q.joined("room:1"); !word.Recovered {
		t.Fatalf("the member's own position was refused: %+v", word)
	}
}

// attack 2: a token is the word given to one session for one topic. Under
// another session, with no session, after the session was written again (a
// sign-in, a rotation), or on another topic the same pattern keeps, it
// bounds nothing and nothing is replayed
func TestATokenIsOfNoUseToAnotherSessionOrOnAnotherTopic(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	CanSubscribe(func(r *http.Request, _ string) bool { _, ok := GetSession[testSession](r); return ok })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	pushN(t, relay, "room:2", 1)

	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	as := func(cookie *http.Cookie, query string) *wsPeer {
		extra := "Sec-WebSocket-Version: 13\r\n"
		if cookie != nil {
			extra += "Cookie: " + cookie.Name + "=" + cookie.Value + "\r\n"
		}
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", extra))
	}
	p := as(ada, "topics=room:1,room:2&resume=0,0")
	one, two := p.joined("room:1"), p.joined("room:2")
	p.conn.Close()
	pushN(t, relay, "room:1", 2)
	pushN(t, relay, "room:2", 2)

	refused := func(what string, cookie *http.Cookie, query, topic string) {
		t.Helper()
		q := as(cookie, query)
		if word := q.joined(topic); word.Recovered {
			t.Fatalf("%s: recovered", what)
		}
		if got := q.frames(quiet); len(got) != 0 {
			t.Fatalf("%s: was sent %v", what, got)
		}
		q.conn.Close()
	}
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	refused("another session", eve, "topics=room:1&resume="+at(0, one), "room:1")
	// the same person, signed in again: the cookie is another, and so is
	// the reader
	time.Sleep(2 * time.Millisecond)
	again := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	if again.Value == ada.Value {
		t.Fatal("the session was not written again")
	}
	refused("a session written again", again, "topics=room:1&resume="+at(0, one), "room:1")
	refused("another topic of the pattern", ada, "topics=room:2&resume="+at(1, one), "room:2")
	// the token of room:2 under room:1's epoch, and room:1's under room:2's
	swapped := two
	swapped.Resume = strings.Replace(two.Resume, two.Epoch, one.Epoch, 1)
	refused("a token moved to another epoch", ada, "topics=room:1&resume="+at(0, swapped), "room:1")

	// the session that was given it is still honoured
	q := as(ada, "topics=room:1&resume="+at(0, one))
	if word := q.joined("room:1"); !word.Recovered {
		t.Fatalf("the reader's own token was refused: %+v", word)
	}
	if got := seqs(t, "room:1", q.framesOf(2, quiet)); fmt.Sprint(got) != "[1 2]" {
		t.Fatalf("got %v", got)
	}
	q.conn.Close()

	// signed out: no cookie, and CanSubscribe refuses the socket before any
	// history is looked at
	out := as(nil, "topics=room:1&resume="+at(0, one))
	out.closed(wsCloseOriginRefused, "CanSubscribe", time.Second)
}

// The token does not admit: every handshake is judged by CanSubscribe with
// the session of that moment, a resuming one too. A member removed since
// holds a token that still verifies, and is refused the topic - nothing of
// the history reaches it
func TestAResumeIsJudgedByCanSubscribeAgain(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	removed := false
	asked := 0
	CanSubscribe(func(r *http.Request, _ string) bool { asked++; return !removed })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	p := sessionHandshake(t, base, "topics=room:1&resume=0", "ada")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 2)
	removed = true
	before := asked
	q := sessionHandshake(t, base, "topics=room:1&resume="+at(0, first), "ada")
	if asked != before+1 {
		t.Fatalf("CanSubscribe was asked %d times at the resume", asked-before)
	}
	f := q.nextData(2 * time.Second)
	if f.opcode != wsOpClose {
		t.Fatalf("a removed member was sent %q", f.payload)
	}
	if code, _ := wsCloseCode(f.payload); code != wsCloseOriginRefused {
		t.Fatalf("closed with %d", code)
	}
}

// a sign-out of the anonymous kind: the same token with no session at all
// where the app admits everybody. The reader it was given to had a session;
// nobody is not that reader
func TestATokenOfASessionIsNotHonouredWithoutOne(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	p := sessionHandshake(t, base, "topics=room:1&resume=0", "ada")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 2)
	q := joinRelay(t, base, "topics=room:1&resume="+at(0, first))
	if word := q.joined("room:1"); word.Recovered {
		t.Fatal("a signed-out socket recovered with the session's token")
	}
	if got := q.frames(quiet); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// a token ends: a day after it was given it bounds nothing
func TestAnExpiredTokenIsNotHonoured(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	pushN(t, relay, "room:1", 2)
	_, _, epoch, _ := historyOfTopic(relay, "room:1")
	who := resumeIdentity(nil, false, "", false)
	live := resumeToken(resumeKey(), "ws", "room:1", epoch, 0, 0, time.Now(), who)
	old := resumeToken(resumeKey(), "ws", "room:1", epoch, 0, 0, time.Now().Add(-resumeTokenLife-time.Minute), who)
	p := joinRelay(t, base, "topics=room:1&resume=0."+live)
	if word := p.joined("room:1"); !word.Recovered {
		t.Fatal("a token made as the relay makes them was refused: the test proves nothing")
	}
	q := joinRelay(t, base, "topics=room:1&resume=0."+old)
	if word := q.joined("room:1"); word.Recovered {
		t.Fatal("an expired token was honoured")
	}
	// and one made for an event stream is not one for a socket
	sse := resumeToken(resumeKey(), "sse", "room:1", epoch, 0, 0, time.Now(), who)
	r := joinRelay(t, base, "topics=room:1&resume=0."+sse)
	if word := r.joined("room:1"); word.Recovered {
		t.Fatal("a token of another purpose was honoured")
	}
}

// attack 8: a refusal says that it did not recover and nothing of why. A
// wrong token, a position too old, a position from before the admission and
// another epoch are answered with the same frame but for the new token, and
// with nothing after it; the token is compared in constant time (hmac.Equal)
// after being computed for every position that reads
func TestEveryRefusedResumeIsAnsweredAlike(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 2, For: time.Minute})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 5)
	late := joinRelay(t, base, "topics=room:1&resume=0")
	mine := late.joined("room:1")
	late.conn.Close()
	shape := func(entry string) string {
		q := joinRelay(t, base, "topics=room:1&resume="+entry)
		frame := q.nextEvent(2 * time.Second)
		var f struct {
			Data map[string]any `json:"data"`
		}
		json.Unmarshal([]byte(frame), &f)
		token, _ := f.Data["resume"].(string)
		if got := q.frames(quiet); len(got) != 0 {
			t.Fatalf("resume=%s was sent %v", entry, got)
		}
		q.conn.Close()
		return strings.Replace(frame, token, "", 1)
	}
	tooOld := shape(at(0, first))
	for what, entry := range map[string]string{
		"a wrong token":            "0." + first.Resume[:len(first.Resume)-2] + "AA",
		"before the admission":     at(4, mine),
		"another epoch":            "0." + strings.Replace(first.Resume, first.Epoch, "AAAAAAAAAAAAAAAA", 1),
		"a position not yet given": at(99, first),
		"garbage":                  "x.y.z",
	} {
		if got := shape(entry); got != tooOld {
			t.Fatalf("%s was answered\n%s\nand a position too old\n%s", what, got, tooOld)
		}
	}
}

// attack 4: the position is the client's to write. Whatever it writes, the
// socket is joined, told it did not recover, and sent nothing: not a number,
// negative, 2^64-1, longer than a position may be, more or fewer entries
// than topics, and 32 topics each with the longest entry there is
func TestAPositionThatDoesNotReadIsNotRecoveredAndNeverAnError(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	pushN(t, relay, "room:1", 3)
	p := joinRelay(t, base, "topics=room:1&resume=0")
	mine := p.joined("room:1")
	p.conn.Close()
	token := mine.Resume
	for _, entry := range []string{
		"x." + token, "-1." + token, "+1." + token, "1e3." + token, "0x1." + token, "%201." + token,
		"18446744073709551615." + token, "18446744073709551616." + token, "99999999999999999." + token,
		"9007199254740992." + token, "01." + token, "1.", ".", "..", ".....", "1.1.....",
		"1.1.AAAAAAAAAAAAAAAA.-1.1.AAAA", "1.1.AAAAAAAAAAAAAAAA.1.99999999999999999999.AAAA",
		"1.1.AAAAAAAAAAAAAAAA.1.1.!!!!", "1.1.%00.1.1.AAAA", "1.1.short.1.1.AAAA",
		strings.Repeat("9", 5000), "1." + strings.Repeat("A", 5000), "1." + token + "." + token,
		"1,2,3", ",", "0,0",
	} {
		q := joinRelay(t, base, "topics=room:1&resume="+entry)
		if word := q.joined("room:1"); word.Recovered || word.Seq != 3 {
			t.Fatalf("resume=%.60s said %+v", entry, word)
		}
		if got := q.frames(quiet / 3); len(got) != 0 {
			t.Fatalf("resume=%.60s was sent %v", entry, got)
		}
		q.conn.Close()
	}
	var topics, entries []string
	for i := 0; i < wsMaxTopics; i++ {
		topics = append(topics, fmt.Sprintf("room:%d", i))
		entries = append(entries, "9007199254740991.1.AAAAAAAAAAAAAAAA.4294967295.9007199254740991.9999999999."+strings.Repeat("A", 30))
	}
	q := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(entries, ","))
	for _, topic := range topics {
		if word := q.joined(topic); word.Recovered {
			t.Fatalf("%s recovered", topic)
		}
	}
	if got := q.frames(quiet); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// --- revocation ---

// Disconnect ends every token given so far to the reader of a socket it
// closes. That reader does not resume across the moment, let back in,
// whatever position it gives; anybody else on the topic does. A token given
// after it resumes as any other
func TestNoResumeCrossesADisconnect(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })

	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	a, e := as(ada, "topics=room:1&resume=0"), as(eve, "topics=room:1&resume=0")
	adaWord, eveWord := a.joined("room:1"), e.joined("room:1")
	pushN(t, relay, "room:1", 3)
	a.framesOf(3, quiet)
	e.framesOf(3, quiet)
	a.conn.Close()
	// the moment of the change: eve is taken out, having read everything
	// there was - her position is the very one the cut is made at
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	// said while she is out
	pushN(t, relay, "room:1", 2)

	cut := keepStats.cut.Load()
	for _, position := range []uint64{3, 2, 0, 4, 5} {
		back := as(eve, "topics=room:1&resume="+at(position, eveWord))
		if word := back.joined("room:1"); word.Recovered || word.Seq != 5 {
			t.Fatalf("eve, let back in at %d, was told %+v", position, word)
		}
		if got := back.frames(quiet); len(got) != 0 {
			t.Fatalf("eve at %d was sent what was said while she was out: %v", position, got)
		}
		back.conn.Close()
	}
	if got := keepStats.cut.Load() - cut; got != 5 {
		t.Fatalf("%d resumes counted as cut, want all 5", got)
	}
	// the revocation is eve's: another member, who was away through it, is
	// sent what she missed
	other := as(ada, "topics=room:1&resume="+at(3, adaWord))
	word := other.joined("room:1")
	if !word.Recovered {
		t.Fatal("another member's resume was voided by eve's Disconnect")
	}
	if got := seqs(t, "room:1", other.framesOf(2, quiet)); fmt.Sprint(got) != "[4 5]" {
		t.Fatalf("got %v", got)
	}
	other.conn.Close()
	pushN(t, relay, "room:1", 1)
	after := as(ada, "topics=room:1&resume="+at(5, word))
	if again := after.joined("room:1"); !again.Recovered {
		t.Fatalf("a position taken after the revocation was refused: %+v", again)
	}
	if got := seqs(t, "room:1", after.framesOf(1, quiet)); fmt.Sprint(got) != "[6]" {
		t.Fatalf("got %v", got)
	}
}

// Disconnect sees the sockets that are open. A member taken out while its
// socket was down - a phone in a tunnel - holds a token and no socket to
// close: Forget is the cut made by name, for the topics the change touches.
// Let back in later, that member reads nothing of the time it was out
func TestForgetCutsTheHistoryOfAMemberWhoseSocketWasDown(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1", "room:2")
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	as := func(query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+eve.Name+"="+eve.Value+"\r\n"))
	}
	p := as("topics=room:1,room:2&resume=0,0")
	one, two := p.joined("room:1"), p.joined("room:2")
	pushN(t, relay, "room:1", 2)
	pushN(t, relay, "room:2", 2)
	p.framesOf(4, quiet)
	p.conn.Close()
	waitFor(t, func() bool {
		relay.mu.Lock()
		defer relay.mu.Unlock()
		return len(relay.members) == 0
	}, "the relay to see that her socket is gone")
	// eve is removed from room:1 with no socket open: Disconnect finds nobody
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 0 {
		t.Fatalf("closed %d", n)
	}
	Forget("room:1", "room:never", "plain")
	pushN(t, relay, "room:1", 2)
	pushN(t, relay, "room:2", 2)
	q := as("topics=room:1,room:2&resume=" + at(2, one) + "," + at(2, two))
	if word := q.joined("room:1"); word.Recovered || word.Seq != 4 {
		t.Fatalf("room:1, forgotten: %+v", word)
	}
	// the topic the change did not touch resumes
	if word := q.joined("room:2"); !word.Recovered {
		t.Fatalf("room:2: %+v", word)
	}
	if got := seqs(t, "room:2", q.framesOf(2, quiet)); fmt.Sprint(got) != "[3 4]" {
		t.Fatalf("got %v", got)
	}
	if _, _, _, kept := historyOfTopic(relay, "room:never"); kept {
		t.Fatal("Forget made a history")
	}
}

// attack 5, a third half: names nobody ever wrote to. A socket that asks to
// resume gives its topics no history - the first event of each does - so the
// names a client makes up push out no topic that holds events somebody may
// come back for
func TestATopicThatNeverHadAnEventIsDroppedBeforeOneThatHas(t *testing.T) {
	t.Setenv("BORGO_REALTIME_KEEP_TOPICS", "40")
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	for i := 0; i < 8; i++ {
		pushN(t, relay, fmt.Sprintf("room:real%d", i), 1)
	}
	for round := 0; round < 4; round++ {
		var topics, asks []string
		for i := 0; i < wsMaxTopics; i++ {
			topics = append(topics, fmt.Sprintf("room:made%d-%d", round, i))
			asks = append(asks, "0")
		}
		p := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(asks, ","))
		p.joined(topics[0])
		p.conn.Close()
		deadline := time.Now().Add(2 * time.Second)
		for relay.holds(topics[0]) != 0 && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
		}
	}
	if topics, _, _ := keptTotals(relay); topics > 40 {
		t.Fatalf("%d topics kept, over the 40", topics)
	}
	for i := 0; i < 8; i++ {
		if _, n, _, ok := historyOfTopic(relay, fmt.Sprintf("room:real%d", i)); !ok || n != 1 {
			t.Fatalf("room:real%d was dropped for names nobody wrote to", i)
		}
	}
}

// The slow subscriber of the design: a socket that reads nothing is closed
// when 4 MiB wait for it, as before - and comes back with the last number it
// read and is sent the rest, whole, when the history still holds it.
//
// "Reads nothing" is not enough to make it slow: what the relay writes goes
// to the kernel first, which holds it for a socket that does not read - 0.2
// MiB on Windows' loopback and 4 MiB on Linux's, measured. Pushed first, the
// 1.4 MiB that are kept were all in the kernel on Linux, and the test read
// every one of them before the close and had nothing left to resume. So the
// kernel is filled first, with a topic nothing keeps, until a frame stays in
// the relay; what is kept is pushed after it and cannot leave before the close
func TestASlowSubscriberIsClosedAndResumesWhole(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 4096, For: time.Minute, Bytes: keepMostBytes})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	slow := joinRelay(t, base, "topics=room:1,other&resume=0,-")
	first := slow.joined("room:1")
	pushN(t, relay, "room:1", 3)
	var last uint64
	for i := 0; i < 3; i++ {
		last = readKept(t, slow.nextEvent(2*time.Second)).Seq
	}
	// from here it reads nothing until it looks for the close
	var socket *wsConn
	relay.mu.Lock()
	for c := range relay.topics["room:1"] {
		socket = c
	}
	relay.mu.Unlock()
	if socket == nil {
		t.Fatal("the relay holds no socket for room:1")
	}
	waiting := func() int {
		socket.queueMu.Lock()
		defer socket.queueMu.Unlock()
		return socket.queued
	}
	// a frame at a time of the topic nothing keeps, each given the time to
	// leave: the one that does not is the one the kernel had no room for
	plain := json.RawMessage(`"` + strings.Repeat("y", 64<<10) + `"`)
	stuck := false
	for sent := 0; sent < 64<<20 && !stuck; sent += len(plain) {
		publishRaw(relay, "other", jsonText("fill"), plain)
		left, since := waiting(), time.Now()
		for left > 0 && time.Since(since) < time.Second {
			time.Sleep(2 * time.Millisecond)
			if now := waiting(); now != left {
				left, since = now, time.Now()
			}
		}
		stuck = left > 0
	}
	if !stuck {
		t.Fatal("64 MiB were written to a socket that reads nothing and none of it waited in the relay")
	}
	before := waiting()
	// 1.4 MiB that fit the history, behind a frame that cannot be written
	body := strings.Repeat("z", 1<<10)
	const kept = 1400
	for i := 0; i < kept; i++ {
		if err := relay.publishEvent("room:1", "message", body); err != nil {
			t.Fatal(err)
		}
	}
	if now := waiting(); now < before+kept*len(body) {
		t.Fatalf("%d bytes waited before the %d kept events and %d after: the kernel was still taking", before, kept, now)
	}
	// and what takes it over the 4 MiB is the other topic again
	for i := 0; i < 2*wsQueueBytes/len(plain) && !socket.ended(); i++ {
		publishRaw(relay, "other", jsonText("fill"), plain)
	}
	if !socket.ended() {
		t.Fatalf("%d bytes wait for a socket that reads nothing, and it is not closed", waiting())
	}
	closed := false
	for !closed {
		f, err := slow.next(10 * time.Second)
		if err != nil {
			break
		}
		if f.opcode == wsOpClose {
			if code, _ := wsCloseCode(f.payload); code != wsCloseTryAgainLater {
				t.Fatalf("closed with %d", code)
			}
			closed = true
			break
		}
		if f.opcode == wsOpText && strings.Contains(string(f.payload[:min(len(f.payload), 60)]), `"seq"`) {
			t.Fatalf("event %d was read before the close: it was pushed behind a frame the kernel had no room for", readKept(t, string(f.payload)).Seq)
		}
	}
	if !closed {
		t.Fatal("the subscriber that read nothing was never sent the close")
	}
	q := joinRelay(t, base, "topics=room:1&resume="+at(last, first))
	word := q.joined("room:1")
	if !word.Recovered || word.Seq != 3+kept {
		t.Fatalf("back at %d: %+v", last, word)
	}
	for want := last + 1; want <= 3+kept; want++ {
		if got := readKept(t, q.nextEvent(5*time.Second)).Seq; got != want {
			t.Fatalf("read %d where %d was due", got, want)
		}
	}
}

// --- one history a topic ---

// A pattern says how much is kept, never whose: every topic has a history
// and a numbering of its own, and a resume on one is sent nothing of
// another, however alike their names. A topic is the string a handshake
// subscribes to after it is trimmed and decoded, and Push refuses a name no
// handshake could give - so no two spellings share a history and none has
// two
func TestAPatternNeverJoinsTwoTopicsInOneHistory(t *testing.T) {
	keepOnly(t, "room:*", "feed")
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	topics := []string{"room:1", "room:10", "room:1:x", "room:1%", "room:\u00e9", "room:e\u0301", "room:", "feed"}
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	p.conn.Close()
	for i, topic := range topics {
		pushN(t, relay, topic, i+1)
	}
	for i, topic := range topics {
		seq, n, _, ok := historyOfTopic(relay, topic)
		if !ok || seq != uint64(i+1) || n != i+1 {
			t.Fatalf("%q stands at %d with %d events (kept %v)", topic, seq, n, ok)
		}
	}
	for _, topic := range []string{"room", "rooms:1", "Room:1", "feed:1", "feeds", "xroom:1", "plain"} {
		pushN(t, relay, topic, 1)
		if _, _, _, ok := historyOfTopic(relay, topic); ok {
			t.Fatalf("%q is kept by a pattern that does not name it", topic)
		}
	}
	for _, topic := range []string{"room:1 ", " room:1", "room:1,room:2", "room:1\xff"} {
		if err := relay.publishEvent(topic, "message", 1); err == nil {
			t.Fatalf("a push to %q was taken", topic)
		}
	}
	relay.mu.Lock()
	kept := len(relay.keeper.kept)
	relay.mu.Unlock()
	if kept != len(topics) {
		t.Fatalf("%d histories for %d topics", kept, len(topics))
	}
	// spelled with padding and an escape at the handshake, it is the one topic
	q := joinRelay(t, base, "topics=%20room%3A1%20&resume="+at(0, first))
	if word := q.joined("room:1"); !word.Recovered || word.Seq != 1 {
		t.Fatalf("said %+v", word)
	}
	got := q.framesOf(1, quiet)
	if len(got) != 1 || readKept(t, got[0]).Topic != "room:1" {
		t.Fatalf("room:1 was replayed %v", got)
	}
	// and room:1's token and position are nothing on room:10
	r := joinRelay(t, base, "topics=room:10&resume="+at(0, first))
	if word := r.joined("room:10"); word.Recovered {
		t.Fatal("recovered on another topic")
	}
	if got := r.frames(quiet); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// A word to one person, on a topic of their own (PushEach), is kept only
// when a pattern names those topics - "*" alone, which would take them in
// with everything else, is refused - and then each person's history is
// their own topic's
func TestAWordToOnePersonIsKeptOnlyWhenAskedAndThenForThatPerson(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	if err := PushEach([]string{"user:1", "user:2"}, "notice", "x"); err != nil {
		t.Fatal(err)
	}
	relay.mu.Lock()
	kept := len(relay.keeper.kept)
	relay.mu.Unlock()
	if kept != 0 {
		t.Fatal("a per-person push was kept by a pattern for rooms")
	}
	keepOnly(t, "user:*")
	born(relay, "user:1")
	p := joinRelay(t, base, "topics=user:1&resume=0")
	one := p.joined("user:1")
	p.conn.Close()
	// nobody holds either topic, and each is still owed the word
	if err := PushEach([]string{"user:1", "user:2"}, "notice", "for each"); err != nil {
		t.Fatal(err)
	}
	if err := relay.publishEvent("user:2", "notice", "for two alone"); err != nil {
		t.Fatal(err)
	}
	q := joinRelay(t, base, "topics=user:1&resume="+at(0, one))
	if word := q.joined("user:1"); !word.Recovered {
		t.Fatalf("said %+v", word)
	}
	got := q.framesOf(1, quiet)
	if len(got) != 1 || strings.Contains(got[0], "two alone") || readKept(t, got[0]).Topic != "user:1" {
		t.Fatalf("user:1 was replayed %v", got)
	}
	r := joinRelay(t, base, "topics=user:2&resume="+at(0, one))
	if word := r.joined("user:2"); word.Recovered {
		t.Fatal("user:1's token read user:2's history")
	}
	if got := r.frames(quiet); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// --- epochs and the end of the numbers ---

// A restart is a new relay: its histories have other epochs, and a position
// of before is told it did not recover - never read as a position of the new
// numbering, which starts at 1 again. The key is the same across the two
// here, where a real restart has another: it is the epoch that says no
func TestAPositionOfBeforeARestartIsNotRecovered(t *testing.T) {
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	pushN(t, relay, "room:1", 2)
	p.conn.Close()

	restarted, base2 := startRelay(t, nil)
	pushN(t, restarted, "room:1", 4)
	before := keepStats.epoch.Load()
	q := joinRelay(t, base2, "topics=room:1&resume="+at(2, first))
	word := q.joined("room:1")
	if word.Recovered || word.Epoch == first.Epoch || word.Seq != 4 {
		t.Fatalf("after a restart: %+v", word)
	}
	if got := q.frames(quiet); len(got) != 0 {
		t.Fatalf("positions 3 and 4 of the new history were sent as the old one's: %v", got)
	}
	if keepStats.epoch.Load() != before+1 {
		t.Fatal("not counted as an epoch")
	}
	_ = base
}

// a topic nobody holds that has been quiet for as long as its rule keeps an
// event is forgotten, numbering included; born again it is another history
func TestATopicAgedOutAndBornAgainIsAnotherHistory(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 8, For: 60 * time.Millisecond})
	prevSweep := keepSweepEvery.Swap(int64(20 * time.Millisecond))
	t.Cleanup(func() { keepSweepEvery.Store(prevSweep) })
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	pushN(t, relay, "room:1", 2)
	// held, it keeps its numbering however quiet; its events age out
	waitFor(t, func() bool { _, n, _, _ := historyOfTopic(relay, "room:1"); return n == 0 }, "its events to age out")
	// (and as long again: a history nobody held would be forgotten by now)
	time.Sleep(200 * time.Millisecond)
	if seq, n, epoch, ok := historyOfTopic(relay, "room:1"); !ok || seq != 2 || n != 0 || epoch != first.Epoch {
		t.Fatalf("a held topic: seq %d, %d events, kept %v", seq, n, ok)
	}
	relay.mu.Lock()
	bytes := relay.keeper.bytes
	relay.mu.Unlock()
	if bytes != 0 {
		t.Fatalf("%d bytes kept after every event aged out", bytes)
	}
	p.conn.Close()
	deadline := time.Now().Add(30 * time.Second)
	for {
		if _, _, _, ok := historyOfTopic(relay, "room:1"); !ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the history of a topic nobody holds outlived its rule")
		}
		time.Sleep(10 * time.Millisecond)
	}
	pushN(t, relay, "room:1", 3)
	q := joinRelay(t, base, "topics=room:1&resume="+at(2, first))
	if word := q.joined("room:1"); word.Recovered || word.Epoch == first.Epoch {
		t.Fatalf("born again: %+v", word)
	}
	if got := q.frames(quiet / 3); len(got) != 0 {
		t.Fatalf("got %v", got)
	}
}

// the numbers end at the largest a browser holds exactly. The event after
// the last begins a new history: the sockets on the topic are sent back to
// dial again, where they learn the new epoch, and a position of the old one
// does not recover - nobody skips or repeats in silence
func TestTheLastNumberBeginsANewHistory(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	relay.mu.Lock()
	relay.keeper.kept["room:1"].seq = keepLastSeq - 1
	relay.mu.Unlock()
	pushN(t, relay, "room:1", 1)
	last := readKept(t, p.nextEvent(time.Second))
	if last.Seq != keepLastSeq {
		t.Fatalf("the last number read %d", last.Seq)
	}
	var asJS float64
	json.Unmarshal([]byte(fmt.Sprint(last.Seq)), &asJS)
	if uint64(asJS) != keepLastSeq || uint64(asJS+1) != keepLastSeq+1 {
		t.Fatal("the last number is not one a browser holds exactly")
	}
	pushN(t, relay, "room:1", 1)
	p.closedAfterCounts(wsCloseTryAgainLater)
	seq, n, epoch, _ := historyOfTopic(relay, "room:1")
	if seq != 1 || n != 1 || epoch == first.Epoch {
		t.Fatalf("after the last number: seq %d, %d events, same epoch %v", seq, n, epoch == first.Epoch)
	}
	q := joinRelay(t, base, "topics=room:1&resume="+fmt.Sprintf("%d.%s", uint64(keepLastSeq), first.Resume))
	if word := q.joined("room:1"); word.Recovered || word.Seq != 1 {
		t.Fatalf("said %+v", word)
	}
}

// --- bounds ---

func keptTotals(relay *wsRelay) (topics int, bytes int64, sum int64) {
	relay.mu.Lock()
	defer relay.mu.Unlock()
	for _, h := range relay.keeper.kept {
		sum += int64(h.bytes)
		inRing := 0
		for i := 0; i < h.n; i++ {
			inRing += cap(h.at(i).frame) + keptSlotBytes
		}
		if inRing != h.bytes {
			panic("a history's bytes are not its frames'")
		}
	}
	return len(relay.keeper.kept), relay.keeper.bytes, sum
}

// attack 5, the first half: a million names is what an attacker writes; the
// table holds BORGO_REALTIME_KEEP_TOPICS that nobody holds, and the one quiet
// the longest goes first. A topic a socket holds is never dropped under it,
// and is not counted
func TestTheNumberOfKeptTopicsIsBounded(t *testing.T) {
	t.Setenv("BORGO_REALTIME_KEEP_TOPICS", "50")
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	born(relay, "room:held")
	p := joinRelay(t, base, "topics=room:held&resume=0")
	held := p.joined("room:held")
	before := keepStats.evictedTopics.Load()
	for i := 0; i < 2000; i++ {
		pushN(t, relay, fmt.Sprintf("room:%d", i), 1)
	}
	// the 50 nobody holds, and the one a socket does
	topics, bytes, sum := keptTotals(relay)
	if topics != 51 || bytes != sum {
		t.Fatalf("%d topics kept, %d bytes counted for %d held", topics, bytes, sum)
	}
	if got := keepStats.evictedTopics.Load() - before; got != 2000-50 {
		t.Fatalf("%d evictions counted", got)
	}
	if _, _, epoch, ok := historyOfTopic(relay, "room:held"); !ok || epoch != held.Epoch {
		t.Fatal("a topic a socket holds was dropped")
	}
	if _, _, _, ok := historyOfTopic(relay, "room:1999"); !ok {
		t.Fatal("the latest topic is not kept")
	}
	if _, _, _, ok := historyOfTopic(relay, "room:0"); ok {
		t.Fatal("the oldest topic is still kept")
	}
}

// attack 5, the second half: the bytes. One topic keeps Events, and Bytes,
// and no more; an event larger than a topic may keep is delivered, numbered
// and empties the history, so the next resume is told it did not recover;
// and the process keeps BORGO_REALTIME_KEEP_BYTES in all, emptying the
// topics longest without an event first
func TestWhatIsKeptIsBoundedInBytes(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 100, For: time.Minute, Bytes: 4096})
	relay, base := startRelay(t, nil)
	born(relay, "room:a")
	relay.keeper.mostBytes = 64 << 10
	big := strings.Repeat("x", 900)
	p := joinRelay(t, base, "topics=room:a&resume=0")
	first := p.joined("room:a")
	for i := 0; i < 50; i++ {
		if err := relay.publishEvent("room:a", "message", big); err != nil {
			t.Fatal(err)
		}
	}
	relay.mu.Lock()
	h := relay.keeper.kept["room:a"]
	n, held := h.n, h.bytes
	relay.mu.Unlock()
	if held > 4096 || n < 2 || n > 4 {
		t.Fatalf("one topic keeps %d events in %d bytes, over its 4096", n, held)
	}
	// an event the topic cannot keep
	if err := relay.publishEvent("room:a", "message", strings.Repeat("y", 5000)); err != nil {
		t.Fatal(err)
	}
	if seq, n, _, _ := historyOfTopic(relay, "room:a"); seq != 51 || n != 0 {
		t.Fatalf("after an event too large: seq %d, %d events", seq, n)
	}
	got := p.framesOf(51, quiet)
	if len(got) != 51 || readKept(t, got[50]).Seq != 51 {
		t.Fatalf("the subscriber read %d events", len(got))
	}
	p.conn.Close()
	q := joinRelay(t, base, "topics=room:a&resume="+at(50, first))
	if word := q.joined("room:a"); word.Recovered {
		t.Fatal("recovered an event that was not kept")
	}
	// the process bound: 200 topics of four kilobytes each is 800, and 64 are kept
	for i := 0; i < 200; i++ {
		topic := fmt.Sprintf("room:%d", i)
		for j := 0; j < 4; j++ {
			if err := relay.publishEvent(topic, "message", big); err != nil {
				t.Fatal(err)
			}
		}
		if _, bytes, sum := keptTotals(relay); bytes > 64<<10 || bytes != sum {
			t.Fatalf("after %d topics the process keeps %d bytes (%d in the histories)", i, bytes, sum)
		}
	}
	if _, n, _, _ := historyOfTopic(relay, "room:199"); n == 0 {
		t.Fatal("the topic last written to was emptied")
	}
	if seq, n, _, ok := historyOfTopic(relay, "room:0"); !ok || n != 0 || seq != 4 {
		t.Fatalf("the topic longest quiet: seq %d, %d events", seq, n)
	}
	if keepStats.bytes.Load() < 0 {
		t.Fatal("the gauge went below nothing")
	}
}

// attack 3: one handshake asks for the whole ring of each of its 32 topics.
// What it is sent is bounded for the socket, not for the topic: 2 MiB and
// 8192 events in all, half of what a socket may have unread - so the replay
// can never be what closes it. The topics past the bound are told they did
// not recover, and sent nothing of their gap
func TestTheReplaysOfOneHandshakeAreBoundedTogether(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 64, For: time.Minute, Bytes: keepMostBytes})
	relay, base := startRelay(t, nil)
	var topics, first []string
	for i := 0; i < wsMaxTopics; i++ {
		topics = append(topics, fmt.Sprintf("room:%d", i))
		first = append(first, "0")
	}
	born(relay, topics...)
	p := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(first, ","))
	var entries []string
	for _, topic := range topics {
		entries = append(entries, at(0, p.joined(topic)))
	}
	p.conn.Close()
	// 32 topics of 400 KiB each: 12.5 MiB missed
	big := strings.Repeat("x", 100<<10)
	for _, topic := range topics {
		for j := 0; j < 4; j++ {
			if err := relay.publishEvent(topic, "message", big); err != nil {
				t.Fatal(err)
			}
		}
	}
	replayed, large := keepStats.replayedBytes.Load(), keepStats.large.Load()
	q := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(entries, ","))
	recovered, bytes := map[string]bool{}, 0
	events := map[string]int{}
	for {
		f, err := q.next(500 * time.Millisecond)
		if err != nil {
			break
		}
		if f.opcode == wsOpClose {
			t.Fatalf("the replay closed its socket: %q", f.payload)
		}
		if f.opcode != wsOpText || strings.Contains(string(f.payload[:min(60, len(f.payload))]), `"__count"`) {
			continue
		}
		var k keptFrame
		json.Unmarshal(f.payload, &k)
		if k.Event == wsJoinedEvent {
			var word joinedWord
			json.Unmarshal(k.Data, &word)
			recovered[k.Topic] = word.Recovered
			continue
		}
		events[k.Topic]++
		bytes += len(f.payload)
	}
	if len(recovered) != wsMaxTopics {
		t.Fatalf("%d topics were answered", len(recovered))
	}
	whole := 0
	for _, topic := range topics {
		switch {
		case recovered[topic] && events[topic] == 4:
			whole++
		case !recovered[topic] && events[topic] == 0:
		default:
			t.Fatalf("%s: recovered %v with %d events - part of a gap", topic, recovered[topic], events[topic])
		}
	}
	if bytes > replayMostBytes || whole != 5 {
		t.Fatalf("%d bytes replayed to one socket, %d topics whole (the bound is %d)", bytes, whole, replayMostBytes)
	}
	if got := keepStats.replayedBytes.Load() - replayed; got > replayMostBytes || got == 0 {
		t.Fatalf("%d replayed bytes counted", got)
	}
	if got := keepStats.large.Load() - large; got != wsMaxTopics-5 {
		t.Fatalf("%d resumes counted as too large", got)
	}
	// and asked for again and again, each handshake is bounded the same: the
	// relay's lock is held for a queueing of at most the bound, never for a
	// write
	for i := 0; i < 20; i++ {
		start := time.Now()
		r := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(entries, ","))
		r.joined(topics[0])
		if took := time.Since(start); took > 2*time.Second {
			t.Fatalf("a resume handshake took %s", took)
		}
		r.conn.Close()
	}
}

// --- a reconnecting reader under a writer that never stops ---

// The property the design promises, under the load that would break a
// replay that is not atomic with the join: one writer pushing without
// pause, one reader that drops its socket again and again and comes back
// with its position. Across every reconnect it reads each number once, in
// order - nothing replayed is sent live as well, nothing falls between the
// replay and the first live event. Every step is taken under the relay's
// lock, which is why this holds without the race detector to say so
func TestAReaderThatKeepsDroppingReadsEveryEventOnceInOrder(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 4096, For: time.Minute})
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	const total = 3000
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < total; i++ {
			select {
			case <-stop:
				return
			default:
			}
			if err := relay.publishEvent("room:1", "message", i); err != nil {
				t.Error(err)
				return
			}
			if i%64 == 0 {
				time.Sleep(time.Millisecond)
			}
		}
	}()
	defer func() { close(stop); <-done }()
	entry := "0"
	var last uint64
	var word joinedWord
	reconnects := 0
	for last < total {
		// this reader takes forty events of each replay and asks for the
		// rest again, sixty times in a second: what a minute gives one
		// reader is another test's, and is set aside here
		relay.mu.Lock()
		clear(relay.keeper.replays)
		relay.mu.Unlock()
		p := joinRelay(t, base, "topics=room:1&resume="+entry)
		word = p.joined("room:1")
		if reconnects > 0 && !word.Recovered {
			t.Fatalf("reconnect %d at %d did not recover: %+v", reconnects, last, word)
		}
		if reconnects == 0 {
			last = word.Seq
		}
		// a few events, then the socket is dropped mid-stream
		for i := 0; i < 40 && last < total; i++ {
			f := readKept(t, p.nextEvent(5*time.Second))
			if f.Seq != last+1 {
				t.Fatalf("after %d reconnects read %d where %d was due", reconnects, f.Seq, last+1)
			}
			last = f.Seq
		}
		p.conn.Close()
		entry = at(last, word)
		reconnects++
	}
	if reconnects < 20 {
		t.Fatalf("only %d reconnects: the test proves little", reconnects)
	}
}

// --- what the relay refuses ---

func TestKeepRefusesWhatCannotBeKept(t *testing.T) {
	prev := keepRules.Swap(nil)
	t.Cleanup(func() { keepRules.Store(prev) })
	panics := func(code string, f func()) {
		t.Helper()
		defer func() {
			if p := recover(); p == nil || !strings.Contains(fmt.Sprint(p), "["+code+"]") {
				t.Fatalf("want a panic with %s, got %v", code, p)
			}
		}()
		f()
	}
	good := KeepOptions{Events: 8, For: time.Minute}
	for _, pattern := range []string{"", "*", "**", "a*b", "*a", "a**", "a,b*", " a*", "a *", "\xff*", strings.Repeat("a", 200) + "*", revalidateTopic} {
		panics("BORGO_E2101", func() { Keep(pattern, good) })
	}
	for _, opts := range []KeepOptions{
		{}, {Events: 8}, {For: time.Minute}, {Events: -1, For: time.Minute}, {Events: keepMostEvents + 1, For: time.Minute},
		{Events: 8, For: -time.Second}, {Events: 8, For: time.Minute, Bytes: -1}, {Events: 8, For: time.Minute, Bytes: keepMostBytes + 1},
	} {
		panics("BORGO_E2102", func() { Keep("room:*", opts) })
	}
	Keep("room:*", good)
	panics("BORGO_E2103", func() { Keep("room:*", good) })
	// the longer start decides, and a topic named whole before any pattern
	Keep("room:vip:*", KeepOptions{Events: 2, For: time.Minute})
	Keep("room:vip:1", KeepOptions{Events: 3, For: time.Minute})
	Keep("r*", KeepOptions{Events: 4, For: time.Minute})
	for topic, events := range map[string]int{"room:1": 8, "room:vip:2": 2, "room:vip:1": 3, "rx": 4, "x": 0} {
		got := 0
		if rule := keepRuleOf(topic); rule != nil {
			got = rule.opts.Events
		}
		if got != events {
			t.Fatalf("%s is kept by a rule of %d events, want %d", topic, got, events)
		}
	}
	routesMu.Lock()
	served = true
	routesMu.Unlock()
	defer func() {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	}()
	panics("BORGO_E2103", func() { Keep("late:*", good) })
}

func TestTheBoundsOfTheProcessAreReadAndRefused(t *testing.T) {
	t.Setenv("BORGO_REALTIME_KEEP_BYTES", "1024")
	t.Setenv("BORGO_REALTIME_KEEP_TOPICS", "7")
	if k := newKeeper(); k.mostBytes != 1024 || k.mostTopic != 7 {
		t.Fatalf("read %d and %d", k.mostBytes, k.mostTopic)
	}
	if err := keepEnvRefusal(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BORGO_REALTIME_KEEP_READERS", "9")
	if k := newKeeper(); k.mostRevoked != 9 {
		t.Fatalf("read %d readers", k.mostRevoked)
	}
	t.Setenv("BORGO_REALTIME_KEEP_READERS", "")
	if k := newKeeper(); k.mostRevoked != defaultMostRevoked {
		t.Fatalf("unset reads %d readers", k.mostRevoked)
	}
	for _, name := range []string{"BORGO_REALTIME_KEEP_BYTES", "BORGO_REALTIME_KEEP_TOPICS", "BORGO_REALTIME_KEEP_READERS"} {
		t.Setenv(name, "64MiB")
		err := keepEnvRefusal()
		if err == nil || !strings.Contains(err.Error(), name) || !strings.Contains(err.Error(), "[BORGO_E2104]") {
			t.Fatalf("%s=64MiB: %v", name, err)
		}
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "[BORGO_E2104]") {
			t.Fatalf("CheckEnv let %s=64MiB through: %v", name, err)
		}
		t.Setenv(name, "")
	}
	t.Setenv("BORGO_REALTIME_KEEP_BYTES", "")
	t.Setenv("BORGO_REALTIME_KEEP_TOPICS", "")
	if k := newKeeper(); k.mostBytes != defaultKeepBytes || k.mostTopic != defaultKeepTopics {
		t.Fatalf("unset reads %d and %d", k.mostBytes, k.mostTopic)
	}
}

// "__joined" is the relay's word, as "__count" is: from Go it is an error
// that says so, and from a browser it is dropped - or somebody who may
// publish to a topic could tell its other readers that they recovered
func TestNobodyElseSaysJoined(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	for _, topic := range []string{"room:1", "plain"} {
		err := relay.publishEvent(topic, wsJoinedEvent, map[string]bool{"recovered": true})
		if err == nil || !strings.Contains(err.Error(), "relay's own event") {
			t.Fatalf("a push of __joined to %s: %v", topic, err)
		}
	}
	p := joinRelay(t, base, "topics=room:1,plain")
	p.awaitCount("plain", 1, 2*time.Second)
	p.publish(`{"topic":"room:1","event":"__joined","data":{"recovered":true}}`)
	p.publish(`{"topic":"plain","event":"__joined","data":{"recovered":true}}`)
	p.publish(`{"topic":"plain","event":"after"}`)
	if got := p.framesOf(1, quiet); len(got) != 1 || got[0] != `{"topic":"plain","event":"after"}` {
		t.Fatalf("a browser's __joined was relayed: %v", got)
	}
	// asked of a topic nothing keeps, a socket is told so: a client waits
	// for the word before it says it is open
	q := joinRelay(t, base, "topics=plain,room:1&resume=0,-")
	if got := q.nextEvent(time.Second); got != `{"topic":"plain","event":"__joined","relay":1,"data":{"recovered":false}}` {
		t.Fatalf("got %s", got)
	}
	if got := q.frames(quiet); len(got) != 0 {
		t.Fatalf("a topic that did not ask was told %v", got)
	}
	// the word carries a mark beside its name, outside its data. What a
	// browser publishes is written again from its topic, event and data, so
	// no publish carries one - here, or through a relay of 1.x, which relays
	// the name: a client believes the word by the mark (L3 of the security
	// review)
	p.publish(`{"topic":"plain","event":"note","relay":1,"data":{"relay":1}}`)
	if got := p.framesOf(1, quiet); len(got) != 1 || got[0] != `{"topic":"plain","event":"note","data":{"relay":1}}` {
		t.Fatalf("a browser's publish kept something beside its topic, event and data: %v", got)
	}
	born(relay, "room:1")
	r := joinRelay(t, base, "topics=room:1&resume=0")
	if got := r.nextEvent(time.Second); !strings.HasPrefix(got, `{"topic":"room:1","event":"__joined","relay":1,"data":{"epoch":"`) {
		t.Fatalf("got %s", got)
	}
}

// an event that waits for a window has no position of its own: a kept topic
// that Coalesce gives a window is refused where it is pushed, by name
func TestAKeptTopicIsNeverCoalesced(t *testing.T) {
	resetCoalesce(t)
	keepOnly(t, "room:*")
	Coalesce(func(topic, event string) time.Duration {
		if event == "typing" {
			return 50 * time.Millisecond
		}
		return 0
	})
	relay, base := startRelay(t, nil)
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	for what, err := range map[string]error{
		"Push":     Push("room:1", "typing", 1),
		"PushEach": PushEach([]string{"plain", "room:1"}, "typing", 1),
		"Deliver":  Deliver("room:1", "typing", json.RawMessage(`1`)),
	} {
		if err == nil || !strings.Contains(err.Error(), "is kept by borgo.Keep") || !strings.Contains(err.Error(), "room:1") {
			t.Fatalf("%s of a coalesced event to a kept topic: %v", what, err)
		}
	}
	if err := Push("plain", "typing", 1); err != nil {
		t.Fatal(err)
	}
	if err := Push("room:1", "message", 1); err != nil {
		t.Fatal(err)
	}
	p := joinRelay(t, base, "topics=room:1")
	p.awaitCount("room:1", 1, 2*time.Second)
	p.publish(`{"topic":"room:1","event":"typing"}`)
	p.publish(`{"topic":"room:1","event":"message"}`)
	if got := seqs(t, "room:1", p.framesOf(1, quiet)); fmt.Sprint(got) != "[2]" {
		t.Fatalf("got %v", got)
	}
}

// the envelope of a kept event: "seq" between the event and the data, a
// number json reads, whatever its size, in a frame whose length is what the
// header says
func TestTheEnvelopeOfAKeptEvent(t *testing.T) {
	keepOnly(t, "room:*")
	relay := newWSRelay(wsRelayOptions{dev: true})
	letsGoOfItsHistories(t, relay)
	for _, seq := range []uint64{1, 9, 10, 1841, keepLastSeq} {
		_, m, err := relay.encodeEvent("room:1", "message", map[string]int{"a": 1})
		if err != nil {
			t.Fatal(err)
		}
		m.number(seq)
		frame := m.frame()
		body := string(frame[2:])
		if int(frame[1]) != len(body) {
			t.Fatalf("the header says %d bytes for %d", frame[1], len(body))
		}
		want := fmt.Sprintf(`{"topic":"room:1","event":"message","seq":%-16d,"data":{"a":1}}`, seq)
		if body != want {
			t.Fatalf("got  %s\nwant %s", body, want)
		}
		if f := readKept(t, body); f.Seq != seq || string(f.Data) != `{"a":1}` {
			t.Fatalf("read back %+v", f)
		}
	}
	b, err := wsEventKept("room:1", json.RawMessage(`"bare"`), nil, keepRuleOf("room:1"))
	if err != nil {
		t.Fatal(err)
	}
	b.number(7)
	if got := string(b.body()); got != `{"topic":"room:1","event":"bare","seq":7               }` {
		t.Fatalf("got %s", got)
	}
}

// what an operator reads of the histories on /metrics: how many, how heavy,
// and how each resume ended - the measure of whether the bounds fit the app
func TestTheHistoriesAreOnMetrics(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 2)
	before := keepStats.recovered.Load()
	q := joinRelay(t, base, "topics=room:1&resume="+at(0, first))
	q.joined("room:1")
	q.framesOf(2, quiet)
	page := renderGauges()
	for _, want := range []string{
		"# TYPE borgo_ws_kept_topics gauge", "# TYPE borgo_ws_kept_bytes gauge",
		"# TYPE borgo_ws_resumes_total counter",
		fmt.Sprintf(`borgo_ws_resumes_total{result="recovered"} %d`, before+1),
		`borgo_ws_resumes_total{result="too_old"} `, `borgo_ws_resumes_total{result="epoch"} `, `borgo_ws_resumes_total{result="token"} `,
		`borgo_ws_resumes_total{result="cut"} `, `borgo_ws_resumes_total{result="too_large"} `,
		"borgo_ws_replayed_events_total ", "borgo_ws_replayed_bytes_total ",
		"borgo_ws_kept_evicted_topics_total ", "borgo_ws_kept_evicted_bytes_total ",
		`borgo_sse_resumes_total{result="recovered"} `, `borgo_sse_resumes_total{result="reset"} `,
	} {
		if !strings.Contains(page, want) {
			t.Fatalf("/metrics has no %q", want)
		}
	}
	// nothing a token is made of is on the page
	if strings.Contains(page, first.Epoch) || strings.Contains(page, first.Resume) {
		t.Fatal("/metrics names an epoch or a token")
	}
}

// A token travels in the address of the handshake. Nothing the relay writes
// to the log carries it: not when the socket is joined, not when the app
// refuses the topic, not when the handshake itself is refused
func TestNoLogLineCarriesAToken(t *testing.T) {
	resetTopicChecks(t)
	// a refusal log of its own: the process's writes one line a client in ten
	// seconds, and every test here is 127.0.0.1 - after another test's refusal
	// this one's were counted and not written, and there was nothing to look at
	freshWsRefusals(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	refuse := false
	CanSubscribe(func(*http.Request, string) bool { return !refuse })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	p := joinRelay(t, base, "topics=room:1&resume=0")
	first := p.joined("room:1")
	p.conn.Close()
	pushN(t, relay, "room:1", 1)

	var said strings.Builder
	var mu sync.Mutex
	prev := log.Writer()
	log.SetOutput(writerFunc(func(b []byte) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		return said.Write(b)
	}))
	t.Cleanup(func() { log.SetOutput(prev) })

	entry := at(0, first)
	q := joinRelay(t, base, "topics=room:1&resume="+entry)
	if !q.joined("room:1").Recovered {
		t.Fatal("the resume was not honoured: the test proves nothing")
	}
	q.conn.Close()
	refuse = true
	dialWSRaw(t, base, relayRequest("topics=room:1&resume="+entry, "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
	refuse = false
	// refused before any topic is judged: a topic no handshake may name, too
	// many of them, another origin, a position where a topic belongs
	for _, query := range []string{
		"topics=room:1,&resume=" + entry + ",0",
		"topics=" + strings.Repeat("a,", 40) + "b&resume=" + entry,
		"topics=" + strings.Repeat("x", 300) + "&resume=" + entry,
		"topics=" + entry + "&resume=" + entry,
	} {
		dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
	}
	dialWSRaw(t, base, relayRequest("topics=room:1&resume="+entry, "http://evil.test", "Sec-WebSocket-Version: 13\r\n"))
	time.Sleep(100 * time.Millisecond)
	mu.Lock()
	lines := said.String()
	mu.Unlock()
	if !strings.Contains(lines, "/ws refused") {
		t.Fatalf("no refusal was logged, so nothing was looked at: %q", lines)
	}
	mac := first.Resume[strings.LastIndex(first.Resume, ".")+1:]
	for what, secret := range map[string]string{"the token": first.Resume, "its signature": mac, "the entry": "resume="} {
		if strings.Contains(lines, secret) {
			t.Fatalf("the log carries %s:\n%s", what, lines)
		}
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(b []byte) (int, error) { return f(b) }

// M1 of the security review: a Disconnect used to cut every topic the closed
// socket held, for everybody - one account leaving a room, or signing out,
// voided the resume of every reader of a site-wide topic its socket also
// held. The revocation is of the reader that was closed: its tokens end, on
// every topic, and everybody else's are what they were
func TestADisconnectEndsTheTokensOfTheReaderItClosedAndOfNobodyElse(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed", "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	// the feed has a history before anybody reads it
	pushN(t, relay, "feed", 1)
	pushN(t, relay, "room:1", 1)
	readers := []*http.Cookie{
		setAndExtract(t, testSession{User: "ada"}, time.Hour),
		setAndExtract(t, testSession{User: "bob"}, time.Hour),
		setAndExtract(t, testSession{User: "cy"}, time.Hour),
	}
	var words []joinedWord
	var peers []*wsPeer
	for _, cookie := range readers {
		p := as(cookie, "topics=feed&resume=0")
		words = append(words, p.joined("feed"))
		peers = append(peers, p)
	}
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	e := as(eve, "topics=feed,room:1&resume=0,0")
	eveFeed, eveRoom := e.joined("feed"), e.joined("room:1")
	pushN(t, relay, "feed", 3)
	for _, p := range peers {
		if got := seqs(t, "feed", p.framesOf(3, quiet)); fmt.Sprint(got) != "[2 3 4]" {
			t.Fatalf("a reader read %v", got)
		}
		// away: a tunnel, a lid
		p.conn.Close()
	}
	e.framesOf(3, quiet)
	cut, widened := keepStats.cut.Load(), keepStats.widened.Load()
	// eve signs out, or leaves room:1, and the app disconnects her
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	pushN(t, relay, "feed", 2)
	pushN(t, relay, "room:1", 2)
	for i, cookie := range readers {
		back := as(cookie, "topics=feed&resume="+at(4, words[i]))
		if word := back.joined("feed"); !word.Recovered || word.Seq != 6 {
			t.Fatalf("reader %d, who missed two events and no revocation, was told %+v", i, word)
		}
		if got := seqs(t, "feed", back.framesOf(2, quiet)); fmt.Sprint(got) != "[5 6]" {
			t.Fatalf("reader %d was replayed %v", i, got)
		}
		back.conn.Close()
	}
	if got := keepStats.cut.Load() - cut; got != 0 {
		t.Fatalf("%d resumes of other readers ended in cut", got)
	}
	// and eve's own word is worth nothing, on either topic, at any position
	back := as(eve, "topics=feed,room:1&resume="+at(4, eveFeed)+","+at(1, eveRoom))
	feed, room := back.joined("feed"), back.joined("room:1")
	if feed.Recovered || room.Recovered {
		t.Fatalf("the reader that was disconnected resumed: feed %+v, room:1 %+v", feed, room)
	}
	if got := back.frames(quiet); len(got) != 0 {
		t.Fatalf("and was sent what was said while it was out: %v", got)
	}
	if got := keepStats.cut.Load() - cut; got != 2 {
		t.Fatalf("%d resumes counted as cut, want eve's 2", got)
	}
	back.conn.Close()
	// what she is given now is a word of after the revocation: honoured
	pushN(t, relay, "feed", 1)
	again := as(eve, "topics=feed&resume="+at(6, feed))
	if word := again.joined("feed"); !word.Recovered {
		t.Fatalf("a token given after the revocation was refused: %+v", word)
	}
	if got := seqs(t, "feed", again.framesOf(1, quiet)); fmt.Sprint(got) != "[7]" {
		t.Fatalf("got %v", got)
	}
	if got := keepStats.widened.Load() - widened; got != 0 {
		t.Fatalf("%d revocations fell back to the topic", got)
	}
}

// the marks are bounded: past the bound a Disconnect cuts the topics of the
// socket it closes, as it did before there were marks, and says so on
// /metrics - wider than it needs to be, never narrower
func TestPastTheBoundOfMarksADisconnectCutsTheTopic(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false; r.keeper.mostRevoked = 2 })
	prev := processRelay.Swap(relay)
	t.Cleanup(func() { processRelay.Store(prev) })
	dial := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	a := dial(ada, "topics=feed&resume=0")
	word := a.joined("feed")
	a.conn.Close()
	widened := keepStats.widened.Load()
	for _, user := range []string{"u1", "u2", "u3"} {
		dial(setAndExtract(t, testSession{User: user}, time.Hour), "topics=feed&resume=0").joined("feed")
		if n := Disconnect(func(s testSession, _ []string) bool { return s.User == user }); n != 1 {
			t.Fatalf("closed %d", n)
		}
	}
	if got := keepStats.widened.Load() - widened; got != 1 {
		t.Fatalf("%d revocations widened to the topic, want the third", got)
	}
	back := dial(ada, "topics=feed&resume="+at(1, word))
	if got := back.joined("feed"); got.Recovered {
		t.Fatal("past the bound of marks the topic was not cut")
	}
}

// M2 of the security review: the bound counted the histories sockets hold,
// which are never dropped, so with as many held as the bound every history
// nobody held was dropped at each new one - the very ones a reader that just
// lost its connection is about to come back for. The bound is of the
// histories nobody holds; the held ones are bounded by the sockets
func TestHeldTopicsAtTheBoundDoNotDropTheOnesNobodyHolds(t *testing.T) {
	t.Setenv("BORGO_REALTIME_KEEP_TOPICS", "50")
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	pushN(t, relay, "room:real", 3)
	_, _, epoch, _ := historyOfTopic(relay, "room:real")
	// 50 names held, by two sockets, each written to once
	for s := 0; s < 2; s++ {
		var topics, asks []string
		for i := 0; i < 25; i++ {
			topics = append(topics, fmt.Sprintf("room:held%d-%d", s, i))
			asks = append(asks, "0")
		}
		p := joinRelay(t, base, "topics="+strings.Join(topics, ",")+"&resume="+strings.Join(asks, ","))
		p.joined(topics[0])
		for _, topic := range topics {
			pushN(t, relay, topic, 1)
		}
	}
	before := keepStats.evictedTopics.Load()
	pushN(t, relay, "room:other", 1)
	if _, n, now, ok := historyOfTopic(relay, "room:real"); !ok || now != epoch || n != 3 {
		t.Fatalf("a history nobody holds was dropped because 50 others are held: kept %v, %d events", ok, n)
	}
	if got := keepStats.evictedTopics.Load() - before; got != 0 {
		t.Fatalf("%d histories evicted with two nobody holds", got)
	}
	// and the ones nobody holds are still bounded, the longest quiet first
	for i := 0; i < 200; i++ {
		pushN(t, relay, fmt.Sprintf("room:%d", i), 1)
	}
	relay.mu.Lock()
	idle, kept := relay.keeper.idle.Len(), len(relay.keeper.kept)
	relay.mu.Unlock()
	if idle != 50 || kept != 100 {
		t.Fatalf("%d histories nobody holds and %d in all, want 50 and 100", idle, kept)
	}
	if _, _, _, ok := historyOfTopic(relay, "room:real"); ok {
		t.Fatal("the longest quiet was not the one dropped")
	}
	if _, _, _, ok := historyOfTopic(relay, "room:held0-0"); !ok {
		t.Fatal("a history a socket holds was dropped")
	}
}

// M2 of the security review, the other half: a handshake that asks to resume
// names topics, and each name used to be given a history that its socket then
// held - 32 a socket, for names nobody ever wrote to. A name gets its history
// at its first event. A socket that asked before is told where the topic
// stands then, ahead of that event, and resumes from there as it always did
func TestANameNobodyWroteToHasNoHistoryUntilItsFirstEvent(t *testing.T) {
	keepOnly(t, "room:*")
	relay, base := startRelay(t, nil)
	p := joinRelay(t, base, "topics=room:new,room:other&resume=0,0")
	if word := p.joined("room:new"); word.Recovered || word.Epoch != "" || word.Resume != "" {
		t.Fatalf("a topic with no history was given a place in one: %+v", word)
	}
	p.joined("room:other")
	if kept, _, _ := keptTotals(relay); kept != 0 {
		t.Fatalf("%d histories were made for names a handshake gave", kept)
	}
	// somebody who never asked to resume is told nothing, then or later
	plain := joinRelay(t, base, "topics=room:new")
	// the handshake is answered before the topic holds the socket
	waitFor(t, func() bool {
		relay.mu.Lock()
		defer relay.mu.Unlock()
		return len(relay.topics["room:new"]) == 2
	}, "the relay to hold both sockets")
	pushN(t, relay, "room:new", 3)
	word := p.joined("room:new")
	if word.Recovered || word.Epoch == "" || word.Seq != 0 || word.Resume == "" {
		t.Fatalf("at the first event the socket was told %+v", word)
	}
	if got := seqs(t, "room:new", p.framesOf(3, quiet)); fmt.Sprint(got) != "[1 2 3]" {
		t.Fatalf("got %v", got)
	}
	if got := seqs(t, "room:new", plain.framesOf(3, quiet)); fmt.Sprint(got) != "[1 2 3]" {
		t.Fatalf("a socket that did not ask got %v", got)
	}
	if kept, _, _ := keptTotals(relay); kept != 1 {
		t.Fatalf("%d histories after one topic was written to", kept)
	}
	p.conn.Close()
	pushN(t, relay, "room:new", 2)
	back := joinRelay(t, base, "topics=room:new&resume="+at(3, word))
	if again := back.joined("room:new"); !again.Recovered || again.Seq != 5 {
		t.Fatalf("the position of a socket that was there from the first event: %+v", again)
	}
	if got := seqs(t, "room:new", back.framesOf(2, quiet)); fmt.Sprint(got) != "[4 5]" {
		t.Fatalf("got %v", got)
	}
	// a position given for a topic that has no history makes none either
	gone := joinRelay(t, base, "topics=room:gone&resume="+at(3, word))
	if said := gone.joined("room:gone"); said.Recovered || said.Epoch != "" {
		t.Fatalf("said %+v", said)
	}
	if _, _, _, ok := historyOfTopic(relay, "room:gone"); ok {
		t.Fatal("a claimed position made a history")
	}
}

// L1 of the security review: past the bytes of the process the topic longest
// without an event was emptied, whole. An account that can write to a few
// dozen topics fills each to its bound and keeps them fresh; from then on
// every overflow emptied a quiet room, never one of its own. The largest
// goes first
func TestPastTheBytesOfTheProcessTheLargestHistoryIsEmptiedFirst(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 100, For: time.Minute, Bytes: 16 << 10})
	relay, _ := startRelay(t, nil)
	relay.keeper.mostBytes = 64 << 10
	for i := 0; i < 4; i++ {
		pushN(t, relay, fmt.Sprintf("room:quiet%d", i), 3)
	}
	evicted := keepStats.evictedBytes.Load()
	big := strings.Repeat("x", 3000)
	for round := 0; round < 3; round++ {
		for i := 0; i < 8; i++ {
			for j := 0; j < 5; j++ {
				if err := relay.publishEvent(fmt.Sprintf("room:fat%d", i), "message", big); err != nil {
					t.Fatal(err)
				}
				if _, bytes, sum := keptTotals(relay); bytes > 64<<10 || bytes != sum {
					t.Fatalf("the process keeps %d bytes (%d in the histories)", bytes, sum)
				}
			}
		}
	}
	if keepStats.evictedBytes.Load() == evicted {
		t.Fatal("nothing was let go of: the test filled too little")
	}
	for i := 0; i < 4; i++ {
		if _, n, _, _ := historyOfTopic(relay, fmt.Sprintf("room:quiet%d", i)); n != 3 {
			t.Fatalf("a quiet room of three small events was emptied to make room for topics of %d bytes", 16<<10)
		}
	}
	// every history that holds events is in the list its size puts it in
	relay.mu.Lock()
	defer relay.mu.Unlock()
	listed := 0
	for class := range relay.keeper.bySize {
		for e := relay.keeper.bySize[class].Front(); e != nil; e = e.Next() {
			h := e.Value.(*topicHistory)
			if h.n == 0 || sizeClass(h.bytes) != class {
				t.Fatalf("%s, of %d bytes and %d events, is listed among sizes %d", h.topic, h.bytes, h.n, class)
			}
			listed++
		}
	}
	holding := 0
	for _, h := range relay.keeper.kept {
		if h.n > 0 {
			holding++
		}
	}
	if listed != holding {
		t.Fatalf("%d histories listed by size, %d hold events", listed, holding)
	}
}

// L2 of the security review: a kept event is its frame and a place in the
// ring, and the places were neither counted nor let go of - a third over the
// bytes on /metrics for small events, and an emptied history of 8192 events
// held 256 KiB that nothing counted. A place is counted with its frame, and
// a history that holds nothing holds no ring
func TestThePlacesOfARingAreCountedAndLetGo(t *testing.T) {
	if keptSlotBytes != int(unsafe.Sizeof(keptEvent{})) {
		t.Fatalf("a place in a ring is %d bytes and is counted as %d", unsafe.Sizeof(keptEvent{}), keptSlotBytes)
	}
	keepWith(t, "room:*", KeepOptions{Events: 8192, For: time.Hour})
	relay, _ := startRelay(t, nil)
	gauge := keepStats.bytes.Load()
	pushN(t, relay, "room:1", 1000)
	pushN(t, relay, "room:2", 1000)
	relay.mu.Lock()
	h := relay.keeper.kept["room:1"]
	frames := 0
	for i := 0; i < h.n; i++ {
		frames += cap(h.at(i).frame)
	}
	n, bytes, process := h.n, h.bytes, relay.keeper.bytes
	relay.mu.Unlock()
	if n != 1000 || bytes != frames+1000*keptSlotBytes {
		t.Fatalf("%d events are counted as %d bytes: their frames are %d, and their places %d more", n, bytes, frames, n*keptSlotBytes)
	}
	if got := keepStats.bytes.Load() - gauge; got != process || process != 2*int64(bytes) {
		t.Fatalf("the gauge says %d, the process %d, two topics of %d", got, process, bytes)
	}
	// cut, a history lets go of its ring
	relay.mu.Lock()
	relay.cutAt([]string{"room:1"})
	ring, left := h.ring, h.bytes
	relay.mu.Unlock()
	if ring != nil || left != 0 {
		t.Fatalf("an emptied history holds a ring of %d places and counts %d bytes", len(ring), left)
	}
	// and so does one whose events all aged out: asked as of an hour from now
	relay.mu.Lock()
	two := relay.keeper.kept["room:2"]
	relay.expire(two, time.Now().Add(time.Hour+time.Second).UnixNano())
	ring, left = two.ring, two.bytes
	process = relay.keeper.bytes
	relay.mu.Unlock()
	if ring != nil || left != 0 {
		t.Fatalf("a history whose events aged out holds a ring of %d places and counts %d bytes", len(ring), left)
	}
	if process != 0 || keepStats.bytes.Load() != gauge {
		t.Fatalf("%d bytes are still counted for nothing kept", process)
	}
	// a history that was emptied keeps again
	pushN(t, relay, "room:1", 3)
	if seq, n, _, _ := historyOfTopic(relay, "room:1"); seq != 1003 || n != 3 {
		t.Fatalf("after the cut: seq %d, %d events", seq, n)
	}
}

// L6 of the security review: a token is given at a handshake and ends a day
// later, so a socket that stayed open longer held a word that had ended, and
// its first drop did not recover. A socket that asked to resume is given a
// fresh token before its own is spent - the same word, said again, at the
// position the socket has just read to
func TestAnOpenSocketIsGivenAFreshTokenBeforeItsOwnEnds(t *testing.T) {
	keepOnly(t, "room:*")
	prevRenew, prevSweep := resumeRenewAfter, keepSweepEvery.Swap(int64(20*time.Millisecond))
	resumeRenewAfter = 150 * time.Millisecond
	t.Cleanup(func() {
		resumeRenewAfter = prevRenew
		keepSweepEvery.Store(prevSweep)
	})
	relay, base := startRelay(t, nil)
	pushN(t, relay, "room:1", 2)
	p := joinRelay(t, base, "topics=room:1,room:quiet,plain&resume=0,0,0")
	first := p.joined("room:1")
	p.joined("room:quiet")
	p.joined("plain")
	plain := joinRelay(t, base, "topics=room:1")
	// the 101 is written before the socket is among the topic's: a push in
	// between is not this socket's, and the frame counted below never comes
	waitFor(t, func() bool {
		relay.mu.Lock()
		defer relay.mu.Unlock()
		return len(relay.topics["room:1"]) == 2
	}, "the second socket to be among the topic's")
	pushN(t, relay, "room:1", 1)
	// the word is said again every so often: on a slow machine once already
	// before the event, at the position of then
	var again joinedWord
	for came := false; again.Seq != 3; {
		frame := p.nextEvent(peerWait)
		if f := readKept(t, frame); f.Event != wsJoinedEvent {
			if got := seqs(t, "room:1", []string{frame}); came || fmt.Sprint(got) != "[3]" {
				t.Fatalf("got %v", got)
			}
			came = true
			continue
		}
		again = joinedWord{}
		if err := json.Unmarshal(readKept(t, frame).Data, &again); err != nil {
			t.Fatal(err)
		}
		want := uint64(2)
		if came {
			want = 3
		}
		if again.Recovered || again.Epoch != first.Epoch || again.Seq != want || again.Resume == first.Resume || again.Resume == "" {
			t.Fatalf("the word said again: %+v, after %+v", again, first)
		}
	}
	// only of a topic that has a history, and only to a socket that asked
	if got := plain.framesOf(1, quiet); len(got) != 1 {
		t.Fatalf("a socket that did not ask to resume was sent %v", got)
	}
	p.conn.Close()
	plain.conn.Close()
	pushN(t, relay, "room:1", 2)
	back := joinRelay(t, base, "topics=room:1&resume="+at(3, again))
	if word := back.joined("room:1"); !word.Recovered {
		t.Fatalf("the fresh token was refused: %+v", word)
	}
	// on a busy machine its own next token is due before the reading ends
	var events []string
	joined := func(frame string) bool { return readKept(t, frame).Event == wsJoinedEvent }
	for len(events) < 2 {
		if frame := back.nextEvent(peerWait); !joined(frame) {
			events = append(events, frame)
		}
	}
	events = append(events, slices.DeleteFunc(back.frames(quiet/3), joined)...)
	if got := seqs(t, "room:1", events); fmt.Sprint(got) != "[4 5]" {
		t.Fatalf("got %v", got)
	}
	back.conn.Close()
	// nothing is kept of a socket that left
	waitFor(t, func() bool {
		relay.mu.Lock()
		defer relay.mu.Unlock()
		return relay.keeper.renewals.Len() == 0
	}, "the sockets that left to be forgotten")
}

// L7 of the security review: Forget sent back every handshake in flight in
// the process, whatever it asked for, as Disconnect does. Where a user can
// make the app call it - leaving and joining an open room - that user held
// off every new socket of the app. A handshake is sent back to be judged
// again when it asks for a topic that was forgotten while it was being
// judged, and no other is
func TestForgetSendsBackOnlyTheHandshakesOfTheTopicsItNames(t *testing.T) {
	resetTopicChecks(t)
	keepOnly(t, "room:*")
	entered := make(chan string, 8)
	var gate atomic.Pointer[chan struct{}]
	hold := func() chan struct{} {
		release := make(chan struct{})
		gate.Store(&release)
		return release
	}
	release := hold()
	CanSubscribe(func(_ *http.Request, topic string) bool {
		entered <- topic
		<-*gate.Load()
		return true
	})
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	// each is begun, and held at the check of its first topic
	dial := func(query, first string) chan *wsPeer {
		done := make(chan *wsPeer, 1)
		go func() { done <- joinRelay(t, base, query) }()
		for {
			select {
			case topic := <-entered:
				if topic == first {
					return done
				}
			case <-time.After(3 * time.Second):
				t.Fatal("a handshake never reached its check")
			}
		}
	}
	other := dial("topics=room:other&resume=0", "room:other")
	named := dial("topics=room:2,room:1&resume=0,0", "room:2")
	unkept := dial("topics=plain", "plain")
	judged := wsJudged.Load()
	if err := Forget("room:1", "plain"); err != nil {
		t.Fatal(err)
	}
	if wsJudged.Load() != judged {
		t.Fatal("Forget sent back every handshake in flight, as a Disconnect does")
	}
	close(release)
	await := func(done chan *wsPeer) *wsPeer {
		select {
		case p := <-done:
			return p
		case <-time.After(3 * time.Second):
			t.Fatal("a handshake never finished")
			return nil
		}
	}
	// the handshake of a topic nobody forgot is let in on the answer it has
	await(other).joined("room:other")
	// the ones that asked for a forgotten topic are judged again: the answer
	// they hold may be of before the change Forget was called for
	await(named).closed(wsCloseTryAgainLater, "dial again", time.Second)
	await(unkept).closed(wsCloseTryAgainLater, "dial again", time.Second)
	// and one that begins after the Forget is not sent back by it
	back := joinRelay(t, base, "topics=room:1&resume=0")
	back.joined("room:1")

	// more Forgets than are remembered while one handshake is judged: it
	// cannot be told what they named, and is judged again
	release = hold()
	late := dial("topics=room:late&resume=0", "room:late")
	for i := 0; i <= forgetsRemembered; i++ {
		Forget(fmt.Sprintf("room:x%d", i))
	}
	close(release)
	await(late).closed(wsCloseTryAgainLater, "dial again", time.Second)
}

// L8 of the security review: a handshake's replays are bounded, and a token
// is good for a day - so one reader asked for the bound again at every
// handshake it was allowed, each one queued under the relay's lock. What one
// reader is replayed in a minute is bounded too, over every handshake and
// every token it holds; past it a resume is told it did not recover, which
// is what a page handles already
func TestAReaderIsReplayedSoMuchAMinute(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepWith(t, "room:*", KeepOptions{Events: 64, For: time.Minute, Bytes: keepMostBytes})
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	born(relay, "room:1")
	ada, bob := setAndExtract(t, testSession{User: "ada"}, time.Hour), setAndExtract(t, testSession{User: "bob"}, time.Hour)
	a := as(ada, "topics=room:1&resume=0")
	adas := at(0, a.joined("room:1"))
	a.conn.Close()
	b := as(bob, "topics=room:1&resume=0")
	bobs := at(0, b.joined("room:1"))
	b.conn.Close()
	// 400 KiB to replay, each time
	big := strings.Repeat("x", 100<<10)
	for j := 0; j < 4; j++ {
		if err := relay.publishEvent("room:1", "message", big); err != nil {
			t.Fatal(err)
		}
	}
	resume := func(cookie *http.Cookie, entry string) bool {
		p := as(cookie, "topics=room:1&resume="+entry)
		defer p.conn.Close()
		return p.joined("room:1").Recovered
	}
	replayed, large := keepStats.replayedBytes.Load(), keepStats.large.Load()
	const asked = 60
	recovered := 0
	for i := 0; i < asked; i++ {
		if resume(ada, adas) {
			recovered++
		} else if resume(ada, adas) {
			t.Fatal("past what a minute gives, a resume recovered again")
		}
	}
	got := keepStats.replayedBytes.Load() - replayed
	if recovered == 0 || recovered == asked || got > replayAMinuteBytes || got < replayAMinuteBytes/2 {
		t.Fatalf("one reader was replayed %d bytes in %d of %d resumes of one token (a minute gives %d)", got, recovered, asked, replayAMinuteBytes)
	}
	if keepStats.large.Load() == large {
		t.Fatal("the resumes past the minute are not counted as too large")
	}
	// it is the reader's, not the topic's: another reads on
	if !resume(bob, bobs) {
		t.Fatal("another reader pays for what this one was replayed")
	}
	// and of the minute: in the next, the same token recovers
	relay.mu.Lock()
	relay.keeper.replayMinute--
	relay.mu.Unlock()
	if !resume(ada, adas) {
		t.Fatal("a minute later the reader still does not recover")
	}
}

// and the bytes of a gap are read, not counted event by event under the
// relay's lock: 32 topics of 8192 events were walked for a handshake that
// was then refused for its frames
func TestTheBytesOfAGapAreReadNotCounted(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 8, For: time.Minute})
	relay, _ := startRelay(t, nil)
	for i := 0; i < 30; i++ {
		if err := relay.publishEvent("room:1", "message", strings.Repeat("y", i*7)); err != nil {
			t.Fatal(err)
		}
		relay.mu.Lock()
		h := relay.keeper.kept["room:1"]
		for missed := 0; missed <= h.n; missed++ {
			want := 0
			for j := h.n - missed; j < h.n; j++ {
				want += len(h.at(j).frame)
			}
			if got := h.bytesOfLast(missed); got != want {
				relay.mu.Unlock()
				t.Fatalf("after %d events the last %d are %d bytes, read as %d", i+1, missed, want, got)
			}
		}
		// more frames than the handshake has left: refused before its bytes
		// are asked for
		claim := resumeClaim{asked: true, claimed: true, signed: true, epoch: h.epoch, seq: h.seq - uint64(h.n), gen: h.gen}
		if result, _, _ := judgeResume(h, &claim, h.n-1, 1<<30); result != resumeTooLarge {
			relay.mu.Unlock()
			t.Fatalf("a gap of %d frames with %d left: %s", h.n, h.n-1, result)
		}
		relay.mu.Unlock()
	}
}

// N1 of the second security review: the table of marks counted the sockets
// a Disconnect closed, not the readers - an entry was written for each, and
// left a day later. One account with a few tabs, removed again and again,
// filled it, and from then on every Disconnect of anybody cut its topics for
// everybody: M1, by another road. A reader is one entry however many of its
// sockets are closed, however often
func TestTheBoundOfMarksCountsReadersNotSockets(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed", "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	relay.keeper.mostRevoked = 8
	var told []forgetMessage
	FanOutForget(func(cut json.RawMessage) error {
		var m forgetMessage
		json.Unmarshal(cut, &m)
		told = append(told, m)
		return nil
	})
	t.Cleanup(func() { FanOutForget(nil) })
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	pushN(t, relay, "room:1", 1)
	var words []joinedWord
	var readers []*http.Cookie
	for _, name := range []string{"ada", "bob", "cy"} {
		cookie := setAndExtract(t, testSession{User: name}, time.Hour)
		p := as(cookie, "topics=feed&resume=0")
		words, readers = append(words, p.joined("feed")), append(readers, cookie)
		p.conn.Close()
	}
	// mallory has five tabs, and is taken out of a room seven times
	mallory := setAndExtract(t, testSession{User: "mallory"}, time.Hour)
	for round := 0; round < 7; round++ {
		for tab := 0; tab < 5; tab++ {
			as(mallory, "topics=room:1&resume=0").joined("room:1")
		}
		if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "mallory" }); n != 5 {
			t.Fatalf("round %d closed %d sockets", round, n)
		}
	}
	relay.mu.Lock()
	marked, entries := len(relay.keeper.revoked), len(relay.keeper.revocations)
	relay.mu.Unlock()
	if marked != 1 || entries > 2*marked+64 {
		t.Fatalf("one reader, closed 35 times, is %d marks and %d entries", marked, entries)
	}
	for i, m := range told {
		if len(m.Readers) != 1 || len(m.Topics) != 0 {
			t.Fatalf("message %d names %d readers and cuts %v: one reader was closed", i, len(m.Readers), m.Topics)
		}
	}
	// and then somebody else is
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	as(eve, "topics=feed&resume=0").joined("feed")
	cut, widened := keepStats.cut.Load(), keepStats.widened.Load()
	pushN(t, relay, "feed", 2)
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	for i, cookie := range readers {
		back := as(cookie, "topics=feed&resume="+at(1, words[i]))
		if word := back.joined("feed"); !word.Recovered {
			t.Fatalf("bystander %d was told %+v", i, word)
		}
		back.conn.Close()
	}
	if c, w := keepStats.cut.Load()-cut, keepStats.widened.Load()-widened; c != 0 || w != 0 {
		t.Fatalf("%d resumes cut, %d revocations widened", c, w)
	}
}

// N11 of the second security review: past the bytes of the process, the
// history emptied was the one longest without an event among the largest -
// so an account that keeps a few fat topics and writes them in turn was
// always the freshest, and an established room of that size was emptied at
// each overflow, as soon as it grew back. Among the largest it is the ones
// written last that are looked at, and the one that holds most goes: being
// fresher protects nobody
func TestAFreshFatTopicDoesNotPushOutAnEstablishedOne(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 100, For: time.Minute, Bytes: 16 << 10})
	relay, _ := startRelay(t, nil)
	relay.keeper.mostBytes = 64 << 10
	big := strings.Repeat("x", 3000)
	push := func(topic string, n int) {
		for i := 0; i < n; i++ {
			if err := relay.publishEvent(topic, "message", big); err != nil {
				t.Fatal(err)
			}
		}
	}
	// a room that has been there a while, and holds 12 KiB
	push("room:established", 4)
	evicted := keepStats.evictedBytes.Load()
	// and somebody's four topics, kept full and written in turn
	for round := 0; round < 6; round++ {
		for i := 0; i < 4; i++ {
			push(fmt.Sprintf("room:fat%d", i), 5)
		}
	}
	if keepStats.evictedBytes.Load() == evicted {
		t.Fatal("nothing was let go of: the test filled too little")
	}
	if _, n, _, _ := historyOfTopic(relay, "room:established"); n != 4 {
		t.Fatalf("the established room holds %d of its 4 events: it was emptied for topics that were only fresher", n)
	}
	if _, bytes, sum := keptTotals(relay); bytes > 64<<10 || bytes != sum {
		t.Fatalf("the process keeps %d bytes (%d in the histories)", bytes, sum)
	}
}

// L8 of the security review, what was left of it: the sweep read every
// history of the process in one hold of the relay's lock, every five
// seconds - a third of a million of them at the cap of sockets, with every
// push and every handshake waiting. A pass is made of holds of so many
// histories each, and one that is dropped by somebody else where the pass
// stands does not lose it its place
func TestASweepLooksAtSoManyHistoriesInOneHold(t *testing.T) {
	keepWith(t, "room:*", KeepOptions{Events: 8, For: 30 * time.Millisecond})
	prevSweep, prevAtOnce := keepSweepEvery.Swap(int64(time.Hour)), sweepAtOnce.Swap(3)
	t.Cleanup(func() {
		keepSweepEvery.Store(prevSweep)
		sweepAtOnce.Store(prevAtOnce)
	})
	relay, _ := startRelay(t, nil)
	for i := 0; i < 10; i++ {
		pushN(t, relay, fmt.Sprintf("room:%d", i), 1)
	}
	time.Sleep(60 * time.Millisecond)
	if done := relay.sweepSome(); done {
		t.Fatal("ten histories were one hold, at three a hold")
	}
	if kept, _, _ := keptTotals(relay); kept != 7 {
		t.Fatalf("the first hold left %d of 10 histories: it looks at 3", kept)
	}
	// the one the pass stands at is dropped by a full table meanwhile
	relay.mu.Lock()
	relay.dropHistory(relay.keeper.kept["room:3"])
	relay.mu.Unlock()
	if done := relay.sweepSome(); done {
		t.Fatal("six histories left were one hold")
	}
	if kept, _, _ := keptTotals(relay); kept != 3 {
		t.Fatalf("the second hold left %d histories", kept)
	}
	if done := relay.sweepSome(); !done {
		t.Fatal("the pass did not end with the last history")
	}
	if kept, bytes, _ := keptTotals(relay); kept != 0 || bytes != 0 {
		t.Fatalf("after the pass %d histories and %d bytes are kept", kept, bytes)
	}
	// and the pass after it begins at the beginning
	pushN(t, relay, "room:later", 1)
	time.Sleep(60 * time.Millisecond)
	if done := relay.sweepSome(); !done {
		t.Fatal("one history was more than one hold")
	}
	if kept, _, _ := keptTotals(relay); kept != 0 {
		t.Fatalf("the next pass left %d histories", kept)
	}
}

// L8 of the security review, the other thing left: the word of a topic's
// first event - one HMAC for each socket that holds the topic and asked to
// resume it - was made under the relay's lock, by the push that made the
// history. Past a few they are made ahead, with the lock let go of, and the
// push queues them where they belong: before its event. A word made before
// its reader's tokens ended is not the one that is sent
func TestTheWordsOfAFirstEventAreSignedWithoutTheRelaysLock(t *testing.T) {
	keepOnly(t, "room:*")
	prev := bornUnderLock
	bornUnderLock = 2
	t.Cleanup(func() { bornUnderLock = prev })
	relay, base := startRelay(t, nil)
	join := func(topic string) (peers []*wsPeer) {
		for i := 0; i < 5; i++ {
			p := joinRelay(t, base, "topics="+topic+"&resume=0")
			if word := p.joined(topic); word.Epoch != "" {
				t.Fatalf("a topic with no history: %+v", word)
			}
			peers = append(peers, p)
		}
		return peers
	}
	// the first event, as publish makes it, with a pause between the words
	// and the event: a word made in the second hold is of a later moment
	first := func(topic string, between func(words *bornWords)) *bornWords {
		_, message, err := relay.encodeEvent(topic, "message", 1)
		if err != nil {
			t.Fatal(err)
		}
		relay.mu.Lock()
		defer relay.mu.Unlock()
		words := relay.bornAhead(topic)
		if words == nil || len(words.tokens) != 5 {
			t.Fatalf("the words made ahead for five sockets: %+v", words)
		}
		time.Sleep(5 * time.Millisecond)
		if between != nil {
			between(words)
		}
		relay.keep(topic, message, words)
		relay.sendOrHold(topic, message, 0)
		return words
	}
	said := func(topic string, peers []*wsPeer, words *bornWords, ahead bool) (told []joinedWord) {
		made := map[string]bool{}
		for _, token := range words.tokens {
			made[token] = true
		}
		for _, p := range peers {
			word := p.joined(topic)
			if word.Recovered || word.Epoch != words.epoch || word.Seq != 0 {
				t.Fatalf("at the first event a socket was told %+v", word)
			}
			if made[word.Resume] != ahead {
				t.Fatalf("a word made ahead was sent: %v, and it should be: %v", made[word.Resume], ahead)
			}
			if got := seqs(t, topic, p.framesOf(1, quiet)); fmt.Sprint(got) != "[1]" {
				t.Fatalf("got %v", got)
			}
			told = append(told, word)
		}
		return told
	}
	// every word is one its socket comes back with
	back := func(topic string, peers []*wsPeer, told []joinedWord) {
		for _, p := range peers {
			p.conn.Close()
		}
		pushN(t, relay, topic, 1)
		for _, word := range told {
			q := joinRelay(t, base, "topics="+topic+"&resume="+at(1, word))
			if again := q.joined(topic); !again.Recovered {
				t.Fatalf("a word of the first event did not resume: %+v", again)
			}
			if got := seqs(t, topic, q.framesOf(1, quiet)); fmt.Sprint(got) != "[2]" {
				t.Fatalf("got %v", got)
			}
			q.conn.Close()
		}
	}

	peers := join("room:a")
	words := first("room:a", nil)
	back("room:a", peers, said("room:a", peers, words, true))

	// every token of the process ends between the words and the event
	peers = join("room:b")
	words = first("room:b", func(words *bornWords) {
		relay.keeper.floor = words.issued.UnixMilli()
	})
	back("room:b", peers, said("room:b", peers, words, false))

	// few enough are made under the lock, as they were
	bornUnderLock = 8
	peers = join("room:c")
	relay.mu.Lock()
	few := relay.bornAhead("room:c")
	relay.mu.Unlock()
	if few != nil {
		t.Fatalf("five words, with eight made under the lock: %+v", few)
	}
	pushN(t, relay, "room:c", 1)
	for _, p := range peers {
		if word := p.joined("room:c"); word.Epoch == "" || word.Resume == "" {
			t.Fatalf("told %+v", word)
		}
	}
}
