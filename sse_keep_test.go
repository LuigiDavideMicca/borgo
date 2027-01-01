package borgo

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type sseBlock struct{ id, event, data string }

// sseBlocks is what a browser would make of the body: one block for each
// blank line, comments left out
func sseBlocks(body string) []sseBlock {
	var out []sseBlock
	for _, raw := range strings.Split(body, "\n\n") {
		var b sseBlock
		for _, line := range strings.Split(raw, "\n") {
			if v, ok := strings.CutPrefix(line, "id: "); ok {
				b.id = v
			} else if v, ok := strings.CutPrefix(line, "event: "); ok {
				b.event = v
			} else if v, ok := strings.CutPrefix(line, "data: "); ok {
				b.data = v
			}
		}
		if b != (sseBlock{}) {
			out = append(out, b)
		}
	}
	return out
}

type hubReader struct {
	t      *testing.T
	client *slowClient
	cancel context.CancelFunc
	served chan struct{}
}

// openHub is one stream of the hub, as a browser that came with this
// Last-Event-ID and this cookie
func openHub(t *testing.T, hub *SSEHub, lastID string, cookie *http.Cookie) *hubReader {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	r := httptest.NewRequest(http.MethodGet, "/api/events", nil).WithContext(ctx)
	if lastID != "" {
		r.Header["Last-Event-Id"] = []string{lastID}
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	reader := &hubReader{t: t, client: newSlowClient(), cancel: cancel, served: make(chan struct{})}
	before := hub.Subscribers()
	go func() {
		defer close(reader.served)
		hub.ServeHTTP(reader.client, r)
	}()
	deadline := time.Now().Add(streamDeadline)
	for hub.Subscribers() <= before && len(sseBlocks(reader.client.received())) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the stream never opened")
		}
		time.Sleep(time.Millisecond)
	}
	t.Cleanup(reader.close)
	return reader
}

func (h *hubReader) close() {
	h.cancel()
	select {
	case <-h.served:
	case <-time.After(streamDeadline):
		h.t.Fatal("the hub handler never returned")
	}
}

// blocks waits until the stream has said n blocks, and returns them
func (h *hubReader) blocks(n int) []sseBlock {
	h.t.Helper()
	deadline := time.Now().Add(streamDeadline)
	for {
		got := sseBlocks(h.client.received())
		if len(got) >= n {
			return got
		}
		if time.Now().After(deadline) {
			h.t.Fatalf("the stream said %d blocks, want %d: %+v", len(got), n, got)
		}
		time.Sleep(time.Millisecond)
	}
}

// settled is every block once nothing more comes for a moment. The n it is
// to have are waited for first: a stream that has not begun is quiet too
func (h *hubReader) settled(n int) []sseBlock {
	h.t.Helper()
	h.blocks(n)
	last := -1
	for {
		got := sseBlocks(h.client.received())
		if len(got) == last {
			return got
		}
		last = len(got)
		time.Sleep(60 * time.Millisecond)
	}
}

func idSeq(t *testing.T, id string) uint64 {
	t.Helper()
	parts := strings.Split(id, ".")
	if len(parts) != 6 {
		t.Fatalf("the id %q is not six parts", id)
	}
	n, ok := positionNumber(parts[1])
	if !ok {
		t.Fatalf("the id %q has no position", id)
	}
	return n
}

func eventSeqs(t *testing.T, blocks []sseBlock) []uint64 {
	t.Helper()
	var out []uint64
	for _, b := range blocks {
		if b.event != "" && b.event != sseResetEvent {
			out = append(out, idSeq(t, b.id))
		}
	}
	return out
}

func resets(blocks []sseBlock) int {
	n := 0
	for _, b := range blocks {
		if b.event == sseResetEvent {
			n++
		}
	}
	return n
}

func keptHub(opts KeepOptions) *SSEHub {
	hub := NewSSEHub()
	hub.Keep(opts)
	return hub
}

// A hub nothing keeps writes what it wrote: no id on any frame, and a
// Last-Event-ID it is sent is not read
func TestAHubThatIsNotKeptWritesNoID(t *testing.T) {
	hub := NewSSEHub()
	r := openHub(t, hub, "anything.1.0.0.9999999999.AAAA", nil)
	waitSubscribers(t, hub, 1)
	hub.Publish("tick", 1)
	deadline := time.Now().Add(streamDeadline)
	for !strings.Contains(r.client.received(), "event: tick") {
		if time.Now().After(deadline) {
			t.Fatal("no event")
		}
		time.Sleep(time.Millisecond)
	}
	if got, want := r.client.received(), ":ok\n\nevent: tick\ndata: 1\n\n"; got != want {
		t.Fatalf("an unkept hub wrote %q, want %q", got, want)
	}
}

// A kept hub says where the stream stands before any event - an id with no
// event, which a browser keeps and fires nothing for - and numbers every
// event after it. A stream that comes back with the last id it was given is
// sent exactly what it missed, in order, before anything live, and no reset
func TestAKeptHubReplaysFromLastEventID(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	a := openHub(t, hub, "", nil)
	first := a.blocks(1)[0]
	if first.event != "" || first.data != "" || idSeq(t, first.id) != 0 {
		t.Fatalf("the first word was %+v", first)
	}
	for i := 0; i < 3; i++ {
		hub.Publish("tick", i)
	}
	got := a.blocks(4)
	if fmt.Sprint(eventSeqs(t, got)) != "[1 2 3]" || got[3].data != "2" {
		t.Fatalf("read %+v", got)
	}
	last := got[2].id // the browser saw two of the three
	a.close()
	for i := 3; i < 6; i++ {
		hub.Publish("tick", i)
	}
	recovered := keepStats.sseRecovered.Load()
	b := openHub(t, hub, last, nil)
	hub.Publish("tick", 6)
	back := b.blocks(6)
	if resets(back) != 0 {
		t.Fatalf("a stream that recovered was told to reset: %+v", back)
	}
	if back[0].event != "" || idSeq(t, back[0].id) != 2 {
		t.Fatalf("the first word of a resume was %+v", back[0])
	}
	if fmt.Sprint(eventSeqs(t, back)) != "[3 4 5 6 7]" || back[1].data != "2" || back[5].data != "6" {
		t.Fatalf("resumed to %+v", back)
	}
	if keepStats.sseRecovered.Load() != recovered+1 {
		t.Fatal("not counted")
	}
	// an id is letters, digits, dots, - and _: nothing a header or a line of
	// the stream could be broken with
	for _, block := range back {
		for _, c := range block.id {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '-' || c == '_') {
				t.Fatalf("the id %q", block.id)
			}
		}
	}
}

// whole or not at all: one event more than the hub holds, and the stream is
// told to reset - one event of that name - and sent nothing of the gap
func TestAKeptHubResetsAStreamItCannotRecover(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 4, For: time.Minute})
	a := openHub(t, hub, "", nil)
	at0 := a.blocks(1)[0].id
	hub.Publish("tick", 0)
	at1 := a.blocks(2)[1].id
	a.close()
	for i := 1; i < 5; i++ {
		hub.Publish("tick", i)
	}
	reset := keepStats.sseReset.Load()
	b := openHub(t, hub, at0, nil)
	got := b.settled(1)
	if len(got) != 1 || got[0].event != sseResetEvent || idSeq(t, got[0].id) != 5 {
		t.Fatalf("a gap too long was answered %+v", got)
	}
	if keepStats.sseReset.Load() != reset+1 {
		t.Fatal("not counted")
	}
	// and exactly as much as it holds is
	c := openHub(t, hub, at1, nil)
	if got := c.settled(5); resets(got) != 0 || fmt.Sprint(eventSeqs(t, got)) != "[2 3 4 5]" {
		t.Fatalf("got %+v", got)
	}
	hub.Publish("tick", 5)
	if got := b.blocks(2); fmt.Sprint(eventSeqs(t, got)) != "[6]" {
		t.Fatalf("after a reset: %+v", got)
	}
}

// attacks 1, 2 and 7 on a hub. The id is the client's to write: a new member
// naming position 0, its own id with an earlier number, an id of another
// session, of another hub, of a socket's token, an expired one, one with a
// newline or a NUL, a megabyte of it. Each is a reset and nothing of the
// history, and nothing of what was sent comes back in the stream
func TestAKeptHubNeverReplaysWhatAStreamWasNotAdmittedTo(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	other := keptHub(KeepOptions{Events: 16, For: time.Minute})
	for i := 0; i < 5; i++ {
		hub.Publish("secret", "before")
		other.Publish("tick", i)
	}
	ada := setAndExtract(t, testSession{User: "ada"}, time.Hour)
	eve := setAndExtract(t, testSession{User: "eve"}, time.Hour)
	mine := openHub(t, hub, "", eve).blocks(1)[0].id
	adas := openHub(t, hub, "", ada).blocks(1)[0].id
	theirs := openHub(t, other, "", eve).blocks(1)[0].id
	if idSeq(t, mine) != 5 {
		t.Fatalf("eve joined at %q", mine)
	}
	parts := strings.Split(mine, ".")
	epoch := parts[0]
	moved := func(seq, admitted string) string {
		p := strings.Split(mine, ".")
		p[1], p[3] = seq, admitted
		return strings.Join(p, ".")
	}
	hub.mu.Lock()
	gen := hub.kept.gen
	hub.mu.Unlock()
	who := resumeIdentity(nil, false, "", false)
	asSocket := "0." + strings.TrimPrefix(resumeToken(resumeKey(), "ws", "", epoch, gen, 0, time.Now(), who), "1."+epoch+".")
	expired := strings.TrimPrefix(resumeToken(resumeKey(), "sse", "", epoch, gen, 0, time.Now().Add(-resumeTokenLife-time.Minute), who), "1."+epoch+".")
	live := strings.TrimPrefix(resumeToken(resumeKey(), "sse", "", epoch, gen, 0, time.Now(), who), "1."+epoch+".")
	for what, id := range map[string]string{
		"position 0, no word":           epoch + ".0",
		"position 0, a made-up word":    epoch + ".0.0.0.9999999999.AAAAAAAAAAAAAAAAAAAAAA",
		"its own id, an earlier number": moved("0", parts[3]),
		"its own id, admission moved":   moved("0", "0"),
		"its own id, number 4":          moved("4", parts[3]),
		"a number not yet given":        moved("99", parts[3]),
		"another session's id":          strings.Replace(adas, ".5.", ".0.", 1),
		"another hub's id":              theirs,
		"another hub's id, this epoch":  epoch + strings.TrimPrefix(theirs, strings.Split(theirs, ".")[0]),
		"a socket's token":              epoch + "." + asSocket,
		"an expired id":                 epoch + ".0." + expired,
		"a newline":                     mine + "\nevent: injected",
		"a NUL":                         "\x00" + mine,
		"not an id":                     "x",
		"dots":                          ".....",
		"a megabyte":                    strings.Repeat("9", 1<<20),
		"2^64-1":                        moved("18446744073709551615", parts[3]),
		"negative":                      moved("-1", parts[3]),
	} {
		cookie := eve
		if strings.Contains(what, "socket") || strings.Contains(what, "expired") {
			cookie = nil
		}
		r := openHub(t, hub, id, cookie)
		got := r.settled(1)
		if len(got) != 1 || got[0].event != sseResetEvent {
			t.Fatalf("%s: answered %+v", what, got)
		}
		body := r.client.received()
		if strings.Contains(body, "before") || strings.Contains(body, "injected") || strings.Contains(body, "999999999999") {
			t.Fatalf("%s: the stream said %q", what, body)
		}
		r.close()
	}
	// the tests above prove something only if a word made as the hub makes
	// them is honoured, and eve's own id is
	if got := openHub(t, hub, epoch+".0."+live, nil).settled(6); resets(got) != 0 || len(eventSeqs(t, got)) != 5 {
		t.Fatalf("a word made as the hub makes them: %+v", got)
	}
	hub.Publish("tick", "after")
	if got := openHub(t, hub, mine, eve).settled(2); resets(got) != 0 || fmt.Sprint(eventSeqs(t, got)) != "[6]" {
		t.Fatalf("eve's own id: %+v", got)
	}
	// signed out, the id she was given is nobody's
	if got := openHub(t, hub, mine, nil).settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
		t.Fatalf("eve's id with no session: %+v", got)
	}
}

// Forget on a hub is the cut: what it held is let go of, and no id given
// before is honoured - the position the cut was made at included
func TestForgetCutsAHub(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	a := openHub(t, hub, "", nil)
	hub.Publish("tick", 1)
	hub.Publish("tick", 2)
	got := a.blocks(3)
	at1, at2 := got[1].id, got[2].id
	a.close()
	hub.Forget()
	hub.Publish("tick", 3)
	for _, id := range []string{at1, at2} {
		r := openHub(t, hub, id, nil)
		if got := r.settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
			t.Fatalf("across a Forget: %+v", got)
		}
	}
	b := openHub(t, hub, "", nil)
	fresh := b.blocks(1)[0].id
	b.close()
	hub.Publish("tick", 4)
	if got := openHub(t, hub, fresh, nil).settled(2); resets(got) != 0 || fmt.Sprint(eventSeqs(t, got)) != "[4]" {
		t.Fatalf("an id given after the Forget: %+v", got)
	}
}

// A stream that does not keep up is not skipped past in silence, as an
// unkept hub's is: it reads on from where it stopped while the hub still
// holds it, and when it no longer does it is told to reset, once, and goes on
// from the present. The publisher never waits for it
func TestAKeptHubTellsASlowStreamItFellBehind(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 4, For: time.Minute})
	r := openHub(t, hub, "", nil)
	r.blocks(1)
	r.client.wedged.Store(true)
	publishNow(t, hub, "tick", 0)
	select {
	case <-r.client.entered:
	case <-time.After(streamDeadline):
		t.Fatal("the handler never reached a write")
	}
	for i := 1; i <= 40; i++ {
		publishNow(t, hub, "tick", i)
	}
	close(r.client.gate)
	deadline := time.Now().Add(streamDeadline)
	for !strings.Contains(r.client.received(), "event: "+sseResetEvent) {
		if time.Now().After(deadline) {
			t.Fatalf("the stream was never told: %+v", sseBlocks(r.client.received()))
		}
		time.Sleep(time.Millisecond)
	}
	publishNow(t, hub, "last", 0)
	for !strings.Contains(r.client.received(), "event: last\n") {
		if time.Now().After(deadline) {
			t.Fatalf("nothing more reached the stream: %+v", sseBlocks(r.client.received()))
		}
		time.Sleep(time.Millisecond)
	}
	got := sseBlocks(r.client.received())
	if resets(got) != 1 {
		t.Fatalf("a stream 40 events behind a hub of 4 was told to reset %d times: %+v", resets(got), got)
	}
	seqs := eventSeqs(t, got)
	if seqs[0] != 1 || seqs[len(seqs)-1] != 42 || len(seqs) > 6 {
		t.Fatalf("read %v", seqs)
	}
	// in order, and whole on each side of the one reset
	gaps := 0
	for i := 1; i < len(seqs); i++ {
		if seqs[i] <= seqs[i-1] {
			t.Fatalf("out of order: %v", seqs)
		}
		if seqs[i] != seqs[i-1]+1 {
			gaps++
		}
	}
	if gaps != 1 {
		t.Fatalf("%d gaps for one reset: %v", gaps, seqs)
	}
}

// what a hub keeps is bounded by Events, by Bytes - the latest event always
// stays, whatever its size - and by For
func TestWhatAHubKeepsIsBounded(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 100, For: time.Minute, Bytes: 4096})
	big := strings.Repeat("x", 900)
	for i := 0; i < 50; i++ {
		hub.Publish("tick", big)
	}
	hub.mu.Lock()
	n, bytes := hub.kept.n, hub.kept.bytes
	hub.mu.Unlock()
	if bytes > 4096 || n < 2 || n > 4 {
		t.Fatalf("%d events in %d bytes, over 4096", n, bytes)
	}
	hub.Publish("tick", strings.Repeat("y", 10_000))
	hub.mu.Lock()
	n = hub.kept.n
	hub.mu.Unlock()
	if n != 1 {
		t.Fatalf("after an event larger than the bound the hub holds %d", n)
	}

	brief := keptHub(KeepOptions{Events: 8, For: 40 * time.Millisecond})
	a := openHub(t, brief, "", nil)
	at0 := a.blocks(1)[0].id
	a.close()
	brief.Publish("tick", 1)
	deadline := time.Now().Add(streamDeadline)
	for {
		brief.mu.Lock()
		n, bytes := brief.kept.n, brief.kept.bytes
		brief.mu.Unlock()
		if n == 0 && bytes == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("an event outlived For with nobody asking")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := openHub(t, brief, at0, nil).settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
		t.Fatalf("an event older than For was replayed: %+v", got)
	}
}

// four goroutines publishing at once: a stream reads 1 to the last with none
// missing and none twice
func TestAKeptHubNumbersConcurrentPublishesWithoutAGap(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 4096, For: time.Minute})
	r := openHub(t, hub, "", nil)
	r.blocks(1)
	const writers, each = 4, 500
	var wg sync.WaitGroup
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < each; i++ {
				hub.Publish("tick", i)
			}
		}()
	}
	wg.Wait()
	got := r.blocks(1 + writers*each)
	if resets(got) != 0 {
		t.Fatal("reset")
	}
	for i, seq := range eventSeqs(t, got) {
		if seq != uint64(i+1) {
			t.Fatalf("read %d where %d was due", seq, i+1)
		}
	}
}

func TestHubKeepRefusesWhatCannotBeKept(t *testing.T) {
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
	for _, opts := range []KeepOptions{{}, {Events: 8}, {For: time.Minute}, {Events: keepMostEvents + 1, For: time.Minute}, {Events: 8, For: time.Minute, Bytes: -1}} {
		panics("BORGO_E2102", func() { NewSSEHub().Keep(opts) })
	}
	hub := keptHub(good)
	panics("BORGO_E2103", func() { hub.Keep(good) })
	late := NewSSEHub()
	late.Publish("tick", 1)
	panics("BORGO_E2103", func() { late.Keep(good) })
	served := NewSSEHub()
	openHub(t, served, "", nil)
	waitSubscribers(t, served, 1)
	panics("BORGO_E2103", func() { served.Keep(good) })
	// a hub of no constructor keeps as well
	var zero SSEHub
	zero.Keep(good)
	zero.Publish("tick", 1)
	zero.Forget()
	NewSSEHub().Forget()
}

// Subscribers and Close are what they were on a kept hub
func TestAKeptHubCountsAndCloses(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 8, For: time.Minute})
	a, b := openHub(t, hub, "", nil), openHub(t, hub, "", nil)
	waitSubscribers(t, hub, 2)
	hub.Close()
	if hub.Subscribers() != 0 {
		t.Fatal("a closed hub counts streams")
	}
	for _, r := range []*hubReader{a, b} {
		select {
		case <-r.served:
		case <-time.After(streamDeadline):
			t.Fatal("Close did not end a stream")
		}
	}
	hub.Publish("tick", 1)
	hub.mu.Lock()
	n := hub.kept.n
	hub.mu.Unlock()
	if n != 0 {
		t.Fatal("a closed hub keeps what is published")
	}
}

// L5 of the security review: Forget left the streams that were open as they
// were - told to reset, given a word of now, and sent every later event - so
// a reader who "stops being allowed the stream" went on reading it. Forget
// ends the open streams. An EventSource comes back by itself, through the
// route and whatever guards it, and is reset: the guard decides who reads on
func TestForgetEndsTheStreamsThatAreOpen(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	a, b := openHub(t, hub, "", nil), openHub(t, hub, "", nil)
	hub.Publish("tick", 1)
	last := a.blocks(2)[1].id
	b.blocks(2)
	hub.Forget()
	for _, r := range []*hubReader{a, b} {
		select {
		case <-r.served:
		case <-time.After(streamDeadline):
			t.Fatal("a stream open at the Forget was not ended")
		}
	}
	if n := hub.Subscribers(); n != 0 {
		t.Fatalf("%d streams are still counted", n)
	}
	hub.Publish("tick", 2)
	if got := a.settled(2); len(got) != 2 {
		t.Fatalf("a stream that was open at the Forget was sent what came after: %+v", got)
	}
	// the browser comes back with the id it last read: reset, once, and on
	// from the present
	back := openHub(t, hub, last, nil)
	if got := back.settled(1); resets(got) != 1 || len(eventSeqs(t, got)) != 0 {
		t.Fatalf("back after the Forget: %+v", got)
	}
	hub.Publish("tick", 3)
	if got := back.blocks(2); fmt.Sprint(eventSeqs(t, got)) != "[3]" {
		t.Fatalf("got %+v", got)
	}
}

// L6, for a hub: the word in a stream's ids is made once and ends a day
// later. A stream that stays open is given another before that - an id with
// no event, which a browser keeps as its last
func TestAnOpenStreamIsGivenAFreshWordBeforeItsOwnEnds(t *testing.T) {
	prev := resumeRenewAfter
	resumeRenewAfter = 120 * time.Millisecond
	t.Cleanup(func() { resumeRenewAfter = prev })
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	r := openHub(t, hub, "", nil)
	hub.Publish("tick", 1)
	// on a slow machine the stream has said its word again before the event
	// too: what is asked is the word after it
	var first, fresh sseBlock
	for n := 3; fresh.id == ""; n++ {
		got := r.blocks(n)
		for i, b := range got[1:] {
			if b.data != "" {
				first = b
				if i+2 < len(got) {
					fresh = got[i+2]
				}
			}
		}
	}
	if fresh.event != "" || fresh.data != "" || idSeq(t, fresh.id) != 1 || fresh.id == first.id {
		t.Fatalf("after the event %+v the stream said %+v", first, fresh)
	}
	r.close()
	hub.Publish("tick", 2)
	back := openHub(t, hub, fresh.id, nil)
	if got := back.settled(2); resets(got) != 0 || fmt.Sprint(eventSeqs(t, got)) != "[2]" {
		t.Fatalf("back with the fresh word: %+v", got)
	}
}

// N5 of the second security review: Forget ends every stream of the hub at
// one instant, and every EventSource came back after the browser's one
// fixed delay - N requests through the route's guard, and N refetches, in
// the same moment, for one call. Each stream is told a delay of its own
// before it is ended, so they come back spread over seconds
func TestStreamsEndedTogetherAreToldToComeBackApart(t *testing.T) {
	hub := keptHub(KeepOptions{Events: 16, For: time.Minute})
	var readers []*hubReader
	for i := 0; i < 12; i++ {
		r := openHub(t, hub, "", nil)
		r.blocks(1)
		readers = append(readers, r)
	}
	hub.Forget()
	delays := map[int]bool{}
	for _, r := range readers {
		select {
		case <-r.served:
		case <-time.After(streamDeadline):
			t.Fatal("a stream was not ended")
		}
		said := string(r.client.received())
		at := strings.LastIndex(said, "retry: ")
		if at < 0 || !strings.HasSuffix(said, "\n\n") {
			t.Fatalf("a stream ended by Forget was told no delay: %q", said)
		}
		ms, err := strconv.Atoi(strings.TrimSpace(said[at+len("retry: "):]))
		if err != nil || ms < sseRetryLeast || ms >= sseRetryMost {
			t.Fatalf("told to come back in %q", said[at:])
		}
		delays[ms] = true
	}
	if len(delays) < 6 {
		t.Fatalf("12 streams were told %d different delays", len(delays))
	}
}
