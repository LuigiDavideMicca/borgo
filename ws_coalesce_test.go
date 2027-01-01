package borgo

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func resetCoalesce(t *testing.T) {
	t.Helper()
	prev := coalesceWindow.Swap(nil)
	t.Cleanup(func() { coalesceWindow.Store(prev) })
}

// frames reads data frames, counts left out, until quiet for the given time
func (p *wsPeer) frames(quiet time.Duration) []string {
	p.t.Helper()
	var out []string
	for {
		f, err := p.next(quiet)
		if err != nil {
			return out
		}
		if f.opcode == wsOpText && !strings.Contains(string(f.payload), `"event":"__count"`) {
			out = append(out, string(f.payload))
		}
	}
}

// framesOf is frames where n are on their way: those are waited for, however
// slow the machine, and what is quiet for the given time is what comes after
func (p *wsPeer) framesOf(n int, quiet time.Duration) []string {
	p.t.Helper()
	var out []string
	for len(out) < n {
		out = append(out, p.nextEvent(peerWait))
	}
	return append(out, p.frames(quiet)...)
}

func TestCoalesceIsRegisteredOnceAndNeverNil(t *testing.T) {
	resetCoalesce(t)
	mustPanic := func(what string, f func()) {
		defer func() {
			if recover() == nil {
				t.Errorf("%s did not panic", what)
			}
		}()
		f()
	}
	mustPanic("a nil window", func() { Coalesce(nil) })
	Coalesce(func(string, string) time.Duration { return 0 })
	mustPanic("a second window", func() { Coalesce(func(string, string) time.Duration { return 0 }) })
}

// the first event after a quiet spell goes at once, alone; what follows goes
// together at the end of the window: one frame for a socket that said it
// takes them, the same events in frames of their own for one that did not -
// a tab still running the client of the release before
func TestCoalescedEventsReachTheNewClientAndTheOldOne(t *testing.T) {
	resetTopicChecks(t)
	resetCoalesce(t)
	const window = coalesceMost
	Coalesce(func(topic, event string) time.Duration {
		if topic == "room" && event == "message" {
			return window
		}
		return 0
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	old := joinRelay(t, base, "topics=room")
	takes := joinRelay(t, base, "topics=room&batch=1")
	takes.awaitCount("room", 2, 2*time.Second)

	one := func(i int) string { return fmt.Sprintf(`{"topic":"room","event":"message","data":%d}`, i) }
	for i := range 4 {
		if err := Push("room", "message", i); err != nil {
			t.Fatal(err)
		}
	}
	for name, p := range map[string]*wsPeer{"old": old, "new": takes} {
		if got := p.nextEvent(peerWait); got != one(0) {
			t.Fatalf("the %s client's first event: %s", name, got)
		}
	}
	// read by both, and the window still runs with the rest in it
	relay.mu.Lock()
	waiting := 0
	if w := relay.windows["room"]; w != nil {
		waiting = len(w.waiting)
	}
	relay.mu.Unlock()
	if waiting != 3 {
		t.Fatalf("the first event was read with %d waiting in the window, want the other 3", waiting)
	}
	// the rest arrives together
	if got, want := takes.framesOf(1, 2*window), "["+one(1)+","+one(2)+","+one(3)+"]"; len(got) != 1 || got[0] != want {
		t.Errorf("the client that takes batches: %q\nwant one frame %s", got, want)
	}
	if got := old.framesOf(3, 2*window); strings.Join(got, "") != one(1)+one(2)+one(3) || len(got) != 3 {
		t.Errorf("the client of the release before: %q, want three frames", got)
	}
	// a single event waiting is the plain frame it always was, for both
	Push("room", "message", 4)
	Push("room", "message", 5)
	if got := takes.framesOf(2, 2*window); len(got) != 2 || got[0] != one(4) || got[1] != one(5) {
		t.Errorf("one event alone in its window: %q", got)
	}
	relay.mu.Lock()
	defer relay.mu.Unlock()
	if len(relay.windows) != 0 {
		t.Errorf("%d windows are kept for topics gone quiet", len(relay.windows))
	}
}

// an event with no window is not overtaken by the ones before it, nor made
// to wait for them
func TestAnEventWithNoWindowSendsWhatWaitsFirst(t *testing.T) {
	resetTopicChecks(t)
	resetCoalesce(t)
	Coalesce(func(_, event string) time.Duration {
		if event == "message" {
			return time.Minute // longer than a window may be: taken as the longest
		}
		return 0
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=room&batch=1")
	p.awaitCount("room", 1, 2*time.Second)
	start := time.Now()
	Push("room", "message", 1)
	Push("room", "message", 2)
	Push("room", "message", 3)
	// a browser's own publish goes through the same door
	p.publish(`{"topic":"room","event":"edited","data":2}`)
	want := []string{
		`{"topic":"room","event":"message","data":1}`,
		`[{"topic":"room","event":"message","data":2},{"topic":"room","event":"message","data":3}]`,
		`{"topic":"room","event":"edited","data":2}`,
	}
	for _, w := range want {
		if got := p.nextEvent(peerWait); got != w {
			t.Fatalf("got %s\nwant %s", got, w)
		}
	}
	// the window of the first ends a second after it
	if took := time.Since(start); took >= coalesceMost {
		t.Fatalf("an event with no window was read %v after the first push: it waited for the window", took)
	}
	Push("room", "message", 4)
	if got := p.nextEvent(coalesceMost + time.Second); got != `{"topic":"room","event":"message","data":4}` {
		t.Fatalf("after the longest window: %s", got)
	}
}

// a batch is for the sockets holding the topic when it goes out: one a
// Disconnect took away hears nothing of what was said before it
func TestADisconnectedSocketHearsNoWaitingEvent(t *testing.T) {
	resetTopicChecks(t)
	resetCoalesce(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	CanSubscribe(admitAll)
	Coalesce(func(string, string) time.Duration { return 300 * time.Millisecond })
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	ada := sessionHandshake(t, base, "topics=room", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	bob.awaitCount("room", 2, 2*time.Second)
	Push("room", "e", 1)
	Push("room", "e", "after")
	Disconnect(func(s testSession, _ []string) bool { return s.User == "ada" })
	for {
		f := ada.nextData(2 * time.Second)
		if strings.Contains(string(f.payload), "after") {
			t.Fatal("a socket disconnected was sent what still waited")
		}
		if f.opcode == wsOpClose {
			break
		}
	}
	bob.nextEvent(2 * time.Second)
	if got := bob.nextEvent(2 * time.Second); !strings.Contains(got, "after") {
		t.Fatalf("bob heard %s", got)
	}
}

// a batch never grows past what one message may be
func TestABatchIsBounded(t *testing.T) {
	resetTopicChecks(t)
	resetCoalesce(t)
	Coalesce(func(string, string) time.Duration { return 200 * time.Millisecond })
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=room&batch=1")
	p.awaitCount("room", 1, 2*time.Second)
	const each, events = 200 << 10, 12
	pushed := make(chan error, 1)
	go func() {
		for i := range events {
			if err := Push("room", "e", strings.Repeat(string(rune('a'+i)), each)); err != nil {
				pushed <- fmt.Errorf("event %d: %w", i, err)
				return
			}
		}
		pushed <- nil
	}()
	seen := ""
	// one that is lost never comes, however long the wait; one that is late,
	// on a machine with other work, does. Where the rest stands is said
	waiting := time.AfterFunc(20*time.Second, func() {
		relay.mu.Lock()
		defer relay.mu.Unlock()
		held := 0
		if w := relay.windows["room"]; w != nil {
			held = len(w.waiting)
		}
		for c := range relay.topics["room"] {
			c.queueMu.Lock()
			t.Logf("after 20s: %d events wait in the window, %d frames (%d bytes) are queued or being written, ended: %v", held, c.pending, c.queued, c.ended())
			c.queueMu.Unlock()
		}
	})
	defer waiting.Stop()
	for len(seen) < events {
		payload := p.nextEvent(30 * time.Second)
		if len(payload) > wsMaxMessage {
			t.Fatalf("a frame of %d bytes", len(payload))
		}
		if payload[0] != '[' {
			payload = "[" + payload + "]"
		}
		var list []struct{ Data string }
		if err := json.Unmarshal([]byte(payload), &list); err != nil {
			t.Fatal(err)
		}
		for _, e := range list {
			seen += e.Data[:1]
		}
	}
	if err := <-pushed; err != nil {
		t.Fatal(err)
	}
	if seen != "abcdefghijkl" {
		t.Errorf("the order is %s", seen)
	}
}

func TestASocketLeavesOneTopicAndKeepsTheOthers(t *testing.T) {
	resetTopicChecks(t)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=a,b,a")
	q := joinRelay(t, base, "topics=a,b")
	q.awaitCount("a", 2, 2*time.Second)
	if n := SubscriberCount("a"); n != 2 {
		t.Errorf("a has %d sockets, want 2", n)
	}

	// an event of that name on a held topic is the event it always was
	p.publish(`{"topic":"b","event":"x","leave":"b"}`)
	if got := q.nextEvent(2 * time.Second); got != `{"topic":"b","event":"x"}` {
		t.Fatalf("got %s", got)
	}
	p.publish(`{"leave":"never held"}`)
	p.publish(`{"leave":"a"}`)
	q.awaitCount("a", 1, 2*time.Second)
	if n := SubscriberCount("a"); n != 1 {
		t.Errorf("a has %d sockets after one left, want 1", n)
	}
	// it publishes to a no more, and hears nothing of it
	p.publish(`{"topic":"a","event":"late"}`)
	Push("a", "only-q", 1)
	Push("b", "both", 1)
	if got := q.nextEvent(2 * time.Second); got != `{"topic":"a","event":"only-q","data":1}` {
		t.Fatalf("a socket published to a topic it left: %s", got)
	}
	p.nextEvent(2 * time.Second) // its own x
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"b","event":"both","data":1}` {
		t.Fatalf("after leaving a: %s", got)
	}
	// with nothing left to hold the socket means nothing
	p.publish(`{"leave":"b"}`)
	p.closedAfterCounts(wsCloseNormal)
	if n := SubscriberCount("nobody"); n != 0 {
		t.Errorf("a topic nobody holds has %d", n)
	}
}

func TestPushEachEncodesOnceAndTellsEveryTopic(t *testing.T) {
	openRegistries(t)
	resetTopicChecks(t)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=user:1")
	q := joinRelay(t, base, "topics=user:2")
	q.awaitCount("user:2", 1, 2*time.Second)
	p.awaitCount("user:1", 1, 2*time.Second)

	data := &countedJSON{}
	topics := []string{"user:1", "user:2"}
	for i := range 100 {
		topics = append(topics, fmt.Sprintf("user:away%d", i))
	}
	if err := PushEach(topics, "activity", data); err != nil {
		t.Fatal(err)
	}
	if data.calls != 1 {
		t.Errorf("the data was encoded %d times for %d topics", data.calls, len(topics))
	}
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"user:1","event":"activity","data":{"n":1}}` {
		t.Errorf("user:1 heard %s", got)
	}
	if got := q.nextEvent(2 * time.Second); got != `{"topic":"user:2","event":"activity","data":{"n":1}}` {
		t.Errorf("user:2 heard %s", got)
	}
	// all or nothing: one topic nobody can hold, and none is told
	if err := PushEach([]string{"user:1", "a,b"}, "activity", 1); err == nil {
		t.Error("a topic with a comma was taken")
	}
	if err := PushEach([]string{"user:1"}, wsCountEvent, 1); err == nil {
		t.Error("the relay's own event was taken")
	}
	if err := PushEach([]string{"user:1"}, "e", make(chan int)); err == nil {
		t.Error("data that does not encode was taken")
	}
	if err := PushEach(nil, "e", 1); err != nil {
		t.Errorf("no topics: %v", err)
	}
	Push("user:1", "marker", 0)
	if got := p.nextEvent(2 * time.Second); !strings.Contains(got, "marker") {
		t.Errorf("a refused PushEach was half sent: %s", got)
	}

	// behind a bus every topic crosses it, held here or not: another
	// instance may hold it
	var crossed []string
	FanOut(func(topic, event string, data json.RawMessage) error {
		if topic == "user:down" {
			return fmt.Errorf("the bus is down")
		}
		crossed = append(crossed, topic+" "+event+" "+string(data))
		return nil
	})
	t.Cleanup(func() { FanOut(nil) })
	data.calls = 0
	if err := PushEach([]string{"user:1", "user:elsewhere"}, "activity", data); err != nil {
		t.Fatal(err)
	}
	if data.calls != 1 || strings.Join(crossed, ";") != `user:1 activity {"n":1};user:elsewhere activity {"n":1}` {
		t.Errorf("%d encodings, on the bus: %q", data.calls, crossed)
	}
	if err := PushEach([]string{"user:down", "user:1"}, "activity", 1); err == nil || !strings.Contains(err.Error(), "the bus is down") {
		t.Errorf("a bus that failed: %v", err)
	}
	// the size is judged with the envelope of the longest name
	FanOut(nil)
	fits := strings.Repeat("e", wsMaxMessage-len(`{"topic":"a","event":"e","data":""}`))
	if err := PushEach([]string{"a"}, "e", fits); err != nil {
		t.Errorf("the largest event of topic a: %v", err)
	}
	if err := PushEach([]string{"a", "longer"}, "e", fits); err == nil {
		t.Error("an event over the limit on the longer topic was taken")
	}
}

type countedJSON struct{ calls int }

func (c *countedJSON) MarshalJSON() ([]byte, error) {
	c.calls++
	return []byte(`{"n":1}`), nil
}

func TestSubscriberCountAndPushEachWithNoRelay(t *testing.T) {
	withProcessRelay(t, nil)
	if n := SubscriberCount("a"); n != 0 {
		t.Errorf("%d", n)
	}
	if err := PushEach([]string{"a"}, "e", 1); err == nil || !strings.Contains(err.Error(), "no relay") {
		t.Errorf("%v", err)
	}
}
