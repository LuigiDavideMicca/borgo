package borgo

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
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
	if got := seqs(t, "room:8", back.frames(quiet)); fmt.Sprint(got) != "[2 3]" {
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
	if len(bus) != 2 || strings.Contains(string(bus[1]), "room:8") {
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
