package borgo

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

// An app whose pages include a parameter at the root - pages/[fw].tsx -
// matches every one-segment address in its page table, the front's own doors
// among them: GET /metrics was logged as path=/[fw], a page nobody asked for.
func TestTheFrontsOwnDoorsAreLoggedUnderTheirOwnNames(t *testing.T) {
	pages := compileRoutes("1", []policyEntry{{pattern: "/"}, {pattern: "/:fw"}})
	names := newPathNames(nil, func() *routeTable { return pages })
	for _, tc := range []struct {
		path, kind, want string
	}{
		{"/metrics", kindMonitor, "/metrics"},
		{"/healthz", kindMonitor, "/healthz"},
		{"/readyz", kindMonitor, "/readyz"},
		{"/x/../metrics", kindMonitor, "/metrics"},
		{"/_vitals", kindVitals, "/_vitals"},
		{"/ws", kindWebSocket, "/ws"},
		// a page of the table is still named by its route
		{"/react", kindDocument, "/[fw]"},
	} {
		label := routeLabel{kind: tc.kind}
		if got := loggedPath(tc.path, &label, names); got != tc.want {
			t.Errorf("%s (%s): logged as %q, want %q", tc.path, tc.kind, got, tc.want)
		}
	}
}

// the same through the front: one record, its path the door's own
func TestMetricsIsLoggedAsMetricsBesideARootParameter(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{
				"boot":   1,
				"routes": []map[string]any{{"pattern": "/"}, {"pattern": "/:fw"}},
			})
			return
		}
		io.WriteString(w, "<html>page</html>")
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{
		access: true, trusted: trustAll, metrics: newMetrics(time.Now()),
	}, u, testInternalKey, testRenderWait)
	// the tables are read by the first request that could be a page
	front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/react", nil))
	buf := captured(t)
	for _, target := range []string{"/react", "/metrics", "/healthz"} {
		front.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, target, nil))
	}
	var logged []map[string]any
	for _, rec := range records(t, buf) {
		if rec["msg"] == "request" {
			logged = append(logged, rec)
		}
	}
	if len(logged) != 3 {
		t.Fatalf("want three records, got %d:\n%s", len(logged), buf.String())
	}
	for i, want := range []string{"/[fw]", "/metrics", "/healthz"} {
		if logged[i]["path"] != want {
			t.Errorf("record %d: path=%v kind=%v, want path %s", i, logged[i]["path"], logged[i]["kind"], want)
		}
	}
}
