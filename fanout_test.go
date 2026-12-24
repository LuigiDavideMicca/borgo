package borgo

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

type busEvent struct {
	topic, event string
	data         json.RawMessage
}

// with a FanOut, Push goes to the bus and tells no socket itself; Deliver is
// what brings an event from the bus to the sockets of this process
func TestPushGoesThroughTheFanOutAndDeliverReachesTheSockets(t *testing.T) {
	openRegistries(t)
	resetTopicChecks(t)
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=live")
	p.awaitCount("live", 1, 2*time.Second)

	var bus []busEvent
	FanOut(func(topic, event string, data json.RawMessage) error {
		bus = append(bus, busEvent{topic, event, append(json.RawMessage(nil), data...)})
		return nil
	})
	t.Cleanup(func() { FanOut(nil) })

	if err := Push("live", "task-created", map[string]any{"title": "a <b> & c", "n": 2}); err != nil {
		t.Fatal(err)
	}
	if len(bus) != 1 || bus[0].topic != "live" || bus[0].event != "task-created" || string(bus[0].data) != `{"n":2,"title":"a <b> & c"}` {
		t.Fatalf("on the bus: %+v", bus)
	}
	// nothing was delivered here: the bus brings it back, to this instance too
	// (the next thing the socket hears is the marker, not the push)
	if err := Deliver("live", "marker", json.RawMessage(`0`)); err != nil {
		t.Fatal(err)
	}
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"live","event":"marker","data":0}` {
		t.Fatalf("Push delivered beside the bus: %s", got)
	}
	// what the bus brought, as it travelled, reaches the socket unchanged
	if err := Deliver(bus[0].topic, bus[0].event, bus[0].data); err != nil {
		t.Fatal(err)
	}
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"live","event":"task-created","data":{"n":2,"title":"a <b> & c"}}` {
		t.Fatalf("delivered: %s", got)
	}

	// an event no socket could carry is refused before it crosses the bus
	if err := Push("a,b", "e", 1); err == nil || len(bus) != 1 {
		t.Fatalf("a topic with a comma crossed the bus: %v, %d on it", err, len(bus))
	}
	// a bus that cannot be reached fails the Push: nobody is told half
	FanOut(func(string, string, json.RawMessage) error { return errors.New("the bus is down") })
	if err := Push("live", "e", 1); err == nil || !strings.Contains(err.Error(), "the bus is down") {
		t.Fatalf("a bus that failed: %v", err)
	}
	// Deliver takes json and nothing else, and refuses what Push refuses
	if err := Deliver("live", "e", json.RawMessage(`{"open":`)); err == nil {
		t.Error("Deliver took what is not json")
	}
	if err := Deliver("a,b", "e", json.RawMessage(`1`)); err == nil {
		t.Error("Deliver took a topic no socket can hold")
	}
	// without a FanOut, Push is the local call it was
	FanOut(nil)
	if err := Push("live", "back", "home"); err != nil {
		t.Fatal(err)
	}
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"live","event":"back","data":"home"}` {
		t.Fatalf("after FanOut(nil): %s", got)
	}
}

func TestDeliverWithNoRelaySaysSo(t *testing.T) {
	withProcessRelay(t, nil)
	if err := Deliver("live", "e", json.RawMessage(`1`)); err == nil || !strings.Contains(err.Error(), "borgo.Realtime()") {
		t.Fatalf("got %v", err)
	}
}
