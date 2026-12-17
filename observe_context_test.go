package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A goroutine a handler started, a job it queued, a sweep: what they log
// with the request's context carries the same two ids Log(r) writes, and
// what they log with a context no request made carries neither.
func TestLogContextCarriesTheRequestsIdsOutsideTheHandler(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	defer slog.SetDefault(prev)
	var kept context.Context
	h := observeRequests(nil, false, observation{trusted: trustAll}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Log(r).Info("inside")
		// what a goroutine started here is handed: cancelled with the
		// request, its values still there
		kept = context.WithoutCancel(r.Context())
		w.WriteHeader(204)
	}))
	req := httptest.NewRequest("GET", "/x", nil)
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	LogContext(kept).Warn("later")
	LogContext(context.Background()).Info("a sweep")
	//lint:ignore SA1012 a nil context is what a careless caller passes, and it is the subject here
	LogContext(nil).Info("no context at all")

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 4 {
		t.Fatalf("%q", buf.String())
	}
	var recs []map[string]any
	for _, line := range lines {
		var r map[string]any
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			t.Fatal(err)
		}
		recs = append(recs, r)
	}
	id := rec.Header().Get("X-Request-Id")
	for _, r := range recs[:2] {
		if r["request_id"] != id || r["trace_id"] != "0af7651916cd43dd8448eb211c80319c" {
			t.Errorf("not the request's ids: %v", r)
		}
	}
	for _, r := range recs[2:] {
		if _, has := r["request_id"]; has {
			t.Errorf("an id with no request: %v", r)
		}
		if _, has := r["trace_id"]; has {
			t.Errorf("a trace with no request: %v", r)
		}
	}
}
