package borgo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// what the cache does not hold is not on disk either. A copy evicted by its
// own store - a query of a page, in a cache full of pages - was still
// written: a file and a map entry per address, with nothing that ever
// removed either.
func TestIsrACopyTheCacheDidNotKeepIsNotSaved(t *testing.T) {
	dir := t.TempDir()
	render, _ := countingRenderer(plainPage("<html>page</html>"))
	i := newIsr(render, &isrPersist{dir: dir, buildID: "b"}, func(string) {})
	for n := range maxCachedPages {
		i.cache.store(fmt.Sprintf("http://example.com\x00/p%d", n), &cachedPage{body: []byte("x")})
	}
	policy := &isrPolicy{manual: true}
	for n := range 20 {
		serve(t, i, policy, fmt.Sprintf("/page?x=%d", n))
	}
	time.Sleep(200 * time.Millisecond)
	i.mu.Lock()
	kept := len(i.saveGen)
	i.mu.Unlock()
	if files, _ := os.ReadDir(dir); len(files) != 0 || kept != 0 {
		t.Errorf("%d files and %d generations for copies the cache does not hold", len(files), kept)
	}
}

// and a page that outgrew the whole budget leaves no old copy behind it, to
// come back at the next boot
func TestIsrAPageTooLargeToKeepLeavesNoFileOfTheOldCopy(t *testing.T) {
	dir := t.TempDir()
	body := "<html>small</html>"
	render := func(r *http.Request) (int, http.Header, string, error) {
		s, h, b := plainPage(body)(r)
		return s, h, b, nil
	}
	i := newIsr(render, &isrPersist{dir: dir, buildID: "b"}, func(string) {})
	i.cache.budget = 4096
	clock := time.Now()
	i.now = func() time.Time { return clock }
	policy := &isrPolicy{seconds: 1}
	serve(t, i, policy, "/grows")
	waitForPairs(t, dir, 2)
	body = "<html>" + strings.Repeat("large ", 4096) + "</html>"
	clock = clock.Add(time.Hour)
	serve(t, i, policy, "/grows")
	waitForPairs(t, dir, 0)
}

// the copies of a page that names the parameters it reads are not limited to
// a few per page, and a restart does not make them so
func TestIsrDeclaredQueriesSurviveARestart(t *testing.T) {
	dir := t.TempDir()
	render, _ := countingRenderer(plainPage("<html>list</html>"))
	persist := &isrPersist{dir: dir, buildID: "b"}
	i := newIsr(render, persist, func(string) {})
	policy := &isrPolicy{manual: true, queryDeclared: true, query: []string{"page"}}
	const pages = maxQueryCopies + 8
	for n := range pages {
		serve(t, i, policy, fmt.Sprintf("/list?page=%d", n))
	}
	waitForPairs(t, dir, 2*pages)
	again := newIsr(render, persist, func(string) {})
	if got := cachedPages(again); got != pages {
		t.Errorf("%d of %d copies came back", got, pages)
	}
	again.drain()
	if files, _ := os.ReadDir(dir); len(files) != 2*pages {
		t.Errorf("%d files left of %d", len(files), 2*pages)
	}
}

// a page that recovered and fails again is said again, on a route with
// parameters as on one without
func TestIsrASecondOutageIsSaidAgain(t *testing.T) {
	var down atomic.Bool
	render := func(r *http.Request) (int, http.Header, string, error) {
		if down.Load() {
			return 0, nil, "", errors.New("render service away")
		}
		s, h, b := plainPage("<html>post</html>")(r)
		return s, h, b, nil
	}
	said := make(chan string, 16)
	i := newIsr(render, nil, func(line string) { said <- line })
	var clock atomic.Int64
	clock.Store(time.Now().UnixNano())
	i.now = func() time.Time { return time.Unix(0, clock.Load()) }
	policy := &isrPolicy{seconds: 1, pattern: "/posts/:slug"}
	settle := func() {
		waitFor(t, func() bool { i.mu.Lock(); defer i.mu.Unlock(); return len(i.inflight) == 0 }, "the render to end")
	}
	serve(t, i, policy, "/posts/a")
	for outage := range 2 {
		down.Store(true)
		clock.Add(int64(time.Hour))
		serve(t, i, policy, "/posts/a")
		select {
		case line := <-said:
			if !strings.Contains(line, "regeneration failed") {
				t.Errorf("%q", line)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("outage %d was not said", outage+1)
		}
		settle()
		down.Store(false)
		clock.Add(int64(time.Hour))
		serve(t, i, policy, "/posts/a")
		settle()
	}
}

// a visitor who leaves while a page is rendered for the cache is let go: the
// request waited for the render all the same, thirty seconds of a render
// service that hangs, with everything it held
func TestIsrAVisitorWhoLeavesDoesNotWaitForTheRender(t *testing.T) {
	render, _, release := heldRenderer("<html>slow</html>")
	i := newIsr(render, nil, func(string) {})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan isrOutcome, 1)
	go func() {
		done <- i.handle(httptest.NewRecorder(), httptest.NewRequest("GET", "/slow", nil).WithContext(ctx), &isrPolicy{manual: true})
	}()
	waitFor(t, func() bool { i.mu.Lock(); defer i.mu.Unlock(); return len(i.inflight) == 1 }, "the render to begin")
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Error("the request of a visitor who left is still waiting")
	}
	// and the render goes on, for whoever asks next
	close(release)
	waitFor(t, func() bool { return cachedPages(i) == 1 }, "the copy to be kept")
}

// pathMatchesKeyByKey is pathMatchesKey as it was written before the path was
// read once for every key
func pathMatchesKeyByKey(path, key string) bool {
	key = keyPath(key)
	matches := func(p, k string) bool {
		if strings.HasSuffix(p, "/*") {
			base := strings.TrimSuffix(p, "/*")
			if base == "" {
				base = "/"
			}
			return k == base || strings.HasPrefix(k, base+"?") || strings.HasPrefix(k, strings.TrimSuffix(p, "*"))
		}
		if strings.HasSuffix(p, "*") {
			return strings.HasPrefix(k, strings.TrimSuffix(p, "*"))
		}
		return k == p || strings.HasPrefix(k, p+"?")
	}
	decoded := func(s string) string {
		if d, err := url.PathUnescape(s); err == nil {
			return d
		}
		return s
	}
	return matches(path, key) || matches(decoded(path), decoded(key))
}

func TestAnInvalidationNamesTheKeysItAlwaysNamed(t *testing.T) {
	parts := []string{"", "/", "/a", "/a/", "/a/b", "/ab", "/a%20b", "/a b", "/a%3Fb", "/a?b", "/a?b=/a/b", "/%zz", "/a*", "/%2A", "*"}
	for _, p := range parts {
		for _, end := range []string{"", "*", "/*"} {
			for _, key := range parts {
				for _, host := range []string{"", "https://app.example" + keyHostSep} {
					if got, want := pathMatchesKey(p+end, host+key), pathMatchesKeyByKey(p+end, host+key); got != want {
						t.Errorf("%q names %q: %v, was %v", p+end, key, got, want)
					}
				}
			}
		}
	}
}
