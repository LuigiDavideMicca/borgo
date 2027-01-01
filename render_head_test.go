package borgo

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A page request whose head bun would not read is refused by the front, 431,
// without crossing the hop: bun answered 431 and closed while the transport
// was still writing, and past some 40 KiB the visitor got a 503 saying the
// page service was down, with a log line per request (found by the 1.4
// stability soak). /api/* keeps the public port's own limit.
func TestAPageHeadTheRenderServiceWouldNotReadIsRefusedAtTheFront(t *testing.T) {
	var renders atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/__borgo/") {
			renders.Add(1)
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<html>page</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, testRenderWait))
	defer front.Close()

	get := func(path, pad string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, front.URL+path, nil)
		if pad != "" {
			req.Header.Set("X-Pad", pad)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}

	if code, _ := get("/page", strings.Repeat("a", 8<<10)); code != 200 || renders.Load() != 1 {
		t.Fatalf("an 8 KiB header: status %d, renders %d; want 200 and one render", code, renders.Load())
	}
	for _, size := range []int{17 << 10, 48 << 10, 200 << 10} {
		code, body := get("/page", strings.Repeat("a", size))
		if code != http.StatusRequestHeaderFieldsTooLarge {
			t.Fatalf("a %d-byte header on a page: status %d, want 431", size, code)
		}
		if !strings.Contains(body, "too large") {
			t.Fatalf("the refusal says %q", body)
		}
	}
	// a long query is the same head, and since 1.4.1 an address past
	// BORGO_MAX_URL is refused at the door before it is weighed as one: 414
	if code, _ := get("/page?q="+strings.Repeat("q", 20<<10), ""); code != http.StatusRequestURITooLong {
		t.Fatalf("a 20 KiB query on a page: status %d, want 414", code)
	}
	if renders.Load() != 1 {
		t.Fatalf("the render service was asked %d times, want only the first", renders.Load())
	}
	if code, _ := get("/api/hello", strings.Repeat("a", 48<<10)); code != 200 {
		t.Fatalf("a 48 KiB header on /api: status %d, want 200 - the api keeps the port's limit", code)
	}
}

// The estimate is the head the transport writes, within the slack it keeps.
func TestRequestHeadSizeIsTheHeadOnTheWire(t *testing.T) {
	for _, pad := range []int{0, 100, 15000} {
		req, _ := http.NewRequest(http.MethodPost, "http://127.0.0.1:1/a/b?x=1&y=%20z", strings.NewReader("body"))
		req.Header.Set("X-Pad", strings.Repeat("p", pad))
		req.Header.Set("Cookie", "a=b; c=d")
		req.Header.Add("Accept", "text/html")
		req.Header.Add("Accept", "*/*")
		req.Header.Set("User-Agent", "test")
		var buf bytes.Buffer
		if err := req.Write(&buf); err != nil {
			t.Fatal(err)
		}
		wire := bytes.Index(buf.Bytes(), []byte("\r\n\r\n")) + 4
		got := requestHeadSize(req)
		if got > wire || wire-got > renderHeadSlack {
			t.Fatalf("pad %d: estimate %d, wire %d: off by more than the slack %d", pad, got, wire, renderHeadSlack)
		}
	}
}

// A visitor who leaves before the page answers is not the render service
// failing: it was a "did not answer" line in the log and a 503 in the
// counters for every abandoned page (found by the 1.4 stability soak). A
// render service that is down is still both.
func TestAVisitorWhoLeftIsNotARenderFailure(t *testing.T) {
	var logs bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(prev)

	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/__borgo/") {
			http.NotFound(w, r)
			return
		}
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, 10*time.Second)

	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodGet, "/slow-page", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	time.AfterFunc(100*time.Millisecond, cancel)
	front.ServeHTTP(rec, req)
	if rec.Code != statusClientClosed {
		t.Fatalf("a visitor who left: status %d, want %d", rec.Code, statusClientClosed)
	}
	if strings.Contains(logs.String(), "did not answer") {
		t.Fatalf("a visitor who left was logged as the render service failing:\n%s", logs.String())
	}

	renderer.Close()
	rec = httptest.NewRecorder()
	front.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/page", nil))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(logs.String(), "did not answer") {
		t.Fatalf("a render service that is down: status %d, log %q; want 503 and the line", rec.Code, logs.String())
	}
}
