package borgo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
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

// the render limit reached is not the page's failure. It was remembered as
// one, so for five seconds every visitor of a cacheable page was given a
// render of their own, and those waiting on the refused one asked for theirs
// at once: a render each, of the one page everybody shares, at the moment
// there is no room for any
func TestIsrTheRenderLimitDoesNotSendEveryVisitorToARenderOfTheirOwn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var busy atomic.Bool
		busy.Store(true)
		var asked atomic.Int32
		began, release := make(chan struct{}), make(chan struct{})
		i := newIsr(func(r *http.Request) (int, http.Header, string, error) {
			asked.Add(1)
			if busy.Load() {
				close(began)
				<-release
				return 0, nil, "", errRendersBusy
			}
			s, h, b := plainPage("<html>shared</html>")(r)
			return s, h, b, nil
		}, nil, func(string) {})
		policy := &isrPolicy{manual: true}
		type answer struct {
			code int
			out  isrOutcome
		}
		const visitors = 20
		answers := make(chan answer, visitors)
		ask := func() {
			w := httptest.NewRecorder()
			out := i.handle(w, httptest.NewRequest("GET", "/news", nil), policy)
			answers <- answer{w.Code, out}
		}
		go ask()
		<-began
		for range visitors - 1 {
			go ask()
		}
		synctest.Wait() // all of them wait for the one render
		busy.Store(false)
		close(release)
		for range visitors {
			// 200 for one that arrived after the refusal, and asked again
			if a := <-answers; a.out != isrServed || (a.code != http.StatusServiceUnavailable && a.code != http.StatusOK) {
				t.Fatalf("a visitor at the limit: %d, outcome %v", a.code, a.out)
			}
		}
		if w, out := serve(t, i, policy, "/news"); out != isrServed || w.Code != 200 {
			t.Errorf("the next visitor: %d, outcome %v", w.Code, out)
		}
		if n := asked.Load(); n != 2 {
			t.Errorf("%d shared renders", n)
		}
	})
}

// a page invalidated and rendered again before the old files were removed
// keeps the new ones: the removal took whatever stood under the name
func TestIsrACopyRenderedAgainAtOnceKeepsItsFile(t *testing.T) {
	dir := t.TempDir()
	i := newIsr(nil, &isrPersist{dir: dir, buildID: "b"}, func(string) {})
	const key = "http://example.com\x00/news"
	put := func(body string) {
		entry := newCachedPage(200, http.Header{"Content-Type": {"text/html"}}, body, &isrPolicy{manual: true}, time.Now(), nil)
		i.cache.store(key, entry)
		i.saveEntry(key, entry)
	}
	onDisk := func() string { b, _ := os.ReadFile(i.fileFor(key) + ".html"); return string(b) }
	i.mu.Lock()
	put("old")
	i.mu.Unlock()
	// not by reading the file: on windows an open file cannot be replaced
	landed := func() bool { i.mu.Lock(); defer i.mu.Unlock(); return i.landed[key] }
	waitFor(t, landed, "the first copy")
	waitForPairs(t, dir, 2)
	i.mu.Lock()
	i.cache.remove(key, true)
	put("new")
	i.mu.Unlock()
	waitFor(t, landed, "the second copy")
	waitForPairs(t, dir, 2)
	i.drain()
	if got := onDisk(); got != "new" {
		t.Errorf("the new copy's file holds %q", got)
	}
	// and a copy dropped for good leaves nothing
	i.mu.Lock()
	i.cache.remove(key, true)
	i.mu.Unlock()
	i.drain()
	waitForPairs(t, dir, 0)
}

// A disk that stops answering holds a few writers, not one for each copy: a
// thread of the system's each, they ended the process at 10,000
func TestIsrASlowDiskHoldsFewWriters(t *testing.T) {
	i := newIsr(nil, &isrPersist{dir: t.TempDir(), buildID: "b"}, func(string) {})
	policy := &isrPolicy{seconds: 60}
	save := func(key, body string) {
		i.mu.Lock()
		defer i.mu.Unlock()
		entry := newCachedPage(200, http.Header{"Content-Type": {"text/html"}}, body, policy, time.Now(), nil)
		i.cache.store(key, entry)
		i.saveEntry(key, entry)
	}
	key := func(n int) string { return fmt.Sprintf("http://localhost/p%d", n) }
	const pages, times = 100, 5
	before := runtime.NumGoroutine()
	i.diskMu.Lock()
	for round := range times {
		for n := range pages {
			save(key(n), fmt.Sprintf("<html>%d of %d</html>", round, n))
		}
	}
	if more := runtime.NumGoroutine() - before; more > diskSavers {
		t.Errorf("%d writers wait for the disk, want %d at most", more, diskSavers)
	}
	i.mu.Lock()
	i.cache.remove(key(0), true)
	waiting := len(i.toSave)
	i.mu.Unlock()
	if waiting > pages {
		t.Errorf("%d writes wait, for %d pages", waiting, pages)
	}
	i.diskMu.Unlock()
	i.drain()
	// each page's newest copy lands, and the dropped one's does not
	read := func(n int) string {
		body, _ := os.ReadFile(i.fileFor(key(n)) + ".html")
		return string(body)
	}
	deadline := time.Now().Add(20 * time.Second)
	for n := 1; n < pages; n++ {
		want := fmt.Sprintf("<html>%d of %d</html>", times-1, n)
		for read(n) != want {
			if time.Now().After(deadline) {
				t.Fatalf("page %d on disk is %q, want %q", n, read(n), want)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	for {
		i.mu.Lock()
		left := i.savers
		i.mu.Unlock()
		if left == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d writers never end", left)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := read(0); got != "" {
		t.Errorf("a dropped page is on disk: %q", got)
	}
}
