package borgo

import (
	"encoding/json"
	"fmt"
	"sync/atomic"
)

// More than one instance. The relay is in this process, so borgo.Push
// reaches the sockets this process holds and no others: with two instances
// behind a balancer, half the subscribers hear nothing. The cure is a bus
// both can publish to and listen on - Postgres LISTEN/NOTIFY, Redis, NATS -
// and borgo does not choose one. It gives the two ends:
//
//	borgo.FanOut(func(topic, event string, data json.RawMessage) error {
//		return bus.Publish(topic, event, data) // to every instance, this one included
//	})
//	bus.Listen(func(topic, event string, data json.RawMessage) {
//		borgo.Deliver(topic, event, data) // to the sockets of this instance
//	})
//
// With a FanOut set, Push hands the event to it and delivers nothing itself:
// the bus brings it back to every instance, the sender among them, and each
// delivers to its own sockets. One path for every event, so an instance
// that cannot reach the bus fails its Push instead of telling half the
// room.

type fanOutFunc func(topic, event string, data json.RawMessage) error

var fanOut atomic.Pointer[fanOutFunc]

// FanOut sets where Push sends an event when this process is one of several.
// nil takes it away, and Push delivers to this process's sockets again.
// Called before Serve, like UseMiddleware: it is handed every event the app
// pushes and may drop it, so who set it - or took it away - is held to the
// rule of routes when serving starts (owners.go), and after that it stays.
func FanOut(send func(topic, event string, data json.RawMessage) error) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.FanOut: called after borgo.Serve: where events go is settled when serving starts; call it in init() or before calling Serve")
	}
	if send == nil {
		fanOut.Store(nil)
	} else {
		f := fanOutFunc(send)
		fanOut.Store(&f)
	}
	recordOwner("fan-out", "FanOut", "")
}

// Deliver gives an event to the sockets this process holds, and to no bus:
// what the listening end of a FanOut calls with what the bus brought. The
// data is the json Push encoded, as it travelled.
func Deliver(topic, event string, data json.RawMessage) error {
	relay := processRelay.Load()
	if relay == nil {
		return fmt.Errorf("borgo.Deliver: no relay in this process: borgo.Serve mounts one at /ws, and a server of your own mounts borgo.Realtime()")
	}
	relay, topic, err := relayOnBus(relay, topic)
	if err != nil {
		return err
	}
	if relay == nil {
		// nobody of that tenant is connected to this instance
		if !json.Valid(data) {
			return fmt.Errorf("borgo.Deliver: the data for %s/%s is not json", topic, event)
		}
		return nil
	}
	// nil is not handed on: it would go out as null, and a bus that brought
	// nothing has failed
	if len(data) > 0 {
		err = relay.publishEvent(topic, event, data)
	}
	// checked as it is written, in one pass: the second only names the error
	if len(data) == 0 || (err != nil && !json.Valid(data)) {
		return fmt.Errorf("borgo.Deliver: the data for %s/%s is not json", topic, event)
	}
	return err
}
