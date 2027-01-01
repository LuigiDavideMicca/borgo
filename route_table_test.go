package borgo

import (
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// scanPattern is the matcher the front ran before the table was compiled,
// kept here word for word as the rule the compiled one is held to: it split
// the pattern and the path on every call, for every entry of the table.
func scanPattern(pattern, path string) bool { return scanPatternAt(pattern, path, true) }

func scanPatternAt(pattern, path string, last bool) bool {
	pp := strings.Split(pattern, "/")
	sp := strings.Split(path, "/")
	// 1.3's catch-all, written out plainly beside the rule it extends: the
	// prefix by the rule above, then every remaining segment a real one
	if final := pp[len(pp)-1]; last && len(final) > 2 && final[0] == ':' && (strings.HasSuffix(final, "+") || strings.HasSuffix(final, "*")) {
		prefix := pp[:len(pp)-1]
		if len(sp) < len(prefix) {
			return false
		}
		tail := sp[len(prefix):]
		if path == "/" {
			tail = nil
		}
		if len(tail) == 0 && strings.HasSuffix(final, "+") {
			return false
		}
		for _, s := range tail {
			if d, err := url.PathUnescape(s); err == nil {
				s = d
			}
			if s == "" || s == "." || s == ".." || strings.Contains(s, "/") || strings.Contains(s, string(rune(92))) || strings.Contains(s, string(rune(0))) {
				return false
			}
		}
		return scanPatternAt(strings.Join(prefix, "/"), strings.Join(sp[:len(prefix)], "/"), false)
	}
	if len(pp) != len(sp) {
		return false
	}
	for i := range pp {
		if strings.HasPrefix(pp[i], ":") {
			if sp[i] == "" {
				return false
			}
			continue
		}
		if pp[i] == sp[i] {
			continue
		}
		if decoded, err := url.PathUnescape(sp[i]); err == nil && pp[i] == decoded {
			continue
		}
		return false
	}
	return true
}

// scanTable is the lookup as it was: the first entry, in the table's order,
// whose pattern the path matches with its trailing slashes dropped
func scanTable(entries []policyEntry, pathname string) (int, bool) {
	p := strings.TrimRight(pathname, "/")
	if p == "" {
		p = "/"
	}
	for i, e := range entries {
		if scanPattern(e.pattern, p) {
			return i, true
		}
	}
	return 0, false
}

func agreeOn(t testing.TB, entries []policyEntry, table *routeTable, pathname string) {
	t.Helper()
	wantIndex, want := scanTable(entries, pathname)
	gotIndex, got := table.match(pathname)
	if got != want || gotIndex != wantIndex {
		patterns := make([]string, len(entries))
		for i, e := range entries {
			patterns[i] = e.pattern
		}
		t.Fatalf("path %q against %q: the compiled table says entry %d, %v; the scan says entry %d, %v", pathname, patterns, gotIndex, got, wantIndex, want)
	}
}

// the spellings a segment arrives in: plain, encoded in either case, encoded
// when it need not be, an escape that is not one, a param's marker, nothing
var patternSegments = []string{"", "news", "docs", "città", "a b", "a+b", ":slug", ":id", ":", "x:y", "%41", "100%", "a.b", "é", ":rest+", ":all*", ":+", "x*"}
var pathSegments = []string{"", "news", "docs", "città", "citt%C3%A0", "citt%c3%a0", "a b", "a%20b", "a+b", "a%2Bb", "%6Eews", "%6eews", "n%65ws",
	"%", "%zz", "%4", "100%", "100%25", "%41", "A", "%2541", ":slug", "%3Aslug", "x:y", "a.b", "a%2Eb", "é", "%C3%A9", "%E9", "anything", "42", ".", "..", "%2E%2E", "%2F", "%5C", "%00"}

func randomPattern(rng *rand.Rand) string {
	n := rng.Intn(5)
	if rng.Intn(40) == 0 {
		n = 15 + rng.Intn(6)
	}
	var b strings.Builder
	// almost every pattern starts at the root, as router.ts writes them
	if rng.Intn(25) != 0 {
		b.WriteByte('/')
	}
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte('/')
		}
		b.WriteString(patternSegments[rng.Intn(len(patternSegments))])
	}
	return b.String()
}

// a path made to land on the pattern, or near it: each segment in one of
// its spellings, sometimes one too many, one too few, or a slash at the end
func pathNear(rng *rand.Rand, pattern string) string {
	segments := strings.Split(pattern, "/")
	for i, s := range segments {
		switch rng.Intn(6) {
		case 0:
			segments[i] = pathSegments[rng.Intn(len(pathSegments))]
		case 1:
			segments[i] = url.PathEscape(s)
		case 2:
			var b strings.Builder
			for _, c := range []byte(s) {
				fmt.Fprintf(&b, "%%%02X", c)
			}
			segments[i] = b.String()
		case 3:
			if strings.HasPrefix(s, ":") {
				segments[i] = pathSegments[rng.Intn(len(pathSegments))]
			}
		}
	}
	switch rng.Intn(12) {
	case 0:
		segments = append(segments, pathSegments[rng.Intn(len(pathSegments))])
	case 1:
		if len(segments) > 1 {
			segments = segments[:len(segments)-1]
		}
	}
	p := strings.Join(segments, "/")
	if rng.Intn(6) == 0 {
		p += strings.Repeat("/", 1+rng.Intn(3))
	}
	return p
}

// The property the change stands on: for any table and any path, the
// compiled table answers what the scan answered - the same entry, or none.
// A fixed seed, so a failure names a case that fails again.
func TestCompiledRouteTableAnswersWhatTheScanAnswered(t *testing.T) {
	rng := rand.New(rand.NewSource(20261206))
	compared := 0
	for round := 0; round < 3000; round++ {
		entries := make([]policyEntry, rng.Intn(14))
		for i := range entries {
			entries[i] = policyEntry{pattern: randomPattern(rng)}
			// the same pattern twice: the first one is the page
			if i > 0 && rng.Intn(10) == 0 {
				entries[i].pattern = entries[rng.Intn(i)].pattern
			}
		}
		table := compileRoutes("boot", entries)
		for k := 0; k < 60; k++ {
			var pathname string
			switch {
			case len(entries) > 0 && rng.Intn(4) != 0:
				pathname = pathNear(rng, entries[rng.Intn(len(entries))].pattern)
			default:
				pathname = pathNear(rng, randomPattern(rng))
			}
			agreeOn(t, entries, table, pathname)
			compared++
		}
	}
	if compared != 180000 {
		t.Fatalf("compared %d paths", compared)
	}
}

// the cases the rule is made of, each by name
func TestCompiledRouteTableByCase(t *testing.T) {
	entries := []policyEntry{
		{pattern: "/"},
		{pattern: "/news"},
		{pattern: "/docs/città"},
		{pattern: "/docs/:slug"},
		{pattern: "/docs/:slug/edit"},
		{pattern: "/:lang/about"},
		{pattern: "/news"}, // never reached: the first one is the page
	}
	table := compileRoutes("boot", entries)
	for _, c := range []struct {
		path string
		want int // -1: no page
	}{
		{"/", 0}, {"", 0}, {"//", 0},
		{"/news", 1}, {"/news/", 1}, {"/news///", 1}, {"/%6Eews", 1}, {"/n%65ws/", 1},
		{"/News", -1}, {"/news/x", -1}, {"/new", -1},
		// a static segment in its encoded spelling, in either case, before the param below it
		{"/docs/città", 2}, {"/docs/citt%C3%A0", 2}, {"/docs/citt%c3%a0", 2},
		{"/docs/other", 3}, {"/docs/a%2Fb", 3}, {"/docs/%zz", 3}, {"/docs/%", 3},
		// a param takes a non-empty segment
		{"/docs//edit", -1}, {"/docs/x/edit", 4}, {"/docs/x/%65dit", 4}, {"/docs/x/EDIT", -1},
		{"/docs", -1}, {"/docs/", -1},
		{"/it/about", 5}, {"/%69t/about", 5}, {"//about", -1},
		// an escape that does not decode matches nothing static
		{"/%zz", -1}, {"/new%", -1},
		{"/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t", -1},
	} {
		index, ok := table.match(c.path)
		if got := map[bool]int{true: index, false: -1}[ok]; got != c.want {
			t.Errorf("%q: entry %d, want %d", c.path, got, c.want)
		}
		agreeOn(t, entries, table, c.path)
	}
	// a path deeper than the segments held on the stack is matched all the same
	deep := "/" + strings.Repeat("s/", routeDepth+3) + "end"
	deepEntries := []policyEntry{{pattern: "/" + strings.Repeat(":p/", routeDepth+3) + "end"}, {pattern: "/" + strings.Repeat("s/", routeDepth+3) + "end"}}
	deepTable := compileRoutes("boot", deepEntries)
	agreeOn(t, deepEntries, deepTable, deep)
	agreeOn(t, deepEntries, deepTable, strings.Replace(deep, "/end", "/%65nd", 1))
	agreeOn(t, deepEntries, deepTable, strings.Replace(deep, "/end", "/%zznd", 1))
	if i, ok := deepTable.match(strings.Replace(deep, "/end", "/%65nd", 1)); !ok || i != 0 {
		t.Errorf("a deep path in its encoded spelling: entry %d, %v", i, ok)
	}
}

func FuzzRouteTableMatchesTheScan(f *testing.F) {
	f.Add("/\n/news\n/docs/:slug", "/docs/citt%C3%A0")
	f.Add("/docs/città\n/docs/:slug", "/docs/citt%c3%a0/")
	f.Add("/:a/:b\n/x/y", "/x//")
	f.Add("news\n:p\n", "%6Eews")
	f.Add("/a%b", "/a%25b")
	f.Add("//\n/:p/", "//")
	f.Fuzz(func(t *testing.T, patterns, pathname string) {
		var entries []policyEntry
		for _, p := range strings.Split(patterns, "\n") {
			// parsePolicyTable drops an empty pattern before the table is one
			if p != "" && len(entries) < 32 {
				entries = append(entries, policyEntry{pattern: p})
			}
		}
		agreeOn(t, entries, compileRoutes("boot", entries), pathname)
	})
}

// one page request asks the table once, and a file with an extension served
// from public/ does not ask it at all
func TestAPageRequestReadsTheRouteTableOnce(t *testing.T) {
	root := filepath.Join(t.TempDir(), "public")
	os.MkdirAll(filepath.Join(root, "assets"), 0o755)
	os.WriteFile(filepath.Join(root, "assets", "app.js"), []byte("console.log(1)"), 0o644)
	var tables atomic.Int32
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			tables.Add(1)
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"boot":"b1","routes":[{"pattern":"/"},{"pattern":"/news"},{"pattern":"/posts/:slug"}]}`)
			return
		}
		w.Header().Set(bootHeader, "b1")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<html>%s</html>", r.URL.Path)
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	m := newMetrics(time.Now())
	front := newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, metrics: m, assets: newAssetIndex(root, buildOutputs{}, false)}, u, testInternalKey, testRenderWait)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w
	}
	if w := get("/assets/app.js"); w.Body.String() != "console.log(1)" {
		t.Fatalf("/assets/app.js: %d %q", w.Code, w.Body.String())
	}
	if n := tables.Load(); n != 0 {
		t.Errorf("a file with an extension had the route table read %d times", n)
	}
	for _, p := range []string{"/posts/hello", "/posts/world", "/news", "/nowhere", "/posts/citt%C3%A0"} {
		if w := get(p); w.Code != 200 {
			t.Fatalf("%s: %d", p, w.Code)
		}
	}
	if n := tables.Load(); n != 1 {
		t.Errorf("five page requests under one boot read the route table %d times", n)
	}
	// each was counted under the pattern it matched, and the miss under none
	text := m.render(time.Now())
	for pattern, count := range map[string]int{"/posts/:slug": 3, "/news": 1} {
		if want := fmt.Sprintf(`borgo_http_requests_total{route="%s",status="200"} %d`, pattern, count); !strings.Contains(text, want) {
			t.Errorf("the counters lack %q in:\n%s", want, text)
		}
	}
	if strings.Contains(text, "nowhere") {
		t.Error("a path no route claims was counted")
	}
}

// the table is swapped under requests that are reading it: a new boot of the
// render service invalidates it, the next request reads the new one, and a
// reader in between sees one whole table or the other
func TestRouteTableIsReplacedUnderItsReaders(t *testing.T) {
	var boot atomic.Int32
	p := &policySource{fetch: func() (string, []policyEntry, []redirectRule, error) {
		n := boot.Load()
		return fmt.Sprintf("b%d", n), []policyEntry{{pattern: fmt.Sprintf("/v%d/:slug", n)}, {pattern: "/always"}}, nil, nil
	}}
	if route := p.resolve("/v0/x"); !route.loaded || !route.found || route.pattern != "/v0/:slug" {
		t.Fatalf("the first table: %+v", route)
	}
	// the stamp it was read under changes nothing
	p.sawBoot("b0")
	if p.current.Load() == nil {
		t.Fatal("the table's own stamp invalidated it")
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	errs := make(chan string, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				// a reader that waited on a fetch whose table was invalidated
				// before it looked finds no table, as it always could: then
				// the path is claimed and named nothing, never half an answer
				if route := p.resolve("/always"); (route.loaded && route.pattern != "/always") || (!route.loaded && (route.found || !route.owns())) {
					errs <- fmt.Sprintf("/always under a swap: %+v", route)
					return
				}
				if route := p.resolve("/v1/x"); route.found && route.pattern != "/v1/:slug" {
					errs <- fmt.Sprintf("/v1/x: %+v", route)
					return
				}
			}
		}()
	}
	for n := int32(1); n <= 50; n++ {
		boot.Store(n % 2)
		p.sawBoot(fmt.Sprintf("b%d", n%2))
		p.sawBoot("")
	}
	close(stop)
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Error(e)
	}
	boot.Store(1)
	p.sawBoot("b1")
	p.sawBoot("b1")
	if route := p.resolve("/v1/x"); !route.found || route.pattern != "/v1/:slug" {
		t.Errorf("after the last boot: %+v", route)
	}
	if route := p.resolve("/v0/x"); route.found || !route.loaded || route.owns() {
		t.Errorf("the old boot's page is still a page: %+v", route)
	}
	// a source that cannot read its table claims every path and names none
	down := &policySource{fetch: func() (string, []policyEntry, []redirectRule, error) { return "", nil, nil, fmt.Errorf("down") }}
	captureLog(t, func() {
		if route := down.resolve("/news"); route.loaded || route.found || !route.owns() {
			t.Errorf("an unread table: %+v, owns %v", route, route.owns())
		}
	})
}

func routesOf(n int) []policyEntry {
	entries := make([]policyEntry, 0, n)
	for i := 0; i < n-1; i++ {
		entries = append(entries, policyEntry{pattern: fmt.Sprintf("/section%d/:slug/detail", i)})
	}
	return append(entries, policyEntry{pattern: "/page"})
}

// what one page request asks of the table: the page is the last entry, so
// every other pattern is passed on the way
func benchPageLookup(b *testing.B, entries []policyEntry) {
	f := &front{policies: &policySource{loaded: true, entries: entries}, assets: &assetIndex{}}
	b.ReportAllocs()
	for b.Loop() {
		_, route, read := f.routeOwns("/page")
		if !read || !route.found {
			b.Fatal("the page was not found")
		}
	}
}

func BenchmarkPageRouteLookup3(b *testing.B)   { benchPageLookup(b, routesOf(3)) }
func BenchmarkPageRouteLookup30(b *testing.B)  { benchPageLookup(b, routesOf(30)) }
func BenchmarkPageRouteLookup200(b *testing.B) { benchPageLookup(b, routesOf(200)) }

// the table at its least helpful: every pattern as deep as the path, so
// none is set aside by its length and each is compared before the last
func BenchmarkPageRouteLookup200OfOneDepth(b *testing.B) {
	entries := make([]policyEntry, 0, 200)
	for i := 0; i < 199; i++ {
		entries = append(entries, policyEntry{pattern: fmt.Sprintf("/section%d", i)})
	}
	benchPageLookup(b, append(entries, policyEntry{pattern: "/page"}))
}
