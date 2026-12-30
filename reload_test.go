package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// oneBuild is a render process of one build: it says the build's word on every
// page, proves its key, and calls the api while a page is held
type oneBuild struct {
	word, boot, key, bridge string
	// built with BORGO_NAVIGATION
	navigation bool
	guards     atomic.Bool
	// the visitor's cookie chooses the language, which no cdn keys on
	oneLanguage atomic.Bool
	server      *httptest.Server
	// a page under /held waits here, and so does a shared render of /held-copy
	hold    chan struct{}
	holding chan string
	inside  func(r *http.Request) string
	// asked for its table, before it answers
	table   func()
	sawKey  atomic.Bool
	renders atomic.Int64
}

const reloadSites = `{"sites":{"default":"one","list":[{"id":"one","origin":"https://one-%[1]s.example","hosts":["one-%[1]s.example","app.example"]},{"id":"two","origin":"https://two-%[1]s.example","hosts":["two-%[1]s.example"]}]}}`

func newOneBuild(t *testing.T, word, boot string) *oneBuild {
	t.Helper()
	b := &oneBuild{word: word, boot: boot, key: testInternalKey, bridge: bridge, hold: make(chan struct{}), holding: make(chan string, 100)}
	b.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(internalKeyHeader) != "" {
			b.sawKey.Store(true)
		}
		if r.URL.Path == provePath {
			_, port, _ := net.SplitHostPort(b.server.Listener.Addr().String())
			io.WriteString(w, reloadProof(b.key, b.boot, port, r.Header.Get(proveHeader)))
			return
		}
		w.Header().Set(bootHeader, b.boot)
		if r.URL.Path == routesPath {
			if b.table != nil {
				b.table()
			}
			table := fmt.Sprintf(`{"boot":%s,"navigation":%t,"bridge":%q,"routes":[{"pattern":"/"},{"pattern":"/held"},{"pattern":"/kept","seconds":60,"tags":["kept"],"guarded":%t},{"pattern":"/held-copy","seconds":60,"tags":["kept"],"guarded":%t}],"redirects":[{"from":"/away","to":"/%s","status":302}],"i18n":{"localePrefix":"never","languages":["en","%s"],"defaultLanguage":"en","cookie":"lang"}}`, b.boot, b.navigation, b.bridge, b.guards.Load(), b.guards.Load(), b.word, map[string]string{"alpha": "it", "bravo": "de"}[b.word])
			if b.oneLanguage.Load() {
				table, _, _ = strings.Cut(table, `,"i18n"`)
				table += "}"
			}
			io.WriteString(w, table)
			return
		}
		b.renders.Add(1)
		if strings.HasPrefix(r.URL.Path, "/held") {
			b.holding <- r.URL.Path
			<-b.hold
		}
		said := ""
		if b.inside != nil {
			said = b.inside(r)
		}
		if b.navigation && r.URL.Query().Get("__borgo") == navigationDoor {
			w.Header().Set("Content-Type", navigationType)
			fmt.Fprintf(w, "[\"borgo\",%q]\n", b.word)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<html>%s %s</html>", b.word, said)
	}))
	t.Cleanup(b.server.Close)
	return b
}

// writeBuild puts a build on disk as borgo build leaves it
func writeBuild(t *testing.T, id string, files map[string]string) {
	t.Helper()
	sizes := map[string]int{}
	for name, body := range files {
		writeFileAt(t, filepath.Join("public", "assets", name), body)
		sizes[name] = len(body)
	}
	raw, _ := json.Marshal(map[string]any{"dir": "public/assets", "hashed": sizes, "build": id})
	writeFileAt(t, inventoryFile, string(raw))
}

func writeFileAt(t *testing.T, name, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// aFrontOf is a front that serves the build on disk by the way of `first`,
// and its internal listener
func aFrontOf(t *testing.T, first *oneBuild, id string) (*frontBuilds, *httptest.Server) {
	t.Helper()
	// not t.TempDir: a copy may still be on its way to the disk at the end
	cache, err := os.MkdirTemp("", "borgo-reload-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for tries := 0; os.RemoveAll(cache) != nil && tries < 100; tries++ {
			time.Sleep(20 * time.Millisecond)
		}
	})
	t.Setenv("BORGO_CACHE_DIR", filepath.Join(cache, "isr"))
	outputs := readBuildOutputs(inventoryFile)
	site, err := siteFromBuild(siteFile)
	if err != nil {
		t.Fatal(err)
	}
	api := apiUnderTest()
	b := &frontBuilds{api: api, key: testInternalKey, timeout: 10 * time.Second, opts: frontOptions{cdn: true, security: &securityConfig{cdn: true}}}
	u, _ := url.Parse(first.server.URL)
	g := &servedBuild{id: id, boot: first.boot, site: site, assets: newAssetIndexLogged(outputs, false)}
	g.pages = newIsr(nil, isrPersistFromEnv(outputs), func(string) {})
	b.make(g, []*url.URL{u})
	b.serve(g)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/facts", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s %s", SiteOrigin(r), Language(r))
	})
	internal := httptest.NewServer(b.orders(internalHandler(testInternalKey, nil, mux, nil)))
	t.Cleanup(func() {
		internal.Close()
		b.current.Load().drop()
		setFrontIsr(nil)
		processSites.Store(nil)
		processLanguageRules.Store(nil)
		frontPolicies.Store(nil)
		frontBridge.Store(nil)
		liveImages.Store(nil)
		drainingBuild.Store(nil)
		servingBuild.Store(nil)
	})
	return b, internal
}

func ask(h http.Handler, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", path, nil)
	r.Host = "app.example"
	h.ServeHTTP(w, r)
	return w
}

func orderOf(b *oneBuild, id string) reloadOrder {
	return reloadOrder{Render: []string{b.server.URL}, Boot: b.boot, Build: id}
}

func twoBuilds(t *testing.T) (alpha, bravo *oneBuild, b *frontBuilds, internal *httptest.Server) {
	t.Helper()
	t.Chdir(t.TempDir())
	was := bridge
	bridge = "aaaaaaaaaaaa"
	t.Cleanup(func() { bridge = was })
	alpha, bravo = newOneBuild(t, "alpha", "1"), newOneBuild(t, "bravo", "2")
	writeBuild(t, "build-alpha", map[string]string{"a-alpha.js": "alpha"})
	writeFileAt(t, siteFile, fmt.Sprintf(reloadSites, "alpha"))
	b, internal = aFrontOf(t, alpha, "build-alpha")
	facts := func(of *oneBuild) func(*http.Request) string {
		return func(r *http.Request) string {
			req, _ := http.NewRequest("GET", internal.URL+"/api/facts", nil)
			req.Header.Set(internalKeyHeader, testInternalKey)
			req.Header.Set(bootHeader, of.boot)
			req.Header.Set(siteHeader, "one")
			req.Header.Set(languageHeader, map[string]string{"alpha": "it", "bravo": "de"}[of.word])
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				return err.Error()
			}
			defer res.Body.Close()
			said, _ := io.ReadAll(res.Body)
			return string(said)
		}
	}
	alpha.inside, bravo.inside = facts(alpha), facts(bravo)
	return alpha, bravo, b, internal
}

// secondBuild is what borgo build does under a front that is serving
func secondBuild(t *testing.T) {
	t.Helper()
	writeBuild(t, "build-bravo", map[string]string{"b-bravo.js": "bravo"})
	writeFileAt(t, siteFile, fmt.Sprintf(reloadSites, "bravo"))
}

func TestReloadIsTheOldBuildOrTheNew(t *testing.T) {
	alpha, bravo, b, _ := twoBuilds(t)
	const old, fresh = "<html>alpha https://one-alpha.example it</html>", "<html>bravo https://one-bravo.example de</html>"
	for _, p := range []string{"/", "/kept"} {
		if got := ask(b, p).Body.String(); got != old {
			t.Fatalf("%s before: %q", p, got)
		}
	}
	// two that are with the old build when the new one comes: a page, and a
	// copy being made for the page cache
	answers := make(chan string, 2)
	for _, p := range []string{"/held", "/held-copy"} {
		go func() { answers <- ask(b, p).Body.String() }()
		<-alpha.holding
	}
	secondBuild(t)
	// on disk, and not served
	if got := ask(b, "/").Body.String(); got != old {
		t.Fatalf("built and not reloaded: %q", got)
	}
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"/", "/kept"} {
		if got := ask(b, p).Body.String(); got != fresh {
			t.Errorf("%s after: %q", p, got)
		}
	}
	// what a call of the public port reads, which says nothing of a build
	if got := processSites.Load().origins["one"]; got != "https://one-bravo.example" {
		t.Errorf("the api's sites are the old build's: %s", got)
	}
	if got := ask(b, "/away").Header().Get("Location"); got != "/bravo" {
		t.Errorf("a redirect of the old build: %q", got)
	}
	// both builds' files are there: a tab of the old one is still open
	for _, p := range []string{"/assets/a-alpha.js", "/assets/b-bravo.js"} {
		if w := ask(b, p); w.Code != 200 {
			t.Errorf("%s answered %d", p, w.Code)
		}
	}
	if s := b.state(); s.Build != "build-bravo" || s.Draining == 0 {
		t.Errorf("two answers of the old build are on the way, and the state says %+v", s)
	}
	// what they ask of the api now is read by their own build's tables
	close(alpha.hold)
	for range 2 {
		if got := <-answers; got != old {
			t.Errorf("an answer begun before the swap: %q", got)
		}
	}
	// the copy that was being made is kept nowhere
	if got := ask(b, "/kept").Body.String(); got != fresh {
		t.Errorf("/kept: %q", got)
	}
	close(bravo.hold)
	if got := ask(b, "/held-copy").Body.String(); got != fresh {
		t.Errorf("a copy made by the old build is served by the new: %q", got)
	}
	deadline := time.Now().Add(5 * time.Second)
	for b.state().Draining != 0 {
		if time.Now().After(deadline) {
			t.Fatal("the old build never ends")
		}
		time.Sleep(time.Millisecond)
	}
	if drainingBuild.Load() != nil {
		t.Error("the old build is held after its last answer")
	}
}

// Whether navigations are answered is the word of a build, and beside the one
// that is served there are two more: the one being made ready, which may still
// be refused, and the one that ends. None of them speaks for another
func TestReloadBetweenBuildsWithAndWithoutNavigation(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	for _, first := range []bool{true, false} {
		t.Run(fmt.Sprintf("from %t to %t", first, !first), func(t *testing.T) {
			alpha, bravo, b, _ := twoBuilds(t)
			alpha.navigation, bravo.navigation = first, !first
			get := func(p string, header ...string) *httptest.ResponseRecorder {
				r := httptest.NewRequest("GET", p, nil)
				r.Host = "app.example"
				for i := 0; i+1 < len(header); i += 2 {
					r.Header.Set(header[i], header[i+1])
				}
				w := httptest.NewRecorder()
				b.ServeHTTP(w, WithSession(r, map[string]string{"name": "ada"}))
				return w
			}
			// an answer says whose it is, is kept apart from the page's copy and is refused to a link; without navigations all
			// of it is the document
			is := func(what, word string, on bool) {
				t.Helper()
				for _, p := range []string{"/", "/kept"} {
					w := get(navTarget(p), navigationHeader, "1")
					if isAnswer(w) != on || (w.Header().Get(navigationWho) != "") != on || !strings.Contains(w.Body.String(), word) {
						t.Errorf("%s, %s: %v %q", what, p, w.Header(), w.Body.String())
					}
					if w := get(navTarget(p)); (w.Code == 400) != on {
						t.Errorf("%s, %s opened: %d", what, p, w.Code)
					}
					if w := get(p); !strings.HasPrefix(w.Body.String(), "<html>"+word) {
						t.Errorf("%s, the document of %s: %q", what, p, w.Body.String())
					}
				}
			}
			is("before", "alpha", first)
			secondBuild(t)
			// while the new one is read, and once it was refused: its second table says another boot
			asked, boot := 0, bravo.boot
			bravo.table = func() {
				asked++
				is(fmt.Sprintf("while it is read, %d", asked), "alpha", first)
				if asked == 2 {
					bravo.boot = "9"
				}
			}
			if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err == nil {
				t.Fatal("served, by processes that changed under it")
			}
			if asked < 2 {
				t.Fatalf("its table was read %d times", asked)
			}
			is("refused", "alpha", first)
			bravo.boot, bravo.table = boot, nil
			// one that began before ends as what it was asked for, and the page cache's render too
			late := make(chan *httptest.ResponseRecorder, 2)
			for _, p := range []string{"/held", "/held-copy"} {
				go func() { late <- get(navTarget(p), navigationHeader, "1") }()
				<-alpha.holding
			}
			if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
				t.Fatal(err)
			}
			is("after", "bravo", !first)
			close(alpha.hold)
			for range 2 {
				if w := <-late; isAnswer(w) != first || (w.Header().Get(navigationWho) != "") != first || !strings.Contains(w.Body.String(), "alpha") {
					t.Errorf("begun before the swap: %v %q", w.Header(), w.Body.String())
				}
			}
			is("and then", "bravo", !first)
		})
	}
}

// every copy on the disk after a reload is the new build's, whatever was being
// written when it came
func TestReloadLeavesNoOldCopyOnDisk(t *testing.T) {
	_, bravo, b, _ := twoBuilds(t)
	old := b.current.Load().pages
	ask(b, "/kept")
	policy := &isrPolicy{seconds: 60, tags: []string{"kept"}}
	stop := make(chan struct{})
	var writing sync.WaitGroup
	for n := range 4 {
		writing.Add(1)
		go func() {
			defer writing.Done()
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
				}
				key := fmt.Sprintf("http://localhost/p%d-%d", n, i%20)
				old.mu.Lock()
				entry := newCachedPage(200, http.Header{"Content-Type": {"text/html"}}, "<html>alpha</html>", policy, time.Now(), nil)
				old.cache.store(key, entry)
				old.saveEntry(key, entry)
				old.mu.Unlock()
				time.Sleep(200 * time.Microsecond)
			}
		}()
	}
	time.Sleep(100 * time.Millisecond)
	dir := old.persist.dir
	if names, _ := os.ReadDir(dir); len(names) == 0 {
		t.Fatal("nothing was being saved")
	}
	secondBuild(t)
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	ask(b, "/kept")
	time.Sleep(50 * time.Millisecond)
	close(stop)
	writing.Wait()
	// a write that was on its way ends by taking its own temporary files away;
	// under those names nothing is ever read
	var names []os.DirEntry
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		names, _ = os.ReadDir(dir)
		if !slices.ContainsFunc(names, func(n os.DirEntry) bool { return strings.Contains(n.Name(), ".tmp.") }) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("temporary files are left")
		}
	}
	// a purge the old cache hears of late takes nothing of the new one's away
	old.invalidateTag("kept")
	old.drain()
	names, _ = os.ReadDir(dir)
	kept := 0
	for _, n := range names {
		raw, _ := os.ReadFile(filepath.Join(dir, n.Name()))
		if strings.Contains(string(raw), "alpha") {
			t.Errorf("%s is the old build's: %s", n.Name(), raw)
		}
		kept++
	}
	if kept != 2 {
		t.Errorf("%v, and the new build saved one page, of two files", names)
	}
}

// a purge during a reload reaches the copies of the build that is served after it
func TestReloadPurge(t *testing.T) {
	_, bravo, b, _ := twoBuilds(t)
	ask(b, "/kept")
	secondBuild(t)
	b.purges = &purgeConfig{path: &purgeTemplate{method: "GET", url: "https://cdn.example/?u={url}", perOrigin: true}, origins: []string{"https://one-alpha.example"}, ofSites: true}
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	ask(b, "/kept")
	n := bravo.renders.Load()
	if w := ask(b, "/kept"); w.Header().Get(cacheStateHeader) != "hit" || bravo.renders.Load() != n {
		t.Fatalf("not kept: %v", w.Header())
	}
	RevalidateTag("kept")
	if ask(b, "/kept"); bravo.renders.Load() != n+1 {
		t.Error("a purge by tag went to the build before")
	}
	// the cdn's origins are the sites' of the build that is served
	if got := b.purges.requests(Purge{Kind: purgeKindPath, Value: "/x"}); len(got) != 2 || !strings.Contains(got[0].url, "bravo") {
		t.Errorf("purges go to %+v", got)
	}
}

func TestReloadRefuses(t *testing.T) {
	_, bravo, b, internal := twoBuilds(t)
	secondBuild(t)
	good := orderOf(bravo, "build-bravo")
	of := func(change func(*reloadOrder)) reloadOrder {
		o := good
		change(&o)
		return o
	}
	many := make([]string, reloadProcesses+1)
	for i := range many {
		many[i] = fmt.Sprintf("http://127.0.0.1:%d", 20000+i)
	}
	stranger := newOneBuild(t, "bravo", "2")
	stranger.key = strings.Repeat("z", 40)
	apart := newOneBuild(t, "bravo", "2")
	apart.bridge = "bbbbbbbbbbbb"
	unnamed := newOneBuild(t, "bravo", "2")
	unnamed.bridge = ""
	moved := httptest.NewServer(http.RedirectHandler(bravo.server.URL+provePath, http.StatusTemporaryRedirect))
	defer moved.Close()
	port := strings.TrimPrefix(bravo.server.URL, "http://127.0.0.1")
	before := b.current.Load()
	for name, c := range map[string]struct {
		order reloadOrder
		want  string
	}{
		"no process":       {of(func(o *reloadOrder) { o.Render = nil }), "from 1 to 64"},
		"too many":         {of(func(o *reloadOrder) { o.Render = many }), "from 1 to 64"},
		"no build":         {of(func(o *reloadOrder) { o.Build = "" }), "their build"},
		"one twice":        {of(func(o *reloadOrder) { o.Render = []string{good.Render[0], good.Render[0]} }), "twice"},
		"by name":          {of(func(o *reloadOrder) { o.Render = []string{"http://localhost" + port} }), "127.0.0.1"},
		"another machine":  {of(func(o *reloadOrder) { o.Render = []string{"http://10.0.0.1" + port} }), "127.0.0.1"},
		"a longer host":    {of(func(o *reloadOrder) { o.Render = []string{"http://127.0.0.1" + port + ".example.com"} }), "127.0.0.1"},
		"a user":           {of(func(o *reloadOrder) { o.Render = []string{"http://127.0.0.1:1@example.com" + port} }), "127.0.0.1"},
		"a path":           {of(func(o *reloadOrder) { o.Render = []string{bravo.server.URL + "/x"} }), "127.0.0.1"},
		"https":            {of(func(o *reloadOrder) { o.Render = []string{"https://127.0.0.1" + port} }), "127.0.0.1"},
		"a socket":         {of(func(o *reloadOrder) { o.Render = []string{"unix:/tmp/x.sock"} }), "127.0.0.1"},
		"nobody there":     {of(func(o *reloadOrder) { o.Render = []string{"http://127.0.0.1:1"} }), "did not prove"},
		"another key":      {of(func(o *reloadOrder) { o.Render = []string{stranger.server.URL} }), "did not prove"},
		"sent elsewhere":   {of(func(o *reloadOrder) { o.Render = []string{moved.URL} }), "did not prove"},
		"another boot":     {of(func(o *reloadOrder) { o.Boot = "3" }), "did not prove"},
		"the boot of now":  {of(func(o *reloadOrder) { o.Boot = "1" }), "are serving"},
		"another bridge":   {of(func(o *reloadOrder) { o.Render = []string{apart.server.URL} }), "another api"},
		"no bridge":        {of(func(o *reloadOrder) { o.Render = []string{unnamed.server.URL} }), "another api"},
		"one good one not": {of(func(o *reloadOrder) { o.Render = []string{good.Render[0], stranger.server.URL} }), "did not prove"},
		"a build gone by":  {of(func(o *reloadOrder) { o.Build = "build-charlie" }), "reload again"},
	} {
		err := b.adopt(context.Background(), c.order)
		if err == nil || !strings.Contains(err.Error(), c.want) || strings.Contains(err.Error(), "\n") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if stranger.sawKey.Load() {
		t.Error("a process that proved nothing was sent the key")
	}
	// a site file the build left broken, and another reload under way
	writeFileAt(t, siteFile, "{")
	if err := b.adopt(context.Background(), good); err == nil {
		t.Error("a site file cut in two was taken")
	}
	// and one refused after its sites were read: the process goes on with its own
	writeFileAt(t, siteFile, "{}")
	b.purges = &purgeConfig{ofSites: true}
	if err := b.adopt(context.Background(), good); err == nil || !strings.Contains(err.Error(), "sites.ts") {
		t.Errorf("purges with nowhere to go: %v", err)
	}
	b.purges = nil
	if processSites.Load() != before.site.rules.sites {
		t.Error("a refused reload moved the sites of the process")
	}
	writeFileAt(t, siteFile, fmt.Sprintf(reloadSites, "bravo"))
	b.reloading.Lock()
	if err := b.adopt(context.Background(), good); err == nil || !strings.Contains(err.Error(), "under way") {
		t.Errorf("two at once: %v", err)
	}
	b.reloading.Unlock()
	if b.current.Load() != before || !strings.Contains(ask(b, "/").Body.String(), "alpha https://one-alpha.example it") {
		t.Error("a reload that was refused changed something")
	}

	// the address: with the key, on the internal listener, and nowhere else
	body, _ := json.Marshal(good)
	send := func(url, key, body string) int {
		req, _ := http.NewRequest("POST", url+reloadPath, strings.NewReader(body))
		if key != "" {
			req.Header.Set(internalKeyHeader, key)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	public := httptest.NewServer(b)
	defer public.Close()
	if got := send(public.URL, testInternalKey, string(body)); got != 404 {
		t.Errorf("the public port answered %d", got)
	}
	for _, key := range []string{"", "x", testInternalKey + "x"} {
		if got := send(internal.URL, key, string(body)); got != 403 {
			t.Errorf("key %q: %d", key, got)
		}
	}
	for _, bad := range []string{"", "[]", strings.TrimSuffix(string(body), "}") + `,"extra":1}`, strings.Repeat(" ", 20<<10) + string(body)} {
		if got := send(internal.URL, testInternalKey, bad); got != 409 {
			t.Errorf("order %.30q: %d", bad, got)
		}
	}
	if b.current.Load() != before {
		t.Error("one of them was served")
	}
	if got := send(internal.URL, testInternalKey, string(body)); got != 200 || b.current.Load() == before {
		t.Errorf("the order itself: %d", got)
	}
}

// say sends an order as borgo start does
func say(ctx context.Context, b *frontBuilds, method string, order any) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(order)
	w := httptest.NewRecorder()
	b.order(w, httptest.NewRequest(method, reloadPath, bytes.NewReader(raw)).WithContext(ctx))
	return w
}

// a build that began while this one was being read: its files are half there
func TestReloadRefusesUnderABuild(t *testing.T) {
	_, bravo, b, _ := twoBuilds(t)
	secondBuild(t)
	before := b.current.Load()
	for _, mark := range []string{".borgo/build-running/7", ".borgo/build-incomplete"} {
		// at the last question, when all the rest has been read
		asked := 0
		bravo.table = func() {
			if asked++; asked == 2 {
				writeFileAt(t, mark, "1")
			}
		}
		if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err == nil || !strings.Contains(err.Error(), "reload again") {
			t.Errorf("%s: %v", mark, err)
		}
		if b.current.Load() != before {
			t.Fatalf("%s: served all the same", mark)
		}
		os.Remove(mark)
	}
}

// what answers on one port with the proof of another is not sent the key
func TestReloadProofIsOfOnePort(t *testing.T) {
	_, bravo, b, _ := twoBuilds(t)
	secondBuild(t)
	var told atomic.Bool
	thief := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(internalKeyHeader) != "" {
			told.Store(true)
		}
		req, _ := http.NewRequest("GET", bravo.server.URL+r.URL.Path, nil)
		req.Header = r.Header.Clone()
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return
		}
		defer res.Body.Close()
		w.Header().Set(bootHeader, res.Header.Get(bootHeader))
		io.Copy(w, res.Body)
	}))
	defer thief.Close()
	order := orderOf(bravo, "build-bravo")
	order.Render = append(order.Render, thief.URL)
	if err := b.adopt(context.Background(), order); err == nil || !strings.Contains(err.Error(), "did not prove") {
		t.Errorf("a proof that was passed on: %v", err)
	}
	if told.Load() {
		t.Error("the key went to a process that does not hold it")
	}
}

// borgo start that gives up ends the processes it started: from then on the
// front never serves them, and before it says so it is told if they are served
func TestReloadGivenUp(t *testing.T) {
	alpha, bravo, b, _ := twoBuilds(t)
	secondBuild(t)
	before := b.current.Load()
	order := orderOf(bravo, "build-bravo")
	took := func(w *httptest.ResponseRecorder) bool {
		var said struct {
			Served *bool `json:"served"`
		}
		if json.Unmarshal(w.Body.Bytes(), &said); w.Code != 200 || said.Served == nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return *said.Served
	}
	still := func(what string) {
		t.Helper()
		if b.current.Load() != before {
			t.Fatalf("%s: served all the same", what)
		}
	}
	// the last question is answered, and nobody is waiting any more
	ctx, leave := context.WithCancel(context.Background())
	asked := 0
	bravo.table = func() {
		if asked++; asked == 2 {
			leave()
		}
	}
	if w := say(ctx, b, "POST", order); w.Code != 409 {
		t.Errorf("a caller that has gone: %d", w.Code)
	}
	still("a caller that has gone")

	// taken back while the last question is on its way, on a call that never broke
	asked = 0
	bravo.table = func() {
		if asked++; asked == 2 && took(say(context.Background(), b, "DELETE", map[string]string{"boot": bravo.boot})) {
			t.Error("not served yet, and it says so")
		}
	}
	if w := say(context.Background(), b, "POST", order); w.Code != 409 {
		t.Errorf("an order taken back: %d", w.Code)
	}
	still("an order taken back")
	// one that comes after it was taken back, slow on its way
	bravo.table = nil
	if w := say(context.Background(), b, "POST", order); w.Code != 409 {
		t.Errorf("an order taken back before it came: %d", w.Code)
	}
	still("an order taken back before it came")

	// longer than the front allows itself, which is less than borgo start waits
	late := newOneBuild(t, "bravo", "3")
	was := reloadWithin
	defer func() { reloadWithin = was }()
	reloadWithin = 100 * time.Millisecond
	late.table = func() { time.Sleep(80 * time.Millisecond) }
	if w := say(context.Background(), b, "POST", orderOf(late, "build-bravo")); w.Code != 409 {
		t.Errorf("too late: %d", w.Code)
	}
	still("too late")
	reloadWithin, late.table = was, nil
	if w := say(context.Background(), b, "POST", orderOf(late, "build-bravo")); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	// what is served is not taken back, and what never came is not served
	if !took(say(context.Background(), b, "DELETE", map[string]string{"boot": late.boot})) || b.current.Load() == before {
		t.Error("the processes that are served are said not to be")
	}
	if took(say(context.Background(), b, "DELETE", map[string]string{"boot": alpha.boot})) {
		t.Error("the processes of the build before are said to be served")
	}
	if w := say(context.Background(), b, "DELETE", map[string]string{"boot": ""}); w.Code != 409 {
		t.Errorf("nothing taken back: %d", w.Code)
	}
}

// every document under load is of one build, none fails, and none that starts
// after the swap is the old one's
func TestReloadUnderLoad(t *testing.T) {
	_, _, b, _ := twoBuilds(t)
	var served atomic.Pointer[string]
	first := "alpha"
	served.Store(&first)
	stop := make(chan struct{})
	var load sync.WaitGroup
	for range 8 {
		load.Add(1)
		go func() {
			defer load.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				for _, p := range []string{"/", "/kept"} {
					floor := *served.Load()
					w := ask(b, p)
					got := strings.Fields(strings.TrimPrefix(w.Body.String(), "<html>"))
					if w.Code != 200 || len(got) < 2 || !strings.Contains(got[1], "-"+got[0]+".") {
						t.Errorf("%s: %d %q", p, w.Code, w.Body.String())
						return
					}
					if got[0] != floor && got[0] != *served.Load() && got[0] < floor {
						t.Errorf("%s after %s: %q", p, floor, got[0])
						return
					}
				}
			}
		}()
	}
	for i, word := range []string{"bravo", "charlie", "delta", "echo", "foxtrot", "golf"} {
		next := newOneBuild(t, word, fmt.Sprint(i+10))
		next.inside = func(r *http.Request) string {
			c := httptest.NewRequest("GET", "/", nil)
			c.Header.Set(siteHeader, "one")
			c.Header.Set(bootHeader, next.boot)
			return SiteOrigin(withStatedSite(withBuildOfCall(c)))
		}
		writeBuild(t, "build-"+word, map[string]string{word + ".js": word})
		writeFileAt(t, siteFile, fmt.Sprintf(reloadSites, word))
		if err := b.adopt(context.Background(), orderOf(next, "build-"+word)); err != nil {
			t.Fatal(err)
		}
		served.Store(&word)
		time.Sleep(30 * time.Millisecond)
		// borgo start waits for the build before, and so does this
		for deadline := time.Now().Add(5 * time.Second); b.state().Draining != 0 && time.Now().Before(deadline); {
			time.Sleep(time.Millisecond)
		}
	}
	close(stop)
	load.Wait()
}

// a stream of the api holds no build
func TestReloadDoesNotWaitForTheApi(t *testing.T) {
	for p, of := range map[string]bool{"/api/ticks": true, "/ws": true, "/": false, "/api": false, "/api/../page": false, "/ws/x": false, "/apis": false} {
		if ofNoBuild(p) != of {
			t.Errorf("%s: %v", p, !of)
		}
	}
}

// a build that is not the current one and is empty stays empty: its processes
// are ended on that word
func TestReloadNobodyEntersAnEmptyBuild(t *testing.T) {
	b := &frontBuilds{}
	ended := map[*servedBuild]*atomic.Bool{}
	builds := make([]*servedBuild, 20000)
	for i := range builds {
		builds[i] = &servedBuild{}
		ended[builds[i]] = &atomic.Bool{}
	}
	b.current.Store(builds[0])
	var over atomic.Bool
	var load sync.WaitGroup
	for range 8 {
		load.Go(func() {
			for !over.Load() {
				g := b.enter()
				if ended[g].Load() {
					t.Error("a request is with a build whose processes were ended")
				}
				g.inside.Add(-1)
			}
		})
	}
	for i := 1; i < len(builds); i++ {
		b.current.Store(builds[i])
		for !builds[i-1].idle() {
		}
		ended[builds[i-1]].Store(true)
	}
	over.Store(true)
	load.Wait()
}

// a render of the page cache that nobody waits for any more is waited for all
// the same, and a table the old build reads late tells the process nothing
func TestReloadOldBuildLate(t *testing.T) {
	alpha, bravo, b, _ := twoBuilds(t)
	old := b.current.Load()
	ctx, leave := context.WithCancel(context.Background())
	left := make(chan struct{})
	go func() {
		defer close(left)
		r := httptest.NewRequest("GET", "/held-copy", nil).WithContext(ctx)
		r.Host = "app.example"
		b.ServeHTTP(httptest.NewRecorder(), r)
	}()
	<-alpha.holding
	leave()
	<-left
	secondBuild(t)
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	if b.state().Draining == 0 {
		t.Error("the old build is over, and a render of its is on the way")
	}
	old.policies.read(make(chan struct{}))
	if got := processLanguageRules.Load(); got == nil || !slices.Contains(got.languages, "de") {
		t.Errorf("the languages of the process are the old build's: %v", got)
	}
	if got := old.originOf("one"); got != "https://one-alpha.example" {
		t.Errorf("a late render of the old build says it is at %s", got)
	}
	close(alpha.hold)
	for deadline := time.Now().Add(5 * time.Second); b.state().Draining != 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the old build never ends")
		}
	}
}

// the lane of a TypeScript route is counted before it is used
func TestReloadLanes(t *testing.T) {
	was := typeScript.Load()
	defer typeScript.Store(was)
	a, c := &typeScriptLane{}, &typeScriptLane{}
	typeScript.Store(a)
	r := httptest.NewRequest("GET", "/api/word", nil)
	if got := enterLane(r); got != a || a.inside.Load() != 1 {
		t.Fatal("not counted")
	}
	old := &servedBuild{lane: a, boot: "1"}
	drainingBuild.Store(old)
	defer drainingBuild.Store(nil)
	typeScript.Store(c)
	if got := enterLane(r); got != c || old.idle() {
		t.Error("a call of the public port goes to the build that is served, and the old one has one left")
	}
	r.Header.Set(bootHeader, "1")
	if got := enterLane(withBuildOfCall(r)); got != a || a.inside.Load() != 2 {
		t.Error("a loader of the old build asks its own processes")
	}
	a.inside.Add(-2)
	if !old.idle() {
		t.Error("still held")
	}

	// and a lane that is not the current one and is empty stays empty
	lanes := make([]typeScriptLane, 2000)
	ended := map[*typeScriptLane]*atomic.Bool{}
	for i := range lanes {
		ended[&lanes[i]] = &atomic.Bool{}
	}
	typeScript.Store(&lanes[0])
	r = httptest.NewRequest("GET", "/api/word", nil)
	var over atomic.Bool
	var load sync.WaitGroup
	for range 8 {
		load.Go(func() {
			for !over.Load() {
				lane := enterLane(r)
				if ended[lane].Load() {
					t.Error("a call goes to a process that was ended")
				}
				lane.inside.Add(-1)
			}
		})
	}
	for i := 1; i < len(lanes); i++ {
		typeScript.Store(&lanes[i])
		for lanes[i-1].inside.Load() != 0 {
		}
		ended[&lanes[i-1]].Store(true)
	}
	over.Store(true)
	load.Wait()
}

// a tenant's copy is its own under the new build as under the old
func TestReloadKeepsTenantsApart(t *testing.T) {
	_, bravo, b, _ := twoBuilds(t)
	secondBuild(t)
	if err := b.adopt(context.Background(), orderOf(bravo, "build-bravo")); err != nil {
		t.Fatal(err)
	}
	was := tenant.On()
	tenant.Set(true)
	defer tenant.Set(was)
	keyOf := func(id string) string {
		r := httptest.NewRequest("GET", "/kept", nil)
		return cacheKey(r.WithContext(tenant.With(context.Background(), &tenant.T{ID: id, Origin: "https://" + id + ".example"})), false)
	}
	if keyOf("a") == keyOf("b") {
		t.Fatal("two tenants, one key")
	}
	pages := b.current.Load().pages
	policy := &isrPolicy{seconds: 60}
	pages.mu.Lock()
	pages.cache.store(keyOf("a"), newCachedPage(200, http.Header{}, "a's", policy, time.Now(), nil))
	other := pages.cache.get(keyOf("b"))
	pages.mu.Unlock()
	if other != nil || localIsr() != pages {
		t.Error("the page cache of the new build mixes tenants, or a purge of a tenant's does not reach it")
	}
}

func BenchmarkFrontDoor(b *testing.B) {
	nothing := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
	builds := &frontBuilds{}
	builds.current.Store(&servedBuild{handler: nothing})
	r := httptest.NewRequest("GET", "/page", nil)
	b.Run("page", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			builds.ServeHTTP(nil, r)
		}
	})
	b.Run("page, every core", func(b *testing.B) {
		b.RunParallel(func(pb *testing.PB) {
			for pb.Next() {
				builds.ServeHTTP(nil, r)
			}
		})
	})
	b.Run("bare", func(b *testing.B) {
		var h http.Handler = nothing
		for b.Loop() {
			h.ServeHTTP(nil, r)
		}
	})
}

// the same four words as reload.test.ts, and the same answer
func TestReloadProof(t *testing.T) {
	const nonce = "0123456789abcdef0123456789abcdef"
	if got := reloadProof(testInternalKey, "7", "4000", nonce); got != "dc373402914f06977b3480c47e178e1cd1af8117a13a1f5ede4438a2311d02f8" {
		t.Error(got)
	}
	if reloadProof(testInternalKey, "7", "4000", nonce) == reloadProof(testInternalKey, "8", "4000", nonce) {
		t.Error("one proof for two boots")
	}
}
