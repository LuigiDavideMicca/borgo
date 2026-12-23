package borgo

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// what the replay compressed with before the writers were pooled: one writer
// made for the call, the substituted page handed to it whole
func gzipFreshWriter(b []byte) []byte {
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

func gunzip(t testing.TB, b []byte) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("not gzip: %v", err)
	}
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("gzip does not read to its end: %v", err)
	}
	return string(out)
}

// the pooled writer, fed the page in pieces around each nonce, answers the
// bytes the fresh writer answered when it was handed the substituted page
// whole - on a writer that has already compressed something else, which is
// what a pool hands out
func TestIsrGzipReplayIsTheSubstitutedPageByteForByte(t *testing.T) {
	long := strings.Repeat("<tr><td>1</td><td>Item 1</td></tr>", 4000)
	cases := []struct{ name, body, old, fresh string }{
		{"twice", `<html><script nonce="render1">a</script><script nonce="render1">b</script></html>`, "render1", "fresh1"},
		{"first and last bytes", `render1<html></html>render1`, "render1", "0123456789abcdef"},
		{"side by side", `<p>render1render1render1</p>`, "render1", "x"},
		{"a key that overlaps itself", `<p>aaaaa</p>`, "aa", "b"},
		{"absent from the body", `<html>no script</html>`, "render1", "fresh1"},
		{"an empty body", ``, "render1", "fresh1"},
		{"no key", `<html>stored without a nonce</html>`, "", ""},
		{"a page past the deflate window", long + `<script nonce="render1">a</script>` + long + `<script nonce="render1">b</script>`, "render1", "fedcba9876543210fedcba9876543210"},
	}
	for round := 0; round < 2; round++ {
		for _, c := range cases {
			want := c.body
			if c.old != "" {
				want = strings.ReplaceAll(c.body, c.old, c.fresh)
			}
			buf := isrGzipBuffer()
			gzipReplaced(buf, []byte(c.body), c.old, c.fresh)
			if got := gunzip(t, buf.Bytes()); got != want {
				t.Errorf("%s, round %d: unzips to %d bytes that are not the substituted page's %d", c.name, round, len(got), len(want))
			}
			if !bytes.Equal(buf.Bytes(), gzipFreshWriter([]byte(want))) {
				t.Errorf("%s, round %d: the pooled writer's bytes are not the fresh writer's", c.name, round)
			}
			parkIsrGzipBuffer(buf)
		}
	}
	// and the stored copy of a page without a nonce is its own bytes, not a
	// view of a buffer the next call writes over
	first, _, _ := gzipWithSlots([]byte("<html>one</html>"), "")
	second, _, _ := gzipWithSlots([]byte("<html>two, and longer than the first</html>"), "")
	if gunzip(t, first) != "<html>one</html>" || gunzip(t, second) != "<html>two, and longer than the first</html>" {
		t.Error("a stored gzip copy changed when the next one was made")
	}
}

func noncedEntry(nonce string, rows int) *cachedPage {
	body := []byte("<!DOCTYPE html><html><head><title>x</title></head><body>" +
		strings.Repeat("<tr><td>1</td><td>Item 1</td><td>beta</td><td>no</td></tr>", rows) +
		`<script nonce="` + nonce + `">window.__PROPS__={}</script><script nonce="` + nonce + `" src="/assets/client.js"></script></body></html>`)
	entry := &cachedPage{body: body, nonce: nonce, status: 200, storedAt: time.Now(), headers: [][2]string{
		{"Content-Type", "text/html; charset=utf-8"},
		{"Content-Security-Policy", "script-src 'self' 'nonce-" + nonce + "'"},
		{"Vary", "Accept-Encoding"},
	}}
	entry.compress("text/html; charset=utf-8")
	return entry
}

// the stored gzip with another nonce written in its slots unzips to the page
// with that nonce, whatever stands around the slots: gunzip checks the
// checksum too. The text after a nonce that repeats it, or a piece of it, is
// what a back reference would have got wrong
func TestIsrGzipSlots(t *testing.T) {
	const old, fresh = "0123456789abcdef0123456789abcdef", "fedcba9876543210ffffffffffffffff"
	long := strings.Repeat("<tr><td>1</td><td>Item 1</td></tr>", 4000)
	every := make([]byte, 256)
	for i := range every {
		every[i] = byte(i)
	}
	cases := map[string]string{
		"twice":                     `<script nonce="` + old + `">a</script><script nonce="` + old + `">b</script>`,
		"first and last":            old + "<html></html>" + old,
		"side by side":              old + old + old,
		"a piece of it after":       `<a b="` + old + `">` + old[:31] + `" ` + old[1:] + `">` + old[4:20],
		"nowhere":                   "<html></html>",
		"past the window":           long + old + long + old + long,
		"with the first byte tried": "\x00\x01" + old + "\x00\x00" + old,
	}
	for name, body := range cases {
		e := &cachedPage{body: []byte(body), nonce: old}
		e.compress("text/html")
		if e.gz == nil || gunzip(t, e.gz) != body {
			t.Fatalf("%s: the stored gzip is not the page", name)
		}
		if len(e.gzAt) != strings.Count(body, old) {
			t.Errorf("%s: %d slots for %d nonces", name, len(e.gzAt), strings.Count(body, old))
		}
		stored := bytes.Clone(e.gz)
		var buf bytes.Buffer
		e.gzipWithNonce(&buf, fresh)
		if got := gunzip(t, buf.Bytes()); got != strings.ReplaceAll(body, old, fresh) {
			t.Errorf("%s: not the page with the new nonce", name)
		}
		if !bytes.Equal(stored, e.gz) {
			t.Errorf("%s: the stored copy was written to", name)
		}
	}
	// a page with every byte there is has none to stand for the nonce
	if gz, _, _ := gzipWithSlots(append(every, old...), old); gz != nil {
		t.Error("compressed with a stand-in the page contains")
	}
	// a picture is compressed already
	card := &cachedPage{body: []byte("\x89PNG")}
	if card.compress("image/png"); card.gz != nil {
		t.Error("a png was gzipped")
	}
}

// many replays of one stored page at once, each with a nonce of its own: a
// writer or a buffer shared between two of them would put one visitor's
// bytes, or half of them, in the other's response
func TestIsrGzipReplaysAtOnceEachCarryTheirOwnNonce(t *testing.T) {
	const stored = "0123456789abcdef0123456789abcdef"
	entry := noncedEntry(stored, 150)
	i := newIsr(nil, nil, func(string) {})
	var mu sync.Mutex
	next := 0
	i.mint = func() string {
		mu.Lock()
		defer mu.Unlock()
		next++
		return fmt.Sprintf("%032x", next)
	}
	var wg sync.WaitGroup
	errs := make(chan string, 64)
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := 0; n < 50; n++ {
				r := httptest.NewRequest("GET", "/news", nil)
				r.Header.Set("Accept-Encoding", "gzip, br")
				w := httptest.NewRecorder()
				i.respond(w, r, entry, "hit")
				csp := w.Header().Get("Content-Security-Policy")
				nonce := strings.TrimSuffix(strings.TrimPrefix(csp, "script-src 'self' 'nonce-"), "'")
				if len(nonce) != 32 || nonce == stored {
					errs <- "csp " + csp
					return
				}
				if w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("Content-Length") != fmt.Sprint(w.Body.Len()) {
					errs <- fmt.Sprintf("coding %q, length %q for %d bytes", w.Header().Get("Content-Encoding"), w.Header().Get("Content-Length"), w.Body.Len())
					return
				}
				zr, err := gzip.NewReader(w.Body)
				if err != nil {
					errs <- err.Error()
					return
				}
				html, err := io.ReadAll(zr)
				if err != nil {
					errs <- err.Error()
					return
				}
				if want := strings.ReplaceAll(string(entry.body), stored, nonce); string(html) != want {
					errs <- "a replay's body is not the stored page under the nonce its own csp names"
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Error(e)
	}
	// and the stored copy was read, never written
	if strings.Count(string(entry.body), stored) != 2 {
		t.Error("the stored page lost its substitution key")
	}
}

// an identity client's replay is the same substitution with no coding
func TestIsrIdentityReplayOfANoncedPage(t *testing.T) {
	entry := noncedEntry("render1", 3)
	i := newIsr(nil, nil, func(string) {})
	i.mint = func() string { return "fresh1" }
	w := httptest.NewRecorder()
	i.respond(w, httptest.NewRequest("GET", "/news", nil), entry, "hit")
	if w.Header().Get("Content-Encoding") != "" || w.Body.String() != strings.ReplaceAll(string(entry.body), "render1", "fresh1") {
		t.Errorf("coding %q, body %q", w.Header().Get("Content-Encoding"), w.Body.String())
	}
	if !bytes.Contains(entry.body, []byte("render1")) {
		t.Error("the stored page lost its substitution key")
	}
}

// discardResponse is a response nobody reads, for the benchmarks: a recorder
// would be measured along with what it records
type discardResponse struct{ header http.Header }

func (d *discardResponse) Header() http.Header         { return d.header }
func (d *discardResponse) Write(p []byte) (int, error) { return len(p), nil }
func (d *discardResponse) WriteHeader(int)             {}

func benchIsrReplay(b *testing.B, entry *cachedPage, accept string) {
	i := newIsr(nil, nil, func(string) {})
	r := httptest.NewRequest("GET", "/news", nil)
	if accept != "" {
		r.Header.Set("Accept-Encoding", accept)
	}
	b.SetBytes(int64(len(entry.body)))
	b.ReportAllocs()
	for b.Loop() {
		i.respond(&discardResponse{header: http.Header{}}, r, entry, "hit")
	}
}

// a cache hit on an 8.8 kB page whose scripts carry a nonce, which in
// production is every page that hydrates
func BenchmarkIsrReplayNoncedGzip(b *testing.B) {
	benchIsrReplay(b, noncedEntry("0123456789abcdef0123456789abcdef", 150), "gzip, br")
}

func BenchmarkIsrReplayNoncedIdentity(b *testing.B) {
	benchIsrReplay(b, noncedEntry("0123456789abcdef0123456789abcdef", 150), "")
}

// hits of one page while another, a large one, is rendered over and over:
// what of a render's work is done under the lock every hit takes
func BenchmarkIsrHitBesideRenders(b *testing.B) {
	large := strings.Repeat("<li>a row of a long table, number "+strings.Repeat("0123456789", 6)+"</li>\n", 5000)
	render := func(r *http.Request) (int, http.Header, string, error) {
		h := http.Header{"Content-Type": {"text/html; charset=utf-8"}}
		if r.URL.Path == "/large" {
			return 200, h, large, nil
		}
		return 200, h, "<html>small</html>", nil
	}
	i := newIsr(render, nil, func(string) {})
	policy := &isrPolicy{manual: true}
	ask := func(path string) {
		i.handle(&discardResponse{header: http.Header{}}, httptest.NewRequest("GET", path, nil), policy)
	}
	ask("/small")
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			select {
			case <-stop:
				return
			default:
				i.invalidatePath("/large")
				ask("/large")
			}
		}
	}()
	var slowest time.Duration
	for b.Loop() {
		began := time.Now()
		ask("/small")
		slowest = max(slowest, time.Since(began))
	}
	close(stop)
	<-stopped
	b.ReportMetric(float64(slowest.Microseconds()), "slowest-us")
}
