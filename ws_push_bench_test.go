package borgo

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

var benchEvent = map[string]any{"id": 12345, "body": strings.Repeat("hello ", 40), "author": "luigi", "at": "2026-12-22T10:00:00Z"}

// what a push costs before a socket is written to: its encoding, on a topic
// nobody holds and on one somebody does, alone and through a bus
func BenchmarkPush(b *testing.B) {
	openRegistries(b)
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	b.Cleanup(func() { processRelay.Store(prev); FanOut(nil) })
	push := func(topic string) func(*testing.B) {
		return func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if err := Push(topic, "message", benchEvent); err != nil {
					b.Fatal(err)
				}
			}
		}
	}
	// a socket that ended takes the frame and queues nothing: the encoding
	// and the relay's loop, and no peer to wait for
	gone := newWSConn(nil, nil)
	gone.finish(nil)
	relay.topics["held"] = map[*wsConn]struct{}{gone: {}}
	b.Run("nobody_holds", push("empty"))
	b.Run("held", push("held"))
	FanOut(func(topic, event string, data json.RawMessage) error { return Deliver(topic, event, data) })
	b.Run("nobody_holds_behind_a_bus", push("empty"))
	b.Run("held_behind_a_bus", push("held"))
}

// one event to every socket of a topic over loopback, until the last peer
// has read it
func BenchmarkBroadcast(b *testing.B) {
	for _, n := range []int{100, 1000} {
		b.Run(fmt.Sprintf("%d_sockets", n), func(b *testing.B) { benchBroadcast(b, n) })
	}
}

func benchBroadcast(b *testing.B, n int) {
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	defer processRelay.Store(prev)
	srv := &http.Server{Handler: relay}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		b.Fatal(err)
	}
	go srv.Serve(ln)
	defer srv.Close()
	read := make(chan struct{}, n)
	for range n {
		conn, err := net.Dial("tcp", ln.Addr().String())
		if err != nil {
			b.Fatal(err)
		}
		defer conn.Close()
		conn.Write(relayRequest("topics=room", "http://app.test", "Sec-WebSocket-Version: 13\r\n"))
		go func() {
			// frames are recognised by their last byte: the counts and the
			// handshake hold no such one
			buf := make([]byte, 4096)
			for {
				k, err := conn.Read(buf)
				if err != nil {
					return
				}
				for range bytes.Count(buf[:k], []byte{0x7f}) {
					read <- struct{}{}
				}
			}
		}()
	}
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(time.Millisecond) {
		relay.mu.Lock()
		held := len(relay.members)
		relay.mu.Unlock()
		if held == n {
			break
		}
		if time.Now().After(deadline) {
			b.Fatal(io.ErrNoProgress)
		}
	}
	data := strings.Repeat("e", 300) + "\x7f"
	b.ReportAllocs()
	for b.Loop() {
		if err := Push("room", "message", data); err != nil {
			b.Fatal(err)
		}
		for range n {
			<-read
		}
	}
}
