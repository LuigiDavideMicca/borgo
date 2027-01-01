package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// A mirror: the front of a borgo app run on a second server, near the
// visitors, with no api, no render service and no app code of its own. It
// keeps what the origin said a shared cache may keep - the BORGO_CDN rules,
// read off the origin's own headers - and forwards everything else to the
// origin as a reverse proxy, over https, with a key the origin recognises.
// docs/mirror.md is the operator's side.
//
// What decides that a request may be answered from the store, or fill it:
//
//   - the key is the method, the path in its one spelling and the query as
//     the request wrote it; the host is not in it, because the host and the
//     scheme the origin is told are the configured site's, never the
//     request's (BORGO_MIRROR_SITE). A request over another scheme than the
//     site's is forwarded and not kept.
//   - GET and HEAD only, a HEAD answered from a GET's copy and never filling
//     one; no Authorization, no Range, no upgrade, no ?__borgo; and not a
//     visitor with a session and no csrf cookie, whom the origin would give
//     a render of their own to mint one (needsCsrfToken).
//   - kept only when the origin said public and s-maxage or max-age, and
//     set no cookie, varied on nothing but the encoding: mirrorStorable.

const (
	mirrorOfEnv           = "BORGO_MIRROR_OF"
	mirrorSiteEnv         = "BORGO_MIRROR_SITE"
	mirrorCacheDirEnv     = "BORGO_MIRROR_CACHE_DIR"
	mirrorMemoryEnv       = "BORGO_MIRROR_MEMORY"
	mirrorDiskEnv         = "BORGO_MIRROR_DISK"
	mirrorStaleIfErrorEnv = "BORGO_MIRROR_STALE_IF_ERROR"
	mirrorPurgeAddrEnv    = "BORGO_MIRROR_PURGE_ADDR"

	mirrorMemoryDefault       = 64 << 20
	mirrorDiskDefault         = 1 << 30
	mirrorStaleIfErrorDefault = time.Hour
	// the largest answer kept; a larger one is forwarded and not kept. Never
	// more than a quarter of the memory budget either: a fill is held in
	// memory until it has been read whole
	mirrorEntryMax = 32 << 20
	// fills to the store at once; past it a miss is forwarded and not kept
	mirrorFillsMax = 64
	// refreshes in the background at once; past it a stale copy waits for
	// the next request to be refreshed
	mirrorRefreshesMax = 8
	// the largest purge body a mirror reads
	mirrorPurgeBodyMax = 4 << 10
	// how long a refresh in the background may take, body included
	mirrorRefreshTimeout = 2 * time.Minute
)

type mirrorConfig struct {
	// BORGO_MIRROR_OF: where everything comes from
	origin *url.URL
	// BORGO_MIRROR_SITE: the host and scheme the origin is told
	siteHost, siteScheme string
	key                  string
	dir                  string
	memMax, diskMax      int64
	staleIfError         time.Duration
	// BORGO_MIRROR_PURGE_ADDR: the purge endpoint on a listener of its own;
	// "" answers it on the public port
	purgeAddr string
	timeout   time.Duration
}

// mirrorConfigFromEnv reads the mirror's variables: nil when BORGO_MIRROR_OF
// is unset, which is every run that is not a mirror. Every refusal names the
// variable, and never the key's value.
func mirrorConfigFromEnv() (*mirrorConfig, error) {
	raw := os.Getenv(mirrorOfEnv)
	if raw == "" {
		for _, name := range []string{mirrorSiteEnv, mirrorCacheDirEnv, mirrorMemoryEnv, mirrorDiskEnv, mirrorStaleIfErrorEnv, mirrorPurgeAddrEnv} {
			if os.Getenv(name) != "" {
				return nil, fmt.Errorf("borgo: %s is set, and %s, the origin a mirror pulls from, is not", name, mirrorOfEnv)
			}
		}
		return nil, nil
	}
	origin, err := parseOrigin(mirrorOfEnv, raw)
	if err != nil {
		return nil, err
	}
	if !secureOrLoopback(origin) {
		return nil, fmt.Errorf("borgo: %s: %q is http to another machine: a mirror reaches its origin over https (http to this machine alone), since the key and every visitor's cookies go with the requests", mirrorOfEnv, origin)
	}
	cfg := &mirrorConfig{memMax: mirrorMemoryDefault, diskMax: mirrorDiskDefault, staleIfError: mirrorStaleIfErrorDefault}
	cfg.origin, _ = url.Parse(origin)
	if cfg.key, err = mirrorKeyFromEnv(); err != nil {
		return nil, err
	}
	if cfg.key == "" {
		return nil, fmt.Errorf("borgo: %s is set and %s is not: the origin believes this mirror by its own key, the value of BORGO_MIRROR_KEY_<NAME> there (openssl rand -base64 48)", mirrorOfEnv, mirrorKeyEnv)
	}
	site := os.Getenv(mirrorSiteEnv)
	if site == "" {
		return nil, fmt.Errorf("borgo: %s is not set: a mirror names the site it serves, https://www.example.com, and tells the origin that host and scheme on every request", mirrorSiteEnv)
	}
	site, err = parseOrigin(mirrorSiteEnv, site)
	if err != nil {
		return nil, err
	}
	cfg.siteScheme, cfg.siteHost, _ = strings.Cut(site, "://")
	if dir := os.Getenv(mirrorCacheDirEnv); dir != "" {
		if err := envTextRefusal(mirrorCacheDirEnv, dir); err != nil {
			return nil, err
		}
		cfg.dir = dir
	}
	for _, v := range []struct {
		name string
		dst  *int64
	}{{mirrorMemoryEnv, &cfg.memMax}, {mirrorDiskEnv, &cfg.diskMax}} {
		s := os.Getenv(v.name)
		if s == "" {
			continue
		}
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil || n < 1<<20 || strings.Trim(s, "0123456789") != "" {
			return nil, fmt.Errorf("borgo: %s: invalid value %q (want a whole number of bytes, at least 1048576)", v.name, s)
		}
		*v.dst = n
	}
	if cfg.staleIfError, err = envDuration(mirrorStaleIfErrorEnv, mirrorStaleIfErrorDefault); err != nil {
		return nil, err
	}
	if addr := os.Getenv(mirrorPurgeAddrEnv); addr != "" {
		host, port, err := net.SplitHostPort(addr)
		if err != nil || net.ParseIP(host) == nil || port == "" {
			return nil, fmt.Errorf("borgo: %s: %q is not an address to listen on (want an ip and a port, 10.0.0.2:8081)", mirrorPurgeAddrEnv, addr)
		}
		cfg.purgeAddr = addr
	}
	if cfg.timeout, err = envDuration("BORGO_RENDER_TIMEOUT", defaultRenderTimeout); err != nil {
		return nil, err
	}
	return cfg, nil
}

// --- the handler ---------------------------------------------------------------

// the result of one request, counted and logged
const (
	mirrorHit    = "hit"
	mirrorStale  = "stale"
	mirrorMiss   = "miss"
	mirrorBypass = "bypass"
	mirrorError  = "error"
)

var mirrorResults = []string{mirrorHit, mirrorStale, mirrorMiss, mirrorBypass, mirrorError}

type mirror struct {
	cfg     *mirrorConfig
	cache   *mirrorCache
	proxy   *httputil.ReverseProxy
	client  *http.Client
	trusted []*net.IPNet
	// /metrics: the counters, nil when BORGO_METRICS is off
	metrics *metrics
	counts  map[string]*atomic.Int64
	purges  atomic.Int64
	purged  atomic.Int64
	// one refresh in the background per copy
	refreshing sync.Map
	// one fetch from the origin per address on a miss: mirrorFlight
	flightsMu sync.Mutex
	flights   map[string]chan struct{}
	// how long a miss waits on the fetch of another before making its own
	flightWait time.Duration
	probe      *renderProbe
	// the purge endpoint is answered on the public port
	purgeOnPublic bool
	now           func() time.Time
	// the fills and refreshes in flight, and the bytes all fills hold in
	// memory until their answers have been read whole
	fills, refreshes chan struct{}
	buffered         atomic.Int64
	bufferMax        int64
	// the largest answer one fill may hold
	entryLimit int64
	// refused purges since the last line that said so, and when that was
	purgeRefusals   atomic.Int64
	purgeRefusalLog atomic.Int64
}

// mirrorFill is what a request that may use the store carries to the proxy
type mirrorFill struct {
	key, target string
	// a copy past its window, served if the origin cannot answer
	stale *mirrorEntry
	// the answer may be kept: a GET with no cookie, holding a fill's place
	store bool
	// the kind of client the answer is for: mirrorEntry.askers
	asker uint8
	// the store's purge count when the fetch began: a purge since then that
	// names the answer keeps it out
	since uint64
}

type mirrorFillKey struct{}

func fillOf(r *http.Request) *mirrorFill {
	f, _ := r.Context().Value(mirrorFillKey{}).(*mirrorFill)
	return f
}

var errMirrorOriginFailed = errors.New("the origin answered with a server error")

func newMirror(cfg *mirrorConfig, cache *mirrorCache, trusted []*net.IPNet, counters *metrics) *mirror {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 256
	transport.ResponseHeaderTimeout = cfg.timeout
	// what the origin compressed is kept compressed, and handed on as it is
	transport.DisableCompression = true
	m := &mirror{
		cfg:        cfg,
		cache:      cache,
		trusted:    trusted,
		metrics:    counters,
		counts:     map[string]*atomic.Int64{},
		now:        time.Now,
		flights:    map[string]chan struct{}{},
		fills:      make(chan struct{}, mirrorFillsMax),
		refreshes:  make(chan struct{}, mirrorRefreshesMax),
		bufferMax:  max(cfg.memMax/2, 1<<20),
		entryLimit: min(mirrorEntryMax, max(cfg.memMax/4, 1)),
		// the origin's own deadline for headers: past it the fetch being
		// waited on has failed in all likelihood, or is a long body
		flightWait: cfg.timeout,
		client: &http.Client{
			Transport: transport,
			// the key goes to the configured origin and nowhere else
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		purgeOnPublic: cfg.purgeAddr == "",
	}
	for _, r := range mirrorResults {
		m.counts[r] = &atomic.Int64{}
	}
	m.proxy = &httputil.ReverseProxy{
		Rewrite:        m.rewrite,
		ModifyResponse: m.modifyResponse,
		ErrorHandler:   m.originFailed,
		Transport:      transport,
		BufferPool:     proxyCopyBuffers,
		FlushInterval:  -1,
	}
	probeClient := &http.Client{Transport: transport, Timeout: 1500 * time.Millisecond, CheckRedirect: m.client.CheckRedirect}
	m.probe = &renderProbe{now: time.Now, probe: func() string {
		req, err := http.NewRequest(http.MethodGet, cfg.origin.String()+"/healthz", nil)
		if err != nil {
			return "down"
		}
		req.Host = cfg.siteHost
		req.Header.Set(mirrorKeyHeader, cfg.key)
		res, err := probeClient.Do(req)
		if err != nil {
			return "down"
		}
		io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return "down"
		}
		return "reachable"
	}}
	return m
}

// count records what the mirror did with a request; the last word is the
// one counted, once, when the request ends (ServeHTTP)
func (m *mirror) count(r *http.Request, result string) {
	if p, ok := r.Context().Value(mirrorResultKey{}).(*string); ok {
		*p = result
	}
}

type mirrorResultKey struct{}

func (m *mirror) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if refuseNoTarget(w, r) {
		return
	}
	result := new(string)
	r = r.WithContext(context.WithValue(r.Context(), mirrorResultKey{}, result))
	m.serve(w, r)
	if *result == "" {
		return
	}
	m.counts[*result].Add(1)
	if l := labelOf(r); l != nil {
		l.mirror = *result
	}
}

// the names a mirror states and nobody else may: deleted from what a client
// sent before anything reads the request
var mirrorStatedNames = []string{mirrorKeyHeader, mirrorClientHeader, mirrorProtoHeader, internalKeyHeader, sessionHeader, peerHeader, clientHeader, clientShareHeader, countryHeader, localsHeader, sharedRenderHeader, strictRenderHeader, siteHeader, pageHeader, tenantHeader, fillHeader, purgedHeader}

func (m *mirror) serve(w http.ResponseWriter, r *http.Request) {
	cleaned := path.Clean(r.URL.Path)
	// the one request whose key is read, before the names go
	if cleaned == mirrorPurgePath {
		setKind(r, kindOther)
		if !m.purgeOnPublic {
			// on a listener of its own: here, as if it did not exist
			http.NotFound(w, r)
			return
		}
		m.servePurge(w, r)
		return
	}
	// a request carrying the key is a mirror's: this one asking itself, or
	// another mirror, because BORGO_MIRROR_OF names a mirror and not the
	// origin - a dns name that resolves here, the loop of a geodns setup
	if stated := r.Header.Get(mirrorKeyHeader); stated != "" && keysEqual(stated, m.cfg.key) {
		log.Printf("borgo: mirror: a request came from a mirror (%s %q): %s names a mirror, not the origin", r.Method, r.URL.Path, mirrorOfEnv)
		http.Error(w, "a mirror was asked by a mirror: BORGO_MIRROR_OF must name the origin", http.StatusLoopDetected)
		return
	}
	for _, h := range mirrorStatedNames {
		r.Header.Del(h)
	}
	// on their exact address, as on the front (monitorPath)
	if monitor := monitorPath(r); monitor != "" {
		setKind(r, kindMonitor)
		m.serveMonitor(w, r, monitor)
		return
	}
	if internalName(cleaned) {
		http.NotFound(w, r)
		return
	}
	if slashAlias(r) {
		http.Error(w, "an encoded segment that steps up the path is refused", http.StatusBadRequest)
		return
	}
	switch {
	case inProcess(cleaned):
		setKind(r, kindAPI)
	case cleaned == "/ws":
		setKind(r, kindWebSocket)
	case strings.HasPrefix(cleaned, "/assets/"), cleaned == imagePath:
		// a picture of /_image is passed to the origin and kept like a file
		// of the build: by what its Cache-Control says, dropped by its tag
		setKind(r, kindAsset)
	default:
		setKind(r, pageKind(r))
	}
	// the spelling of a page is the origin's to decide - its redirects.ts may
	// want a trailing slash, or move a host - so a path in another spelling
	// is forwarded, and the origin's 308 passes through; only one spelling is
	// ever a key (mayUseStore)
	if !m.mayUseStore(r) {
		m.count(r, mirrorBypass)
		m.proxy.ServeHTTP(proxied(w, r), r)
		return
	}
	target := r.URL.EscapedPath()
	// the query a copy is keyed on, and the origin asked with: the names the
	// page declared, when the origin said so on an answer of it - as the
	// origin's own cache keys it. What is not in the key is not sent: the
	// copy must be the answer to what it is kept under
	if query := m.cache.queryOf(target, r.URL.RawQuery); query != r.URL.RawQuery {
		at := new(http.Request)
		*at = *r
		u := *r.URL
		u.RawQuery = query
		at.URL = &u
		r = at
	}
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	key := http.MethodGet + " " + target
	fill := &mirrorFill{key: key, target: target, since: m.cache.generation()}
	// Only a request that carries no cookie fills the store: whatever it is
	// answered is what anybody would be. A visitor with cookies is answered
	// from copies alone, and forwarded with them otherwise - an /api route
	// marked borgo.Cache that read the session would make their answer
	// everybody's. Authorization never reaches here (mayUseStore)
	canFill := r.Method == http.MethodGet && r.Header.Get("Cookie") == ""
	fill.asker = askerBit(r.Header.Get("Accept-Encoding"))
	if e := m.cache.lookup(key, r.Header.Get("Accept-Encoding")); e != nil {
		age := m.now().Sub(e.stored)
		switch {
		case canFill && !m.cache.isFor(e, r.Header.Get("Accept-Encoding")):
			// readable by this client, and brought in by another kind: the
			// origin may have a smaller one to give. Asked once; until it
			// answers, this one stands in
			fill.stale = e
		case age < e.life.fresh:
			if m.serveCopy(w, r, e, mirrorHit) {
				return
			}
		case age < e.life.fresh+e.life.swr:
			if m.serveCopy(w, r, e, mirrorStale) {
				m.refresh(e, r)
				return
			}
		default:
			fill.stale = e
		}
	}
	// a fill asks for the whole answer: a validator of the visitor's would
	// get a 304 there is nothing to keep of
	for _, h := range []string{"If-None-Match", "If-Modified-Since", "If-Match", "If-Unmodified-Since", "If-Range"} {
		r.Header.Del(h)
	}
	// concurrent misses of one address share one fetch: the first goes to
	// the origin, the others wait for it and are answered from the copy it
	// left. Nothing else of the first one's answer is handed to them: an
	// answer the store refused, an error, a fetch that took too long, and
	// each goes to the origin itself, as if it had been alone
	flight := key + " " + mirrorCodings(r.Header.Get("Accept-Encoding"))
	if done, lead := m.joinFlight(flight, canFill); !lead && done != nil {
		select {
		case <-done:
			if e := m.cache.lookup(key, r.Header.Get("Accept-Encoding")); e != nil && m.now().Sub(e.stored) < e.life.fresh {
				if m.serveCopy(w, r, e, mirrorHit) {
					return
				}
			}
		case <-time.After(m.flightWait):
		case <-r.Context().Done():
			return
		}
	} else if lead {
		defer m.endFlight(flight, done)
	}
	if canFill {
		select {
		case m.fills <- struct{}{}:
			fill.store = true
			defer func() { <-m.fills }()
		default:
		}
	}
	m.count(r, mirrorMiss)
	m.proxy.ServeHTTP(proxied(w, r), r.WithContext(context.WithValue(r.Context(), mirrorFillKey{}, fill)))
}

// mirrorCodings is the codings of the store a client takes, as one word: two
// clients of one word are answered by the same copy
func mirrorCodings(acceptEncoding string) string {
	var b strings.Builder
	for _, enc := range []string{"br", "gzip"} {
		if mirrorAccepts(acceptEncoding, enc) {
			b.WriteString(enc + ";")
		}
	}
	return b.String()
}

// askerBit is mirrorCodings as one bit of mirrorEntry.askers
func askerBit(acceptEncoding string) uint8 {
	word := 0
	if mirrorAccepts(acceptEncoding, "br") {
		word |= 1
	}
	if mirrorAccepts(acceptEncoding, "gzip") {
		word |= 2
	}
	return 1 << word
}

// joinFlight is a miss asking whether another is already fetching the same
// address: done is that fetch's end and lead false; or, with none and a GET,
// which can fill the store, a new fetch it leads. A HEAD with none to wait
// for neither leads nor waits.
func (m *mirror) joinFlight(flight string, mayLead bool) (done chan struct{}, lead bool) {
	m.flightsMu.Lock()
	defer m.flightsMu.Unlock()
	if done, ok := m.flights[flight]; ok {
		return done, false
	}
	if !mayLead {
		return nil, false
	}
	done = make(chan struct{})
	m.flights[flight] = done
	return done, true
}

// endFlight is the end of a fetch, after its answer has been copied to the
// visitor and so into the store
func (m *mirror) endFlight(flight string, done chan struct{}) {
	m.flightsMu.Lock()
	delete(m.flights, flight)
	m.flightsMu.Unlock()
	close(done)
}

// mayUseStore: whether a request may be answered from the store, or fill it
func (m *mirror) mayUseStore(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if r.Header.Get("Authorization") != "" || r.Header.Get("Range") != "" || r.Header.Get("Upgrade") != "" {
		return false
	}
	if r.URL.Query().Has("__borgo") || needsCsrfToken(r) {
		return false
	}
	if !mirrorKeyablePath(r.URL.EscapedPath()) {
		return false
	}
	// another host than the site's is forwarded under its own name, for the
	// origin's host redirects, and never kept
	if !m.siteHostOf(r) {
		return false
	}
	return schemeOf(r, peerTrusted(r.RemoteAddr, m.trusted)) == m.cfg.siteScheme
}

// mirrorKeyablePath is a path in its one spelling - /api included, which the
// front leaves as written, so //api/x is never a second key for /api/x - or
// that spelling with a trailing slash, for a site whose redirects.ts wants
// one: on a site that does not, the origin answers it with a 308, which is
// never kept. A path with an encoded slash is never a key.
func mirrorKeyablePath(escaped string) bool {
	if !validTarget(escaped) || hasEncodedSlash(escaped) {
		return false
	}
	if canonicalPath(escaped) == escaped {
		return true
	}
	return escaped != "/" && strings.HasSuffix(escaped, "/") && canonicalPath(escaped)+"/" == escaped
}

// siteHostOf: the request names the site's host, with or without the
// default port of its scheme
func (m *mirror) siteHostOf(r *http.Request) bool {
	host := strings.ToLower(r.Host)
	site := m.cfg.siteHost
	if host == site {
		return true
	}
	port := ":443"
	if m.cfg.siteScheme == "http" {
		port = ":80"
	}
	return host == site+port
}

func (m *mirror) rewrite(pr *httputil.ProxyRequest) {
	pr.SetURL(m.cfg.origin)
	// the site's host, not the request's: the origin builds absolute urls
	// and keys its own cache on it, and a copy kept here is for the site
	pr.Out.Host = m.cfg.siteHost
	// a request for another host goes on under its own name, so the origin's
	// host redirects answer it; it is never kept (mayUseStore)
	if pr.In.Host != "" && !m.siteHostOf(pr.In) {
		pr.Out.Host = pr.In.Host
	}
	// ReverseProxy has already taken X-Forwarded-* and Forwarded out: what
	// the origin learns of the visitor is the three names below, and the
	// key is what makes it believe them
	trusted := peerTrusted(pr.In.RemoteAddr, m.trusted)
	pr.Out.Header.Set(mirrorKeyHeader, m.cfg.key)
	pr.Out.Header.Set(mirrorClientHeader, clientAddress(pr.In, m.trusted))
	pr.Out.Header.Set(mirrorProtoHeader, schemeOf(pr.In, trusted))
}

func (m *mirror) modifyResponse(res *http.Response) error {
	// the names a mirror states are its own, and the origin never sends them;
	// if one ever did, it stops here
	for _, h := range []string{mirrorKeyHeader, mirrorClientHeader, mirrorProtoHeader, mirrorStateHeader} {
		res.Header.Del(h)
	}
	// what the origin says of the page's query is for this mirror: learned,
	// for the next request's key, and gone from what the visitor is sent
	said, declared := res.Header[mirrorQueryHeader]
	res.Header.Del(mirrorQueryHeader)
	fill := fillOf(res.Request)
	// learned from an answer that is everybody's, and from no other: a
	// visitor's own render says nothing of the page's copy
	if _, shared := mirrorStorable(res.StatusCode, res.Header, m.cfg.staleIfError); fill != nil && shared {
		path, _, _ := strings.Cut(fill.target, "?")
		first := ""
		if len(said) > 0 {
			first = said[0]
		}
		m.cache.learnQuery(path, first, declared)
		// this answer is the origin's copy of the declared query: kept under
		// that, though the request that fetched it named more
		if declared {
			fill.target = path
			if query := m.cache.queryOf(path, res.Request.URL.RawQuery); query != "" {
				fill.target += "?" + query
			}
			fill.key = http.MethodGet + " " + fill.target
		}
	}
	if fill == nil {
		res.Header.Set(mirrorStateHeader, mirrorBypass)
		dropEdgeTags(res.Header)
		return nil
	}
	if res.StatusCode >= 500 && fill.stale != nil && m.withinStaleIfError(fill.stale) {
		return errMirrorOriginFailed
	}
	life, ok := mirrorStorable(res.StatusCode, res.Header, m.cfg.staleIfError)
	encoding, _ := mirrorEncoding(res.Header)
	if ok && fill.store && res.Request.Method == http.MethodGet && res.ContentLength <= m.entryLimit {
		e := &mirrorEntry{
			key: fill.key, target: fill.target, encoding: encoding,
			header: mirrorStoredHeader(res.Header), tags: mirrorTags(res.Header),
			stored: m.now(), life: life, askers: fill.asker,
		}
		since := fill.since
		res.Body = &mirrorTee{ReadCloser: res.Body, limit: m.entryLimit, budget: &m.buffered, budgetMax: m.bufferMax,
			done: func(body []byte) { m.cache.put(e, body, since) }}
	} else if !ok && res.StatusCode < 500 && fill.stale != nil {
		// the origin no longer shares what was kept: the copy goes
		m.cache.remove(fill.stale)
	}
	res.Header.Set(mirrorStateHeader, mirrorMiss)
	dropEdgeTags(res.Header)
	return nil
}

// dropEdgeTags: the tags are the purge's business, not the visitor's
func dropEdgeTags(h http.Header) {
	h.Del(surrogateKeyHeader)
	h.Del(cacheTagHeader)
	h.Del(cdnTagHeader)
}

func (m *mirror) withinStaleIfError(e *mirrorEntry) bool {
	return m.now().Before(e.stored.Add(e.life.fresh + e.life.sie))
}

// originFailed answers for an origin that did not: with the copy past its
// window when there is one still inside stale-if-error, otherwise with a
// page that says what happened, never a page of the origin's that the
// mirror does not have.
func (m *mirror) originFailed(w http.ResponseWriter, r *http.Request, err error) {
	if fill := fillOf(r); fill != nil && fill.stale != nil && m.withinStaleIfError(fill.stale) {
		if m.serveCopy(w, r, fill.stale, mirrorStale) {
			return
		}
	}
	// the visitor went away first: nothing failed behind the mirror
	if errors.Is(err, context.Canceled) && r.Context().Err() != nil {
		m.count(r, mirrorMiss)
		w.WriteHeader(statusClientClosed)
		return
	}
	m.count(r, mirrorError)
	status := http.StatusBadGateway
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		status = http.StatusGatewayTimeout
	}
	log.Printf("borgo: mirror: the origin did not answer %s %q: %v", r.Method, r.URL.Path, err)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Retry-After", "5")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
	h.Set(mirrorStateHeader, mirrorError)
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		io.WriteString(w, mirrorDownPage)
	}
}

const mirrorDownPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>The site is not answering</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#222}</style></head>
<body><h1>The site is not answering</h1>
<p>This server passes requests on to the site, and the site did not answer this one. Nothing you did caused it. Try again in a minute.</p></body></html>
`

// serveCopy answers from a copy; false when its body cannot be read any
// more (evicted under it), and the request goes on to the origin.
func (m *mirror) serveCopy(w http.ResponseWriter, r *http.Request, e *mirrorEntry, result string) bool {
	etag := e.header.Get("ETag")
	unchanged := etag != "" && etagMatches(r.Header.Get("If-None-Match"), etag)
	var body io.ReadCloser
	// opened before a header is written, and only for an answer that has one
	if !unchanged && r.Method != http.MethodHead {
		var err error
		if body, err = m.cache.open(e); err != nil {
			m.cache.remove(e)
			return false
		}
		defer body.Close()
	}
	h := w.Header()
	// the copy's own values are not the response's to change: copied, into
	// one slice cut in pieces
	total := 0
	for _, v := range e.header {
		total += len(v)
	}
	values := make([]string, 0, total)
	for k, v := range e.header {
		from := len(values)
		values = append(values, v...)
		h[k] = values[from:len(values):len(values)]
	}
	age := max(m.now().Sub(e.stored), 0)
	h.Set("Age", strconv.FormatInt(int64(age/time.Second), 10))
	h.Set(mirrorStateHeader, result)
	m.count(r, result)
	if result == mirrorHit || result == mirrorStale {
		setKind(r, kindMirror)
	}
	if unchanged {
		h.Del("Content-Type")
		h.Del("Content-Encoding")
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	h.Set("Content-Length", strconv.FormatInt(e.size, 10))
	w.WriteHeader(http.StatusOK)
	if body != nil {
		buf := proxyCopyBuffers.Get()
		io.CopyBuffer(writerOnly{w}, body, buf)
		proxyCopyBuffers.Put(buf)
	}
	return true
}

// etagMatches is If-None-Match's weak comparison
func etagMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	weak := func(s string) string { return strings.TrimPrefix(strings.TrimSpace(s), "W/") }
	for _, candidate := range strings.Split(header, ",") {
		c := strings.TrimSpace(candidate)
		if c == "*" || weak(c) == weak(etag) {
			return true
		}
	}
	return false
}

// refresh fetches a new copy in the background while the stale one serves:
// once per copy at a time, with the visitor's address but none of their
// cookies, asking for the coding the copy was kept in.
func (m *mirror) refresh(e *mirrorEntry, r *http.Request) {
	if !validTarget(e.target) {
		return
	}
	if _, busy := m.refreshing.LoadOrStore(e.id, struct{}{}); busy {
		return
	}
	select {
	case m.refreshes <- struct{}{}:
	default:
		m.refreshing.Delete(e.id)
		return
	}
	client := clientAddress(r, m.trusted)
	since := m.cache.generation()
	go func() {
		defer func() { <-m.refreshes }()
		defer m.refreshing.Delete(e.id)
		ctx, cancel := context.WithTimeout(context.Background(), mirrorRefreshTimeout)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.cfg.origin.String()+e.target, nil)
		if err != nil {
			return
		}
		req.Host = m.cfg.siteHost
		req.Header.Set(mirrorKeyHeader, m.cfg.key)
		req.Header.Set(mirrorClientHeader, client)
		req.Header.Set(mirrorProtoHeader, m.cfg.siteScheme)
		req.Header.Set("Accept-Encoding", e.encoding)
		if e.encoding == "" {
			req.Header.Set("Accept-Encoding", "identity")
		}
		res, err := m.client.Do(req)
		if err != nil {
			return
		}
		defer res.Body.Close()
		if res.StatusCode >= 500 {
			return
		}
		life, ok := mirrorStorable(res.StatusCode, res.Header, m.cfg.staleIfError)
		encoding, _ := mirrorEncoding(res.Header)
		if !ok {
			m.cache.remove(e)
			return
		}
		if res.ContentLength > m.entryLimit {
			return
		}
		tee := &mirrorTee{ReadCloser: res.Body, limit: m.entryLimit, budget: &m.buffered, budgetMax: m.bufferMax}
		var body []byte
		tee.done = func(b []byte) { body = b }
		if _, err := io.Copy(io.Discard, tee); err != nil || body == nil {
			tee.Close()
			return
		}
		m.cache.put(&mirrorEntry{
			key: e.key, target: e.target, encoding: encoding,
			header: mirrorStoredHeader(res.Header), tags: mirrorTags(res.Header),
			stored: m.now(), life: life, askers: askerBit(e.encoding),
		}, body, since)
	}()
}

// mirrorTee keeps what it reads, up to limit, and hands it over when the
// body has been read to its end; a body cut short, longer than the limit,
// or past what all fills together may hold in memory, is not kept. What it
// holds is charged to budget until it is handed over or given up.
//
// done writes the copy to the disk and syncs it, so the last bytes go to the
// visitor first and done runs on the read after them, which finds the end.
type mirrorTee struct {
	io.ReadCloser
	buf       bytes.Buffer
	limit     int64
	budget    *atomic.Int64
	budgetMax int64
	held      int64
	over      bool
	done      func([]byte)
	ended     bool
	// the end came with the last bytes, and is told on the next read
	atEnd bool
}

func (t *mirrorTee) Read(p []byte) (int, error) {
	n, err := 0, io.EOF
	if !t.atEnd {
		n, err = t.ReadCloser.Read(p)
	}
	if n > 0 && !t.over {
		switch {
		case int64(t.buf.Len()+n) > t.limit:
			t.giveUp()
		case t.budget != nil && t.budget.Add(int64(n)) > t.budgetMax:
			t.budget.Add(-int64(n))
			t.giveUp()
		default:
			t.held += int64(n)
			t.buf.Write(p[:n])
		}
	}
	if err == io.EOF && n > 0 {
		t.atEnd = true
		return n, nil
	}
	if err == io.EOF && !t.over && !t.ended {
		t.ended = true
		body := bytes.Clone(t.buf.Bytes())
		t.giveUp()
		t.done(body)
	}
	return n, err
}

// giveUp lets go of what was held
func (t *mirrorTee) giveUp() {
	t.over = true
	t.buf = bytes.Buffer{}
	if t.budget != nil && t.held > 0 {
		t.budget.Add(-t.held)
	}
	t.held = 0
}

func (t *mirrorTee) Close() error {
	t.giveUp()
	return t.ReadCloser.Close()
}

// --- the mirror's own endpoints ------------------------------------------------

func (m *mirror) serveMonitor(w http.ResponseWriter, r *http.Request, cleaned string) {
	w.Header().Set("Cache-Control", "no-store")
	switch cleaned {
	case "/healthz":
		origin := m.probe.reachability()
		status := "ok"
		if origin != "reachable" {
			status = "degraded"
		}
		entries, memBytes, diskBytes := m.cache.stats()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"status": status,
			"mode":   "mirror",
			"uptime": time.Since(startTime).Seconds(),
			"origin": origin,
			"cache":  map[string]any{"entries": entries, "memory_bytes": memBytes, "disk_bytes": diskBytes},
		})
	case "/readyz":
		// ready while it serves: an origin that is down is what stale copies
		// and the error page are for, and taking the mirror out of the dns
		// for it would send its visitors to the same origin
		w.Header().Set("Content-Type", "application/json")
		if draining.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			io.WriteString(w, `{"status":"draining"}`+"\n")
			return
		}
		io.WriteString(w, `{"status":"ready"}`+"\n")
	case "/metrics":
		if m.metrics == nil || !mayReadMetrics(r, m.trusted) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		io.WriteString(w, m.metrics.render(time.Now()))
		io.WriteString(w, m.renderMetrics())
		io.WriteString(w, renderGauges())
	}
}

func (m *mirror) renderMetrics() string {
	var b strings.Builder
	b.WriteString("# HELP borgo_mirror_requests_total requests a mirror answered, by what it did with them\n")
	b.WriteString("# TYPE borgo_mirror_requests_total counter\n")
	for _, r := range mirrorResults {
		fmt.Fprintf(&b, "borgo_mirror_requests_total{result=%q} %d\n", r, m.counts[r].Load())
	}
	entries, memBytes, diskBytes := m.cache.stats()
	fmt.Fprintf(&b, "# HELP borgo_mirror_purges_total purges a mirror was sent\n# TYPE borgo_mirror_purges_total counter\nborgo_mirror_purges_total %d\n", m.purges.Load())
	fmt.Fprintf(&b, "# HELP borgo_mirror_purged_copies_total copies those purges dropped\n# TYPE borgo_mirror_purged_copies_total counter\nborgo_mirror_purged_copies_total %d\n", m.purged.Load())
	fmt.Fprintf(&b, "# HELP borgo_mirror_cache_entries copies a mirror holds\n# TYPE borgo_mirror_cache_entries gauge\nborgo_mirror_cache_entries %d\n", entries)
	fmt.Fprintf(&b, "# HELP borgo_mirror_cache_memory_bytes bytes of copies held in memory\n# TYPE borgo_mirror_cache_memory_bytes gauge\nborgo_mirror_cache_memory_bytes %d\n", memBytes)
	fmt.Fprintf(&b, "# HELP borgo_mirror_cache_disk_bytes bytes of copies held on disk\n# TYPE borgo_mirror_cache_disk_bytes gauge\nborgo_mirror_cache_disk_bytes %d\n", diskBytes)
	return b.String()
}

// servePurge takes one purge from the origin: POST, the key, a body of the
// shape OnPurge's Purge has. A request without the key is answered as if
// the path did not exist, and logged without what it sent.
func (m *mirror) servePurge(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !keysEqual(r.Header.Get(mirrorKeyHeader), m.cfg.key) {
		m.purgeRefused(clientAddress(r, m.trusted))
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "a purge is a POST", http.StatusMethodNotAllowed)
		return
	}
	var p Purge
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, mirrorPurgeBodyMax))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		http.Error(w, "not a purge: want {\"kind\":\"path\"|\"prefix\"|\"tag\",\"value\":\"...\"}", http.StatusBadRequest)
		return
	}
	switch {
	case (p.Kind == purgeKindPath || p.Kind == purgeKindPrefix) && strings.HasPrefix(p.Value, "/"):
	case p.Kind == purgeKindTag && normalizeTag(p.Value) != "":
	default:
		http.Error(w, "not a purge: want a kind of path, prefix or tag, and a path starting with / or a tag", http.StatusBadRequest)
		return
	}
	n := m.cache.purge(p.Kind, p.Value)
	m.purges.Add(1)
	m.purged.Add(int64(n))
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]int{"purged": n})
}

// purgeRefused says a purge without the key was refused: one line in ten
// seconds at most, with how many since the last, so a flood is not a flood
// of the log too
func (m *mirror) purgeRefused(from string) {
	n := m.purgeRefusals.Add(1)
	now := m.now().Unix()
	last := m.purgeRefusalLog.Load()
	if now-last < 10 || !m.purgeRefusalLog.CompareAndSwap(last, now) {
		return
	}
	m.purgeRefusals.Add(-n)
	log.Printf("borgo: mirror refused %d %s without the right %s, the last from %s", n, plural(int(n), "purge", "purges"), mirrorKeyHeader, from)
}

// purgeHandler is the listener of BORGO_MIRROR_PURGE_ADDR: the purge
// endpoint and nothing else
func (m *mirror) purgeHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if path.Clean(r.URL.Path) != mirrorPurgePath {
			http.NotFound(w, r)
			return
		}
		m.servePurge(w, r)
	})
}

// originIsNotAMirror asks the origin's /healthz once, with the key: a mirror
// answers a request carrying its key 508, and so does this one. An origin
// that cannot be reached at boot is not refused - the mirror serves its
// copies and its error page until it can - and the request guard stays.
func (m *mirror) originIsNotAMirror() error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.cfg.origin.String()+"/healthz", nil)
	if err != nil {
		return nil
	}
	req.Host = m.cfg.siteHost
	req.Header.Set(mirrorKeyHeader, m.cfg.key)
	res, err := m.client.Do(req)
	if err != nil {
		log.Printf("borgo: mirror: the origin %s did not answer at boot (%v); serving what can be served", m.cfg.origin, err)
		return nil
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	res.Body.Close()
	if res.StatusCode == http.StatusLoopDetected {
		return fmt.Errorf("borgo: %s=%s answers as a mirror: it must name the origin, by a name that never resolves to a mirror", mirrorOfEnv, m.cfg.origin)
	}
	return nil
}

// --- the run ---------------------------------------------------------------

// serveMirror is serveContext's body in mirror mode: the public port, and
// the purge listener when one is configured. No route of the app is mounted
// and no render service is asked for: the app's binary started with
// BORGO_MIRROR_OF is a mirror, whatever it registered.
func serveMirror(ctx context.Context, onShutdown func(), cfg *mirrorConfig, grace, delay time.Duration, parentPID int) error {
	publicPort, err := envPublicPort()
	if err != nil {
		return err
	}
	trusted, err := trustedProxies()
	if err != nil {
		return err
	}
	metricsOn, err := metricsEnabled()
	if err != nil {
		return err
	}
	accessLog, err := accessLogEnabled()
	if err != nil {
		return err
	}
	if err := applyLogFormat(); err != nil {
		return err
	}
	public, err := newServer(publicPort, nil)
	if err != nil {
		return err
	}
	publicTimeouts(public)
	cert, err := tlsFromEnv()
	if err != nil {
		return err
	}
	trusted = publicTrust(trusted, cert)
	cache, err := newMirrorCache(cfg.dir, cfg.memMax, cfg.diskMax, cfg.key, log.Printf)
	if err != nil {
		return fmt.Errorf("borgo: %s: %w", mirrorCacheDirEnv, err)
	}
	publicLn, err := listenPublic(public.Addr)
	if err != nil {
		return err
	}
	var purgeSrv *http.Server
	var purgeLn net.Listener
	var counters *metrics
	if metricsOn {
		counters = newMetrics(startTime)
		counters.proto = cert != nil
	}
	m := newMirror(cfg, cache, trusted, counters)
	// a mirror of a mirror would ask itself, or ask another that forwards
	// nothing: said at boot when the origin can be reached, and refused
	if err := m.originIsNotAMirror(); err != nil {
		publicLn.Close()
		return err
	}
	if cfg.purgeAddr != "" {
		if purgeLn, err = net.Listen("tcp", cfg.purgeAddr); err != nil {
			publicLn.Close()
			return err
		}
		purgeSrv = &http.Server{Handler: m.purgeHandler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
	}
	watch := observation{trusted: trusted, accessLog: accessLog}
	public.Handler = observeRequests(nil, false, watch, progressDeadlines(m))
	defer armStreamShutdown(public)()
	defer serveTLSOn(public, cert)()
	log.Printf("borgo: mirror of %s for %s://%s on %s", cfg.origin, cfg.siteScheme, cfg.siteHost, public.Addr)

	parentExited, stopWatchingParent := watchParent(parentPID)
	defer stopWatchingParent()
	errCh := make(chan error, 2)
	go func() { errCh <- servePublic(public, publicLn, cert) }()
	servers := []*http.Server{public}
	if purgeSrv != nil {
		go func() { errCh <- purgeSrv.Serve(purgeLn) }()
		servers = append(servers, purgeSrv)
	}
	all := func() { shutdownAll(grace, servers...) }
	select {
	case err := <-errCh:
		onShutdown()
		all()
		return err
	case <-ctx.Done():
		if err := drain(delay, errCh); err != nil {
			onShutdown()
			all()
			return err
		}
		onShutdown()
		all()
	case <-parentExited:
		log.Print("borgo: parent process exited; shutting down")
		draining.Store(true)
		onShutdown()
		all()
	}
	return nil
}
