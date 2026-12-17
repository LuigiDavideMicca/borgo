package borgo

import (
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// freshWsRefusals gives the test a refusal log of its own, writing where
// log writes, and puts the process's back after
func freshWsRefusals(t *testing.T) *wsRefusalLog {
	t.Helper()
	prev := wsRefusals
	wsRefusals = newWsRefusalLog(func(line string) { log.Print(line) })
	t.Cleanup(func() { wsRefusals = prev })
	return wsRefusals
}

func refusalFrom(addr string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/ws", nil)
	r.RemoteAddr = addr + ":40000"
	return r
}

// I6 of the attack round of 1.4.3: one client with no account wrote 17 MB
// of log in ten seconds through /ws refusals. A client has one line in ten
// seconds, the process ten a second, and the rest are counted
func TestARefusedHandshakeIsLoggedOnceInAWhilePerClient(t *testing.T) {
	var mu sync.Mutex
	var lines []string
	l := newWsRefusalLog(func(line string) { mu.Lock(); lines = append(lines, line); mu.Unlock() })
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	l.now = func() time.Time { return now }

	for range 1000 {
		l.say(refusalFrom("203.0.113.7"), "no topics")
	}
	if len(lines) != 1 {
		t.Fatalf("one client wrote %d lines in one instant, want 1", len(lines))
	}
	if got := l.unlogged.Load(); got != 999 {
		t.Errorf("unlogged = %d, want 999", got)
	}
	// ten seconds on: the client has a line again, saying what was not said
	now = now.Add(wsRefusalClientEvery)
	l.say(refusalFrom("203.0.113.7"), "no topics")
	if len(lines) != 2 || !strings.Contains(lines[1], "999 more refusals not written") {
		t.Fatalf("the next line does not say what was dropped: %q", lines)
	}

	// many clients at once: ten lines a second, whoever they are
	lines = nil
	now = now.Add(time.Minute)
	for i := range 500 {
		l.say(refusalFrom(fmt.Sprintf("198.51.%d.%d", i/250, i%250)), "no topics")
	}
	if len(lines) != wsRefusalPerSecond {
		t.Errorf("500 clients in one second wrote %d lines, want %d", len(lines), wsRefusalPerSecond)
	}
}

func TestARefusalLineIsShortWhateverTheClientAskedFor(t *testing.T) {
	var lines []string
	l := newWsRefusalLog(func(line string) { lines = append(lines, line) })
	topics := strings.Repeat("a%2Cb", 1500)
	_, why := wsTopics("topics=" + topics)
	if why == "" {
		t.Fatal("a topic with a comma was not refused")
	}
	if n := len(why); n > 300 {
		t.Errorf("the refusal itself is %d bytes: the topic is quoted whole", n)
	}
	l.say(refusalFrom("203.0.113.8"), why+strings.Repeat("x", 10000)+"\nforged line")
	if len(lines) != 1 {
		t.Fatalf("lines: %q", lines)
	}
	if n := len(lines[0]); n > 400 {
		t.Errorf("a line is %d bytes", n)
	}
	if strings.Contains(lines[0], "\n") {
		t.Errorf("a client wrote a line break into the log: %q", lines[0])
	}
}

// the measurement of the report, through the relay itself: 500 refused
// handshakes from one address leave one line, and every one is still
// answered 400
func TestAFloodOfRefusedHandshakesDoesNotFloodTheLog(t *testing.T) {
	resetTopicChecks(t)
	CanSubscribe(admitAll)
	var logged syncBuffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	l := freshWsRefusals(t)
	relay := newWSRelay(wsRelayOptions{dev: true})
	srv := httptest.NewServer(relay)
	defer srv.Close()
	path := "/ws?topics=" + strings.Repeat("a%2Cb", 1500)
	for i := range 500 {
		res := relayGet(t, srv, path)
		if res != http.StatusBadRequest {
			t.Fatalf("refusal %d answered %d", i, res)
		}
	}
	if n := strings.Count(logged.String(), "/ws refused"); n != 1 {
		t.Errorf("%d lines for one client's 500 refusals, want 1", n)
	}
	if n := len(logged.String()); n > 1000 {
		t.Errorf("%d bytes of log for one client's 500 refusals", n)
	}
	if got := l.unlogged.Load(); got != 499 {
		t.Errorf("unlogged = %d, want 499", got)
	}
	if out := renderGauges(); !strings.Contains(out, "borgo_ws_refusals_unlogged_total 499") {
		t.Errorf("/metrics does not count them:\n%s", out)
	}
}

func relayGet(t *testing.T, srv *httptest.Server, path string) int {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
	req.Header.Set("Origin", srv.URL)
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	req.Header.Set("Sec-WebSocket-Version", "13")
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	return res.StatusCode
}

