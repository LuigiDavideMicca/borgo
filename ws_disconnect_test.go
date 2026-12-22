package borgo

import (
	"net/http"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func sessionHandshake(t *testing.T, base, query, user string) *wsPeer {
	t.Helper()
	return handshakeAs(t, base, query, testSession{User: user})
}

func handshakeAs(t *testing.T, base, query string, session any) *wsPeer {
	t.Helper()
	cookie := setAndExtract(t, session, time.Hour)
	p := dialWSRaw(t, base, relayRequest(query, "http://app.test",
		"Sec-WebSocket-Version: 13\r\nCookie: "+cookie.Name+"="+cookie.Value+"\r\n"))
	if p.res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("?%s answered %d", query, p.res.StatusCode)
	}
	return p
}

// closedAfterCounts reads past the counts a leaving socket is still sent
func (p *wsPeer) closedAfterCounts(code int) {
	p.t.Helper()
	for {
		f := p.nextData(5 * time.Second)
		if f.opcode != wsOpClose {
			continue
		}
		if got, _ := wsCloseCode(f.payload); got != code {
			p.t.Fatalf("closed with %d (%q), want %d", got, f.payload[2:], code)
		}
		p.conn.Write(testFrame{fin: true, opcode: wsOpClose, payload: f.payload[:2]}.bytes())
		p.ended()
		return
	}
}

func relayHolds(relay *wsRelay) (sockets, members int) {
	relay.mu.Lock()
	defer relay.mu.Unlock()
	for _, subs := range relay.topics {
		sockets += len(subs)
	}
	return sockets, len(relay.members)
}

// the sockets of the session it names, and nobody else's: closed with a code
// the client redials, forgotten by the relay, and judged again when they
// come back
func TestDisconnectClosesTheSocketsOfTheSessionItNames(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	removed := ""
	CanSubscribe(func(r *http.Request, _ string) bool {
		s, ok := GetSession[testSession](r)
		return ok && s.User != removed
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)

	ada := sessionHandshake(t, base, "topics=room", "ada")
	adaToo := sessionHandshake(t, base, "topics=room,other", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	bob.awaitCount("room", 3, 2*time.Second)

	removed = "ada"
	var seen [][]string
	n := Disconnect(func(s testSession, topics []string) bool {
		if s.User == "ada" {
			seen = append(seen, topics)
		}
		return s.User == "ada"
	})
	if n != 2 {
		t.Fatalf("closed %d sockets, want ada's two", n)
	}
	if len(seen) != 2 || len(seen[0])+len(seen[1]) != 3 {
		t.Fatalf("match saw topics %v, want [room] and [room other]", seen)
	}
	ada.closedAfterCounts(wsCloseTryAgainLater)
	adaToo.closedAfterCounts(wsCloseTryAgainLater)
	bob.awaitCount("room", 1, 2*time.Second)
	waitFor(t, func() bool {
		sockets, members := relayHolds(relay)
		return sockets == 1 && members == 1
	}, "the relay to hold bob's socket alone")

	bob.publish(`{"topic":"room","event":"still"}`)
	if got := bob.nextEvent(2 * time.Second); got != `{"topic":"room","event":"still"}` {
		t.Fatalf("bob's socket got %s after ada was disconnected", got)
	}
	back := sessionHandshake(t, base, "topics=room", "ada")
	back.closed(wsCloseOriginRefused, "CanSubscribe", time.Second)
}

// the failure direction: a socket nobody can name is left alone, never closed
// for being unreadable
func TestDisconnectLeavesASocketWithNoSessionItCanRead(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)

	anon := joinRelay(t, base, "topics=room")
	ada := sessionHandshake(t, base, "topics=room", "ada")
	ada.awaitCount("room", 2, 2*time.Second)
	anon.awaitCount("room", 2, 2*time.Second)

	type other struct {
		User int `json:"user"`
	}
	if n := Disconnect(func(other, []string) bool { return true }); n != 0 {
		t.Fatalf("a session that does not decode into T was matched: %d closed", n)
	}
	calls := 0
	if n := Disconnect(func(testSession, []string) bool { calls++; return true }); n != 1 || calls != 1 {
		t.Fatalf("closed %d after %d calls of match; want ada's socket alone, asked once", n, calls)
	}
	ada.closedAfterCounts(wsCloseTryAgainLater)
	anon.awaitCount("room", 1, 2*time.Second)
	if n := Disconnect(func(testSession, []string) bool { return true }); n != 0 {
		t.Fatalf("a socket already closed was matched again: %d", n)
	}
}

func TestDisconnectWithNoRelayClosesNothing(t *testing.T) {
	withProcessRelay(t, nil)
	if n := Disconnect(func(testSession, []string) bool { return true }); n != 0 {
		t.Fatalf("closed %d with no relay", n)
	}
}

// match is the app's code: it may Push, which takes the relay's lock
func TestDisconnectMatchMayPush(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	ada := sessionHandshake(t, base, "topics=room", "ada")
	ada.awaitCount("room", 1, 2*time.Second)

	done := make(chan int, 1)
	go func() {
		done <- Disconnect(func(testSession, []string) bool {
			if err := Push("room", "leaving", 1); err != nil {
				t.Errorf("push inside match: %v", err)
			}
			return false
		})
	}()
	select {
	case n := <-done:
		if n != 0 {
			t.Fatalf("closed %d, want none", n)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Disconnect deadlocked on a match that pushes")
	}
	if got := ada.nextEvent(2 * time.Second); got != `{"topic":"room","event":"leaving","data":1}` {
		t.Fatalf("got %s", got)
	}
}

// the event that never happens for the socket: it was not in the relay when
// Disconnect looked, because its checks were still running - and they had
// read the side of the change Disconnect was called to revoke. It is not let
// in on that answer: sent back to dial again, whatever the check said
func TestDisconnectSendsBackAHandshakeStillBeingJudged(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	var removed atomic.Bool
	var checks atomic.Int32
	entered := make(chan struct{}, 4)
	release := make(chan struct{})
	CanSubscribe(func(r *http.Request, _ string) bool {
		_, signedIn := GetSession[testSession](r)
		allowed := signedIn && !removed.Load()
		if checks.Add(1) == 1 {
			// the first answer is taken before the change and given after it
			entered <- struct{}{}
			<-release
		}
		return allowed
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)

	dialed := make(chan *wsPeer, 1)
	go func() { dialed <- sessionHandshake(t, base, "topics=room", "ada") }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("the handshake never reached its check")
	}
	removed.Store(true)
	if n := Disconnect(func(testSession, []string) bool { return true }); n != 0 {
		t.Fatalf("closed %d: the socket is not in the relay yet", n)
	}
	close(release)
	var p *wsPeer
	select {
	case p = <-dialed:
	case <-time.After(3 * time.Second):
		t.Fatal("the handshake never finished")
	}
	p.closed(wsCloseTryAgainLater, "dial again", time.Second)
	if got := checks.Load(); got != 1 {
		t.Fatalf("the topic was checked %d times: a handshake is judged in one pass, and dials again for another", got)
	}
	waitFor(t, func() bool {
		sockets, members := relayHolds(relay)
		return sockets == 0 && members == 0
	}, "the socket sent back to hold nothing")

	back := sessionHandshake(t, base, "topics=room", "ada")
	back.closed(wsCloseOriginRefused, "CanSubscribe", time.Second)
}

// a handshake that began after the Disconnect is judged once and let in
func TestDisconnectLeavesLaterHandshakesAlone(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	var checks atomic.Int32
	withCheck(t, func(*http.Request, SessionInfo) bool { return true })
	CanSubscribe(func(r *http.Request, _ string) bool {
		checks.Add(1)
		_, ok := GetSession[testSession](r)
		return ok
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	Disconnect(func(testSession, []string) bool { return true })
	p := sessionHandshake(t, base, "topics=room", "ada")
	p.awaitCount("room", 1, 2*time.Second)
	if got := checks.Load(); got != 1 {
		t.Fatalf("checked %d times, want 1", got)
	}
}

// the answer a middleware in front of the relay took is shared with the
// handshake, one read of the store for both - unless a Disconnect came after
// it: then the session it describes may be the one just revoked, and the
// socket is sent back for a handshake of its own
func TestWSRelaySendsBackAHandshakeWhoseSessionWasReadBeforeADisconnect(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	var suspended atomic.Bool
	var reads atomic.Int32
	withCheck(t, func(*http.Request, SessionInfo) bool { reads.Add(1); return !suspended.Load() })
	CanSubscribe(func(r *http.Request, _ string) bool { _, ok := GetSession[testSession](r); return ok })
	relay := newWSRelay(wsRelayOptions{dev: true})
	withProcessRelay(t, relay)
	// Serve's chain with an auth middleware: the session is read, then the
	// account is suspended and its sockets disconnected, then the relay runs
	front := withSessionOnce(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := GetSession[testSession](r); !ok {
			t.Error("the middleware in front saw no session")
		}
		suspended.Store(true)
		Disconnect(func(testSession, []string) bool { return true })
		relay.ServeHTTP(w, r)
	}))
	srv := &http.Server{Handler: front}
	armStreamShutdown(srv)
	base := serveOn(t, srv)
	t.Cleanup(func() { srv.Close() })

	p := sessionHandshake(t, base, "topics=private", "ada")
	p.closed(wsCloseTryAgainLater, "dial again", time.Second)
	if got := reads.Load(); got != 1 {
		t.Fatalf("CheckSession was asked %d times, want the one read shared with the relay", got)
	}
	waitFor(t, func() bool {
		sockets, members := relayHolds(relay)
		return sockets == 0 && members == 0
	}, "the socket sent back to hold nothing")
}

// a session stored as null decodes into any T as its zero value
func TestDisconnectDoesNotMatchANullSession(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := handshakeAs(t, base, "topics=room", nil)
	p.awaitCount("room", 1, 2*time.Second)
	if n := Disconnect(func(testSession, []string) bool { return true }); n != 0 {
		t.Fatalf("a null session was matched: %d closed", n)
	}
}

// Disconnect racing the join itself: the socket's own context is in place
// before anybody can close it. For the race detector, which ci runs
func TestDisconnectRacingTheJoin(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
				Disconnect(func(testSession, []string) bool { return true })
			}
		}
	}()
	for i := 0; i < 40; i++ {
		p := sessionHandshake(t, base, "topics=room", "ada")
		p.closedAfterCounts(wsCloseTryAgainLater)
	}
	close(stop)
	<-done
	waitFor(t, func() bool {
		sockets, members := relayHolds(relay)
		return sockets == 0 && members == 0
	}, "every socket to be forgotten")
}

// Subscribers is "__count" with names: whose sockets hold the topic, one
// entry a socket, and only the ones that can be named
func TestSubscribersNamesTheSocketsHoldingATopic(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	users := func(topic string) string {
		var names []string
		for _, s := range Subscribers[testSession](topic) {
			names = append(names, s.User)
		}
		sort.Strings(names)
		return strings.Join(names, ",")
	}
	if got := users("room"); got != "" {
		t.Fatalf("an empty topic has %q in it", got)
	}

	ada := sessionHandshake(t, base, "topics=room", "ada")
	adaToo := sessionHandshake(t, base, "topics=room,other", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	anon := joinRelay(t, base, "topics=room")
	nobody := handshakeAs(t, base, "topics=room", nil)
	bob.awaitCount("room", 5, 2*time.Second)

	if got := users("room"); got != "ada,ada,bob" {
		t.Fatalf("room holds %q, want ada twice - one a socket - and bob, with neither the socket that has no session nor the null one", got)
	}
	if got := users("other"); got != "ada" {
		t.Fatalf("other holds %q, want ada", got)
	}
	if got := users("elsewhere"); got != "" {
		t.Fatalf("a topic nobody holds has %q", got)
	}
	type other struct {
		User int `json:"user"`
	}
	if got := Subscribers[other]("room"); len(got) != 0 {
		t.Fatalf("sessions that do not decode into T were reported: %v", got)
	}

	adaToo.conn.Close()
	bob.awaitCount("room", 4, 2*time.Second)
	if got := users("room"); got != "ada,bob" {
		t.Fatalf("after a socket left, room holds %q", got)
	}
	if got := users("other"); got != "" {
		t.Fatalf("after its only socket left, other holds %q", got)
	}
	_, _, _ = ada, anon, nobody
}

func TestSubscribersWithNoRelayIsEmpty(t *testing.T) {
	withProcessRelay(t, nil)
	if got := Subscribers[testSession]("room"); len(got) != 0 {
		t.Fatalf("with no relay: %v", got)
	}
}

// the event that never happens: the peer does not answer the close. It is
// out of the relay when Disconnect returns all the same - it receives
// nothing more and is nobody's subscriber, without waiting out the grace
func TestDisconnectTakesTheSocketOutBeforeItsPeerAnswers(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	ada := sessionHandshake(t, base, "topics=room", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	bob.awaitCount("room", 2, 2*time.Second)

	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "ada" }); n != 1 {
		t.Fatalf("closed %d", n)
	}
	// ada's side reads nothing and answers nothing
	if got := Subscribers[testSession]("room"); len(got) != 1 || got[0].User != "bob" {
		t.Fatalf("right after Disconnect the room holds %v, want bob alone", got)
	}
	if sockets, members := relayHolds(relay); sockets != 1 || members != 1 {
		t.Fatalf("the relay holds %d sockets and %d members", sockets, members)
	}
	if err := Push("room", "after", 1); err != nil {
		t.Fatal(err)
	}
	if got := bob.nextEvent(2 * time.Second); got != `{"topic":"room","event":"after","data":1}` {
		t.Fatalf("bob got %s", got)
	}
	for {
		f := ada.nextData(5 * time.Second)
		if f.opcode == wsOpClose {
			break
		}
		if strings.Contains(string(f.payload), `"after"`) {
			t.Fatalf("the disconnected socket was sent an event pushed after Disconnect returned: %s", f.payload)
		}
	}
	// the count went out once, when Disconnect took the socket out. Its own
	// leave, when the socket does end, changes nothing and says nothing: the
	// next frame bob reads is the event pushed after it, not a second count
	bob.awaitCount("room", 1, 2*time.Second)
	ada.conn.Close()
	time.Sleep(4 * wsCountWindow)
	if sockets, members := relayHolds(relay); sockets != 1 || members != 1 {
		t.Fatalf("after the socket ended the relay holds %d sockets and %d members", sockets, members)
	}
	if err := Push("room", "last", 2); err != nil {
		t.Fatal(err)
	}
	if f := bob.nextData(2 * time.Second); string(f.payload) != `{"topic":"room","event":"last","data":2}` {
		t.Fatalf("after the disconnected socket ended, bob was sent %s first", f.payload)
	}
}

// a message whose CanPublish was still being asked when Disconnect took the
// socket away is not relayed: the answer is about the membership that call
// was made to end
func TestDisconnectStopsAMessageStillBeingJudged(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	asked, answer := make(chan struct{}), make(chan struct{})
	CanSubscribe(admitAll)
	CanPublish(func(r *http.Request, _ string) bool {
		if s, _ := GetSession[testSession](r); s.User == "ada" {
			close(asked)
			<-answer
		}
		return true
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	ada := sessionHandshake(t, base, "topics=room", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	bob.awaitCount("room", 2, 2*time.Second)

	ada.publish(`{"topic":"room","event":"from-ada"}`)
	<-asked
	if n := Disconnect(func(s testSession, _ []string) bool { return s.User == "ada" }); n != 1 {
		t.Fatalf("closed %d sockets", n)
	}
	close(answer)
	// the message is judged on ada's reader: wait until that is over
	ada.closedAfterCounts(wsCloseTryAgainLater)
	bob.publish(`{"topic":"room","event":"from-bob"}`)
	if got := bob.nextEvent(2 * time.Second); got != `{"topic":"room","event":"from-bob"}` {
		t.Fatalf("a socket already disconnected still published: %s", got)
	}
}
