package borgo

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// An origin and a mirror, both on loopback: the origin is borgo's front over
// the fake render service of cdn_test.go, with a mirror key and without
// BORGO_CDN, and a few routes of its own; the mirror is the handler
// serveMirror mounts, on a clock the test moves.
type mirrorRig struct {
	t      *testing.T
	origin *httptest.Server
	mirror *httptest.Server
	m      *mirror
	clock  atomic.Int64
	// 0 up, 1 answering 503, 2 dropping the connection
	down   atomic.Int32
	mu     sync.Mutex
	asked  map[string]int
	client *http.Client
}

func newMirrorRig(t *testing.T) *mirrorRig {
	t.Helper()
	rig := &mirrorRig{t: t, asked: map[string]int{}}
	pages := newIsr(nil, nil, func(string) {})
	setFrontIsr(pages)
	t.Cleanup(func() { setFrontIsr(nil) })
	front := cdnFront(t, frontOptions{isr: pages, ownCSP: true, mirrors: testMirrors,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})

	own := http.NewServeMux()
	own.HandleFunc("GET /cookie", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, s-maxage=60")
		w.Header().Set("Set-Cookie", "seen=1")
		io.WriteString(w, "with a cookie")
	})
	own.HandleFunc("GET /assets/app-1.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", `"app-1"`)
		io.WriteString(w, "console.log(1)")
	})
	own.HandleFunc("GET /who", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		mirrored := "no"
		if m := fromMirror(r); m != nil {
			mirrored = m.name
		}
		io.WriteString(w, ClientIP(r)+" "+requestScheme(r)+" "+r.Host+" "+mirrored)
	})
	// slow answers, for misses that arrive together
	slow := func(cacheControl string, status int) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			time.Sleep(300 * time.Millisecond)
			w.Header().Set("Cache-Control", cacheControl)
			w.WriteHeader(status)
			io.WriteString(w, "slow "+r.URL.Path)
		}
	}
	own.HandleFunc("GET /slow", slow("public, s-maxage=60", 200))
	own.HandleFunc("GET /slow-private", slow("private, no-store", 200))
	own.HandleFunc("GET /slow-failing", slow("no-store", 503))
	// the first request hangs, the next ones are answered at once
	var hung atomic.Int32
	own.HandleFunc("GET /first-hangs", func(w http.ResponseWriter, r *http.Request) {
		if hung.Add(1) == 1 {
			time.Sleep(2 * time.Second)
		}
		w.Header().Set("Cache-Control", "public, s-maxage=60")
		io.WriteString(w, "answered")
	})
	// theme.ts's door for a form without javascript: sets the cookie and
	// sends the visitor back
	own.HandleFunc("/_theme", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Set-Cookie", "borgo_theme=dark; Path=/; Max-Age=31536000")
		w.Header().Set("Cache-Control", "public, s-maxage=60")
		w.Header().Set("Location", "/news")
		w.WriteHeader(http.StatusSeeOther)
	})
	own.Handle("/", front)
	rig.origin = httptest.NewServer(acceptMirrors(testMirrors, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rig.mu.Lock()
		rig.asked[r.Method+" "+r.URL.RequestURI()]++
		rig.mu.Unlock()
		switch rig.down.Load() {
		case 1:
			http.Error(w, "down", http.StatusServiceUnavailable)
			return
		case 2:
			panic(http.ErrAbortHandler)
		}
		own.ServeHTTP(w, r)
	})))
	t.Cleanup(rig.origin.Close)

	originURL, _ := url.Parse(rig.origin.URL)
	cfg := &mirrorConfig{origin: originURL, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey,
		memMax: 1 << 20, diskMax: 1 << 20, staleIfError: time.Hour, timeout: 2 * time.Second}
	cache, err := newMirrorCache(t.TempDir(), cfg.memMax, cfg.diskMax, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	rig.clock.Store(time.Now().UnixNano())
	now := func() time.Time { return time.Unix(0, rig.clock.Load()) }
	cache.now = now
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	rig.m = newMirror(cfg, cache, []*net.IPNet{loopback}, newMetrics(time.Now()))
	rig.m.now = now
	rig.mirror = httptest.NewServer(observeRequests(nil, false, observation{}, rig.m))
	t.Cleanup(rig.mirror.Close)
	rig.client = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return rig
}

func (rig *mirrorRig) advance(d time.Duration) { rig.clock.Add(int64(d)) }

func (rig *mirrorRig) originAsked(target string) int {
	rig.mu.Lock()
	defer rig.mu.Unlock()
	return rig.asked[target]
}

// do asks the mirror as a visitor over https would, through a proxy the
// mirror trusts
func (rig *mirrorRig) do(method, target string, header ...string) (*http.Response, string) {
	rig.t.Helper()
	req, _ := http.NewRequest(method, rig.mirror.URL+target, nil)
	req.Host = "www.example.com"
	req.Header.Set("X-Forwarded-Proto", "https")
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	res, err := rig.client.Do(req)
	if err != nil {
		rig.t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res, string(body)
}

func (rig *mirrorRig) get(target string, header ...string) (*http.Response, string) {
	rig.t.Helper()
	return rig.do("GET", target, header...)
}

func state(res *http.Response) string { return res.Header.Get(mirrorStateHeader) }

func TestMirrorInFrontOfAnOrigin(t *testing.T) {
	rig := newMirrorRig(t)

	t.Run("a shared page: one trip to the origin, then the copy", func(t *testing.T) {
		res, body := rig.get("/news")
		if state(res) != mirrorMiss || !strings.Contains(res.Header.Get("Cache-Control"), "s-maxage") {
			t.Fatalf("first: %s %q", state(res), res.Header.Get("Cache-Control"))
		}
		if res.Header.Get("Surrogate-Key") != "" || res.Header.Get("Cache-Tag") != "" || res.Header.Get("CDN-Tag") != "" {
			t.Error("the tags reached the visitor")
		}
		before := rig.originAsked("GET /news")
		again, body2 := rig.get("/news")
		if state(again) != mirrorHit || body2 != body || again.Header.Get("Age") == "" {
			t.Fatalf("second: %s age %q", state(again), again.Header.Get("Age"))
		}
		if rig.originAsked("GET /news") != before {
			t.Error("a hit reached the origin")
		}
		if again.Header.Get("Content-Security-Policy") == "" || strings.Contains(again.Header.Get("Content-Security-Policy"), "nonce-") {
			t.Errorf("the copy's csp: %q", again.Header.Get("Content-Security-Policy"))
		}
		head, headBody := rig.do("HEAD", "/news", "Accept-Encoding", "gzip")
		if state(head) != mirrorHit || headBody != "" || head.ContentLength <= 0 {
			t.Errorf("HEAD: %s %d %q", state(head), head.ContentLength, headBody)
		}
	})

	t.Run("the origin shares a page with a mirror alone: a visitor asking it directly gets it private", func(t *testing.T) {
		res, err := http.Get(rig.origin.URL + "/news")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if strings.Contains(res.Header.Get("Cache-Control"), "public") {
			t.Errorf("Cache-Control %q without BORGO_CDN", res.Header.Get("Cache-Control"))
		}
	})

	t.Run("a file of the build is kept, and answers a validator", func(t *testing.T) {
		rig.get("/assets/app-1.js")
		res, _ := rig.get("/assets/app-1.js")
		if state(res) != mirrorHit || rig.originAsked("GET /assets/app-1.js") != 1 {
			t.Fatalf("%s, origin asked %d times", state(res), rig.originAsked("GET /assets/app-1.js"))
		}
		res, _ = rig.get("/assets/app-1.js", "If-None-Match", `"app-1"`)
		if res.StatusCode != http.StatusNotModified {
			t.Errorf("If-None-Match: %d", res.StatusCode)
		}
	})

	t.Run("what the origin keeps private is never kept", func(t *testing.T) {
		for range 2 {
			res, _ := rig.get("/plain")
			if state(res) != mirrorMiss || !strings.Contains(res.Header.Get("Cache-Control"), "private") {
				t.Errorf("%s %q", state(res), res.Header.Get("Cache-Control"))
			}
		}
		if rig.originAsked("GET /plain") != 2 {
			t.Errorf("origin asked %d times", rig.originAsked("GET /plain"))
		}
	})

	t.Run("an answer that sets a cookie is never kept", func(t *testing.T) {
		for range 2 {
			res, _ := rig.get("/cookie")
			if res.Header.Get("Set-Cookie") == "" || state(res) == mirrorHit {
				t.Errorf("%s %q", state(res), res.Header.Get("Set-Cookie"))
			}
		}
		if rig.originAsked("GET /cookie") != 2 {
			t.Errorf("origin asked %d times", rig.originAsked("GET /cookie"))
		}
	})

	t.Run("a request with credentials, a session without its csrf cookie, an action: past the store", func(t *testing.T) {
		before := rig.originAsked("GET /news")
		if res, _ := rig.get("/news", "Authorization", "Bearer x"); state(res) != mirrorBypass {
			t.Errorf("Authorization: %s", state(res))
		}
		if res, _ := rig.get("/news", "Cookie", sessionCookie+"=abc"); state(res) != mirrorBypass {
			t.Errorf("a session without a token: %s", state(res))
		}
		if rig.originAsked("GET /news") != before+2 {
			t.Errorf("origin asked %d times, want %d", rig.originAsked("GET /news"), before+2)
		}
		if res, _ := rig.get("/news", "Cookie", sessionCookie+"=abc; "+csrfCookie+"=t"); state(res) != mirrorHit {
			t.Errorf("a session with its token gets the shared copy, as from the origin: %s", state(res))
		}
		res, _ := rig.do("POST", "/api/tasks", "Content-Type", "application/json")
		if state(res) != mirrorBypass || res.StatusCode != 201 {
			t.Errorf("POST: %s %d", state(res), res.StatusCode)
		}
		if res, _ := rig.get("/news?__borgo=props"); state(res) != mirrorBypass {
			t.Errorf("loader data: %s", state(res))
		}
	})

	t.Run("the origin hears the visitor from the mirror, and nobody else", func(t *testing.T) {
		_, body := rig.get("/who", mirrorClientHeader, "6.6.6.6", mirrorKeyHeader, "guess")
		if body != "127.0.0.1 https www.example.com mad" {
			t.Errorf("origin saw %q", body)
		}
		_, body = rig.get("/who", "X-Forwarded-For", "198.51.100.4")
		if body != "198.51.100.4 https www.example.com mad" {
			t.Errorf("through a proxy the mirror trusts, origin saw %q", body)
		}
	})

	t.Run("an alias is the origin's to redirect, and its 308 is never kept", func(t *testing.T) {
		for range 2 {
			res, _ := rig.get("/news/")
			if res.StatusCode != http.StatusPermanentRedirect || res.Header.Get("Location") != "/news" || state(res) == mirrorHit {
				t.Errorf("%d %q %s", res.StatusCode, res.Header.Get("Location"), state(res))
			}
		}
		if n := rig.originAsked("GET /news/"); n != 2 {
			t.Errorf("the origin was asked %d times for the alias", n)
		}
	})

	t.Run("another host goes to the origin under its own name, and is never kept", func(t *testing.T) {
		req, _ := http.NewRequest("GET", rig.mirror.URL+"/who", nil)
		req.Host = "example.com"
		req.Header.Set("X-Forwarded-Proto", "https")
		res, err := rig.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if !strings.Contains(string(body), " example.com ") || state(res) != mirrorBypass {
			t.Errorf("origin saw %q, %s", body, state(res))
		}
	})

	t.Run("the origin's csp of the page is answered as it was", func(t *testing.T) {
		miss, _ := rig.get("/about")
		hit, _ := rig.get("/about")
		if state(hit) != mirrorHit || hit.Header.Get("Content-Security-Policy") != miss.Header.Get("Content-Security-Policy") || hit.Header.Get("Content-Security-Policy") == "" {
			t.Errorf("%s: %q then %q", state(hit), miss.Header.Get("Content-Security-Policy"), hit.Header.Get("Content-Security-Policy"))
		}
	})

	t.Run("a purge by tag and by path reaches the mirror", func(t *testing.T) {
		t.Setenv(mirrorTargetsEnv, "mad="+rig.mirror.URL)
		t.Setenv("BORGO_MIRROR_KEY_MAD", testMirrorKey)
		purges, err := purgeConfigFromEnv()
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		defer startPurges(ctx, purges)()

		rig.get("/about")
		if res, _ := rig.get("/about"); state(res) != mirrorHit {
			t.Fatalf("/about not kept: %s", state(res))
		}
		if res, _ := rig.get("/news"); state(res) != mirrorHit {
			t.Fatalf("/news not kept: %s", state(res))
		}
		if err := RevalidateTag("posts"); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "the tag purge", func() bool { return rig.m.purges.Load() >= 1 })
		if res, _ := rig.get("/news"); state(res) != mirrorMiss {
			t.Errorf("/news after its tag: %s", state(res))
		}
		if res, _ := rig.get("/about"); state(res) != mirrorHit {
			t.Errorf("/about has no such tag: %s", state(res))
		}
		if err := Revalidate("/about"); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "the path purge", func() bool { return rig.m.purges.Load() >= 2 })
		if res, _ := rig.get("/about"); state(res) != mirrorMiss {
			t.Errorf("/about after its path: %s", state(res))
		}
	})

	t.Run("stale while it revalidates, then the new copy", func(t *testing.T) {
		rig.get("/news")
		rig.advance(90 * time.Second)
		before := rig.originAsked("GET /news")
		if res, _ := rig.get("/news"); state(res) != mirrorStale {
			t.Fatalf("inside stale-while-revalidate: %s", state(res))
		}
		waitUntil(t, "the refresh", func() bool { return rig.originAsked("GET /news") > before })
		waitUntil(t, "the new copy", func() bool {
			res, _ := rig.get("/news")
			return state(res) == mirrorHit
		})
	})

	t.Run("the origin down: the stale copy inside stale-if-error, then a page that says so", func(t *testing.T) {
		rig.get("/about")
		rig.advance(11 * time.Minute) // past fresh and stale-while-revalidate (300s each)
		for _, how := range []int32{1, 2} {
			rig.down.Store(how)
			res, body := rig.get("/about")
			if res.StatusCode != 200 || state(res) != mirrorStale || !strings.Contains(body, "/about") {
				t.Errorf("down (%d): %d %s", how, res.StatusCode, state(res))
			}
		}
		res, body := rig.get("/never-seen")
		if res.StatusCode != http.StatusBadGateway || state(res) != mirrorError || !strings.Contains(body, "not answering") {
			t.Errorf("a page never kept: %d %s", res.StatusCode, state(res))
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("the error page may be kept: %q", res.Header.Get("Cache-Control"))
		}
		rig.advance(time.Hour)
		if res, _ := rig.get("/about"); res.StatusCode != http.StatusBadGateway {
			t.Errorf("past stale-if-error: %d %s", res.StatusCode, state(res))
		}
		rig.down.Store(0)
		if res, _ := rig.get("/about"); res.StatusCode != 200 || state(res) != mirrorMiss {
			t.Errorf("back up: %d %s", res.StatusCode, state(res))
		}
	})

	t.Run("health and counters", func(t *testing.T) {
		res, body := rig.get("/healthz")
		if res.StatusCode != 200 || !strings.Contains(body, `"origin":"reachable"`) || !strings.Contains(body, `"mode":"mirror"`) {
			t.Errorf("%d %s", res.StatusCode, body)
		}
		metrics := rig.m.renderMetrics()
		for _, want := range []string{`borgo_mirror_requests_total{result="hit"}`, `borgo_mirror_requests_total{result="stale"}`, "borgo_mirror_purges_total 2"} {
			if !strings.Contains(metrics, want) {
				t.Errorf("no %s in\n%s", want, metrics)
			}
		}
		if rig.m.counts[mirrorHit].Load() == 0 || rig.m.counts[mirrorBypass].Load() == 0 || rig.m.counts[mirrorError].Load() == 0 {
			t.Errorf("hit %d bypass %d error %d", rig.m.counts[mirrorHit].Load(), rig.m.counts[mirrorBypass].Load(), rig.m.counts[mirrorError].Load())
		}
	})
}

func TestMissesTogetherShareOneFetch(t *testing.T) {
	rig := newMirrorRig(t)
	together := func(target string, n int) []string {
		var wg sync.WaitGroup
		results := make([]string, n)
		for i := range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				req, _ := http.NewRequest("GET", rig.mirror.URL+target, nil)
				req.Host = "www.example.com"
				req.Header.Set("X-Forwarded-Proto", "https")
				res, err := rig.client.Do(req)
				if err != nil {
					results[i] = err.Error()
					return
				}
				body, _ := io.ReadAll(res.Body)
				res.Body.Close()
				results[i] = strconv.Itoa(res.StatusCode) + " " + string(body)
			}()
		}
		wg.Wait()
		return results
	}

	t.Run("a shared answer: ten misses, one request to the origin", func(t *testing.T) {
		for _, got := range together("/slow", 10) {
			if got != "200 slow /slow" {
				t.Errorf("a visitor got %q", got)
			}
		}
		if n := rig.originAsked("GET /slow"); n != 1 {
			t.Errorf("the origin was asked %d times", n)
		}
	})

	t.Run("a private answer is nobody else's: each waits, then asks for its own", func(t *testing.T) {
		for _, got := range together("/slow-private", 5) {
			if got != "200 slow /slow-private" {
				t.Errorf("a visitor got %q", got)
			}
		}
		if n := rig.originAsked("GET /slow-private"); n != 5 {
			t.Errorf("the origin was asked %d times, want each visitor's own", n)
		}
	})

	t.Run("an error is not handed to the waiters", func(t *testing.T) {
		for _, got := range together("/slow-failing", 4) {
			if !strings.HasPrefix(got, "503 ") {
				t.Errorf("a visitor got %q", got)
			}
		}
		if n := rig.originAsked("GET /slow-failing"); n != 4 {
			t.Errorf("the origin was asked %d times, want each visitor's own", n)
		}
	})

	t.Run("a wait is bounded", func(t *testing.T) {
		rig.m.flightWait = 100 * time.Millisecond
		defer func() { rig.m.flightWait = 2 * time.Second }()
		leader := make(chan struct{})
		go func() {
			defer close(leader)
			req, _ := http.NewRequest("GET", rig.mirror.URL+"/first-hangs", nil)
			req.Host = "www.example.com"
			req.Header.Set("X-Forwarded-Proto", "https")
			if res, err := rig.client.Do(req); err == nil {
				io.Copy(io.Discard, res.Body)
				res.Body.Close()
			}
		}()
		defer func() { <-leader }()
		time.Sleep(200 * time.Millisecond) // the hanging fetch leads
		started := time.Now()
		res, body := rig.get("/first-hangs")
		if res.StatusCode != 200 || body != "answered" || time.Since(started) > time.Second {
			t.Errorf("the waiter got %d %q after %s", res.StatusCode, body, time.Since(started))
		}
	})
}

func TestOnlyARequestWithoutCookiesFillsTheStore(t *testing.T) {
	rig := newMirrorRig(t)
	for range 2 {
		res, _ := rig.get("/assets/app-1.js", "Cookie", "theme=dark")
		if state(res) == mirrorHit {
			t.Fatal("a visitor with cookies was answered from a copy nobody kept")
		}
	}
	if n := rig.originAsked("GET /assets/app-1.js"); n != 2 {
		t.Fatalf("the origin was asked %d times", n)
	}
	rig.get("/assets/app-1.js")
	if res, _ := rig.get("/assets/app-1.js", "Cookie", "theme=dark"); state(res) != mirrorHit {
		t.Errorf("a visitor with cookies is not answered from a copy a cookieless one filled: %s", state(res))
	}
}

func TestAFillPastItsPlacesOrItsMemoryIsNotKept(t *testing.T) {
	rig := newMirrorRig(t)
	for range mirrorFillsMax {
		rig.m.fills <- struct{}{}
	}
	rig.get("/assets/app-1.js")
	if res, _ := rig.get("/assets/app-1.js"); state(res) == mirrorHit {
		t.Error("kept with every fill's place taken")
	}
	for range mirrorFillsMax {
		<-rig.m.fills
	}
	rig.m.buffered.Store(rig.m.bufferMax)
	rig.get("/assets/app-1.js")
	if res, _ := rig.get("/assets/app-1.js"); state(res) == mirrorHit {
		t.Error("kept past the memory all fills may hold")
	}
	rig.m.buffered.Store(0)
	rig.get("/assets/app-1.js")
	if res, _ := rig.get("/assets/app-1.js"); state(res) != mirrorHit {
		t.Errorf("not kept once there was room: %s", state(res))
	}
	if rig.m.buffered.Load() != 0 {
		t.Errorf("%d bytes still charged after the fills ended", rig.m.buffered.Load())
	}
}

func TestAMirrorOfAMirrorIsRefusedAtBoot(t *testing.T) {
	rig := newMirrorRig(t)
	if err := rig.m.originIsNotAMirror(); err != nil {
		t.Fatalf("a real origin refused: %v", err)
	}
	u, _ := url.Parse(rig.mirror.URL)
	second := newMirror(&mirrorConfig{origin: u, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey, timeout: time.Second, memMax: 1 << 20}, rig.m.cache, nil, nil)
	if err := second.originIsNotAMirror(); err == nil || !strings.Contains(err.Error(), mirrorOfEnv) {
		t.Errorf("a mirror of a mirror: %v", err)
	}
	down, _ := url.Parse("http://127.0.0.1:1")
	third := newMirror(&mirrorConfig{origin: down, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey, timeout: time.Second, memMax: 1 << 20}, rig.m.cache, nil, nil)
	if err := third.originIsNotAMirror(); err != nil {
		t.Errorf("an origin down at boot is refused: %v", err)
	}
}

func TestAMirrorKeepsNoThemedPageAndPassesTheThemeDoor(t *testing.T) {
	rig := newMirrorRig(t)
	for _, cookie := range []string{"", "borgo_theme=dark"} {
		for range 2 {
			var res *http.Response
			if cookie == "" {
				res, _ = rig.get("/themed")
			} else {
				res, _ = rig.get("/themed", "Cookie", cookie)
			}
			if state(res) == mirrorHit || strings.Contains(res.Header.Get("Cache-Control"), "s-maxage") {
				t.Errorf("a themed page (cookie %q): %s %q", cookie, state(res), res.Header.Get("Cache-Control"))
			}
		}
	}
	if n := rig.originAsked("GET /themed"); n != 4 {
		t.Errorf("the origin was asked %d times for a themed page, want every time", n)
	}
	for range 2 {
		res, _ := rig.do("POST", "/_theme", "Content-Type", "application/x-www-form-urlencoded")
		if res.StatusCode != http.StatusSeeOther || res.Header.Get("Set-Cookie") == "" || state(res) != mirrorBypass {
			t.Errorf("POST /_theme: %d %q %s", res.StatusCode, res.Header.Get("Set-Cookie"), state(res))
		}
	}
	for range 2 {
		if res, _ := rig.get("/_theme?theme=dark"); state(res) == mirrorHit || res.Header.Get("Set-Cookie") == "" {
			t.Errorf("GET /_theme kept: %s", state(res))
		}
	}
	if rig.originAsked("POST /_theme") != 2 || rig.originAsked("GET /_theme?theme=dark") != 2 {
		t.Errorf("the theme door: POST %d, GET %d", rig.originAsked("POST /_theme"), rig.originAsked("GET /_theme?theme=dark"))
	}
}

func TestACopyIsAnsweredWithTheLengthOfItsOneBody(t *testing.T) {
	rig := newMirrorRig(t)
	miss, body := rig.get("/about", "Accept-Encoding", "identity")
	hit, again := rig.get("/about", "Accept-Encoding", "identity")
	if state(hit) != mirrorHit || again != body {
		t.Fatalf("%s, %q then %q", state(hit), body, again)
	}
	if hit.ContentLength != int64(len(body)) || (miss.ContentLength >= 0 && miss.ContentLength != hit.ContentLength) {
		t.Errorf("lengths: miss %d, hit %d, body %d", miss.ContentLength, hit.ContentLength, len(body))
	}
}
