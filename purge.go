package borgo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// The invalidation's way out: borgo.Revalidate and RevalidateTag drop the
// copies this process holds, and - where a cdn is told to keep them too - a
// purge carries the same words to the cdn. Vendor-neutral: a request the
// operator writes as a template, and a header that carries the secret.
// Nothing of it runs on the request path: the call that revalidated has
// returned before the first purge request leaves.

// Purge is one invalidation on its way to the cdn.
type Purge struct {
	// minted for each call that made it: a key no other purge has, for a job
	// queue that refuses a key it has seen
	ID string `json:"id"`
	// "path", "prefix" or "tag"
	Kind string `json:"kind"`
	// the path as Revalidate was given it in its one spelling, a prefix
	// without its star, or the tag as RevalidateTag was given it
	Value string `json:"value"`
}

const (
	purgeKindPath   = "path"
	purgeKindPrefix = "prefix"
	purgeKindTag    = "tag"
)

var (
	purgeHookMu sync.Mutex
	purgeHook   func(Purge)
	// what Revalidate hands a purge to while a front serves: nil in dev, in an
	// api with no pages, and before Serve
	purgeSink atomic.Pointer[func(Purge)]
)

// OnPurge replaces borgo's own way of sending purges: fn is handed every
// purge, in a goroutine of its own, and is the one to see it delivered - the
// usual fn enqueues it on a jobs.Queue whose kind calls SendPurge, so a purge
// survives a restart and is retried from Postgres. Without OnPurge, purges
// wait in memory, a bounded queue retried with backoff, and are lost with
// the process. Called before Serve, like UseMiddleware.
func OnPurge(fn func(Purge)) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.OnPurge: registered after borgo.Serve: register it in init() or before calling Serve")
	}
	purgeHookMu.Lock()
	purgeHook = fn
	purgeHookMu.Unlock()
	// a hook that drops purges leaves stale pages on the cdn: whose it is
	// is held to the rule of routes at Serve (owners.go) - and so is who took
	// it away
	recordOwner("purge hook", "OnPurge", "")
}

func registeredPurgeHook() func(Purge) {
	purgeHookMu.Lock()
	defer purgeHookMu.Unlock()
	return purgeHook
}

// purgeKinds is which invalidations leave this process: a template for
// each, or an OnPurge that takes them all
type purgeKinds struct{ path, prefix, tag bool }

var purgeCovered atomic.Pointer[purgeKinds]

// mirrorsCovered: every invalidation reaches the mirrors, BORGO_MIRRORS or an
// OnPurge that takes them all
var mirrorsCovered atomic.Bool

// purgeReaches says whether every way a page can be invalidated reaches the
// cdn: its path, a prefix over it, and a tag when it has tags. Only then may
// a cdn keep a page that only an invalidation drops - a manual page whose tag
// purge went nowhere was kept a day, and nothing said so
func purgeReaches(tagged bool) bool {
	k := purgeCovered.Load()
	return k != nil && k.path && k.prefix && (!tagged || k.tag)
}

// kinds: a prefix with no template of its own goes through the path one
func (c *purgeConfig) kinds() purgeKinds {
	return purgeKinds{path: c.path != nil, prefix: c.prefix != nil || c.path != nil, tag: c.tag != nil}
}

// purgeGaps is what BORGO_CDN is told at boot when an invalidation does not
// reach the cdn: "" when every kind does
func purgeGaps(cfg *purgeConfig, hook bool) string {
	if hook {
		return ""
	}
	if cfg == nil {
		return "no BORGO_CDN_PURGE_* template is set: borgo.Revalidate and RevalidateTag do not reach the cdn, which keeps a page until its s-maxage, and a manual page is not given to it"
	}
	var missing []string
	k := cfg.kinds()
	if !k.path {
		missing = append(missing, purgePathEnv+" (borgo.Revalidate)")
	}
	if !k.tag {
		missing = append(missing, purgeTagEnv+" (borgo.RevalidateTag)")
	}
	if len(missing) == 0 {
		return ""
	}
	return "no " + strings.Join(missing, " or ") + ": those invalidations do not reach the cdn, which keeps a page until its s-maxage, and a manual page they could drop is not given to it"
}

// emitPurge hands a purge on, when anything takes it. Never blocks.
func emitPurge(kind, value string) {
	sink := purgeSink.Load()
	if sink == nil {
		return
	}
	(*sink)(Purge{ID: purgeID(), Kind: kind, Value: value})
}

func purgeID() string {
	var b [12]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// SendPurge makes the requests the BORGO_CDN_PURGE_* templates describe for
// one purge, once each, and returns the first failure: nil when all were
// answered 2xx or no template covers the purge's kind. A failure worth
// retrying - no answer, 408, 429, 5xx - is returned as it is; a refusal is
// wrapped in jobs.Permanent, since trying again would be refused again. For
// the Run of a job kind behind OnPurge.
func SendPurge(ctx context.Context, p Purge) error {
	cfg := activePurgeConfig.Load()
	if cfg == nil {
		var err error
		if cfg, err = purgeConfigFromEnv(); err != nil {
			return jobs.Permanent(err)
		}
		if cfg == nil {
			return jobs.Permanent(fmt.Errorf("borgo.SendPurge: no BORGO_CDN_PURGE_* template is set, so the %s purge of %q went nowhere", p.Kind, p.Value))
		}
	}
	return cfg.send(ctx, p)
}

// --- the templates ----------------------------------------------------------

const (
	purgePathEnv   = "BORGO_CDN_PURGE_PATH"
	purgePrefixEnv = "BORGO_CDN_PURGE_PREFIX"
	purgeTagEnv    = "BORGO_CDN_PURGE_TAG"
	purgeHeaderEnv = "BORGO_CDN_PURGE_HEADER"
	purgeOriginEnv = "BORGO_CDN_PURGE_ORIGIN"
	// each template's body, named whole so a search for the name finds it
	purgePathBodyEnv   = "BORGO_CDN_PURGE_PATH_BODY"
	purgePrefixBodyEnv = "BORGO_CDN_PURGE_PREFIX_BODY"
	purgeTagBodyEnv    = "BORGO_CDN_PURGE_TAG_BODY"
	// a request that is not answered in this long is a failure, retried
	purgeTimeout = 10 * time.Second
)

type purgeTemplate struct {
	method string
	url    string
	body   string
	// the template names {url} or {host}: one request per public origin
	perOrigin bool
}

type purgeConfig struct {
	path, prefix, tag *purgeTemplate
	// the secret, never logged: "AccessKey" and its value
	headerName, headerValue string
	origins                 []string
	// they are sites.ts's, which another build may change (reload.go)
	ofSites bool
	sites   atomic.Pointer[[]string]
	client  *http.Client
	// BORGO_MIRRORS, and the key a purge carries to them: mirror_link.go
	mirrors []mirrorTarget
}

var activePurgeConfig atomic.Pointer[purgeConfig]

var (
	placeholderRe = regexp.MustCompile(`\{[^{}]*\}`)
	purgeMethods  = map[string]bool{"GET": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true}
	headerNameRe  = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
)

// purgeConfigFromEnv reads the templates: nil when none is set. Every
// refusal names the variable and never the header's value.
func purgeConfigFromEnv() (*purgeConfig, error) {
	cfg := &purgeConfig{}
	var err error
	if cfg.path, err = purgeTemplateFromEnv(purgePathEnv, purgePathBodyEnv, "url", "host", "path"); err != nil {
		return nil, err
	}
	if cfg.prefix, err = purgeTemplateFromEnv(purgePrefixEnv, purgePrefixBodyEnv, "url", "host", "path"); err != nil {
		return nil, err
	}
	if cfg.tag, err = purgeTemplateFromEnv(purgeTagEnv, purgeTagBodyEnv, "host", "tag"); err != nil {
		return nil, err
	}
	header := os.Getenv(purgeHeaderEnv)
	rawOrigins := os.Getenv(purgeOriginEnv)
	if cfg.mirrors, err = mirrorTargetsFromEnv(); err != nil {
		return nil, err
	}
	if cfg.path == nil && cfg.prefix == nil && cfg.tag == nil && len(cfg.mirrors) == 0 {
		for _, name := range []string{purgeHeaderEnv, purgeOriginEnv} {
			if os.Getenv(name) != "" {
				return nil, fmt.Errorf("borgo: %s is set, and no %s, %s or %s says where a purge goes", name, purgePathEnv, purgePrefixEnv, purgeTagEnv)
			}
		}
		return nil, nil
	}
	if header != "" {
		name, value, ok := strings.Cut(header, ":")
		name, value = strings.TrimSpace(name), strings.TrimSpace(value)
		// the value is the secret: said wrong by its shape, never by itself
		if !ok || !headerNameRe.MatchString(name) || value == "" || strings.ContainsAny(value, "\r\n\x00") {
			return nil, fmt.Errorf(`borgo: %s: not a header (want "Name: value", e.g. "AccessKey: ..." or "Authorization: Bearer ..."; the value is not shown)`, purgeHeaderEnv)
		}
		cfg.headerName, cfg.headerValue = name, value
	}
	if rawOrigins != "" {
		for _, part := range strings.Split(rawOrigins, ",") {
			o, err := parseOrigin(purgeOriginEnv, strings.TrimSpace(part))
			if err != nil {
				return nil, err
			}
			cfg.origins = append(cfg.origins, o)
		}
	}
	// sites.ts: every site's origin, when the operator named none - a page
	// of each is kept under its own address at the cdn. A process BORGO_SITE
	// pins answers for one site, and purges that one's
	if len(cfg.origins) == 0 {
		cfg.origins = purgeOriginsOf(processSites.Load())
		cfg.ofSites = len(cfg.origins) > 0
	}
	for _, t := range []struct {
		name string
		t    *purgeTemplate
	}{{purgePathEnv, cfg.path}, {purgePrefixEnv, cfg.prefix}, {purgeTagEnv, cfg.tag}} {
		if t.t != nil && t.t.perOrigin && len(cfg.origins) == 0 {
			return nil, fmt.Errorf("borgo: %s names {url} or {host}, and %s names no origin to build them on (want the site's public origin, https://www.example.com; several separated by commas)", t.name, purgeOriginEnv)
		}
	}
	cfg.client = &http.Client{
		Timeout: purgeTimeout,
		// the secret header goes to the address the operator wrote and to no
		// other: a redirect is an answer, and not followed
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return cfg, nil
}

func purgeOriginsOf(sites *siteTable) (origins []string) {
	if sites == nil {
		return nil
	}
	for _, id := range sites.ids {
		if sites.pinned == "" || sites.pinned == id {
			origins = append(origins, sites.origins[id])
		}
	}
	return origins
}

// purgeTemplateFromEnv reads "METHOD URL" from name and its body from
// bodyName. The url is https, or http to this machine: the header carries a
// secret, and it does not cross a network in the clear.
func purgeTemplateFromEnv(name, bodyName string, allowed ...string) (*purgeTemplate, error) {
	raw := os.Getenv(name)
	body := os.Getenv(bodyName)
	if raw == "" {
		if body != "" {
			return nil, fmt.Errorf("borgo: %s is set, and %s, the request it is the body of, is not", bodyName, name)
		}
		return nil, nil
	}
	for _, v := range []struct{ n, v string }{{name, raw}, {bodyName, body}} {
		if err := envTextRefusal(v.n, v.v); err != nil {
			return nil, err
		}
	}
	fields := strings.Fields(raw)
	if len(fields) != 2 || !purgeMethods[strings.ToUpper(fields[0])] {
		return nil, fmt.Errorf(`borgo: %s: %q is not a request (want a method and a url, "POST https://api.example.com/purge?url={url}")`, name, raw)
	}
	t := &purgeTemplate{method: strings.ToUpper(fields[0]), url: fields[1], body: body}
	probe := placeholderRe.ReplaceAllString(t.url, "x")
	u, err := url.Parse(probe)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && !(u.Scheme == "http" && loopbackHost(u.Hostname()))) {
		return nil, fmt.Errorf(`borgo: %s: %q is not a url a purge may go to (want https://, or http:// to this machine alone; credentials go in %s)`, name, t.url, purgeHeaderEnv)
	}
	authority := t.url[strings.Index(t.url, "://")+3:]
	if end := strings.IndexAny(authority, "/?#"); end >= 0 {
		authority = authority[:end]
	}
	if placeholderRe.MatchString(authority) {
		return nil, fmt.Errorf("borgo: %s: a placeholder in the host would let a page's path choose where the secret goes", name)
	}
	for _, text := range []string{t.url, t.body} {
		for _, ph := range placeholderRe.FindAllString(text, -1) {
			word := strings.Trim(ph, "{}")
			ok := false
			for _, a := range allowed {
				ok = ok || word == a
			}
			if !ok {
				return nil, fmt.Errorf("borgo: %s: %s is not a placeholder borgo fills here (want %s)", name, ph, "{"+strings.Join(allowed, "}, {")+"}")
			}
			if word == "url" || word == "host" {
				t.perOrigin = true
			}
		}
	}
	return t, nil
}

func loopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// fill writes the values into a template: in the url each as a query value
// (Bunny's ?url={url}), in the body each as the inside of a json string
// (Cloudflare's {"tags":["{tag}"]}).
func fill(text string, vars map[string]string, inURL bool) string {
	return placeholderRe.ReplaceAllStringFunc(text, func(ph string) string {
		v := vars[strings.Trim(ph, "{}")]
		if inURL {
			return url.QueryEscape(v)
		}
		quoted, _ := json.Marshal(v)
		return string(quoted[1 : len(quoted)-1])
	})
}

type purgeRequest struct {
	method, url, body string
	// the header that carries the secret of this request's destination
	headerName, headerValue string
}

// requests is every request one purge makes: one per public origin where the
// template builds on one, else one. A prefix with no template of its own is
// the path template's, the star on the end of the path - Bunny's wildcard.
func (c *purgeConfig) requests(p Purge) []purgeRequest {
	t := c.path
	path := p.Value
	switch p.Kind {
	case purgeKindPrefix:
		if c.prefix != nil {
			t = c.prefix
		} else {
			path += "*"
		}
	case purgeKindTag:
		t = c.tag
	}
	if t == nil {
		return nil
	}
	vars := map[string]string{"path": path}
	if p.Kind == purgeKindTag {
		vars = map[string]string{"tag": edgeTag(p.Value)}
	}
	origins := []string{""}
	if t.perOrigin {
		origins = c.origins
		if of := c.sites.Load(); of != nil {
			origins = *of
		}
	}
	var out []purgeRequest
	for _, origin := range origins {
		if origin != "" {
			vars["url"] = origin + path
			vars["host"] = strings.SplitN(origin, "://", 2)[1]
		}
		out = append(out, purgeRequest{method: t.method, url: fill(t.url, vars, true), body: fill(t.body, vars, false), headerName: c.headerName, headerValue: c.headerValue})
	}
	return out
}

// errRetry marks a failure worth trying again
var errRetry = errors.New("worth retrying")

func (c *purgeConfig) send(ctx context.Context, p Purge) error {
	requests := c.requests(p)
	if len(requests) == 0 && len(c.mirrors) == 0 {
		name := purgePathEnv
		if p.Kind == purgeKindTag {
			name = purgeTagEnv
		}
		return jobs.Permanent(fmt.Errorf("no %s is set, so the %s purge of %q went nowhere", name, p.Kind, p.Value))
	}
	// every request is tried, whichever failed before it: with sites.ts
	// there is one per site's origin, and an origin the CDN refuses must
	// not keep the purge from the sites after it; a mirror that is down
	// must not keep it from the other mirrors. A retry sends to all again,
	// and a purge twice is a purge
	var failed error
	for _, pr := range append(requests, mirrorPurgeRequests(c.mirrors, p)...) {
		if err := c.do(ctx, pr); err != nil && (failed == nil || errors.Is(err, errRetry) && !errors.Is(failed, errRetry)) {
			failed = err
		}
	}
	if failed != nil && !errors.Is(failed, errRetry) {
		return jobs.Permanent(failed)
	}
	return failed
}

// do sends one request. What it says of a failure is the method, the host
// and the status: never the url's query, the body or the header, any of
// which may carry what the operator would not put in a log.
func (c *purgeConfig) do(ctx context.Context, pr purgeRequest) error {
	var body io.Reader
	if pr.body != "" {
		body = strings.NewReader(pr.body)
	}
	req, err := http.NewRequestWithContext(ctx, pr.method, pr.url, body)
	if err != nil {
		return fmt.Errorf("%s: the request could not be built", pr.method)
	}
	where := pr.method + " " + req.URL.Host
	if pr.body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("User-Agent", "borgo")
	if pr.headerName != "" {
		req.Header.Set(pr.headerName, pr.headerValue)
	}
	res, err := c.client.Do(req)
	if err != nil {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return fmt.Errorf("%s: no answer in %s: %w", where, purgeTimeout, errRetry)
		}
		return fmt.Errorf("%s: not reached: %w", where, errRetry)
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	res.Body.Close()
	switch {
	case res.StatusCode >= 200 && res.StatusCode < 300:
		return nil
	case res.StatusCode == http.StatusRequestTimeout || res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500:
		return fmt.Errorf("%s: answered %d: %w", where, res.StatusCode, errRetry)
	default:
		return fmt.Errorf("%s: refused with %d", where, res.StatusCode)
	}
}

// --- the queue in memory ----------------------------------------------------

const (
	purgeQueueCap     = 256
	purgeWorkers      = 2
	purgeAttempts     = 6
	purgeBackoffBase  = time.Second
	purgeBackoffLimit = time.Minute
	// a cdn that is down fails every purge, six times each: one line per
	// failure was six lines per revalidation, thousands a minute on a busy
	// site (found by the 1.4 stability soak). One line of each kind per
	// window, and the next one says how many were left out
	purgeLogEvery = 10 * time.Second
)

const (
	purgeLogFailed = iota
	purgeLogGivenUp
)

type purgeLogWindow struct {
	last       time.Time
	suppressed int
}

type purgeItem struct {
	p       Purge
	attempt int
}

// purgeQueue is the purges of a process with no OnPurge: bounded, so a cdn
// that is down cannot grow the process, retried with backoff, and a purge
// already waiting is not queued twice. Lost with the process, past what flush
// has the time for: what was not sent is kept by the cdn until its s-maxage
// runs out.
type purgeQueue struct {
	send    func(context.Context, Purge) error
	items   chan purgeItem
	mu      sync.Mutex
	waiting map[string]bool
	dropped int
	// purges taken and neither sent nor given up: in the queue, on their way,
	// or waiting for their next attempt. idle is closed when there are none
	open    int
	idle    chan struct{}
	logf    func(format string, args ...any)
	after   func(time.Duration, func())
	backoff func(attempt int) time.Duration
	now     func() time.Time
	logMu   sync.Mutex
	windows [2]purgeLogWindow
}

func newPurgeQueue(send func(context.Context, Purge) error) *purgeQueue {
	return &purgeQueue{
		send:    send,
		items:   make(chan purgeItem, purgeQueueCap),
		waiting: map[string]bool{},
		logf:    log.Printf,
		after:   func(d time.Duration, f func()) { time.AfterFunc(d, f) },
		backoff: func(attempt int) time.Duration { return jobs.Backoff(purgeBackoffBase, purgeBackoffLimit, attempt) },
		now:     time.Now,
	}
}

func purgeWaitKey(p Purge) string { return p.Kind + "\x00" + p.Value }

// add never blocks: a full queue drops the purge and says so
func (q *purgeQueue) add(p Purge) { q.put(purgeItem{p: p, attempt: 1}) }

func (q *purgeQueue) put(item purgeItem) {
	key := purgeWaitKey(item.p)
	q.mu.Lock()
	if q.waiting[key] {
		// a retry that finds its purge queued again is that purge
		if item.attempt > 1 {
			q.closedLocked()
		}
		q.mu.Unlock()
		return
	}
	select {
	case q.items <- item:
		q.waiting[key] = true
		if item.attempt == 1 {
			q.open++
		}
		q.mu.Unlock()
	default:
		q.dropped++
		if item.attempt > 1 {
			q.closedLocked()
		}
		dropped := q.dropped
		q.mu.Unlock()
		// once, then at every power of two: a cdn down for an hour is not a
		// line per purge
		if dropped&(dropped-1) == 0 {
			q.logf("borgo: cdn purge queue is full (%d waiting): %d purges dropped so far, the cdn keeps those copies until their s-maxage", purgeQueueCap, dropped)
		}
	}
}

func (q *purgeQueue) closed() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.closedLocked()
}

func (q *purgeQueue) closedLocked() {
	q.open--
	if q.open == 0 && q.idle != nil {
		close(q.idle)
		q.idle = nil
	}
}

// flush waits for every purge taken so far to be sent or given up, until ctx
// ends, and returns how many were neither
func (q *purgeQueue) flush(ctx context.Context) int {
	q.mu.Lock()
	if q.open == 0 {
		q.mu.Unlock()
		return 0
	}
	if q.idle == nil {
		q.idle = make(chan struct{})
	}
	idle := q.idle
	q.mu.Unlock()
	select {
	case <-idle:
	case <-ctx.Done():
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.open
}

// run takes purges until ctx is done
func (q *purgeQueue) run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case item := <-q.items:
			q.mu.Lock()
			delete(q.waiting, purgeWaitKey(item.p))
			q.mu.Unlock()
			q.one(ctx, item)
		}
	}
}

func (q *purgeQueue) one(ctx context.Context, item purgeItem) {
	err := q.send(ctx, item.p)
	if err == nil {
		q.closed()
		return
	}
	// cut by the process stopping, which has counted it: not a failure of the cdn
	if ctx.Err() != nil {
		return
	}
	what := fmt.Sprintf("%s %q", item.p.Kind, item.p.Value)
	if jobs.IsPermanent(err) || item.attempt >= purgeAttempts {
		q.note(purgeLogGivenUp, "borgo: cdn purge of %s given up after %d %s: %v", what, item.attempt, plural(item.attempt, "attempt", "attempts"), err)
		q.closed()
		return
	}
	wait := q.backoff(item.attempt)
	q.note(purgeLogFailed, "borgo: cdn purge of %s failed (%v), attempt %d of %d in %s", what, err, item.attempt+1, purgeAttempts, wait.Round(time.Millisecond))
	next := purgeItem{p: item.p, attempt: item.attempt + 1}
	q.after(wait, func() {
		if ctx.Err() == nil {
			q.put(next)
		}
	})
}

// note writes one line of a kind per purgeLogEvery; the next one written
// counts the lines of its kind left out since
func (q *purgeQueue) note(kind int, format string, args ...any) {
	q.logMu.Lock()
	w := &q.windows[kind]
	now := q.now()
	if !w.last.IsZero() && now.Sub(w.last) < purgeLogEvery {
		w.suppressed++
		q.logMu.Unlock()
		return
	}
	left := w.suppressed
	w.last, w.suppressed = now, 0
	q.logMu.Unlock()
	if left > 0 {
		format += " (%d more like it not logged)"
		args = append(args, left)
	}
	q.logf(format, args...)
}

// purging is where purges go while a front serves
type purging struct {
	queue *purgeQueue
	// stop takes the way out away again, and ends the queue as it is
	stop func()
}

// flush sends what is queued while ctx lasts, and says how many it left
func (p *purging) flush(ctx context.Context) {
	if p == nil || p.queue == nil {
		return
	}
	if left := p.queue.flush(ctx); left > 0 {
		log.Printf("borgo: stopping with %d %s not sent: the caches in front keep those copies until their s-maxage", left, plural(left, "purge", "purges"))
	}
}

// startPurges is serveFront's. Nothing configured and no OnPurge: no way out.
// The queue ends with stop and not with the signal to shut down: the front
// goes on serving after that, for BORGO_SHUTDOWN_DELAY and the grace, and an
// edit saved meanwhile has a purge to send like any other.
func startPurges(cfg *purgeConfig) *purging {
	hook := registeredPurgeHook()
	activePurgeConfig.Store(cfg)
	var sink func(Purge)
	var kinds purgeKinds
	stop := func() {}
	var queue *purgeQueue
	switch {
	case hook != nil:
		kinds = purgeKinds{path: true, prefix: true, tag: true}
		sink = func(p Purge) {
			go func() {
				defer func() {
					if r := recover(); r != nil {
						log.Printf("borgo: the OnPurge function panicked on %s %q: %v", p.Kind, p.Value, r)
					}
				}()
				hook(p)
			}()
		}
	case cfg != nil:
		qctx, cancel := context.WithCancel(context.Background())
		q := newPurgeQueue(cfg.send)
		queue = q
		for range purgeWorkers {
			go q.run(qctx)
		}
		kinds = cfg.kinds()
		mirrors := len(cfg.mirrors) > 0
		// a kind no template sends is said once at boot (purgeGaps), not
		// once per revalidation as a purge given up; every kind goes to the
		// mirrors
		sink = func(p Purge) {
			if mirrors || (p.Kind == purgeKindTag && kinds.tag) || (p.Kind == purgeKindPrefix && kinds.prefix) || (p.Kind == purgeKindPath && kinds.path) {
				q.add(p)
			}
		}
		stop = cancel
	default:
		return &purging{stop: func() { activePurgeConfig.Store(nil) }}
	}
	purgeSink.Store(&sink)
	purgeCovered.Store(&kinds)
	mirrorsCovered.Store(hook != nil || (cfg != nil && len(cfg.mirrors) > 0))
	return &purging{queue: queue, stop: func() {
		purgeSink.Store(nil)
		purgeCovered.Store(nil)
		mirrorsCovered.Store(false)
		activePurgeConfig.Store(nil)
		stop()
	}}
}
