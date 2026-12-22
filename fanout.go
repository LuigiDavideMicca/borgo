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
func FanOut(send func(topic, event string, data json.RawMessage) error) {
	if send == nil {
		fanOut.Store(nil)
		return
	}
	f := fanOutFunc(send)
	fanOut.Store(&f)
}

// Deliver gives an event to the sockets this process holds, and to no bus:
// what the listening end of a FanOut calls with what the bus brought. The
// data is the json Push encoded, as it travelled.
func Deliver(topic, event string, data json.RawMessage) error {
	relay := processRelay.Load()
	if relay == nil {
		return fmt.Errorf("borgo.Deliver: no relay in this process: borgo.Serve mounts one at /ws, and a server of your own mounts borgo.Realtime()")
	}
	// nil is not handed on: it would go out as null, and a bus that brought
	// nothing has failed
	var err error
	if len(data) > 0 {
		err = relay.publishEvent(topic, event, data)
	}
	// checked as it is written, in one pass: the second only names the error
	if len(data) == 0 || (err != nil && !json.Valid(data)) {
		return fmt.Errorf("borgo.Deliver: the data for %s/%s is not json", topic, event)
	}
	return err
}
