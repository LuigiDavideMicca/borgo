package borgo

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"testing"
	"time"
)

// burstPayload is a message that says which one it is and how long it
// should be: a frame out of its turn, cut short, or with another's bytes in
// it reads as exactly that
func burstPayload(seq int) []byte {
	sizes := []int{0, 1, 125, 126, 127, 500, 4096, 9, 65535, 65536}
	n := sizes[seq%8]
	// now and then one that is larger than a burst, and one in each of the
	// two long forms of the length
	if seq%97 == 0 {
		n = sizes[8+(seq/97)%2]
	}
	p := make([]byte, 8+n)
	binary.BigEndian.PutUint32(p, uint32(seq))
	binary.BigEndian.PutUint32(p[4:], uint32(n))
	for i := range n {
		p[8+i] = byte(seq + i)
	}
	return p
}

// A publisher's burst reaches the socket in the order it was sent, whole:
// the writer hands the kernel many frames in one call now, and what a
// websocket promises is order and presence.
func TestWSBurstReachesThePeerInTheOrderItWasSent(t *testing.T) {
	const frames = 2500
	vectored := make(chan bool, 1)
	sent := make(chan int, 1)
	s := startWSServer(t, func(s *wsTestServer) {
		s.onOpen = func(c *wsConn) {
			vectored <- c.vectored
			go func() {
				// two publishers would interleave: one, as fast as it can queue
				n := 0
				for ; n < frames && c.send(wsFrame(wsOpBinary, burstPayload(n))); n++ {
				}
				sent <- n
			}()
		}
	})
	p := dialWSPeer(t, s.base)
	if !<-vectored {
		t.Fatal("the socket a server hands over was not taken for a tcp connection: its bursts are written a frame at a time")
	}
	if n := <-sent; n != frames {
		t.Fatalf("the queue refused frame %d of %d", n, frames)
	}
	for seq := range frames {
		f := p.nextData(10 * time.Second)
		if f.opcode != wsOpBinary {
			t.Fatalf("frame %d: opcode %#x with %d bytes", seq, f.opcode, len(f.payload))
		}
		if want := burstPayload(seq); !bytes.Equal(f.payload, want) {
			got := -1
			if len(f.payload) >= 4 {
				got = int(binary.BigEndian.Uint32(f.payload))
			}
			t.Fatalf("in place %d the peer read message %d, %d bytes where %d were sent", seq, got, len(f.payload), len(want))
		}
	}
	// and nothing after the last: a text frame sent now is the next one read
	p.send(textFrame("after the burst"))
	if f := p.nextData(5 * time.Second); f.opcode != wsOpText || string(f.payload) != "after the burst" {
		t.Fatalf("after the burst: %#x %q", f.opcode, f.payload)
	}
}

func TestWSBurstTakesFramesInTheirOrderUpToItsBounds(t *testing.T) {
	of := func(sizes ...int) [][]byte {
		batch := make([][]byte, len(sizes))
		for i, n := range sizes {
			batch[i] = make([]byte, n)
		}
		return batch
	}
	many := make([]int, wsBurstFrames+50)
	for i := range many {
		many[i] = 4
	}
	cases := []struct {
		name          string
		batch         [][]byte
		frames, bytes int
	}{
		{"one frame", of(100), 1, 100},
		{"all of a small batch", of(100, 200, 300), 3, 600},
		{"exactly the bound", of(wsBurstBytes/2, wsBurstBytes/2, 1), 2, wsBurstBytes},
		{"stops before the frame that does not fit", of(wsBurstBytes-10, 11, 1), 1, wsBurstBytes - 10},
		// the next frame is not skipped for a smaller one behind it
		{"never out of turn", of(10, wsBurstBytes, 5), 1, 10},
		{"a frame larger than a burst goes alone", of(wsBurstBytes+1, 1), 1, wsBurstBytes + 1},
		{"a megabyte frame goes alone", of(wsMaxMessage, 1), 1, wsMaxMessage},
		{"empty frames are frames", of(0, 0, 0), 3, 0},
		{"no more than the vector holds", of(many...), wsBurstFrames, 4 * wsBurstFrames},
	}
	tcp := &wsConn{vectored: true}
	plain := &wsConn{}
	for _, c := range cases {
		if frames, size := tcp.burstOf(c.batch); frames != c.frames || size != c.bytes {
			t.Errorf("%s: %d frames, %d bytes; want %d, %d", c.name, frames, size, c.frames, c.bytes)
		}
		// a socket that is not tcp is written as every socket was
		if frames, size := plain.burstOf(c.batch); frames != 1 || size != len(c.batch[0]) {
			t.Errorf("%s, not tcp: %d frames, %d bytes", c.name, frames, size)
		}
	}
	// a pipe, which the tests of the close and of the queue's bound are
	// written on, is not tcp; a connection from a listener is
	server, client := net.Pipe()
	defer server.Close()
	defer client.Close()
	if newWSConn(server, server).vectored {
		t.Error("a pipe was taken for a tcp connection")
	}
}

func tcpPair(tb testing.TB) (server, client net.Conn) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatal(err)
	}
	defer ln.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			close(accepted)
			return
		}
		accepted <- c
	}()
	client, err = net.Dial("tcp", ln.Addr().String())
	if err != nil {
		tb.Fatal(err)
	}
	server, ok := <-accepted
	if !ok {
		tb.Fatal("no connection accepted")
	}
	tb.Cleanup(func() { server.Close(); client.Close() })
	return server, client
}

// what a burst carried is let go of when it has been written, all of it and
// nothing more: the queue's bound counts what the peer has not been sent
func TestWSBurstIsCountedUntilItIsWrittenAndNotAfter(t *testing.T) {
	server, client := tcpPair(t)
	c := newWSConn(server, server)
	if !c.vectored {
		t.Fatal("an accepted connection was not taken for tcp")
	}
	total := 0
	for seq := range 1000 {
		frame := wsFrame(wsOpBinary, burstPayload(seq))
		total += len(frame)
		if !c.send(frame) {
			t.Fatalf("frame %d refused", seq)
		}
	}
	c.queueMu.Lock()
	queued, pending := c.queued, c.pending
	c.queueMu.Unlock()
	if queued != total || pending != 1000 {
		t.Fatalf("before the writer ran: %d bytes, %d frames counted of %d, 1000", queued, pending, total)
	}
	written := make(chan struct{})
	go c.writeLoop(nil, written)
	client.SetReadDeadline(time.Now().Add(10 * time.Second))
	got, err := io.ReadAll(io.LimitReader(client, int64(total)))
	if err != nil || len(got) != total {
		t.Fatalf("the peer read %d bytes of %d: %v", len(got), total, err)
	}
	waitFor(t, func() bool {
		c.queueMu.Lock()
		defer c.queueMu.Unlock()
		return c.queued == 0 && c.pending == 0
	}, "the written burst to be let go of")
	c.close(wsCloseNormal, "")
	<-written
}

// a peer that reads nothing fails the write of a burst at the write timeout,
// as it fails the write of a frame, and the socket ends then
func TestWSFailedBurstWriteEndsTheSocketAtOnce(t *testing.T) {
	setWSVar(t, &wsWriteTimeout, 200*time.Millisecond)
	setWSVar(t, &wsCloseGrace, 5*time.Second)
	setWSVar(t, &wsReadTimeout, 10*time.Second)
	opened := make(chan time.Time, 1)
	s := startWSServer(t, func(s *wsTestServer) {
		s.onOpen = func(c *wsConn) {
			opened <- time.Now()
			// small frames, several waiting each time the writer looks: bursts
			go func() {
				frame := wsFrame(wsOpText, bytes.Repeat([]byte{'z'}, 1024))
				for c.send(frame) {
					for range 7 {
						c.send(frame)
					}
					time.Sleep(time.Millisecond)
				}
			}()
		}
	})
	dialWSPeer(t, s.base) // and never read from
	start := <-opened
	select {
	case <-s.served:
		if took := time.Since(start); took > 4*time.Second {
			t.Fatalf("the socket ended %v after it opened", took)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("a socket whose writes fail was never ended")
	}
}

// one publisher's burst to one subscriber over loopback, until the last byte
// is read: the writer a frame a call, as it was, and a burst a call
func benchWSBurst(b *testing.B, frames, payload int, vectored bool) {
	server, client := tcpPair(b)
	c := newWSConn(server, server)
	c.vectored = vectored
	written := make(chan struct{})
	go c.writeLoop(nil, written)
	frame := wsFrame(wsOpText, bytes.Repeat([]byte{'e'}, payload))
	burst := make([]byte, frames*len(frame))
	b.SetBytes(int64(len(burst)))
	b.ReportAllocs()
	for b.Loop() {
		for range frames {
			if !c.send(frame) {
				b.Fatal("the queue refused a frame")
			}
		}
		if _, err := io.ReadFull(client, burst); err != nil {
			b.Fatal(err)
		}
	}
	b.StopTimer()
	c.close(wsCloseNormal, "")
	<-written
}

func BenchmarkWSBurst(b *testing.B) {
	for _, shape := range []struct{ frames, payload int }{{8, 120}, {64, 120}, {64, 1000}, {256, 40}} {
		for _, vectored := range []bool{false, true} {
			name := fmt.Sprintf("%dx%dB/a_write_per_frame", shape.frames, shape.payload)
			if vectored {
				name = fmt.Sprintf("%dx%dB/a_write_per_burst", shape.frames, shape.payload)
			}
			b.Run(name, func(b *testing.B) { benchWSBurst(b, shape.frames, shape.payload, vectored) })
		}
	}
}
