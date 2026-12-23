package borgo

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTraceparentIsReadByTheW3CRules(t *testing.T) {
	good := "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
	trace, parent, flags, ok := parseTraceparent(good)
	if !ok || hex.EncodeToString(trace[:]) != "0af7651916cd43dd8448eb211c80319c" || hex.EncodeToString(parent[:]) != "b7ad6b7169203331" || flags != 1 {
		t.Fatalf("%x %x %d %v", trace, parent, flags, ok)
	}
	// a later version: its first four fields, and what follows a dash
	if _, _, _, ok := parseTraceparent("01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00-future"); !ok {
		t.Error("a later version was refused")
	}
	for _, bad := range []string{
		"",
		"00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01-x", // 00 is exactly 55
		"ff-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
		"00-00000000000000000000000000000000-b7ad6b7169203331-01",
		"00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01",
		"00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01",
		"00-0af7651916cd43dd8448eb211c80319c-b7ad6b716920333-01",
		"00_0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
		"00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-0g",
		"01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00x",
	} {
		if _, _, _, ok := parseTraceparent(bad); ok {
			t.Errorf("%q was read", bad)
		}
	}
}

func TestTracestateIsPassedOnOnlyWhenItIsOne(t *testing.T) {
	for v, ok := range map[string]bool{
		"congo=t61rcWkgMzE":                       true,
		"rojo=00f067aa0ba902b7,congo=t61rcWkgMzE": true,
		"tenant@vendor=x":                         true,
		"":                                        false,
		"Upper=x":                                 false,
		"a=b\nc":                                  false,
		"a=":                                      false,
		"=b":                                      false,
		strings.Repeat("a=b,", 33) + "a=b":        false,
		"k=" + strings.Repeat("v", 600):           false,
	} {
		if validTracestate(v) != ok {
			t.Errorf("%q: %v, want %v", v, !ok, ok)
		}
	}
}

func TestATraceIsBelievedFromATrustedProxyAndReplacedFromAnybodyElse(t *testing.T) {
	theirs := "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
	req := httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "10.0.0.2:4000"
	req.Header.Set("traceparent", theirs)
	req.Header.Set("tracestate", "congo=t61rcWkgMzE")
	tr := startTrace(req, trustAll, nil)
	if hex.EncodeToString(tr.trace[:]) != "0af7651916cd43dd8448eb211c80319c" || hex.EncodeToString(tr.parent[:]) != "b7ad6b7169203331" || !tr.sampled || tr.state != "congo=t61rcWkgMzE" {
		t.Fatalf("a trusted proxy's trace was not taken: %+v", tr)
	}
	// on the request, this hop's: a handler that copies the headers passes it on
	if got := req.Header.Get("traceparent"); got != tr.header(tr.span) || strings.Contains(got, "b7ad6b7169203331") {
		t.Errorf("the request carries %q", got)
	}

	req = httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "203.0.113.9:4000"
	req.Header.Set("traceparent", theirs)
	req.Header.Set("tracestate", "congo=t61rcWkgMzE")
	tr = startTrace(req, nil, func() bool { return false })
	if strings.Contains(req.Header.Get("traceparent"), "0af7651916cd43dd8448eb211c80319c") || tr.parent != [8]byte{} || tr.sampled || req.Header.Get("tracestate") != "" {
		t.Errorf("a client's own trace was believed: %+v %q", tr, req.Header.Get("traceparent"))
	}
}

// the front's trace reaches the render service as a hop of its own, the
// render service's api calls are children of that hop, Server-Timing says
// what each took, and the collector is sent all three spans
func TestATraceRunsFromTheFrontThroughTheRenderServiceToTheApi(t *testing.T) {
	collected := make(chan []byte, 16)
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok en" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("an export without its headers: %v", r.Header)
		}
		b, _ := io.ReadAll(r.Body)
		collected <- b
	}))
	defer collector.Close()
	t.Setenv("BORGO_OTEL_ENDPOINT", collector.URL+"/v1/traces")
	t.Setenv("BORGO_OTEL_HEADERS", "Authorization=Bearer%20tok%20en")
	t.Setenv("BORGO_OTEL_SERVICE", "tasks")
	stop, err := startTracing()
	if err != nil {
		t.Fatal(err)
	}
	defer stop()

	api := http.NewServeMux()
	api.HandleFunc("GET /api/posts/{id}", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(5 * time.Millisecond)
		WriteJSON(w, 200, map[string]string{"trace": TraceID(r)})
	})
	internal := httptest.NewServer(internalHandler(testInternalKey, nil, Middleware(api), nil))
	defer internal.Close()

	var hop, apiTrace string
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/posts/7" {
			// the policy table the front asks for: not a page
			http.NotFound(w, r)
			return
		}
		hop = r.Header.Get("traceparent")
		// the loader's call, as util.ts's forwardedClient makes it
		call, _ := http.NewRequest("GET", internal.URL+"/api/posts/7", nil)
		call.Header.Set(internalKeyHeader, testInternalKey)
		call.Header.Set("traceparent", hop)
		res, err := http.DefaultClient.Do(call)
		if err != nil {
			t.Error(err)
			return
		}
		var got map[string]string
		json.NewDecoder(res.Body).Decode(&got)
		res.Body.Close()
		apiTrace = got["trace"]
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(200)
		io.WriteString(w, "<html>post</html>")
	}))
	defer renderer.Close()

	front := frontWith(t, renderer, frontOptions{trusted: trustAll, timing: true})
	req := httptest.NewRequest("GET", "/posts/7", nil)
	req.RemoteAddr = "10.0.0.2:4000"
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	rec := httptest.NewRecorder()
	front.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if !strings.HasPrefix(hop, "00-0af7651916cd43dd8448eb211c80319c-") || strings.Contains(hop, "b7ad6b7169203331") || apiTrace != "0af7651916cd43dd8448eb211c80319c" {
		t.Fatalf("the render service was handed %q, the api saw trace %q", hop, apiTrace)
	}
	timing := rec.Header().Get("Server-Timing")
	if !strings.HasPrefix(timing, "front;dur=") || !strings.Contains(timing, "render;dur=") || !strings.Contains(timing, "api;dur=") {
		t.Fatalf("Server-Timing: %q", timing)
	}
	if !strings.Contains(timing, `cache;desc=`) && rec.Header().Get(cacheStateHeader) != "" {
		t.Errorf("the cache's state is not in %q", timing)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	activeExporter().flush(ctx)
	type span struct {
		TraceID, SpanID, ParentSpanID, Name string
		Kind                                int
	}
	var spans []span
	var service string
	for len(spans) < 3 {
		select {
		case raw := <-collected:
			var doc struct {
				ResourceSpans []struct {
					Resource struct {
						Attributes []struct {
							Key   string
							Value struct{ StringValue string }
						}
					}
					ScopeSpans []struct{ Spans []span }
				}
			}
			if err := json.Unmarshal(raw, &doc); err != nil {
				t.Fatalf("%v: %s", err, raw)
			}
			for _, rs := range doc.ResourceSpans {
				for _, a := range rs.Resource.Attributes {
					if a.Key == "service.name" {
						service = a.Value.StringValue
					}
				}
				for _, ss := range rs.ScopeSpans {
					spans = append(spans, ss.Spans...)
				}
			}
		case <-ctx.Done():
			t.Fatalf("the collector was sent %d spans: %+v", len(spans), spans)
		}
	}
	byName := map[string]span{}
	for _, s := range spans {
		if s.TraceID != "0af7651916cd43dd8448eb211c80319c" {
			t.Errorf("a span of another trace: %+v", s)
		}
		byName[s.Name] = s
	}
	// the page is named by its route, which a front without a route table
	// does not know: its method alone here
	front_, render, call := byName["GET"], byName["render"], byName["GET /api/posts/{id}"]
	if service != "tasks" || front_.ParentSpanID != "b7ad6b7169203331" || render.ParentSpanID != front_.SpanID || call.ParentSpanID != render.SpanID ||
		front_.Kind != 2 || render.Kind != 3 || call.Kind != 2 || !strings.Contains(hop, render.SpanID) {
		t.Fatalf("the spans do not hang together: %+v (hop %s)", byName, hop)
	}
	if _, left := renderCalls.Load(mustSpan(render.SpanID)); left {
		t.Error("the render's api count outlived it")
	}
}

func mustSpan(h string) (s [8]byte) {
	hex.Decode(s[:], []byte(h))
	return s
}

func TestServerTimingIsOffUnlessAskedForAndOnInDev(t *testing.T) {
	for _, tc := range []struct {
		env  string
		dev  bool
		want bool
	}{{"", false, false}, {"", true, true}, {"1", false, true}, {"0", true, false}} {
		t.Setenv("BORGO_SERVER_TIMING", tc.env)
		if on, err := serverTimingEnabled(tc.dev); err != nil || on != tc.want {
			t.Errorf("%q dev=%v: %v %v", tc.env, tc.dev, on, err)
		}
	}
	t.Setenv("BORGO_SERVER_TIMING", "sometimes")
	if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_SERVER_TIMING") {
		t.Errorf("an unreadable switch: %v", err)
	}
	t.Setenv("BORGO_SERVER_TIMING", "")
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	for _, on := range []bool{false, true} {
		rec := httptest.NewRecorder()
		frontWith(t, renderer, frontOptions{timing: on}).ServeHTTP(rec, httptest.NewRequest("GET", "/api/hello", nil))
		got := rec.Header().Get("Server-Timing")
		if on != (got != "") || (on && !strings.Contains(got, "api;dur=")) {
			t.Errorf("timing %v: %q", on, got)
		}
	}
}

func TestTheAccessLogAndLogCarryTheTraceID(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	defer slog.SetDefault(prev)
	h := observeRequests(nil, false, observation{accessLog: true, trusted: trustAll}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Log(r).Info("inside")
		w.WriteHeader(204)
	}))
	req := httptest.NewRequest("GET", "/x", nil)
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00")
	h.ServeHTTP(httptest.NewRecorder(), req)
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("%q", buf.String())
	}
	for _, line := range lines {
		var rec map[string]any
		json.Unmarshal([]byte(line), &rec)
		if rec["trace_id"] != "0af7651916cd43dd8448eb211c80319c" {
			t.Errorf("no trace id in %s", line)
		}
	}
}

func TestTheExporterIsRefusedWhenItsSettingsCannotBeRead(t *testing.T) {
	for name, env := range map[string][2]string{
		"no scheme":   {"BORGO_OTEL_ENDPOINT", "collector:4318"},
		"credentials": {"BORGO_OTEL_ENDPOINT", "https://user:pw@collector/v1/traces"},
		"a header":    {"BORGO_OTEL_HEADERS", "nothing"},
		"a ratio":     {"BORGO_OTEL_SAMPLE", "2"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("BORGO_OTEL_ENDPOINT", "http://127.0.0.1:4318/v1/traces")
			t.Setenv(env[0], env[1])
			if _, _, err := otelFromEnv(); err == nil {
				t.Errorf("%s=%s was taken", env[0], env[1])
			}
		})
	}
	// a ratio decides new traces only, and 0 records none
	t.Setenv("BORGO_OTEL_SAMPLE", "0")
	t.Setenv("BORGO_OTEL_ENDPOINT", "")
	if _, sample, err := otelFromEnv(); err != nil || sample() {
		t.Error("no endpoint, and a new trace was sampled")
	}
	if s := newSampler(0.5); s == nil {
		t.Fatal("no sampler")
	} else {
		hits := 0
		for i := 0; i < 4000; i++ {
			if s() {
				hits++
			}
		}
		if hits < 1600 || hits > 2400 {
			t.Errorf("a ratio of 0.5 sampled %d of 4000", hits)
		}
	}
}

// a collector that is gone costs a log line, never a request
func TestACollectorThatIsDownDoesNotHoldARequest(t *testing.T) {
	dead := httptest.NewServer(http.NotFoundHandler())
	addr := dead.URL
	dead.Close()
	u, _ := url.Parse(addr)
	t.Setenv("BORGO_OTEL_ENDPOINT", "http://"+u.Host+"/v1/traces")
	stop, err := startTracing()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var logged []string
	exp := activeExporter()
	exp.logf = func(f string, a ...any) { mu.Lock(); logged = append(logged, f); mu.Unlock() }
	h := observeRequests(nil, false, observation{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	start := time.Now()
	for i := 0; i < 100; i++ {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
	}
	if time.Since(start) > time.Second {
		t.Errorf("100 requests took %s with the collector down", time.Since(start))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	exp.flush(ctx)
	stop()
	mu.Lock()
	defer mu.Unlock()
	if len(logged) == 0 {
		t.Error("nothing said of the spans that were not sent")
	}
}

// /_image is a front answer like the others: in the trace, and timed
func TestTheImageEndpointCarriesTheTraceAndServerTiming(t *testing.T) {
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	var trace string
	images := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		trace = TraceID(r)
		w.Header().Set("Content-Type", "image/webp")
		w.Write([]byte("webp"))
	})
	front := frontWith(t, renderer, frontOptions{trusted: trustAll, timing: true, images: images})
	req := httptest.NewRequest("GET", "/_image?src=a&w=640", nil)
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	rec := httptest.NewRecorder()
	front.ServeHTTP(rec, req)
	if rec.Code != 200 || trace != "0af7651916cd43dd8448eb211c80319c" || !strings.HasPrefix(rec.Header().Get("Server-Timing"), "front;dur=") {
		t.Fatalf("%d, trace %q, Server-Timing %q", rec.Code, trace, rec.Header().Get("Server-Timing"))
	}
}

// A request in flight when the process is told to stop has its grace, and its
// span is sent like any other. The exporter used to end as the grace began,
// and what finished after it was recorded into a queue nobody read.
func TestTheSpanOfARequestThatEndsInTheGraceIsSent(t *testing.T) {
	var mu sync.Mutex
	var got strings.Builder
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		got.Write(body)
		mu.Unlock()
	}))
	defer collector.Close()
	restoreRegistry(t)
	port := freePort(t)
	t.Setenv("API_PORT", port)
	t.Setenv("BORGO_RENDER_URL", "")
	t.Setenv("BORGO_OTEL_ENDPOINT", collector.URL+"/v1/traces")
	t.Setenv("BORGO_SHUTDOWN_TIMEOUT", "5s")
	entered := make(chan struct{})
	Handle("GET /api/span-in-the-grace", func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		time.Sleep(400 * time.Millisecond)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- ServeContext(ctx) }()
	waitHealthy(t)
	go func() {
		if res, err := http.Get("http://127.0.0.1:" + port + "/api/span-in-the-grace"); err == nil {
			res.Body.Close()
		}
	}()
	<-entered
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	// its path is written without the last segment; /healthz is a monitor's
	if !strings.Contains(got.String(), `"key":"borgo.kind","value":{"stringValue":"api"}`) {
		t.Errorf("the collector was sent %s", got.String())
	}
}
