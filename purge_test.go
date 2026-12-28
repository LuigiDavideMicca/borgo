package borgo

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

const purgeTestSecret = "s3cret-access-key-never-logged"

// a cdn's purge api: records every request, answers with the statuses given
// in turn and then 204
type fakeCdn struct {
	mu       sync.Mutex
	statuses []int
	seen     []string
	keys     []string
	hang     chan struct{}
}

func (f *fakeCdn) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.seen = append(f.seen, r.Method+" "+r.URL.RequestURI()+" "+string(body))
		f.keys = append(f.keys, r.Header.Get("AccessKey"))
		status := 204
		if len(f.statuses) > 0 {
			status, f.statuses = f.statuses[0], f.statuses[1:]
		}
		hang := f.hang
		f.mu.Unlock()
		if hang != nil {
			<-hang
		}
		w.WriteHeader(status)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (f *fakeCdn) requests() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.seen...)
}

func purgeEnv(t *testing.T, vars map[string]string) *purgeConfig {
	t.Helper()
	for _, name := range []string{purgePathEnv, purgePathEnv + "_BODY", purgePrefixEnv, purgePrefixEnv + "_BODY", purgeTagEnv, purgeTagEnv + "_BODY", purgeHeaderEnv, purgeOriginEnv} {
		t.Setenv(name, vars[name])
	}
	cfg, err := purgeConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// the two ready-made configurations of docs/cdn.md, aimed at a fake api
func TestPurgeTemplatesForBunnyAndCloudflare(t *testing.T) {
	cdn := &fakeCdn{}
	api := cdn.server(t).URL

	bunny := purgeEnv(t, map[string]string{
		purgePathEnv:          "POST " + api + "/purge?url={url}",
		purgeTagEnv:           "POST " + api + "/pullzone/123/purgeCache",
		purgeTagEnv + "_BODY": `{"CacheTag":"{tag}"}`,
		purgeHeaderEnv:        "AccessKey: " + purgeTestSecret,
		purgeOriginEnv:        "https://www.example.com, https://example.com",
	})
	ctx := context.Background()
	for _, p := range []Purge{{Kind: purgeKindPath, Value: "/news"}, {Kind: purgeKindPrefix, Value: "/blog/"}, {Kind: purgeKindTag, Value: "front page"}} {
		if err := bunny.send(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{
		"POST /purge?url=https%3A%2F%2Fwww.example.com%2Fnews ",
		"POST /purge?url=https%3A%2F%2Fexample.com%2Fnews ",
		"POST /purge?url=https%3A%2F%2Fwww.example.com%2Fblog%2F%2A ",
		"POST /purge?url=https%3A%2F%2Fexample.com%2Fblog%2F%2A ",
		`POST /pullzone/123/purgeCache {"CacheTag":"front%20page"}`,
	}
	if got := cdn.requests(); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("bunny:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	for _, key := range cdn.keys {
		if key != purgeTestSecret {
			t.Errorf("the header was %q", key)
		}
	}

	cdn.seen = nil
	cloudflare := purgeEnv(t, map[string]string{
		purgePathEnv:             "POST " + api + "/zones/Z/purge_cache",
		purgePathEnv + "_BODY":   `{"files":["{url}"]}`,
		purgePrefixEnv:           "POST " + api + "/zones/Z/purge_cache",
		purgePrefixEnv + "_BODY": `{"prefixes":["{host}{path}"]}`,
		purgeTagEnv:              "POST " + api + "/zones/Z/purge_cache",
		purgeTagEnv + "_BODY":    `{"tags":["{tag}"]}`,
		purgeHeaderEnv:           "Authorization: Bearer " + purgeTestSecret,
		purgeOriginEnv:           "https://www.example.com",
	})
	for _, p := range []Purge{{Kind: purgeKindPath, Value: `/say "hi"`}, {Kind: purgeKindPrefix, Value: "/blog/"}, {Kind: purgeKindTag, Value: "posts"}} {
		if err := cloudflare.send(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	want = []string{
		`POST /zones/Z/purge_cache {"files":["https://www.example.com/say \"hi\""]}`,
		`POST /zones/Z/purge_cache {"prefixes":["www.example.com/blog/"]}`,
		`POST /zones/Z/purge_cache {"tags":["posts"]}`,
	}
	if got := cdn.requests(); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("cloudflare:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestPurgeSettingsAreRefusedAtBootWithoutTheSecret(t *testing.T) {
	cases := []map[string]string{
		{purgePathEnv: "POST http://cdn.example.com/purge?url={url}", purgeOriginEnv: "https://a.example"},
		{purgePathEnv: "POST https://{host}/purge", purgeOriginEnv: "https://a.example"},
		{purgePathEnv: "POST https://api.example.com/purge?url={secret}"},
		{purgePathEnv: "https://api.example.com/purge"},
		{purgePathEnv: "POST https://api.example.com/purge?url={url}"},
		{purgeTagEnv: "POST https://api.example.com/purge", purgeTagEnv + "_BODY": `{"x":"{path}"}`},
		{purgePathEnv + "_BODY": `{"files":[]}`},
		{purgeHeaderEnv: "AccessKey: " + purgeTestSecret},
		{purgePathEnv: "POST https://user:pw@api.example.com/purge"},
		{purgePathEnv: "POST https://api.example.com/purge", purgeHeaderEnv: "Bad Name: " + purgeTestSecret},
	}
	for _, vars := range cases {
		for _, name := range []string{purgePathEnv, purgePathEnv + "_BODY", purgePrefixEnv, purgePrefixEnv + "_BODY", purgeTagEnv, purgeTagEnv + "_BODY", purgeHeaderEnv, purgeOriginEnv} {
			t.Setenv(name, vars[name])
		}
		_, err := purgeConfigFromEnv()
		if err == nil {
			t.Errorf("accepted: %v", vars)
			continue
		}
		if strings.Contains(err.Error(), purgeTestSecret) {
			t.Errorf("the refusal shows the secret: %v", err)
		}
	}
}

func fastQueue(send func(context.Context, Purge) error) (*purgeQueue, *bytes.Buffer, *sync.Mutex) {
	q := newPurgeQueue(send)
	var logs bytes.Buffer
	var mu sync.Mutex
	q.logf = func(format string, args ...any) {
		mu.Lock()
		fmt.Fprintf(&logs, format+"\n", args...)
		mu.Unlock()
	}
	q.backoff = func(int) time.Duration { return time.Millisecond }
	return q, &logs, &mu
}

func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAPurgeIsRetriedUntilTheCdnAnswers(t *testing.T) {
	cdn := &fakeCdn{statuses: []int{503, 429}}
	api := cdn.server(t).URL
	cfg := purgeEnv(t, map[string]string{purgeTagEnv: "POST " + api + "/purge?tag={tag}", purgeHeaderEnv: "AccessKey: " + purgeTestSecret})
	q, logs, mu := fastQueue(cfg.send)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go q.run(ctx)
	q.add(Purge{Kind: purgeKindTag, Value: "posts"})
	waitUntil(t, "three requests", func() bool { return len(cdn.requests()) == 3 })
	time.Sleep(20 * time.Millisecond)
	if n := len(cdn.requests()); n != 3 {
		t.Errorf("%d requests after the cdn answered 204", n)
	}
	mu.Lock()
	defer mu.Unlock()
	if !strings.Contains(logs.String(), "attempt 2 of 6") || !strings.Contains(logs.String(), "503") {
		t.Errorf("logs: %s", logs.String())
	}
	if strings.Contains(logs.String(), purgeTestSecret) || strings.Contains(logs.String(), "tag=posts") {
		t.Errorf("the log shows the secret or the url's query: %s", logs.String())
	}
}

func TestARefusedPurgeIsNotRetried(t *testing.T) {
	cdn := &fakeCdn{statuses: []int{401, 401}}
	api := cdn.server(t).URL
	cfg := purgeEnv(t, map[string]string{purgePathEnv: "POST " + api + "/purge?url={path}", purgeHeaderEnv: "AccessKey: " + purgeTestSecret})
	err := cfg.send(context.Background(), Purge{Kind: purgeKindPath, Value: "/x"})
	if !jobs.IsPermanent(err) {
		t.Fatalf("a 401 is not permanent: %v", err)
	}
	q, logs, mu := fastQueue(cfg.send)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go q.run(ctx)
	q.add(Purge{Kind: purgeKindPath, Value: "/x"})
	waitUntil(t, "the give-up line", func() bool { mu.Lock(); defer mu.Unlock(); return strings.Contains(logs.String(), "given up") })
	if n := len(cdn.requests()); n != 2 {
		t.Errorf("%d requests: a refusal was retried", n)
	}
}

func TestAPurgeGivesUpAfterItsAttempts(t *testing.T) {
	var calls atomic.Int32
	q, logs, mu := fastQueue(func(context.Context, Purge) error {
		calls.Add(1)
		return fmt.Errorf("down: %w", errRetry)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go q.run(ctx)
	q.add(Purge{Kind: purgeKindTag, Value: "t"})
	waitUntil(t, "the give-up line", func() bool { mu.Lock(); defer mu.Unlock(); return strings.Contains(logs.String(), "given up") })
	if calls.Load() != purgeAttempts {
		t.Errorf("%d attempts, want %d", calls.Load(), purgeAttempts)
	}
}

// the request path never waits on a cdn: a hung purge api and a full queue
// cost Revalidate nothing
func TestRevalidateNeverWaitsOnTheCdn(t *testing.T) {
	cdn := &fakeCdn{hang: make(chan struct{})}
	defer close(cdn.hang)
	api := cdn.server(t).URL
	cfg := purgeEnv(t, map[string]string{purgePathEnv: "POST " + api + "/purge?url={path}", purgeTagEnv: "POST " + api + "/tag?t={tag}"})
	var logs bytes.Buffer
	var mu sync.Mutex
	log.SetOutput(&syncWriter{w: &logs, mu: &mu})
	defer log.SetOutput(io.Discard)
	stop := startPurges(cfg).stop
	defer stop()
	if !purgeReaches(true) {
		t.Fatal("no purge sink while a configuration is set")
	}
	// each call, not the sum: a machine under load is slow at 1500 calls,
	// and a call that waited on the cdn would take its ten seconds. The
	// first line a process logs reads the local time zone, which on windows
	// took half a second: read before the clock starts, so the full queue's
	// line is timed as what it is
	log.Print("warming the logger")
	var slowest time.Duration
	for i := range purgeQueueCap * 3 {
		start := time.Now()
		if err := Revalidate(fmt.Sprintf("/p/%d", i)); err != nil {
			t.Fatal(err)
		}
		RevalidateTag("posts")
		slowest = max(slowest, time.Since(start))
	}
	if slowest > 500*time.Millisecond {
		t.Errorf("a revalidation took %s against a hung cdn", slowest)
	}
	waitUntil(t, "the first request", func() bool { return len(cdn.requests()) > 0 })
	mu.Lock()
	full := strings.Contains(logs.String(), "purge queue is full")
	mu.Unlock()
	if !full {
		t.Errorf("a full queue was not said: %s", logs.String())
	}
	stop()
	if purgeReaches(false) {
		t.Error("the sink outlived the stop")
	}
}

type syncWriter struct {
	w  io.Writer
	mu *sync.Mutex
}

func (s *syncWriter) Write(b []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.w.Write(b)
}

func TestRevalidateNamesWhatItDropped(t *testing.T) {
	var got []Purge
	var mu sync.Mutex
	sink := func(p Purge) { mu.Lock(); got = append(got, p); mu.Unlock() }
	purgeSink.Store(&sink)
	defer purgeSink.Store(nil)
	Revalidate("/blog/*")
	Revalidate("/ne%77s/")
	RevalidateTag(" posts ")
	// "/blog/*" drops /blog itself in the app, so the cdn is told its path too
	want := []Purge{{Kind: purgeKindPrefix, Value: "/blog/"}, {Kind: purgeKindPath, Value: "/blog"}, {Kind: purgeKindPath, Value: "/news"}, {Kind: purgeKindTag, Value: "posts"}}
	if len(got) != len(want) {
		t.Fatalf("%v", got)
	}
	ids := map[string]bool{}
	for i := range want {
		if got[i].Kind != want[i].Kind || got[i].Value != want[i].Value || got[i].ID == "" {
			t.Errorf("%d: %+v, want %+v", i, got[i], want[i])
		}
		ids[got[i].ID] = true
	}
	if len(ids) != len(want) {
		t.Error("two purges share an id")
	}
}

func TestOnPurgeTakesThePurges(t *testing.T) {
	isolateRegistry(t)
	got := make(chan Purge, 1)
	OnPurge(func(p Purge) { got <- p })
	t.Cleanup(func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() })
	stop := startPurges(nil).stop
	defer stop()
	RevalidateTag("posts")
	select {
	case p := <-got:
		if p.Kind != purgeKindTag || p.Value != "posts" {
			t.Errorf("%+v", p)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("OnPurge was not called")
	}
}

// a cdn that fails every purge is a line every ten seconds, not a line per
// attempt: six per revalidation, thousands a minute on a busy site (found by
// the 1.4 stability soak). The next line written counts what was left out
func TestAFailingCdnIsNotALinePerAttempt(t *testing.T) {
	var calls atomic.Int32
	q, logs, mu := fastQueue(func(context.Context, Purge) error {
		calls.Add(1)
		return fmt.Errorf("down: %w", errRetry)
	})
	var clock atomic.Int64
	q.now = func() time.Time { return time.Unix(0, clock.Load()) }
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go q.run(ctx)
	go q.run(ctx)
	for i := range 40 {
		q.add(Purge{Kind: purgeKindTag, Value: fmt.Sprint("t", i)})
	}
	waitUntil(t, "every attempt", func() bool { return calls.Load() == 40*purgeAttempts })
	time.Sleep(20 * time.Millisecond)
	mu.Lock()
	lines := strings.Count(logs.String(), "\n")
	mu.Unlock()
	if lines != 2 {
		t.Fatalf("%d lines for %d failed attempts, want one failure and one give-up:\n%s", lines, calls.Load(), logs.String())
	}
	clock.Add(int64(purgeLogEvery))
	q.add(Purge{Kind: purgeKindTag, Value: "late"})
	waitUntil(t, "the next window's line", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return strings.Contains(logs.String(), "more like it not logged")
	})
	mu.Lock()
	defer mu.Unlock()
	if !strings.Contains(logs.String(), fmt.Sprintf("(%d more like it not logged)", 40*(purgeAttempts-1)-1)) {
		t.Fatalf("the next line does not count the failures left out:\n%s", logs.String())
	}
}

// A process told to stop goes on serving for BORGO_SHUTDOWN_DELAY and the
// grace, and an edit saved then has a purge to send. The queue used to end
// with the signal: the cdn kept the old page, and nothing was said.
func TestThePurgesOfAProcessThatIsStoppingAreSent(t *testing.T) {
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "<html></html>") }))
	defer renderer.Close()
	for _, c := range []struct {
		name  string
		hang  chan struct{}
		grace string
	}{
		{"a cdn that answers", nil, "5s"},
		{"a cdn that does not", make(chan struct{}), "300ms"},
	} {
		t.Run(c.name, func(t *testing.T) {
			restoreRegistry(t)
			cdn := &fakeCdn{hang: c.hang}
			api := cdn.server(t).URL
			if c.hang != nil {
				t.Cleanup(func() { close(c.hang) })
			}
			for name, value := range map[string]string{
				"API_PORT": freePort(t), "PORT": freePort(t), "BORGO_RENDER_URL": renderer.URL, "BORGO_INTERNAL_KEY": testInternalKey,
				purgePathEnv: "POST " + api + "/purge?url={path}", "BORGO_SHUTDOWN_DELAY": "300ms", "BORGO_SHUTDOWN_TIMEOUT": c.grace,
			} {
				t.Setenv(name, value)
			}
			var logs bytes.Buffer
			var mu sync.Mutex
			was := log.Writer()
			log.SetOutput(&syncWriter{w: &logs, mu: &mu})
			defer log.SetOutput(was)

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan error, 1)
			go func() { done <- ServeContext(ctx) }()
			waitHealthy(t)
			cancel()
			waitUntil(t, "the drain", draining.Load)
			for _, p := range []string{"/a", "/b", "/c"} {
				if err := Revalidate(p); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("the process waited for the cdn past its grace")
			}
			mu.Lock()
			said := logs.String()
			mu.Unlock()
			if c.hang == nil {
				if seen := cdn.requests(); len(seen) != 3 {
					t.Errorf("the cdn was told %q", seen)
				}
				if strings.Contains(said, "not sent") {
					t.Errorf("said: %s", said)
				}
				return
			}
			if !strings.Contains(said, "stopping with 3 purges not sent") {
				t.Errorf("said: %s", said)
			}
		})
	}
}

// what is waiting for its next attempt is waited for like what is queued, and
// a purge given up is not
func TestAFlushEndsWhenEveryPurgeHas(t *testing.T) {
	cdn := &fakeCdn{statuses: []int{503, 503, 404}}
	api := cdn.server(t).URL
	cfg := purgeEnv(t, map[string]string{purgePathEnv: "POST " + api + "/purge?url={path}"})
	q, _, _ := fastQueue(cfg.send)
	q.backoff = func(int) time.Duration { return 50 * time.Millisecond }
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	go q.run(ctx)
	for _, p := range []string{"/a", "/b", "/a", "/c"} {
		q.add(Purge{Kind: purgeKindPath, Value: p})
	}
	if left := q.flush(ctx); left != 0 || ctx.Err() != nil {
		t.Fatalf("%d left, %v", left, ctx.Err())
	}
	q.mu.Lock()
	open := q.open
	q.mu.Unlock()
	if n := len(cdn.requests()); open != 0 || n < 5 || n > 6 {
		t.Errorf("%d open after %d requests", open, n)
	}
}
