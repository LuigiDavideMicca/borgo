package borgo

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAnInterimAnswerIsNotTheStatusCounted(t *testing.T) {
	m := newMetrics(time.Unix(0, 0))
	h := observeRequests(m, false, observation{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setRouteLabel(r, "GET /api/hinted")
		w.WriteHeader(http.StatusEarlyHints)
		w.WriteHeader(http.StatusNotFound)
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/hinted", nil))
	if out := m.render(time.Unix(0, 0)); !strings.Contains(out, `status="404"`) || strings.Contains(out, `status="103"`) {
		t.Errorf("the interim status was counted:\n%s", out)
	}
}

func TestARequestCutShortIsStillWrittenDown(t *testing.T) {
	var lines bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&lines, nil)))
	defer slog.SetDefault(old)
	m := newMetrics(time.Unix(0, 0))
	h := observeRequests(m, false, observation{accessLog: true}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setRouteLabel(r, "GET /api/export")
		w.Write([]byte("half"))
		panic(http.ErrAbortHandler)
	}))
	func() {
		defer func() {
			if v := recover(); v != http.ErrAbortHandler {
				t.Errorf("recovered %v, want ErrAbortHandler to pass through", v)
			}
		}()
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/export", nil))
	}()
	if !strings.Contains(lines.String(), `"route":"GET /api/export"`) {
		t.Errorf("no access record: %q", lines.String())
	}
	if !strings.Contains(m.render(time.Unix(0, 0)), `borgo_http_requests_total{route="GET /api/export",status="200"} 1`) {
		t.Error("the request was not counted")
	}
}
