package borgo

import (
	"bytes"
	"encoding/json"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func observed(t *testing.T, watch observation, remote string, inbound string, h http.HandlerFunc) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/orders/7?token=secret", nil)
	r.RemoteAddr = remote
	if inbound != "" {
		r.Header.Set("X-Request-Id", inbound)
	}
	w := httptest.NewRecorder()
	observeRequests(nil, false, watch, h).ServeHTTP(w, r)
	return w
}

// Every request has an id: on the response, on the request the handler
// sees, and in RequestID. A caller who could choose it could write another
// request's name into the log, so it is believed from a proxy and from
// nobody else.
func TestEveryRequestHasAnIDAndOnlyAProxyMayNameIt(t *testing.T) {
	_, private, _ := net.ParseCIDR("10.0.0.0/8")
	watch := observation{trusted: []*net.IPNet{private}}
	var seen, header string
	h := func(w http.ResponseWriter, r *http.Request) {
		seen, header = RequestID(r), r.Header.Get("X-Request-Id")
	}

	w := observed(t, watch, "203.0.113.9:4000", "", h)
	minted := w.Header().Get("X-Request-Id")
	if len(minted) != 24 || seen != minted || header != minted {
		t.Fatalf("a request with no id is given one, the same everywhere: response %q, RequestID %q, header %q", minted, seen, header)
	}
	if again := observed(t, watch, "203.0.113.9:4000", "", h).Header().Get("X-Request-Id"); again == minted {
		t.Fatalf("two requests share the id %q", again)
	}

	// a stranger's choice is replaced
	w = observed(t, watch, "203.0.113.9:4000", "chosen-by-the-client", h)
	if got := w.Header().Get("X-Request-Id"); got == "chosen-by-the-client" || seen != got {
		t.Fatalf("an untrusted peer named the request: %q", got)
	}
	// a proxy's is kept: it is the name its own log carries
	w = observed(t, watch, "10.1.2.3:4000", "edge-7f3a.42", h)
	if got := w.Header().Get("X-Request-Id"); got != "edge-7f3a.42" || seen != got {
		t.Fatalf("a trusted proxy's id is kept: %q", got)
	}
	// unless it is not something a log line can carry
	for _, bad := range []string{"two words", "line\nbreak", `quote"d`, strings.Repeat("a", 129)} {
		if got := observed(t, watch, "10.1.2.3:4000", bad, h).Header().Get("X-Request-Id"); got == bad || len(got) != 24 {
			t.Errorf("%q from a proxy was kept as %q", bad, got)
		}
	}
	// outside the public port there is none, and Log is the plain logger
	if RequestID(httptest.NewRequest(http.MethodGet, "/", nil)) != "" {
		t.Error("a request that did not come through the port has an id")
	}
}

// captured: slog's default for the length of a test, as json into a buffer
func captured(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	before := slog.Default()
	beforeFlags, beforeOut := log.Flags(), log.Writer()
	slog.SetDefault(slog.New(slog.NewJSONHandler(capturedWriter{&buf}, nil)))
	t.Cleanup(func() {
		slog.SetDefault(before)
		log.SetFlags(beforeFlags)
		log.SetOutput(beforeOut)
	})
	return &buf
}

// a record is written when its request ends, on the server's goroutine,
// and a test that waits for one reads the buffer meanwhile: both under this
var capturedMu sync.Mutex

type capturedWriter struct{ buf *bytes.Buffer }

func (w capturedWriter) Write(p []byte) (int, error) {
	capturedMu.Lock()
	defer capturedMu.Unlock()
	return w.buf.Write(p)
}

func records(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	capturedMu.Lock()
	text := buf.String()
	capturedMu.Unlock()
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		if line == "" {
			continue
		}
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("a log line that is not json: %q", line)
		}
		out = append(out, rec)
	}
	return out
}

// One record per request, when it ends: what was asked without its query,
// what was answered, how long it took, and the id that ties it to whatever
// the handler logged.
func TestTheAccessLogWritesOneRecordPerRequest(t *testing.T) {
	buf := captured(t)
	h := func(w http.ResponseWriter, r *http.Request) {
		Log(r).Warn("charge failed", "order", 7)
		log.Print("a line from the standard logger")
		w.WriteHeader(http.StatusPaymentRequired)
		w.Write([]byte("no"))
	}
	w := observed(t, observation{accessLog: true}, "203.0.113.9:4000", "", h)
	id := w.Header().Get("X-Request-Id")

	recs := records(t, buf)
	if len(recs) != 3 {
		t.Fatalf("want the handler's two lines and the request's own, got %d: %s", len(recs), buf.String())
	}
	if recs[0]["msg"] != "charge failed" || recs[0]["request_id"] != id || recs[0]["level"] != "WARN" {
		t.Errorf("Log(r) carries the request's id: %v", recs[0])
	}
	if recs[1]["msg"] != "a line from the standard logger" {
		t.Errorf("the standard logger comes out through the same handler: %v", recs[1])
	}
	access := recs[2]
	if access["msg"] != "request" || access["request_id"] != id || access["method"] != "GET" || access["path"] != "/orders/[...]" ||
		access["status"] != float64(402) || access["bytes"] != float64(2) || access["client"] != "203.0.113.9" {
		t.Errorf("the access record: %v", access)
	}
	if _, timed := access["duration_ms"].(float64); !timed {
		t.Errorf("the access record has no duration: %v", access)
	}
	if strings.Contains(buf.String(), "secret") {
		t.Errorf("the query string reached the log: %s", buf.String())
	}

	// off, which is the default, a request writes nothing of its own
	buf.Reset()
	observed(t, observation{}, "203.0.113.9:4000", "", func(w http.ResponseWriter, r *http.Request) {})
	if buf.Len() != 0 {
		t.Errorf("with the access log off: %s", buf.String())
	}
}

func TestLogSwitchesAreRefusedWhenUnreadable(t *testing.T) {
	t.Setenv("BORGO_ACCESS_LOG", "yes please")
	if _, err := accessLogEnabled(); err == nil || !strings.Contains(err.Error(), "BORGO_ACCESS_LOG") {
		t.Errorf("BORGO_ACCESS_LOG: %v", err)
	}
	t.Setenv("BORGO_ACCESS_LOG", "1")
	if on, err := accessLogEnabled(); err != nil || !on {
		t.Errorf("BORGO_ACCESS_LOG=1: %v %v", on, err)
	}
	for value, want := range map[string]string{"": "text", "text": "text", "json": "json"} {
		t.Setenv("BORGO_LOG_FORMAT", value)
		if got, err := logFormat(); err != nil || got != want {
			t.Errorf("BORGO_LOG_FORMAT=%q: %q %v", value, got, err)
		}
	}
	t.Setenv("BORGO_LOG_FORMAT", "JSON ")
	if _, err := logFormat(); err == nil || !strings.Contains(err.Error(), "BORGO_LOG_FORMAT") {
		t.Errorf("an unreadable format: %v", err)
	}
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_LOG_FORMAT") {
		t.Errorf("CheckEnv lets an unreadable log format through: %v", err)
	}
}
