package borgo

import (
	"log"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// wsRefusalLog writes the line a refused /ws handshake leaves in the log,
// and makes sure a client cannot write the log through it.
//
// Every refused handshake was a line, and each line quoted what the client
// asked for in full: one client with no account and sixteen connections
// wrote 17 MB of log in ten seconds, about 6 GB an hour, through topics
// with a comma in them (I6 of the attack round of 1.4.3). A refusal is the
// operator's to see - a page on another origin, a topic nobody may hold -
// and seeing it once in a while is what that needs. So:
//
//   - a line carries at most wsRefusalLineMax characters of the reason, and a
//     topic in it at most wsShownTopic;
//   - one client address is written at most once in wsRefusalClientEvery;
//   - the process writes at most wsRefusalPerSecond of them a second,
//     whoever the clients are, since a client is any address of a /64 or of
//     a botnet;
//   - what is not written is counted, said in the next line that is, and
//     exposed on /metrics as borgo_ws_refusals_unlogged_total.
//
// The client is still answered every time, as before: what is limited is the
// log, not the refusal.
type wsRefusalLog struct {
	mu sync.Mutex
	// when each client last had a line, bounded: past wsRefusalClients the
	// oldest half is forgotten, which lets a forgotten client be written
	// again - the global rate still holds
	clients map[string]time.Time
	// the global budget: the second it is for, and how much of it is used
	second time.Time
	used   int
	// lines not written since the last that was
	unsaid int
	// every line not written, for /metrics
	unlogged atomic.Int64
	write    func(string)
	now      func() time.Time
}

const (
	wsRefusalClientEvery = 10 * time.Second
	wsRefusalPerSecond   = 10
	wsRefusalClients     = 4096
	wsRefusalLineMax     = 300
	wsShownTopic         = 64
)

var wsRefusals = newWsRefusalLog(func(line string) { log.Print(line) })

func newWsRefusalLog(write func(string)) *wsRefusalLog {
	return &wsRefusalLog{clients: map[string]time.Time{}, write: write, now: time.Now}
}

func (l *wsRefusalLog) say(r *http.Request, why string) {
	client := ByClient(r)
	l.mu.Lock()
	now := l.now()
	if last, ok := l.clients[client]; ok && now.Sub(last) < wsRefusalClientEvery {
		l.drop()
		return
	}
	if second := now.Truncate(time.Second); !second.Equal(l.second) {
		l.second, l.used = second, 0
	}
	if l.used >= wsRefusalPerSecond {
		l.drop()
		return
	}
	l.used++
	if len(l.clients) >= wsRefusalClients {
		l.forgetOldest(now)
	}
	l.clients[client] = now
	unsaid := l.unsaid
	l.unsaid = 0
	l.mu.Unlock()
	line := "borgo: /ws refused: " + logText(why, wsRefusalLineMax)
	if unsaid > 0 {
		line += " (and " + strconv.Itoa(unsaid) + " more refusals not written since the last line; borgo_ws_refusals_unlogged_total on /metrics counts them)"
	}
	l.write(line)
}

// drop counts a line not written and lets go of the lock
func (l *wsRefusalLog) drop() {
	l.unsaid++
	l.mu.Unlock()
	l.unlogged.Add(1)
}

// forgetOldest drops every client whose line is older than the interval and,
// if that freed nothing, half of the map: a map of addresses is not a way to
// make the process hold memory
func (l *wsRefusalLog) forgetOldest(now time.Time) {
	for client, at := range l.clients {
		if now.Sub(at) >= wsRefusalClientEvery {
			delete(l.clients, client)
		}
	}
	if len(l.clients) < wsRefusalClients {
		return
	}
	n := 0
	for client := range l.clients {
		delete(l.clients, client)
		if n++; n >= wsRefusalClients/2 {
			break
		}
	}
}
