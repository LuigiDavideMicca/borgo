package borgo

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// M3 of the security review: Forget and the revocation of a Disconnect
// reached the process that ran them and no other. On two instances a member
// removed through one kept the token the other had given, and - let back in
// within For - was replayed what was said while they were out. With a bus,
// FanOutForget hands every revocation to it and DeliverForget applies what
// it brings: one call revokes everywhere
func TestARevocationReachesTheOtherInstancesThroughTheBus(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	CanSubscribe(admitAll)
	a, baseA := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	b, baseB := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, a)
	var bus []json.RawMessage
	down := false
	FanOutForget(func(cut json.RawMessage) error {
		if down {
			return errors.New("the bus is down")
		}
		bus = append(bus, cut)
		// to every instance, the sender among them
		if err := a.forgetDelivered(cut); err != nil {
			return err
		}
		return b.forgetDelivered(cut)
	})
	t.Cleanup(func() { FanOutForget(nil) })
	as := func(base string, cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	for _, topic := range []string{"room:7", "room:8"} {
		pushN(t, a, topic, 1)
		pushN(t, b, topic, 1)
	}

	// eve reads room:7 on instance b and holds b's token; her phone goes away
	onB := as(baseB, eve, "topics=room:7,room:8&resume=0,0")
	seven, eight := onB.joined("room:7"), onB.joined("room:8")
	onB.conn.Close()
	// she is removed from room:7, and the request lands on instance a
	if err := Forget("room:7"); err != nil {
		t.Fatal(err)
	}
	if len(bus) != 1 || !strings.Contains(string(bus[0]), `"room:7"`) {
		t.Fatalf("the bus was handed %s", bus)
	}
	pushN(t, b, "room:7", 2)
	pushN(t, b, "room:8", 2)
	back := as(baseB, eve, "topics=room:7,room:8&resume="+at(1, seven)+","+at(1, eight))
	if word := back.joined("room:7"); word.Recovered {
		t.Fatal("a topic forgotten on one instance was resumed on the other")
	}
	// the topic the change did not touch resumes there
	word8 := back.joined("room:8")
	if !word8.Recovered {
		t.Fatalf("room:8: %+v", word8)
	}
	if got := seqs(t, "room:8", back.framesOf(2, quiet)); fmt.Sprint(got) != "[2 3]" {
		t.Fatalf("got %v", got)
	}
	back.conn.Close()
	// what comes back to the instance that sent it is not applied a second
	// time: a's history was cut once
	a.mu.Lock()
	gen := a.keeper.kept["room:7"].gen
	a.mu.Unlock()
	if gen != 1 {
		t.Fatalf("the sender cut its history %d times", gen)
	}

	// a Disconnect on instance a ends the reader's tokens on b as well. ada,
	// who holds b's token for the same topic, is not touched
	adaB := as(baseB, ada, "topics=room:8&resume=0")
	adaWord := adaB.joined("room:8")
	adaB.conn.Close()
	onA := as(baseA, eve, "topics=room:8&resume=0")
	onA.joined("room:8")
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	// the reader, and the topic its socket held for an instance past its
	// bound; no topic is cut
	if len(bus) != 2 || strings.Contains(string(bus[1]), `"topics"`) || !strings.Contains(string(bus[1]), `"held":["room:8"]`) {
		t.Fatalf("the bus was handed %s", bus[1:])
	}
	pushN(t, b, "room:8", 1)
	again := as(baseB, eve, "topics=room:8&resume="+at(3, word8))
	if word := again.joined("room:8"); word.Recovered {
		t.Fatal("a reader disconnected on one instance resumed on the other")
	}
	other := as(baseB, ada, "topics=room:8&resume="+at(3, adaWord))
	if word := other.joined("room:8"); !word.Recovered {
		t.Fatalf("another reader of the topic was told %+v", word)
	}

	// a bus that fails: the revocation holds here, and the caller is told
	// that it did not get further
	down = true
	if err := Forget("room:8"); err == nil || !strings.Contains(err.Error(), "the bus is down") {
		t.Fatalf("Forget with the bus down: %v", err)
	}
	a.mu.Lock()
	gen = a.keeper.kept["room:8"].gen
	a.mu.Unlock()
	if gen != 1 {
		t.Fatal("with the bus down the topic was not cut in this process either")
	}
}

// what the bus brings is the app's to carry and not to write: anything that
// is not a revocation as FanOutForget handed it on is an error, and cuts
// nothing
func TestDeliverForgetRefusesWhatIsNotARevocation(t *testing.T) {
	keepOnly(t, "room:*")
	relay, _ := startRelay(t, nil)
	withProcessRelay(t, relay)
	pushN(t, relay, "room:1", 1)
	for _, raw := range []string{``, `null`, `{}`, `[]`, `{"v":2,"topics":["room:1"]}`, `{"v":1,"from":"x","readers":["short"]}`, `{"v":1,"from":"x","topics":"room:1"}`} {
		if err := DeliverForget(json.RawMessage(raw)); err == nil {
			t.Fatalf("%q was taken for a revocation", raw)
		}
	}
	relay.mu.Lock()
	gen := relay.keeper.kept["room:1"].gen
	relay.mu.Unlock()
	if gen != 0 {
		t.Fatal("something that was refused cut a history")
	}
	if err := DeliverForget(json.RawMessage(`{"v":1,"from":"another","topics":["room:1","room:never"]}`)); err != nil {
		t.Fatal(err)
	}
	relay.mu.Lock()
	gen = relay.keeper.kept["room:1"].gen
	relay.mu.Unlock()
	if gen != 1 {
		t.Fatal("a revocation the bus brought cut nothing")
	}
	withProcessRelay(t, nil)
	if err := DeliverForget(json.RawMessage(`{"v":1,"from":"another","topics":["room:1"]}`)); err != nil {
		t.Fatalf("with no relay there is nothing to cut, and nothing wrong: %v", err)
	}
}

// L10 of the security review: there was no call for "this account lost
// access everywhere". Disconnect ends the tokens of the readers whose
// sockets it finds open, and Forget those of the topics it is given; an
// account suspended by a flag CanSubscribe reads - its session left valid -
// has a session on another device, with no socket open, and a token for
// every kept topic it could read. ForgetFor ends the tokens of every reader
// whose session it accepts, on every topic and every hub, wherever the
// session is, and closes the sockets it finds
func TestForgetForEndsEveryTokenOfTheSessionsItAccepts(t *testing.T) {
	resetTopicChecks(t)
	resetForgetFors(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed", "room:*")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	pushN(t, relay, "room:1", 1)
	// eve is signed in on a phone, which is in a pocket, and on a laptop
	phone := setAndExtract(t, testSession{User: "eve", Role: "phone"}, time.Hour)
	laptop := setAndExtract(t, testSession{User: "eve", Role: "laptop"}, time.Hour)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	p := as(phone, "topics=feed,room:1&resume=0,0")
	phoneFeed, phoneRoom := p.joined("feed"), p.joined("room:1")
	p.conn.Close()
	a := as(ada, "topics=feed&resume=0")
	adaFeed := a.joined("feed")
	a.conn.Close()
	l := as(laptop, "topics=feed&resume=0")
	l.joined("feed")
	hub.Publish("tick", 1)
	stream := func(cookie *http.Cookie, id string) *hubReader { return openHub(t, hub, id, cookie) }
	s := stream(phone, "")
	phoneID := s.blocks(1)[0].id
	s.close()
	s = stream(ada, "")
	adaID := s.blocks(1)[0].id
	s.close()
	waitFor(t, func() bool { relay.mu.Lock(); defer relay.mu.Unlock(); return len(relay.members) == 1 }, "the sockets that left")

	pushN(t, relay, "feed", 2)
	l.framesOf(2, quiet)
	judged, cut := wsJudged.Load(), keepStats.cut.Load()
	// the account is suspended: stored, and then
	if n := ForgetFor(func(s testSession) bool { return s.User == "eve" }); n != 1 {
		t.Fatalf("ForgetFor closed %d sockets, and eve's laptop held one", n)
	}
	l.closed(wsCloseTryAgainLater, "dial again", time.Second)
	if wsJudged.Load() == judged {
		t.Fatal("a handshake in flight is not sent back to be judged again")
	}
	pushN(t, relay, "feed", 2)
	pushN(t, relay, "room:1", 2)
	hub.Publish("tick", 2)

	// the phone comes out of the pocket, on a session ForgetFor never saw a
	// socket of: its word is worth nothing, on any topic
	back := as(phone, "topics=feed,room:1&resume="+at(1, phoneFeed)+","+at(1, phoneRoom))
	feed, room := back.joined("feed"), back.joined("room:1")
	if feed.Recovered || room.Recovered {
		t.Fatalf("a session ForgetFor accepted resumed: %+v %+v", feed, room)
	}
	if got := back.frames(quiet); len(seqs(t, "feed", got))+len(seqs(t, "room:1", got)) != 0 {
		t.Fatalf("it was replayed %v", got)
	}
	back.conn.Close()
	if got := keepStats.cut.Load() - cut; got != 2 {
		t.Fatalf("%d resumes counted as cut", got)
	}
	if got := stream(phone, phoneID).settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
		t.Fatalf("the hub, to a session ForgetFor accepted: %+v", got)
	}
	// nobody else pays
	other := as(ada, "topics=feed&resume="+at(1, adaFeed))
	if word := other.joined("feed"); !word.Recovered {
		t.Fatalf("another reader was told %+v", word)
	}
	if got := seqs(t, "feed", other.framesOf(4, quiet)); fmt.Sprint(got) != "[2 3 4 5]" {
		t.Fatalf("another reader was replayed %v", got)
	}
	other.conn.Close()
	if got := stream(ada, adaID).settled(2); resets(got) != 0 || fmt.Sprint(eventSeqs(t, got)) != "[2]" {
		t.Fatalf("the hub, to another reader: %+v", got)
	}
	// and what eve is given from now on - let back in - is hers
	pushN(t, relay, "feed", 1)
	again := as(phone, "topics=feed&resume="+at(feed.Seq, feed))
	if word := again.joined("feed"); !word.Recovered {
		t.Fatalf("a token given after the call: %+v", word)
	}
	again.conn.Close()
}

// The calls of a day are remembered, to a bound; past it every token given
// so far ends, whoever holds it, and the widening is counted
func TestPastTheBoundOfForgetForsEveryTokenEnds(t *testing.T) {
	resetTopicChecks(t)
	resetForgetFors(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	prev := forgetForMost
	forgetForMost = 2
	t.Cleanup(func() { forgetForMost = prev })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	pushN(t, relay, "feed", 1)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	as := func(query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+ada.Name+"="+ada.Value+"\r\n"))
	}
	a := as("topics=feed&resume=0")
	word := a.joined("feed")
	a.conn.Close()
	widened := keepStats.widened.Load()
	nobody := func(testSession) bool { return false }
	ForgetFor(nobody)
	ForgetFor(nobody)
	b := as("topics=feed&resume=" + at(1, word))
	if got := b.joined("feed"); !got.Recovered || keepStats.widened.Load() != widened {
		t.Fatalf("within the bound: %+v", got)
	}
	b.conn.Close()
	ForgetFor(nobody)
	if got := keepStats.widened.Load() - widened; got != 1 {
		t.Fatalf("%d widenings counted", got)
	}
	c := as("topics=feed&resume=" + at(1, word))
	if got := c.joined("feed"); got.Recovered {
		t.Fatalf("past the bound a token of before was honoured: %+v", got)
	}
	c.conn.Close()
}

func resetForgetFors(t *testing.T) {
	t.Helper()
	clearForgetFors()
	t.Cleanup(clearForgetFors)
}

// N9 of the second security review: the relay's clock for tokens and marks
// only goes forward, and a wall clock that jumped ahead for a moment - a VM
// resumed with a wrong time - leaves it ahead. Marks were let go of by that
// clock while tokens end by the wall's: a mark of an hour ago was dropped as
// a day old, and the tokens it ended were honoured again
func TestAMarkIsNotLetGoOfByAClockThatRanAhead(t *testing.T) {
	resetTopicChecks(t)
	resetForgetFors(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	word := map[string]joinedWord{}
	cookie := map[string]*http.Cookie{}
	for _, name := range []string{"ada", "eve", "bob", "cy"} {
		cookie[name] = setAndExtract(t, testSession{User: name}, time.Hour)
		p := as(cookie[name], "topics=feed&resume=0")
		word[name] = p.joined("feed")
		if name == "eve" {
			p.conn.Close()
		}
	}
	waitFor(t, func() bool { relay.mu.Lock(); defer relay.mu.Unlock(); return len(relay.members) == 3 }, "eve's socket to leave")
	is := func(name string) func(testSession, []string) bool {
		return func(s testSession, _ []string) bool { return s.User == name }
	}
	Disconnect(is("ada"))
	ForgetFor(func(s testSession) bool { return s.User == "eve" })
	// the wall clock jumps two days ahead, one mark is taken, and it is set right
	relay.mu.Lock()
	relay.keeper.marked = time.Now().Add(48 * time.Hour).UnixMilli()
	relay.mu.Unlock()
	Disconnect(is("bob"))
	ForgetFor(func(s testSession) bool { return s.User == "cy" })
	pushN(t, relay, "feed", 1)
	for _, name := range []string{"ada", "eve"} {
		back := as(cookie[name], "topics=feed&resume="+at(1, word[name]))
		if got := back.joined("feed"); got.Recovered {
			t.Fatalf("%s's mark was let go of while the token it ended lives: %+v", name, got)
		}
		back.conn.Close()
	}
}

// N3 of the second security review: a reader's mark that came over the bus
// past the bound cut every history of the instance that received it - the
// receiver knew no topics, and "everything" was the only wider thing it had.
// The message carries the topics the closed sockets held, and past the bound
// those are cut, as the instance that closed them would have: no more
func TestADeliveredMarkPastTheBoundCutsTheTopicsItCarriesAndNoOther(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed", "room:*")
	CanSubscribe(admitAll)
	a, baseA := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	b, _ := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, a)
	b.keeper.mostRevoked = 8
	var bus []json.RawMessage
	FanOutForget(func(cut json.RawMessage) error {
		bus = append(bus, cut)
		return nil
	})
	t.Cleanup(func() { FanOutForget(nil) })
	for _, relay := range []*wsRelay{a, b} {
		pushN(t, relay, "feed", 1)
		pushN(t, relay, "room:1", 1)
		pushN(t, relay, "room:2", 1)
	}
	gens := func() string {
		b.mu.Lock()
		defer b.mu.Unlock()
		return fmt.Sprint(b.keeper.kept["feed"].gen, b.keeper.kept["room:1"].gen, b.keeper.kept["room:2"].gen, b.keeper.kept["feed"].n)
	}
	// nine readers are closed on a, each holding room:1
	for i := 0; i < 9; i++ {
		cookie := setAndExtract(t, testSession{User: fmt.Sprint("u", i)}, time.Hour)
		dialWSRaw(t, baseA, relayRequest("topics=room:1&resume=0", "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n")).joined("room:1")
	}
	if n := Disconnect(func(testSession, []string) bool { return true }); n != 9 {
		t.Fatalf("closed %d", n)
	}
	if len(bus) == 0 {
		t.Fatal("the bus was handed nothing")
	}
	widened := keepStats.widened.Load()
	for _, cut := range bus {
		var m forgetMessage
		if err := json.Unmarshal(cut, &m); err != nil || len(m.Readers) == 0 || fmt.Sprint(m.Held) != "[room:1]" || len(m.Topics) != 0 {
			t.Fatalf("the bus was handed %s", cut)
		}
		if err := b.forgetDelivered(cut); err != nil {
			t.Fatal(err)
		}
	}
	// eight are marked; the ninth is past the bound of b
	if got := gens(); got != "0 1 0 1" {
		t.Fatalf("the cut counts of feed, room:1 and room:2, and what feed holds: %s - only room:1 was held by the readers closed", got)
	}
	if got := keepStats.widened.Load() - widened; got != 1 {
		t.Fatalf("%d widenings counted", got)
	}
}

// N7 of the second security review: a message was sized by the length of
// its names, and JSON writes some characters six times longer - an
// ampersand, an angle bracket. A Forget of twenty such topics was one
// message of 15,000 bytes: a NOTIFY refused it, and the other instances
// never cut. A message is sized as it is written, and split
func TestARevocationMessageIsSizedAsItIsWritten(t *testing.T) {
	keepOnly(t, "room:*")
	a, _ := startRelay(t, nil)
	b, _ := startRelay(t, nil)
	withProcessRelay(t, a)
	var bus []json.RawMessage
	FanOutForget(func(cut json.RawMessage) error {
		if len(cut) >= 4000 {
			return fmt.Errorf("a message of %d bytes", len(cut))
		}
		bus = append(bus, cut)
		return b.forgetDelivered(cut)
	})
	t.Cleanup(func() { FanOutForget(nil) })
	var topics []string
	for i := 0; i < 20; i++ {
		topic := fmt.Sprintf("room:%02d", i) + strings.Repeat("&", 121)
		topics = append(topics, topic)
		pushN(t, b, topic, 1)
	}
	if err := Forget(topics...); err != nil {
		t.Fatal(err)
	}
	if len(bus) < 2 {
		t.Fatalf("twenty topics of 768 bytes as written went out in %d messages", len(bus))
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, topic := range topics {
		if b.keeper.kept[topic].gen != 1 {
			t.Fatalf("%.10s was not cut on the other instance", topic)
		}
	}
}

// N8 of the second security review: DeliverForget took whatever the bus
// brought - any number of topics and readers, from anybody who can write
// there. A message is no larger than FanOutForget makes one, and with
// BORGO_REALTIME_BUS_KEY set in every instance it is signed, and one that
// is not, or was changed on the way, is refused
func TestDeliverForgetBoundsAMessageAndReadsItsSignature(t *testing.T) {
	keepOnly(t, "room:*")
	a, _ := startRelay(t, nil)
	b, _ := startRelay(t, nil)
	withProcessRelay(t, a)
	var bus []json.RawMessage
	FanOutForget(func(cut json.RawMessage) error {
		bus = append(bus, cut)
		return nil
	})
	t.Cleanup(func() { FanOutForget(nil) })
	pushN(t, b, "room:1", 1)
	pushN(t, b, "room:2", 1)
	gen := func(topic string) uint64 {
		b.mu.Lock()
		defer b.mu.Unlock()
		return b.keeper.kept[topic].gen
	}
	// larger than any message FanOutForget hands on
	var many []string
	for i := 0; i < 2000; i++ {
		many = append(many, fmt.Sprint("room:", i))
	}
	huge, _ := json.Marshal(forgetMessage{V: forgetMessageVersion, From: "another", Topics: many})
	if err := b.forgetDelivered(huge); err == nil || !strings.Contains(err.Error(), "bytes") {
		t.Fatalf("a message of %d bytes: %v", len(huge), err)
	}

	// no key: as before
	Forget("room:1")
	if err := b.forgetDelivered(bus[0]); err != nil || gen("room:1") != 1 {
		t.Fatalf("without a key: %v", err)
	}
	unsigned := bus[0]

	t.Setenv("BORGO_REALTIME_BUS_KEY", strings.Repeat("k", 32))
	Forget("room:2")
	signed := bus[1]
	if !strings.Contains(string(signed), `"mac":"`) {
		t.Fatalf("with a key the bus was handed %s", signed)
	}
	// changed on the way, or written by somebody without the key
	forged := json.RawMessage(strings.Replace(string(signed), "room:2", "room:1", 1))
	for what, cut := range map[string]json.RawMessage{"a changed message": forged, "an unsigned message": unsigned} {
		if err := b.forgetDelivered(cut); err == nil || !strings.Contains(err.Error(), "BORGO_REALTIME_BUS_KEY") {
			t.Fatalf("%s: %v", what, err)
		}
	}
	if gen("room:1") != 1 || gen("room:2") != 0 {
		t.Fatal("a message that was refused cut a topic")
	}
	if err := b.forgetDelivered(signed); err != nil || gen("room:2") != 1 {
		t.Fatalf("the signed message: %v", err)
	}
	// another key
	t.Setenv("BORGO_REALTIME_BUS_KEY", strings.Repeat("j", 32))
	if err := b.forgetDelivered(signed); err == nil {
		t.Fatal("a message signed with another key was taken")
	}
	// and a key too short to be one refuses the boot
	t.Setenv("BORGO_REALTIME_BUS_KEY", "short")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "[BORGO_E2105]") {
		t.Fatalf("CheckEnv let a key of 5 bytes through: %v", err)
	}
}

// N4 of the second security review: the function ForgetFor is given is the
// app's, kept for a day, and asked on the goroutine of a handshake that was
// already answered 101. One that panics for some sessions - a nil a field
// away - left that socket answered and never served, at every dial, for a
// day. A panic is caught: it counts as "yes, this session's tokens ended",
// which costs that reader a refetch and lets nobody resume who should not,
// and it is said once. And nobody is asked who presents no token
func TestAForgetForThatPanicsEndsTheTokenAndServesTheSocket(t *testing.T) {
	resetTopicChecks(t)
	resetForgetFors(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	as := func(query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+ada.Name+"="+ada.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	hub.Publish("tick", 1)
	a := as("topics=feed&resume=0")
	word := a.joined("feed")
	a.conn.Close()
	s := openHub(t, hub, "", ada)
	id := s.blocks(1)[0].id
	s.close()
	waitFor(t, func() bool { relay.mu.Lock(); defer relay.mu.Unlock(); return len(relay.members) == 0 }, "the socket to leave")

	var logged bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(prev) })
	var asked atomic.Int32
	var org *testSession
	ForgetFor(func(s testSession) bool {
		asked.Add(1)
		return s.User == org.User
	})
	if asked.Load() != 0 {
		t.Fatalf("asked %d times with no socket open", asked.Load())
	}
	pushN(t, relay, "feed", 1)
	// a first join presents no token: nobody is asked, and it is served
	first := as("topics=feed&resume=0")
	first.joined("feed")
	first.conn.Close()
	if asked.Load() != 0 {
		t.Fatalf("a handshake with no token asked the app's function %d times", asked.Load())
	}
	// with a token: the panic is the answer "ended", and the socket is served
	for i := 0; i < 2; i++ {
		back := as("topics=feed&resume=" + at(1, word))
		if got := back.joined("feed"); got.Recovered {
			t.Fatalf("a token was honoured over a function that panicked: %+v", got)
		}
		pushN(t, relay, "feed", 1)
		if got := seqs(t, "feed", []string{back.nextEvent(time.Second)}); len(got) != 1 {
			t.Fatal("the socket was not served")
		}
		back.conn.Close()
	}
	if got := openHub(t, hub, id, ada).settled(1); resets(got) != 1 {
		t.Fatalf("the hub, over a function that panicked: %+v", got)
	}
	if asked.Load() < 3 {
		t.Fatalf("asked %d times", asked.Load())
	}
	if n := strings.Count(logged.String(), "borgo.ForgetFor"); n != 1 {
		t.Fatalf("said %d times: %s", n, logged.String())
	}
}

// N6 of the second security review: a reader's mark that came over the bus
// ended the tokens given so far and left the reader's sockets on this
// instance open - reading on, and twelve hours later given a fresh token of
// after the mark. Let back in within For, the reader resumed here and was
// replayed what was said while out. A delivered mark closes the reader's
// sockets on the instance it reaches, and sends back a handshake of that
// reader that was being judged: each comes back through CanSubscribe
func TestADeliveredMarkClosesTheReadersSocketsHere(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "room:*")
	entered := make(chan string, 8)
	var gate atomic.Pointer[chan struct{}]
	CanSubscribe(func(_ *http.Request, topic string) bool {
		if hold := gate.Load(); hold != nil && topic == "room:held" {
			entered <- topic
			<-*hold
		}
		return true
	})
	a, baseA := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	b, baseB := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, a)
	var bus []json.RawMessage
	FanOutForget(func(cut json.RawMessage) error {
		bus = append(bus, cut)
		return nil
	})
	t.Cleanup(func() { FanOutForget(nil) })
	as := func(base string, cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	for _, relay := range []*wsRelay{a, b} {
		pushN(t, relay, "room:7", 1)
		pushN(t, relay, "room:held", 1)
	}
	eve, ada := setAndExtract(t, testSession{User: "eve"}, time.Hour), setAndExtract(t, testSession{User: "ada"}, time.Hour)
	onA := as(baseA, eve, "topics=room:7&resume=0")
	onA.joined("room:7")
	onB := as(baseB, eve, "topics=room:7&resume=0")
	onB.joined("room:7")
	adaB := as(baseB, ada, "topics=room:7&resume=0")
	adaB.joined("room:7")
	onA.frames(quiet)
	onB.frames(quiet)
	adaB.frames(quiet)
	// the app removes eve through instance a, and the bus is slow
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "eve" }); n != 1 || len(bus) != 1 {
		t.Fatalf("a closed %d and handed the bus %d messages", n, len(bus))
	}
	onA.closed(wsCloseTryAgainLater, "dial again", time.Second)
	// meanwhile eve has one more handshake on b, still being judged
	release := make(chan struct{})
	gate.Store(&release)
	flight := make(chan *wsPeer, 1)
	go func() { flight <- as(baseB, eve, "topics=room:held&resume=0") }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("the handshake never reached its check")
	}
	if err := b.forgetDelivered(bus[0]); err != nil {
		t.Fatal(err)
	}
	onB.closed(wsCloseTryAgainLater, "dial again", time.Second)
	close(release)
	select {
	case p := <-flight:
		p.closed(wsCloseTryAgainLater, "dial again", time.Second)
	case <-time.After(3 * time.Second):
		t.Fatal("the handshake never finished")
	}
	// nobody else on b is touched: not closed, and still sent what comes
	pushN(t, b, "room:7", 1)
	if got := seqs(t, "room:7", []string{adaB.nextEvent(time.Second)}); fmt.Sprint(got) != "[2]" {
		t.Fatalf("another reader on b read %v", got)
	}
	b.mu.Lock()
	left := len(b.members)
	b.mu.Unlock()
	if left != 1 {
		t.Fatalf("%d sockets are left on b", left)
	}
}

// readerKeyed declares how a test's sessions name their account, for the test
func readerKeyed(t *testing.T, key func(testSession) string) {
	t.Helper()
	prev := readerKey.Swap(nil)
	t.Cleanup(func() { readerKey.Store(prev) })
	ReaderKey(key)
}

// N2 of the second security review: ForgetFor keeps a function, which can be
// neither compared nor sent - two calls for one user were two of the 256
// remembered, the 257th ended every token of the process, and each instance
// had to be called. An app that says once how a session names its account
// revokes by name: ForgetReaders ends every token of the accounts named, on
// every device and every instance, closes their sockets and their streams,
// and a name is one entry however often it is revoked
func TestForgetReadersEndsAnAccountOnEveryDeviceAndInstance(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	readerKeyed(t, func(s testSession) string { return s.User })
	a, baseA := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	b, baseB := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, a)
	var bus []json.RawMessage
	FanOutForget(func(cut json.RawMessage) error {
		bus = append(bus, cut)
		return b.forgetDelivered(cut)
	})
	t.Cleanup(func() { FanOutForget(nil) })
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	as := func(base string, cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, a, "feed", 1)
	pushN(t, b, "feed", 1)
	hub.Publish("tick", 1)
	phone := setAndExtract(t, testSession{User: "eve", Role: "phone"}, time.Hour)
	laptop := setAndExtract(t, testSession{User: "eve", Role: "laptop"}, time.Hour)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	// eve's phone was given a token by a and is in a pocket; her laptop holds
	// a socket on b, and a stream of the hub
	p := as(baseA, phone, "topics=feed&resume=0")
	phoneWord := p.joined("feed")
	p.conn.Close()
	q := as(baseA, ada, "topics=feed&resume=0")
	adaWord := q.joined("feed")
	q.conn.Close()
	onB := as(baseB, laptop, "topics=feed&resume=0")
	onB.joined("feed")
	adaB := as(baseB, ada, "topics=feed&resume=0")
	adaB.joined("feed")
	onB.frames(quiet)
	adaB.frames(quiet)
	eveStream, adaStream := openHub(t, hub, "", laptop), openHub(t, hub, "", ada)
	eveID := eveStream.blocks(1)[0].id
	adaStream.blocks(1)

	cut, widened := keepStats.cut.Load(), keepStats.widened.Load()
	if err := ForgetReaders("eve"); err != nil {
		t.Fatal(err)
	}
	// what crossed names an account by a hash, and nothing else
	if len(bus) != 1 || !strings.Contains(string(bus[0]), `"keys":["`) || strings.Contains(string(bus[0]), "eve") {
		t.Fatalf("the bus was handed %s", bus)
	}
	// her socket on the other instance, and her stream
	onB.closed(wsCloseTryAgainLater, "dial again", time.Second)
	select {
	case <-eveStream.served:
	case <-time.After(streamDeadline):
		t.Fatal("her stream of the hub was not ended")
	}
	pushN(t, a, "feed", 1)
	pushN(t, b, "feed", 1)
	hub.Publish("tick", 2)
	// her phone, on the session and the instance the call never saw a socket of
	back := as(baseA, phone, "topics=feed&resume="+at(1, phoneWord))
	if got := back.joined("feed"); got.Recovered {
		t.Fatalf("the account's other device resumed: %+v", got)
	}
	back.conn.Close()
	if got := openHub(t, hub, eveID, laptop).settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
		t.Fatalf("the hub, to the account: %+v", got)
	}
	// nobody else: ada's socket and stream are open and fed, and her token is good
	if got := seqs(t, "feed", []string{adaB.nextEvent(time.Second)}); fmt.Sprint(got) != "[2]" {
		t.Fatalf("another reader's socket read %v", got)
	}
	if got := adaStream.blocks(2); fmt.Sprint(eventSeqs(t, got)) != "[2]" {
		t.Fatalf("another reader's stream: %+v", got)
	}
	other := as(baseA, ada, "topics=feed&resume="+at(1, adaWord))
	if got := other.joined("feed"); !got.Recovered {
		t.Fatalf("another reader was told %+v", got)
	}
	other.conn.Close()
	// a name is one entry, however often it is revoked: 300 calls end nothing more
	for i := 0; i < 300; i++ {
		if err := ForgetReaders("eve"); err != nil {
			t.Fatal(err)
		}
	}
	for _, relay := range []*wsRelay{a, b} {
		relay.mu.Lock()
		marked, entries := len(relay.keeper.revoked), len(relay.keeper.revocations)
		relay.mu.Unlock()
		if marked != 1 || entries > 66 {
			t.Fatalf("one account revoked 301 times is %d marks and %d entries", marked, entries)
		}
	}
	if c, w := keepStats.cut.Load()-cut, keepStats.widened.Load()-widened; c != 1 || w != 0 {
		t.Fatalf("%d resumes cut, %d revocations widened", c, w)
	}
	later := as(baseA, ada, "topics=feed&resume="+at(1, adaWord))
	if got := later.joined("feed"); !got.Recovered {
		t.Fatalf("after 300 more calls another reader was told %+v", got)
	}
	later.conn.Close()
}

// With a key declared a Disconnect marks the account, not the session it
// found a socket of: the same person's other device holds no token either
func TestADisconnectMarksTheAccountWhereAKeyIsDeclared(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	readerKeyed(t, func(s testSession) string { return s.User })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	pushN(t, relay, "feed", 1)
	phone := setAndExtract(t, testSession{User: "eve", Role: "phone"}, time.Hour)
	laptop := setAndExtract(t, testSession{User: "eve", Role: "laptop"}, time.Hour)
	p := as(phone, "topics=feed&resume=0")
	word := p.joined("feed")
	p.conn.Close()
	as(laptop, "topics=feed&resume=0").joined("feed")
	if n := Disconnect(func(s testSession, _ []string) bool { return s.Role == "laptop" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	pushN(t, relay, "feed", 1)
	back := as(phone, "topics=feed&resume="+at(1, word))
	if got := back.joined("feed"); got.Recovered {
		t.Fatalf("the account's other session resumed: %+v", got)
	}
	back.conn.Close()
}

// Past the bound of readers a name has no topics to cut in its place: every
// token given so far ends, which is wider and never narrower, and is counted
func TestPastTheBoundForgetReadersEndsEveryToken(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	readerKeyed(t, func(s testSession) string { return s.User })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false; r.keeper.mostRevoked = 2 })
	withProcessRelay(t, relay)
	pushN(t, relay, "feed", 1)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	as := func(query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+ada.Name+"="+ada.Value+"\r\n"))
	}
	p := as("topics=feed&resume=0")
	word := p.joined("feed")
	p.conn.Close()
	widened := keepStats.widened.Load()
	ForgetReaders("u1", "u2")
	q := as("topics=feed&resume=" + at(1, word))
	if got := q.joined("feed"); !got.Recovered || keepStats.widened.Load() != widened {
		t.Fatalf("within the bound: %+v", got)
	}
	q.conn.Close()
	ForgetReaders("u3")
	if got := keepStats.widened.Load() - widened; got != 1 {
		t.Fatalf("%d widenings counted", got)
	}
	relay.mu.Lock()
	gen, held := relay.keeper.kept["feed"].gen, relay.keeper.kept["feed"].n
	relay.mu.Unlock()
	if gen != 0 || held != 1 {
		t.Fatal("a history was cut for a name that holds no topic")
	}
	r := as("topics=feed&resume=" + at(1, word))
	got := r.joined("feed")
	if got.Recovered {
		t.Fatalf("past the bound a token of before was honoured: %+v", got)
	}
	r.conn.Close()
	// and one given since is good
	pushN(t, relay, "feed", 1)
	s := as("topics=feed&resume=" + at(1, got))
	if again := s.joined("feed"); !again.Recovered {
		t.Fatalf("a token given after: %+v", again)
	}
	s.conn.Close()
}

// The function that names an account is the app's: one that panics for a
// session leaves that session with no resume - never with one a revocation
// of its account could not reach - and the socket is served
func TestAReaderKeyThatPanicsLetsNothingResume(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepOnly(t, "feed")
	CanSubscribe(admitAll)
	var broken atomic.Bool
	var nobody *testSession
	readerKeyed(t, func(s testSession) string {
		if broken.Load() {
			return nobody.User
		}
		return s.User
	})
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	withProcessRelay(t, relay)
	pushN(t, relay, "feed", 1)
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	as := func(query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+ada.Name+"="+ada.Value+"\r\n"))
	}
	p := as("topics=feed&resume=0")
	word := p.joined("feed")
	p.conn.Close()
	var logged bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(prev) })
	broken.Store(true)
	for i := 0; i < 2; i++ {
		back := as("topics=feed&resume=" + at(1, word))
		if got := back.joined("feed"); got.Recovered {
			t.Fatalf("a session whose account could not be named resumed: %+v", got)
		}
		pushN(t, relay, "feed", 1)
		if got := seqs(t, "feed", []string{back.nextEvent(time.Second)}); len(got) != 1 {
			t.Fatal("the socket was not served")
		}
		back.conn.Close()
	}
	if n := strings.Count(logged.String(), "borgo.ReaderKey"); n != 1 {
		t.Fatalf("said %d times: %s", n, logged.String())
	}
}

// N10 of the second security review: what a reader is replayed in a minute
// was counted for its session, and an account signs in as often as it likes
// - each session had a minute of its own. Where the app names accounts
// (ReaderKey), the minute is the account's
func TestTheReplayOfAMinuteIsTheAccountsWhereAKeyIsDeclared(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	keepWith(t, "room:*", KeepOptions{Events: 64, For: time.Minute, Bytes: keepMostBytes})
	CanSubscribe(admitAll)
	readerKeyed(t, func(s testSession) string { return s.User })
	relay, base := startRelay(t, func(r *wsRelay) { r.opts.dev = false })
	born(relay, "room:1")
	as := func(cookie *http.Cookie, query string) *wsPeer {
		return dialWSRaw(t, base, relayRequest(query, "http://app.test", "Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	}
	// one account, signed in thirty times; and somebody else
	var sessions []*http.Cookie
	var entries []string
	for i := 0; i < 31; i++ {
		who := testSession{User: "mallory", Role: fmt.Sprint("session ", i)}
		if i == 30 {
			who = testSession{User: "ada"}
		}
		cookie := setAndExtract(t, who, time.Hour)
		p := as(cookie, "topics=room:1&resume=0")
		sessions, entries = append(sessions, cookie), append(entries, at(0, p.joined("room:1")))
		p.conn.Close()
	}
	big := strings.Repeat("x", 100<<10)
	for j := 0; j < 4; j++ {
		if err := relay.publishEvent("room:1", "message", big); err != nil {
			t.Fatal(err)
		}
	}
	replayed := keepStats.replayedBytes.Load()
	recovered := 0
	for i := 0; i < 30; i++ {
		p := as(sessions[i], "topics=room:1&resume="+entries[i])
		if p.joined("room:1").Recovered {
			recovered++
		}
		p.conn.Close()
	}
	if got := keepStats.replayedBytes.Load() - replayed; recovered == 30 || got > replayAMinuteBytes {
		t.Fatalf("one account was replayed %d bytes over %d of its 30 sessions (a minute gives a reader %d)", got, recovered, replayAMinuteBytes)
	}
	p := as(sessions[30], "topics=room:1&resume="+entries[30])
	if !p.joined("room:1").Recovered {
		t.Fatal("another account pays for it")
	}
	p.conn.Close()
}
