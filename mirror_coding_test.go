package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// a mirror of the origin given, with nothing around it
func mirrorOf(t testing.TB, dir string, origin http.HandlerFunc) *mirror {
	t.Helper()
	srv := httptest.NewServer(origin)
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	cfg := &mirrorConfig{origin: u, siteHost: "www.example.com", siteScheme: "http", key: testMirrorKey,
		memMax: 8 << 20, diskMax: 8 << 20, staleIfError: time.Hour, timeout: 2 * time.Second}
	cache, err := newMirrorCache(dir, cfg.memMax, cfg.diskMax, cfg.key, func(string, ...any) {})
	if err != nil {
		t.Fatal(err)
	}
	return newMirror(cfg, cache, nil, nil)
}

func askMirror(m *mirror, target, accept string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", target, nil)
	r.Host = "www.example.com"
	if accept != "" {
		r.Header.Set("Accept-Encoding", accept)
	}
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	return w
}

// The copy a client without compression brought in is for clients like it.
// It was the only copy, so it answered every browser after it: one crawler's
// fetch of a chunk, and the mirror sent that chunk uncompressed to everybody
// for as long as the chunk is fresh, which is a year.
func TestAMirrorDoesNotGiveABrowserTheCopyOfAClientWithoutCompression(t *testing.T) {
	const browser = "gzip, deflate, br, zstd"
	for name, dir := range map[string]string{"in memory": "", "on disk": t.TempDir()} {
		var asked atomic.Int32

		m := mirrorOf(t, dir, func(w http.ResponseWriter, r *http.Request) {
			asked.Add(1)
			w.Header().Set("Cache-Control", immutable)
			if r.URL.Path != "/assets/font.woff2" {
				w.Header().Set("Vary", "Accept-Encoding")
				if enc := pickEncoding(r.Header.Get("Accept-Encoding"), siblingEncodings); enc != "" && r.URL.Path != "/assets/small.js" {
					w.Header().Set("Content-Encoding", enc)
				}
			}
			w.Write([]byte("body of " + r.URL.Path))
		})
		if w := askMirror(m, "/assets/app.js", "identity"); w.Header().Get("Content-Encoding") != "" {
			t.Fatalf("%s: the origin gave %q to a client without compression", name, w.Header().Get("Content-Encoding"))
		}
		first := askMirror(m, "/assets/app.js", browser)
		if first.Header().Get("Content-Encoding") != "br" {
			t.Errorf("%s: a browser was given coding %q", name, first.Header().Get("Content-Encoding"))
		}
		second := askMirror(m, "/assets/app.js", browser)
		if second.Header().Get(mirrorStateHeader) != mirrorHit || second.Header().Get("Content-Encoding") != "br" {
			t.Errorf("%s: then %s, coding %q", name, second.Header().Get(mirrorStateHeader), second.Header().Get("Content-Encoding"))
		}
		if w := askMirror(m, "/assets/app.js", "identity"); w.Header().Get(mirrorStateHeader) != mirrorHit || w.Header().Get("Content-Encoding") != "" {
			t.Errorf("%s: the plain copy: %s, coding %q", name, w.Header().Get(mirrorStateHeader), w.Header().Get("Content-Encoding"))
		}
		if n := asked.Load(); n != 2 {
			t.Errorf("%s: the origin was asked %d times, want once per kind of client", name, n)
		}

		// one the origin does not compress costs each kind of client one
		// question, and one that does not vary costs none
		asked.Store(0)
		for range 3 {
			askMirror(m, "/assets/small.js", "identity")
			askMirror(m, "/assets/small.js", browser)
		}
		if n := asked.Load(); n != 2 {
			t.Errorf("%s: a file the origin never compresses was asked for %d times, want 2", name, n)
		}
		asked.Store(0)
		askMirror(m, "/assets/font.woff2", "identity")
		if w := askMirror(m, "/assets/font.woff2", browser); w.Header().Get(mirrorStateHeader) != mirrorHit || asked.Load() != 1 {
			t.Errorf("%s: a font: %s, origin asked %d times", name, w.Header().Get(mirrorStateHeader), asked.Load())
		}
	}
}

// and it is still there when the origin is not, or when this request could
// not bring in a better one
func TestAMirrorFallsBackOnTheCopyInAnotherCoding(t *testing.T) {
	var down atomic.Bool
	m := mirrorOf(t, "", func(w http.ResponseWriter, r *http.Request) {
		if down.Load() {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Cache-Control", immutable)
		w.Header().Set("Vary", "Accept-Encoding")
		w.Write([]byte("plain"))
	})
	askMirror(m, "/assets/app.js", "identity")
	if w := askMirror(m, "/assets/app.js", "br", "Cookie", "a=b"); w.Header().Get(mirrorStateHeader) != mirrorHit {
		t.Errorf("a visitor with a cookie: %s", w.Header().Get(mirrorStateHeader))
	}
	down.Store(true)
	if w := askMirror(m, "/assets/app.js", "br"); w.Code != 200 || w.Body.String() != "plain" {
		t.Errorf("with the origin down: %d %q", w.Code, w.Body.String())
	}
}

// what a copy answers is known across a restart
func TestAMirrorKnowsWhoACopyIsForAfterARestart(t *testing.T) {
	dir := t.TempDir()
	var asked atomic.Int32
	origin := func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		w.Header().Set("Cache-Control", immutable)
		w.Header().Set("Vary", "Accept-Encoding")
		w.Write([]byte("small"))
	}
	askMirror(mirrorOf(t, dir, origin), "/assets/small.js", "gzip, br")
	if w := askMirror(mirrorOf(t, dir, origin), "/assets/small.js", "gzip, br"); w.Header().Get(mirrorStateHeader) != mirrorHit || asked.Load() != 1 {
		t.Errorf("%s, origin asked %d times", w.Header().Get(mirrorStateHeader), asked.Load())
	}
}

// a visitor who leaves before the origin answers is not an origin that
// failed: it was counted as an error of the mirror's, with a 502
func TestAVisitorWhoLeavesIsNotAnErrorOfTheOrigin(t *testing.T) {
	arrived := make(chan struct{}, 1)
	m := mirrorOf(t, "", func(w http.ResponseWriter, r *http.Request) {
		arrived <- struct{}{}
		<-r.Context().Done()
	})
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-arrived; cancel() }()
	r := httptest.NewRequest("GET", "/slow", nil).WithContext(ctx)
	r.Host = "www.example.com"
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != statusClientClosed || m.counts[mirrorError].Load() != 0 {
		t.Errorf("status %d, %d errors counted", w.Code, m.counts[mirrorError].Load())
	}
	if strings.Contains(w.Body.String(), "not answering") {
		t.Error("the page about the origin was written to nobody")
	}
}

// a copy read back at boot is read from its file once, where the memory
// budget has room for it, and every time where it has not
func TestACopyOfAnEarlierRunIsHeldOnceAskedFor(t *testing.T) {
	dir := t.TempDir()
	origin := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", immutable)
		w.Write([]byte(strings.Repeat("x", 4096)))
	}
	askMirror(mirrorOf(t, dir, origin), "/assets/app.js", "")
	for _, room := range []bool{false, true} {
		m := mirrorOf(t, dir, origin)
		_, before, _ := m.cache.stats()
		if !room {
			m.cache.memMax = before + 100
		}
		for range 2 {
			if w := askMirror(m, "/assets/app.js", ""); w.Header().Get(mirrorStateHeader) != mirrorHit || w.Body.Len() != 4096 {
				t.Fatalf("%s, %d bytes", w.Header().Get(mirrorStateHeader), w.Body.Len())
			}
		}
		_, after, _ := m.cache.stats()
		if want := map[bool]int64{true: before + 4096, false: before}[room]; after != want {
			t.Errorf("room %v: %d bytes in memory, want %d", room, after, want)
		}
		m.cache.purge("all", "")
		if n, mem, disk := m.cache.stats(); n != 0 || mem != 0 || disk != 0 {
			t.Errorf("emptied: %d copies, %d and %d bytes", n, mem, disk)
		}
		askMirror(mirrorOf(t, dir, origin), "/assets/app.js", "")
	}
}

// the copies read back at boot leave in the order they were kept in, the
// oldest first, and not in the order of their files' names, which are hashes
func TestAfterARestartTheOldestCopyLeavesFirst(t *testing.T) {
	dir := t.TempDir()
	c, clock := testMirrorCache(t, dir, 1<<20, 1<<20)
	const copies = 12
	for n := range copies {
		*clock = clock.Add(time.Second)
		putCopy(c, "/p"+strconv.Itoa(n), "", "x")
	}
	again, later := testMirrorCache(t, "", 1<<20, 1<<20)
	*later = *clock
	again.dir = dir
	again.mu.Lock()
	again.load()
	again.entriesMax = copies / 2
	again.trimLocked()
	again.unlock()
	for n := range copies {
		_, kept := again.entries[mirrorID("GET /p"+strconv.Itoa(n), "")]
		if kept != (n >= copies/2) {
			t.Errorf("copy %d of %d: kept %v", n, copies, kept)
		}
	}
}
