package borgo

import (
	"context"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// placesFront is a front of `most` renders on a page with one live part, which
// is slow for whoever has no cookie
func placesFront(t *testing.T, guarded bool, most int) (get func(path, ip, cookie string) (int, string), running *atomic.Int32) {
	t.Helper()
	const html = "<html><p>first</p>FALLBACK-A<p>end</p>TAIL</html>"
	running = &atomic.Int32{}
	stop := make(chan struct{})
	s := &liveService{html: html, frame: liveFrame(html, "FALLBACK-A"), guarded: guarded}
	if guarded {
		s.frame = strings.Replace(s.frame, `"guarded":false`, `"guarded":true`, 1)
	}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		if r.Header.Get("Cookie") == "" {
			running.Add(1)
			defer running.Add(-1)
			select {
			case <-stop:
			case <-r.Context().Done():
			}
		}
		line(`["p",0,"<b>x</b>"]`)
	}
	renderer := httptest.NewServer(s)
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: newIsr(nil, nil, func(string) {}), maxRenders: most, renderWait: time.Second}, u, testInternalKey, 8*time.Second))
	t.Cleanup(func() { close(stop); front.Close(); renderer.Close() })
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 256}}
	get = func(path, ip, cookie string) (int, string) {
		q, _ := http.NewRequest("GET", front.URL+path, nil)
		q.Header.Set("X-Forwarded-For", ip)
		if cookie != "" {
			q.Header.Set("Cookie", cookie)
		}
		res, err := client.Do(q)
		if err != nil {
			return 0, err.Error()
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, body := get("/", "9.9.9.9", "a=1"); strings.Contains(body, "<b>x</b>") {
			return get, running
		}
		if time.Now().After(end) {
			t.Fatal("the page was never kept")
		}
	}
}

// one client, on many connections, asks for a page whose part is slow. Its
// share is what it holds of the places of the live parts, with those of its
// requests that wait for it: everybody else's pages have their guards asked
// and their parts drawn
func TestOneClientDoesNotTakeTheLivePlacesOfTheOthers(t *testing.T) {
	for _, guarded := range []bool{true, false} {
		get, running := placesFront(t, guarded, 64)
		stop := make(chan struct{})
		var flood sync.WaitGroup
		for range 110 {
			flood.Add(1)
			go func() {
				defer flood.Done()
				for {
					select {
					case <-stop:
						return
					default:
						get("/", "6.6.6.6", "")
					}
				}
			}()
		}
		for end := time.Now().Add(10 * time.Second); running.Load() < 24; time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("guarded %v: %d slow parts", guarded, running.Load())
			}
		}
		time.Sleep(200 * time.Millisecond)
		for range 12 {
			if code, body := get("/", "9.9.9.9", "a=1"); code != 200 || !strings.Contains(body, "<b>x</b>") {
				t.Errorf("guarded %v: another client is answered %d %s", guarded, code, body)
			}
			if n := running.Load(); n > 24 {
				t.Errorf("guarded %v: one client has %d parts drawn at once", guarded, n)
			}
		}
		close(stop)
		// (what it has open ends with the server's own limit on a part)
		t.Cleanup(flood.Wait)
	}
}

// every place of the live parts is held by a slow one, of as many clients: a
// guard is asked all the same, and what is quick behind it is in the page. A
// slow part more has no place: it is given up, with its place among the renders
func TestAGuardIsAskedWhereNoLivePlaceIsFree(t *testing.T) {
	get, running := placesFront(t, true, 4)
	var slow sync.WaitGroup
	t.Cleanup(slow.Wait)
	for _, ip := range []string{"1.1.1.1", "2.2.2.2", "3.3.3.3"} {
		slow.Add(1)
		go func() { defer slow.Done(); get("/", ip, "") }()
	}
	for end := time.Now().Add(10 * time.Second); running.Load() < 3; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the slow parts were not begun")
		}
	}
	time.Sleep(2 * liveInPlace)
	if code, body := get("/", "9.9.9.9", "a=1"); code != 200 || !strings.Contains(body, "<b>x</b>") {
		t.Errorf("a guard and a quick part: %d %s", code, body)
	}
	began := time.Now()
	if code, body := get("/", "4.4.4.4", ""); code != 200 || !strings.Contains(body, "FALLBACK-A") || !strings.Contains(body, "TAIL") {
		t.Errorf("a slow part with no place: %d %s", code, body)
	}
	if took := time.Since(began); took > 3*time.Second {
		t.Errorf("it was waited for: %v", took)
	}
	if code, body := get("/not-kept", "9.9.9.9", "a=1"); code != 200 {
		t.Errorf("no place was left for a page: %d %s", code, body)
	}
}

// a place of the live parts is given back, however the asking ended
func TestALivePlaceIsGivenBack(t *testing.T) {
	get, _ := placesFront(t, false, 4)
	for n := range 8 {
		if _, body := get("/", "9.9.9.9", "a=1"); !strings.Contains(body, "<b>x</b>") {
			t.Fatalf("visit %d: %s", n, body)
		}
	}
	places := newRenderGate(3, time.Millisecond)
	f := &front{gate: newRenderGate(1, time.Millisecond)}
	f.gate.enter(nil)
	w := httptest.NewRecorder()
	f.liveParts(places)(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != http.StatusServiceUnavailable || len(places.slots) != 0 {
		t.Errorf("%d, %d places held with no render", w.Code, len(places.slots))
	}
}

func TestWhatStaysIsWrittenAsTheRendererWritesIt(t *testing.T) {
	for html, want := range map[string]bool{
		`<b class="a/b=c" data-x='>'>x</b>`: true, "<my-tag a=\"\"/><br/>": true, "<p\n id=\"a\"\t>": true,
		"<template_x></template>": false, "<template.x></template>": false, "<template\x00></template>": false, "<template=></template>": false, "<b_x>": false, "<b\"x\">": false, "</b_>": false,
		`<a b=c/d="></template>">`: false, "<a b=c>": false, "<a b=>": false, "<a b=": false, "<a b": false, `<a b="x"=">">`: false, `<a "b">`: false,
	} {
		if got := staysIn(html); got != want {
			t.Errorf("%q: %v", html, got)
		}
	}
	// nothing taken ends the template it is written in (a name goes on to one of these)
	tags, taken := regexp.MustCompile(`<(/?)template[ />]`), 0
	of := []string{"<template", "</template", "<b", "_", ".", "=", "\"", "'", "/", " ", ">", "\x00", "a", "c", "<template>", "</template>"}
	r := rand.New(rand.NewSource(3))
	for range 300_000 {
		var b strings.Builder
		for n := 2 + r.Intn(7); n > 0; n-- {
			b.WriteString(of[r.Intn(len(of))])
		}
		html, open := b.String(), 0
		if strings.ContainsAny(html, `"'`) || !staysIn(html) {
			continue
		}
		for _, tag := range tags.FindAllStringSubmatch(html, -1) {
			if open++; tag[1] != "" {
				open -= 2
			}
			if open < 0 {
				t.Fatalf("%q", html)
			}
		}
		taken++
	}
	if taken < 1000 {
		t.Errorf("%d texts were taken", taken)
	}
}

// borgo reload while the old build still draws a page the new one guards: it
// is not given out as everybody's after the purge, and what was on its way
// at the purge is purged once more when the old build is done
func TestTheOldBuildGivesNothingToEverybodyAfterAReload(t *testing.T) {
	isolateRegistry(t)
	purged := make(chan string, 99)
	OnPurge(func(p Purge) { purged <- p.Kind + " " + p.Value })
	t.Cleanup(func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() })
	defer startPurges(nil).stop()
	alpha, bravo, b, _ := twoBuilds(t)
	bravo.guards.Store(true)
	alpha.oneLanguage.Store(true)
	bravo.oneLanguage.Store(true)
	if public := ask(b, "/kept").Header().Get("Cache-Control"); !strings.Contains(public, "s-maxage") {
		t.Fatalf("no cache further out is told to keep it: %s", public)
	}
	answered := make(chan *httptest.ResponseRecorder, 1)
	go func() { answered <- ask(b, "/held-copy") }()
	<-alpha.holding
	secondBuild(t)
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	both := func(when string) {
		t.Helper()
		got := map[string]bool{}
		for range 2 {
			select {
			case p := <-purged:
				got[p] = true
			case <-time.After(10 * time.Second):
				t.Fatalf("%s: purged %v", when, got)
			}
		}
		if !got["path /kept"] || !got["path /held-copy"] {
			t.Errorf("%s: purged %v", when, got)
		}
	}
	both("at the reload")
	select {
	case p := <-purged:
		t.Errorf("%s, and the old build is not done", p)
	case <-time.After(2 * reloadDrainLook):
	}
	close(alpha.hold)
	w := <-answered
	if got := w.Header().Get("Cache-Control"); w.Code != 200 || !strings.Contains(w.Body.String(), "alpha") || strings.Contains(got, "public") || strings.Contains(got, "s-maxage") {
		t.Errorf("%d %q %s", w.Code, got, w.Body)
	}
	both("when the old build is done")
}

// two builds behind one address, answering in turn: one guards the page
func TestTablesInTurnPurgeAPathNowAndThen(t *testing.T) {
	was := tenant.On()
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(was) })
	isolateRegistry(t)
	var mu sync.Mutex
	purges := map[string][]time.Time{}
	OnPurge(func(p Purge) {
		mu.Lock()
		purges[p.Kind+" "+p.Value] = append(purges[p.Kind+" "+p.Value], time.Now())
		mu.Unlock()
	})
	t.Cleanup(func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() })
	defer startPurges(nil).stop()
	i := newIsr(nil, nil, func(string) {})
	// a clock that runs twenty times as fast: the ten seconds are half a second
	began := time.Now()
	i.now = func() time.Time { return began.Add(20 * time.Since(began)) }
	i.purgeAfter = func(d time.Duration, f func()) { time.AfterFunc(d/20, f) }
	open := []policyEntry{{pattern: "/a", policy: &isrPolicy{pattern: "/a"}}, {pattern: "/b", policy: &isrPolicy{pattern: "/b"}}}
	guarded := []policyEntry{{pattern: "/a", policy: &isrPolicy{pattern: "/a", guarded: true}}, {pattern: "/b", policy: &isrPolicy{pattern: "/b", guarded: true}}}
	var last time.Time
	for time.Since(began) < 1200*time.Millisecond {
		last = time.Now()
		i.newTable(open, guarded)
		i.newTable(guarded, open)
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(1200 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	for _, of := range []string{"path /a", "path /b", purgeKindTag + " " + everyTenantTag} {
		at := purges[of]
		if len(at) < 2 || len(at) > 4 {
			t.Errorf("%s: purged %d times", of, len(at))
		} else if at[len(at)-1].Before(last) {
			t.Errorf("%s: not after the last change", of)
		} else if at[0].Sub(began) > 300*time.Millisecond {
			t.Errorf("%s: the first was not at once", of)
		}
	}
	if len(purges) != 3 {
		t.Errorf("%v", purges)
	}
	// and what was purged long ago is not remembered
	i.now = func() time.Time { return began.Add(time.Hour) }
	i.newTable(open, guarded[:1])
	if n := len(i.tablePurges); n != 3 {
		t.Errorf("%d paths are remembered", n)
	}
	i.now = func() time.Time { return began.Add(2 * time.Hour) }
	i.newTable(open[:1], nil)
	if n := len(i.tablePurges); n != 2 {
		t.Errorf("%d paths are remembered", n)
	}
}
