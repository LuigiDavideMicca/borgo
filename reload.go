package borgo

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// borgo reload: a new build of the pages, served by the front that is running.
// Everything a build decides - the files, the table of pages, the page cache,
// redirects, sites, languages, themes, the way to the render processes - hangs
// from one servedBuild, and the front holds one pointer to it. A request reads
// the pointer once, at the door, and is answered by that build to its end; the
// new one is made whole beside the old, asked everything that can go wrong,
// and only then is the pointer moved. What is not of a build stays where it
// is: the api, the relay, the limits, the counters, the listeners.
//
// Who asks is borgo start (packages/borgo/src/reload.ts), on the internal
// listener and with this boot's key.

const (
	reloadPath = "/__borgo/reload"
	// where a render process shows that it holds the key, without being told it
	provePath   = "/__borgo/prove"
	proveHeader = "X-Borgo-Prove"
	// as many as BORGO_RENDER_PROCESSES allows
	reloadProcesses = 64
	reloadProveWait = 5 * time.Second
)

// servedBuild is one build, from the moment the front makes it ready to the
// last request it answers. A nil one is a handler that is nobody's build - a
// test's - and behaves as one that is served and never replaced
type servedBuild struct {
	id, boot string
	handler  http.Handler
	pages    *isr
	site     bootSite
	images   *runtimeImages
	assets   *assetIndex

	policies  *policySource
	render    *renderClient
	transport *http.Transport
	lane      *typeScriptLane

	// what it answers now: requests of pages and files, and the renders the
	// page cache asked for. Not the api's, which is no build's: an event
	// stream may last for days
	inside atomic.Int64
	// closed when another build is served, or when this one never will be
	gone chan struct{}
	// what it tells the process once it is the one that is served
	starts  []func()
	serving bool
}

func (g *servedBuild) whenServing(start func()) {
	if g == nil || g.serving {
		start()
		return
	}
	g.starts = append(g.starts, start)
}

func (g *servedBuild) holds(policies *policySource, render *renderClient, transport *http.Transport) {
	if g == nil {
		return
	}
	g.policies, g.render, g.transport = policies, render, transport
	render.served = g
	render.languages.aside.Store(true)
}

func (g *servedBuild) over() <-chan struct{} {
	if g == nil {
		return nil
	}
	return g.gone
}

// rendering counts a render of the page cache, which may outlast the request
// that began it
func (g *servedBuild) rendering() func() {
	if g == nil {
		return func() {}
	}
	g.inside.Add(1)
	return func() { g.inside.Add(-1) }
}

// originOf is the origin of a site of this build
func (g *servedBuild) originOf(id string) string {
	if g == nil {
		return siteOriginOf(id)
	}
	if t := g.site.rules.sites; t != nil && id != "" {
		return t.origins[id]
	}
	return ""
}

// idle: nobody waits for a render process of this build any more
func (g *servedBuild) idle() bool {
	return g.inside.Load() == 0 && (g.lane == nil || g.lane.inside.Load() == 0)
}

// the build that is served, and the one before it while it still answers: a
// loader of its pages calls the api, and what it says of the site and the
// language is read by its own tables
var servingBuild, drainingBuild atomic.Pointer[servedBuild]

type callOfBuildKey struct{}

// withBuildOfCall is the internal listener's, past the key: the render
// service says which boot it is of. The one that is served is asked first: a
// build is the one before from the moment it is not that any more
func withBuildOfCall(r *http.Request) *http.Request {
	boot := r.Header.Get(bootHeader)
	if boot == "" {
		return r
	}
	r.Header.Del(bootHeader)
	for _, of := range [...]*atomic.Pointer[servedBuild]{&servingBuild, &drainingBuild} {
		if g := of.Load(); g != nil && g.boot == boot {
			return r.WithContext(context.WithValue(r.Context(), callOfBuildKey{}, g))
		}
	}
	return r
}

func buildOfCall(r *http.Request) *servedBuild {
	g, _ := r.Context().Value(callOfBuildKey{}).(*servedBuild)
	return g
}

// sitesFor is the table a request's site was decided by: its own build's,
// where the request says, else the one that is served
func sitesFor(r *http.Request) *siteTable {
	if c, ok := r.Context().Value(requestSiteKey{}).(siteChoice); ok && c.table != nil {
		return c.table
	}
	if g := buildOfCall(r); g != nil {
		return g.site.rules.sites
	}
	return processSites.Load()
}

func languageRulesFor(r *http.Request) *languageRules {
	if g := buildOfCall(r); g != nil {
		return g.render.languages.load()
	}
	return processLanguageRules.Load()
}

// enterLane is the way to the render service for a route of api/*.ts, counted
// before it is used: the build it belongs to waits for the call. The caller
// takes one off inside when it is done
func enterLane(r *http.Request) *typeScriptLane {
	// a page of the build asks for it, and the build waits for the page
	if g := buildOfCall(r); g != nil && g.lane != nil {
		g.lane.inside.Add(1)
		return g.lane
	}
	for {
		lane := typeScript.Load()
		if lane == nil {
			return nil
		}
		lane.inside.Add(1)
		if typeScript.Load() == lane {
			return lane
		}
		lane.inside.Add(-1)
	}
}

// frontBuilds is the public handler: the build that is served, and how
// another takes its place
type frontBuilds struct {
	current atomic.Pointer[servedBuild]
	// one at a time
	reloading sync.Mutex
	// held to move the pointer and to take an order back: one or the other
	moving sync.Mutex
	// the boot of the last order that borgo start gave up on
	takenBack string

	api http.Handler
	// what no build changes
	opts    frontOptions
	key     string
	timeout time.Duration
	purges  *purgeConfig
}

// ofNoBuild is a request that no render process will be asked about: the
// api's and the relay's. A page's answer ends with the page; one of these may
// be a stream that never does, and a build must not wait for it
func ofNoBuild(p string) bool {
	return (strings.HasPrefix(p, "/api/") || p == "/ws") && !strings.Contains(p, "..")
}

func (b *frontBuilds) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if ofNoBuild(r.URL.Path) {
		b.current.Load().handler.ServeHTTP(w, r)
		return
	}
	g := b.enter()
	defer g.inside.Add(-1)
	g.handler.ServeHTTP(w, r)
}

// enter counts the request in before it looks again: a build that is no
// longer the current one and has nobody inside will have nobody inside again
func (b *frontBuilds) enter() *servedBuild {
	for {
		g := b.current.Load()
		g.inside.Add(1)
		if b.current.Load() == g {
			return g
		}
		g.inside.Add(-1)
	}
}

// publicFile is the question /_image asks of a picture: whether the build
// that is served has it
func (b *frontBuilds) publicFile(p string) bool {
	g := b.current.Load()
	return g != nil && g.assets.serves(p)
}

// make puts a build together; nothing of the process has changed when it is
// done, and drop undoes it
func (b *frontBuilds) make(g *servedBuild, renders []*url.URL) {
	g.gone = make(chan struct{})
	opts := b.opts
	opts.served, opts.assets, opts.isr, opts.site, opts.renderOthers = g, g.assets, g.pages, g.site, renders[1:]
	if g.images != nil {
		opts.images = g.images
	}
	g.handler = newFrontHandler(b.api, opts, renders[0], b.key, b.timeout)
}

func (g *servedBuild) drop() {
	close(g.gone)
	g.transport.CloseIdleConnections()
}

// serve moves the pointer, and with it all that the process reads of the
// build outside of a request. In one hold of the lock the page cache is
// reached by, so that a purge finds the old copies or the new ones and never
// falls in between
func (b *frontBuilds) serve(g *servedBuild) {
	frontIsrMu.Lock()
	old := b.current.Load()
	if old != nil {
		old.render.languages.aside.Store(true)
		old.pages.retire()
		drainingBuild.Store(old)
	}
	frontIsr = g.pages
	processSites.Store(g.site.rules.sites)
	g.render.languages.aside.Store(false)
	if rules := g.render.languages.load(); rules != nil || old != nil {
		processLanguageRules.Store(rules)
	}
	liveImages.Store(g.images)
	if b.purges != nil && b.purges.ofSites {
		origins := purgeOriginsOf(g.site.rules.sites)
		b.purges.sites.Store(&origins)
	}
	g.serving = true
	for _, start := range g.starts {
		start()
	}
	g.starts = nil
	g.lane = typeScript.Load()
	servingBuild.Store(g)
	b.current.Store(g)
	frontIsrMu.Unlock()
	if old != nil {
		close(old.gone)
		go g.follow(old, b.current.Load)
	}
}

// follow has what the old build gave a cdn or a mirror as everybody's, and this
// one does not, dropped there. A render of the old one that is running is
// private when it ends (invalidatePath); what was past that and still on its
// way is purged once more when the old build has answered everybody
func (g *servedBuild) follow(old *servedBuild, serving func() *servedBuild) {
	if g.policies == nil || g.pages == nil || old.policies == nil {
		return
	}
	was := old.policies.current.Load()
	for was != nil && serving() == g {
		is, ok := g.policies.routes()
		if !ok {
			time.Sleep(policyRetryAfter)
			continue
		}
		paths := noLongerShared(was.entries, is.entries)
		if old.pages != nil {
			for _, path := range paths {
				old.pages.invalidatePath(path)
			}
		}
		busy := !old.idle()
		g.pages.newTable(was.entries, is.entries)
		if len(paths) == 0 || !busy {
			return
		}
		for !old.idle() {
			time.Sleep(reloadDrainLook)
		}
		for _, path := range everybodysPurges(paths) {
			purgeOfTable(path)
		}
		return
	}
}

const reloadDrainLook = 200 * time.Millisecond

// reloadOrder is what borgo start says of the processes it has started
type reloadOrder struct {
	Render []string `json:"render"`
	Boot   string   `json:"boot"`
	Build  string   `json:"build"`
}

type reloadRefusal string

func (e reloadRefusal) Error() string { return string(e) }

// loopbackRender reads one address of an order: a port of this machine and
// nothing else, whatever holds the key
func loopbackRender(v string) (*url.URL, error) {
	port, ok := strings.CutPrefix(v, "http://127.0.0.1:")
	n, err := strconv.Atoi(port)
	if !ok || err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
		return nil, reloadRefusal("a render process is at http://127.0.0.1:<port>, and one of the order is not")
	}
	return &url.URL{Scheme: "http", Host: "127.0.0.1:" + port}, nil
}

// reloadProof is what a process that holds the key answers to a nonce on the
// port it listens on: passed on from another port it proves nothing. The words
// in front keep it from being the answer to any other question
func reloadProof(key, boot, port, nonce string) string {
	mac := hmac.New(sha256.New, []byte(key))
	io.WriteString(mac, "borgo render process\n"+boot+"\n"+port+"\n"+nonce)
	return hex.EncodeToString(mac.Sum(nil))
}

// proven asks a process for the proof before it is sent the key, and then for
// its table: the boot and the bridge it says it is of
func (b *frontBuilds) proven(ctx context.Context, client *http.Client, u *url.URL, boot string) error {
	var raw [16]byte
	rand.Read(raw[:])
	nonce := hex.EncodeToString(raw[:])
	ask := func(path, name, value string) ([]byte, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String()+path, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set(name, value)
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("it answered %d", res.StatusCode)
		}
		return io.ReadAll(io.LimitReader(res.Body, 4<<20))
	}
	said, err := ask(provePath, proveHeader, nonce)
	if err != nil || !hmac.Equal(said, []byte(reloadProof(b.key, boot, u.Port(), nonce))) {
		return reloadRefusal("what answers on " + u.Host + " did not prove that it is a render process of this server")
	}
	table, err := ask(routesPath, internalKeyHeader, b.key)
	if err != nil {
		return reloadRefusal("the render process on " + u.Host + " did not give its table of pages: " + err.Error())
	}
	var of struct {
		Bridge string `json:"bridge"`
	}
	json.Unmarshal(table, &of)
	if bridge != "" && of.Bridge != bridge {
		return reloadRefusal(fmt.Sprintf("the pages were built for another api (bridge %s here, %q there): restart borgo start [BORGO_E3126]", bridge, of.Bridge))
	}
	return nil
}

// adopt takes on the processes of an order: every question first, the pointer
// last. An error is a front that goes on as it was. ctx is the caller's, who
// ends those processes when it has not been answered
func (b *frontBuilds) adopt(ctx context.Context, order reloadOrder) error {
	if !b.reloading.TryLock() {
		return reloadRefusal("another reload is under way")
	}
	defer b.reloading.Unlock()
	ctx, done := context.WithTimeout(ctx, reloadWithin)
	defer done()
	if len(order.Render) == 0 || len(order.Render) > reloadProcesses || order.Boot == "" || order.Build == "" {
		return reloadRefusal(fmt.Sprintf("an order names from 1 to %d render processes, their boot and their build", reloadProcesses))
	}
	var renders []*url.URL
	for _, v := range order.Render {
		u, err := loopbackRender(v)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(renders, func(o *url.URL) bool { return o.Host == u.Host }) {
			return reloadRefusal("the order names " + u.Host + " twice")
		}
		renders = append(renders, u)
	}
	old := b.current.Load()
	if order.Boot == old.boot {
		return reloadRefusal("the order names the processes that are serving")
	}
	asking := &http.Transport{Proxy: nil, DisableKeepAlives: true}
	client := &http.Client{Transport: asking, Timeout: reloadProveWait, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for _, u := range renders {
		if err := b.proven(ctx, client, u, order.Boot); err != nil {
			return err
		}
	}
	g, err := b.prepare(order, renders, old)
	if err != nil {
		return err
	}
	// read by the new build's own client, which the first page would do: the
	// languages, the themes and the redirects are in before anybody asks
	if t, ok := g.policies.routes(); !ok || t.boot != order.Boot {
		g.drop()
		return reloadRefusal("the new render processes did not give the table of their pages")
	}
	if aBuildRuns() || readBuildOutputs(inventoryFile).build != order.Build {
		g.drop()
		return errBuildMoved
	}
	b.moving.Lock()
	defer b.moving.Unlock()
	if ctx.Err() != nil || b.takenBack == order.Boot {
		g.drop()
		return reloadRefusal("borgo start waited for the new pages no longer")
	}
	b.serve(g)
	log.Printf("borgo: serving build %s: reloaded, with no restart", shortBuild(g.id))
	return nil
}

// giveBack answers borgo start when it has had no answer to an order: whether
// the processes of that boot are the ones that serve. They are not, and from
// here they never will be, or they are, and must not be ended
func (b *frontBuilds) giveBack(boot string) bool {
	b.moving.Lock()
	defer b.moving.Unlock()
	if b.current.Load().boot == boot {
		return true
	}
	b.takenBack = boot
	return false
}

// reloadWithin is less than borgo start waits (reload.ts, ANSWER_WAIT): what
// it has given up on is over here too, even if it is never heard again
var reloadWithin = 60 * time.Second

// aBuildRuns says that borgo build is writing here, or was stopped before its
// end: its sites and its pictures are on the disk before its id is. A mark
// that cannot be read is a mark
func aBuildRuns() bool {
	running, err := os.ReadDir(".borgo/build-running")
	if len(running) > 0 || err != nil && !os.IsNotExist(err) {
		return true
	}
	_, err = os.Lstat(".borgo/build-incomplete")
	return !os.IsNotExist(err)
}

var errBuildMoved = reloadRefusal("the build on disk is not the one the new render processes were started from: another borgo build has run since, or is running: reload again")

// prepare reads what the build wrote for the front, as serveFront does at boot
func (b *frontBuilds) prepare(order reloadOrder, renders []*url.URL, old *servedBuild) (*servedBuild, error) {
	outputs := readBuildOutputs(inventoryFile)
	if outputs.build != order.Build {
		return nil, errBuildMoved
	}
	site, err := readSiteFile(siteFile)
	if err != nil {
		return nil, err
	}
	if err := tenantsAtBoot(site.rules.sites); err != nil {
		return nil, err
	}
	if b.purges != nil && b.purges.ofSites && len(purgeOriginsOf(site.rules.sites)) == 0 {
		return nil, reloadRefusal("purges go to the origins of sites.ts, and the new build has none: set " + purgeOriginEnv + " and restart")
	}
	g := &servedBuild{id: order.Build, boot: order.Boot, site: site}
	g.assets = newAssetIndexLogged(outputs, false)
	g.assets.crossOrigin = old.assets.crossOrigin
	if g.images, err = runtimeImagesAfter(old.images, imagesFile, b.publicFile, b.opts.cdn, imageCacheDirFromEnv()); err != nil {
		return nil, err
	}
	if g.images != nil && g.images != old.images {
		if g.images.remote != nil {
			g.images.remote.announce()
		}
		limit := g.images.settings.CacheSize
		g.whenServing(func() { g.images.cache.resize(limit) })
	}
	// empty, and not read from the disk: the copies there are the old
	// build's, which is still serving them
	g.pages = newIsr(nil, nil, old.pages.log)
	g.pages.persist = isrPersistFromEnv(outputs)
	b.make(g, renders)
	return g, nil
}

// retire: another build is served from here. No copy of this one lands on the
// disk any more, and those that are there go, before the next one writes a
// page under the same name
func (i *isr) retire() {
	if i == nil || i.persist == nil {
		return
	}
	i.diskMu.Lock()
	defer i.diskMu.Unlock()
	i.mu.Lock()
	i.retired = true
	keys := map[string]bool{}
	for key := range i.landed {
		keys[key] = true
	}
	for key := range i.cache.pages {
		keys[key] = true
	}
	for _, key := range i.sweep {
		keys[key] = true
	}
	i.saveGen, i.landed, i.sweep = map[string]uint64{}, map[string]bool{}, nil
	clear(i.toSave)
	i.mu.Unlock()
	for key := range keys {
		base := i.fileFor(key)
		os.Remove(base + ".html")
		os.Remove(base + ".json")
	}
}

// reloadState is what borgo start asks while the old processes are still
// needed: how many answers wait for them
type reloadState struct {
	Build    string `json:"build"`
	Draining int64  `json:"draining"`
}

func (b *frontBuilds) state() reloadState {
	s := reloadState{Build: b.current.Load().id}
	if old := drainingBuild.Load(); old != nil {
		if old.idle() {
			// its processes go now, and so does all that hung from it
			old.transport.CloseIdleConnections()
			drainingBuild.CompareAndSwap(old, nil)
		} else {
			s.Draining = old.inside.Load()
			if old.lane != nil {
				s.Draining += old.lane.inside.Load()
			}
		}
	}
	return s
}

// orders is the internal listener with the reload's address in front of it:
// behind the key like the rest, and on the public port no address at all
func (b *frontBuilds) orders(next http.Handler) http.Handler {
	own := requireInternalKey(b.key, http.HandlerFunc(b.order))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == reloadPath {
			own.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (b *frontBuilds) order(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, b.state())
	case http.MethodPost:
		var order reloadOrder
		from := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		from.DisallowUnknownFields()
		err := from.Decode(&order)
		if err != nil {
			err = reloadRefusal("not an order of borgo start")
		} else {
			err = b.adopt(r.Context(), order)
		}
		if err != nil {
			reloadsRefused.Add(1)
			var said reloadRefusal
			if !errors.As(err, &said) {
				log.Printf("borgo: a reload was refused: %v", err)
			}
			writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
			return
		}
		reloadsServed.Add(1)
		writeJSON(w, http.StatusOK, b.state())
	case http.MethodDelete:
		var order struct {
			Boot string `json:"boot"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&order) != nil || order.Boot == "" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "not an order of borgo start"})
			return
		}
		writeJSON(w, http.StatusOK, struct {
			Served bool `json:"served"`
			reloadState
		}{b.giveBack(order.Boot), b.state()})
	default:
		w.Header().Set("Allow", "GET, POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// for /metrics
var reloadsServed, reloadsRefused atomic.Int64

// a build's id, as a line of the log shows it
func shortBuild(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

func renderReloadMetrics() string {
	g := servingBuild.Load()
	if g == nil || g.id == "" {
		return ""
	}
	return fmt.Sprintf("# HELP borgo_build_info the build of the pages being served\n# TYPE borgo_build_info gauge\nborgo_build_info{build=\"%s\"} 1\n"+
		"# HELP borgo_reloads_total orders of borgo reload that reached the front, by result\n# TYPE borgo_reloads_total counter\nborgo_reloads_total{result=\"served\"} %d\nborgo_reloads_total{result=\"refused\"} %d\n",
		escapeLabel(g.id), reloadsServed.Load(), reloadsRefused.Load())
}
