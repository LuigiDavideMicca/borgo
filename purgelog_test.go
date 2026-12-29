package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// a kept page is made from what the components in it are made from: their
// tags, and the shortest of their times

func keptPage(kept string, during func()) (sharedRenderer, *int32) {
	return countingRenderer(func(r *http.Request) (int, http.Header, string) {
		if during != nil {
			during()
		}
		s, h, b := plainPage("<html>x</html>")(r)
		if kept != "" {
			h.Set(keptHeader, kept)
		}
		return s, h, b
	})
}

func cacheState(t *testing.T, i *isr, policy *isrPolicy, path string) string {
	t.Helper()
	w, _ := serve(t, i, policy, path)
	if w.Header().Get(keptHeader) != "" {
		t.Errorf("%s: the header reached the visitor", path)
	}
	return w.Header().Get(cacheStateHeader)
}

func keptSaid(tags string) string { return "-;" + url.PathEscape(tags) }

func TestATagOfAComponentDropsThePageItIsIn(t *testing.T) {
	log := keepsComponents(t)
	render, _ := keptPage(keptSaid(`["one","caf\u00e9, too"]`), nil)
	i := newIsr(render, nil, func(string) {})
	// with room behind it: another page's copy would be given the tags written there
	room := append(make([]string, 0, 8), "page")
	policy := &isrPolicy{manual: true, tags: room}
	for _, tag := range []string{"one", "café, too", "page"} {
		cacheState(t, i, policy, "/p")
		if got := cacheState(t, i, policy, "/p"); got != "hit" {
			t.Fatalf("before: %q", got)
		}
		log.note("", tag)
		i.invalidateTag("another")
		i.invalidateTag(tag)
		if got := cacheState(t, i, policy, "/p"); got != "miss" {
			t.Errorf("after %s: %q", tag, got)
		}
	}
	if behind := room[:8]; strings.Join(behind, "") != "page" {
		t.Errorf("written into the page's policy: %q", behind)
	}
}

func TestAPageIsAsOldAsItsFirstComponent(t *testing.T) {
	keepsComponents(t)
	for kept, after := range map[string]time.Duration{"5000;%5B%5D": 5 * time.Second, "900;%5B%5D": 900 * time.Millisecond, "0;%5B%5D": 0, "-5;%5B%5D": 0, "x;%5B%5D": 0} {
		for _, policy := range []*isrPolicy{{manual: true}, {seconds: 60}} {
			render, n := keptPage(kept, nil)
			i := newIsr(render, nil, func(string) {})
			var skew atomic.Int64
			start := time.Now()
			i.now = func() time.Time { return start.Add(time.Duration(skew.Load())) }
			cacheState(t, i, policy, "/p")
			if after > 0 {
				skew.Store(int64(after - 1))
				if got := cacheState(t, i, policy, "/p"); got != "hit" {
					t.Errorf("%s: %q before its time", kept, got)
				}
			}
			skew.Store(int64(after))
			if got := cacheState(t, i, policy, "/p"); got != "stale" {
				t.Errorf("%s: %q at its time", kept, got)
			}
			waitFor(t, func() bool { return atomic.LoadInt32(n) == 2 }, "the next copy")
			waitFor(t, func() bool { i.mu.Lock(); defer i.mu.Unlock(); return len(i.inflight) == 0 }, "the regeneration")
		}
	}
}

// the page's own tags do not say what is in it, so only the log can tell that
// a component of the page being rendered was purged
func TestAPageWhoseComponentWasPurgedAsItWasRenderedIsNotStored(t *testing.T) {
	log := keepsComponents(t)
	for name, c := range map[string]struct {
		during func()
		stored bool
	}{
		"its tag":     {func() { log.note("", "one") }, false},
		"everything":  {func() { log.note("", "") }, false},
		"another tag": {func() { log.note("", "two") }, true},
		"a tenant's":  {func() { log.note("a", "one") }, true},
		"too many": {func() {
			for range 3 * purgesHeld {
				log.note("", "two")
			}
		}, false},
		"nothing at all": {nil, true},
	} {
		render, _ := keptPage(keptSaid(`["one"]`), c.during)
		i := newIsr(render, nil, func(string) {})
		policy := &isrPolicy{manual: true}
		cacheState(t, i, policy, "/p")
		if got := cacheState(t, i, policy, "/p"); (got == "hit") != c.stored {
			t.Errorf("%s: then %q", name, got)
		}
	}
	// a page without components is not asked of the log
	render, _ := keptPage("", func() { log.note("", "") })
	i := newIsr(render, nil, func(string) {})
	cacheState(t, i, &isrPolicy{manual: true}, "/p")
	if got := cacheState(t, i, &isrPolicy{manual: true}, "/p"); got != "hit" {
		t.Errorf("a page of 1.x: %q", got)
	}
}

func TestTheTagsAndTheEndOfAPageOutliveARestart(t *testing.T) {
	keepsComponents(t)
	render, _ := keptPage("5000;"+url.PathEscape(`["one"]`), nil)
	persist := &isrPersist{dir: t.TempDir(), buildID: "b"}
	policy := &isrPolicy{manual: true}
	i := newIsr(render, persist, func(string) {})
	cacheState(t, i, policy, "/p")
	waitForPairs(t, persist.dir, 2)
	again := newIsr(render, persist, func(string) {})
	var skew atomic.Int64
	start := time.Now()
	again.now = func() time.Time { return start.Add(time.Duration(skew.Load())) }
	if got := cacheState(t, again, policy, "/p"); got != "hit" {
		t.Fatalf("after a restart: %q", got)
	}
	skew.Store(int64(10 * time.Second))
	if got := cacheState(t, again, policy, "/p"); got != "stale" {
		t.Errorf("after its time: %q", got)
	}
	waitFor(t, func() bool { again.mu.Lock(); defer again.mu.Unlock(); return len(again.inflight) == 0 }, "the regeneration")
	again.invalidateTag("one")
	if got := cacheState(t, again, policy, "/p"); got != "miss" {
		t.Errorf("after its tag: %q", got)
	}
	waitForPairs(t, persist.dir, 2)
}

func TestTheComponentsOfATenantAreItsOwn(t *testing.T) {
	log := keepsComponents(t)
	of := &tenant.T{ID: "a"}
	h := http.Header{keptHeader: {keptSaid(`["one"]`)}}
	entry := &cachedPage{tags: []string{"tenant:a"}}
	parts := keptIn(h, of)
	parts.join(entry)
	if strings.Join(entry.tags, " ") != "tenant:a "+tenant.ScopeOf("a")+"one" {
		t.Errorf("%q", entry.tags)
	}
	for _, c := range []struct {
		tenant, tag string
		is          bool
	}{{"a", "one", true}, {"a", "", true}, {"", "one", true}, {"b", "one", false}, {"b", "", false}, {"a", "two", false}} {
		began := log.stated()
		log.note(c.tenant, c.tag)
		if parts.purgedSince(began) != c.is {
			t.Errorf("%+v", c)
		}
	}
	if !parts.purgedSince("") || !parts.purgedSince("other.1") {
		t.Error("a number nobody knows")
	}
}

func TestACdnKeepsAPageNoLongerThanItsComponents(t *testing.T) {
	reaches := func(yes bool) func(bool) bool { return func(tagged bool) bool { return yes || !tagged } }
	manual := func(tags []string, tagsReach bool) *edgeShare {
		return edgeFor(&isrPolicy{manual: true, tags: tags}, false, false, "", true, reaches(tagsReach))
	}
	now := time.Now()
	entry := func(seconds int, tags ...string) *cachedPage {
		e := &cachedPage{tags: tags}
		if seconds >= 0 {
			e.until = now.Add(time.Duration(seconds) * time.Second)
		}
		return e
	}
	if e := manual(nil, false).withParts(entry(-1), now); e == nil || e.seconds != manualEdgeSeconds {
		t.Errorf("without components: %+v", e)
	}
	if e := manual(nil, false).withParts(entry(5, "one"), now); e != nil {
		t.Errorf("a tag no purge carries: %+v", e)
	}
	if e := manual(nil, true).withParts(entry(5, "one"), now); e == nil || e.seconds != 5 || len(e.tags) != 1 {
		t.Errorf("%+v", e)
	}
	timed := edgeFor(&isrPolicy{seconds: 60}, false, false, "", true, reaches(false))
	if e := timed.withParts(entry(0, "one"), now); e == nil || e.seconds != 1 {
		t.Errorf("%+v", e)
	}
	if e := timed.withParts(entry(600), now); e.seconds != 60 || timed.seconds != 60 {
		t.Errorf("%+v", e)
	}
}

// the number the render is stated is not older than the one the copy is
// judged by, and both are the front's own
func TestASharedRenderIsStatedTheNumber(t *testing.T) {
	log := keepsComponents(t)
	var seen, kept string
	table := `{"boot":1,"routes":[]}`
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Write([]byte(table))
			return
		}
		seen, kept = r.Header.Get(purgedHeader), r.Header.Get(sharedRenderHeader)
	}))
	defer renderer.Close()
	at, _ := url.Parse(renderer.URL)
	c := newRenderClient(at, testInternalKey, http.DefaultTransport, func(*http.Request, http.Header) {}, time.Second)
	log.note("", "x")
	if _, _, _, err := c.shared(httptest.NewRequest("GET", "/p", nil).WithContext(context.Background())); err != nil {
		t.Fatal(err)
	}
	if seen != log.stated() || kept != "1" {
		t.Errorf("stated %q, the log is at %q", seen, log.stated())
	}
	// it is the route table of a build that keeps components that starts the log
	log.on.Store(false)
	for _, keeps := range []bool{false, true} {
		if keeps {
			table = `{"boot":1,"keep":true,"routes":[]}`
		}
		if _, _, _, err := c.policies(); err != nil || log.on.Load() != keeps {
			t.Errorf("a table that says %v: %v, %v", keeps, log.on.Load(), err)
		}
	}
}
