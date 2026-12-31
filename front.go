package borgo

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Front mode: the go binary answers the public port itself. /api and /healthz
// are served in-process; everything else - pages, assets, the websocket
// relay, the dev channel - is forwarded to the bun render service over a
// loopback connection that both sides authenticate with a key minted for
// this boot. The api routes are also mounted on a second, loopback-only
// listener for the render service's loaders to call.
//
// Measured before it was built (bench/results/spikes): net/http alone
// answers /api at four times the throughput of the same handler reached
// through the bun proxy, because a call that took fifty microseconds was
// paying a process hop. Pages pay that hop now instead, where a render of
// milliseconds does not notice it.
//
// Not a switch: this is front mode when there is a render service to be
// the front of, which BORGO_RENDER_URL names and every borgo command sets.
// An app that uses borgo as its api alone - an embedder, a service with no
// pages - names none, and keeps the single listener serveContext binds.

const (
	// every request between the two processes carries the boot key here; the
	// public port strips it on the way in, so a client cannot present one
	internalKeyHeader = "X-Borgo-Internal"
	// the verified session's payload, base64url of the json the app stored:
	// the render service receives a fact go established rather than a cookie
	// to verify, because bun has never held SESSION_SECRET and still does
	// not. It does still see the browser's Cookie header - a loader's api
	// client forwards it to the internal listener, where this side verifies
	// it - so the claim is about the KEY, not about the credential
	sessionHeader = "X-Borgo-Session"
	// the address the front saw the page request come from. A loader's or
	// an action's call to the api reaches the internal listener from the
	// render service on loopback, so api/middleware.go - a rate limiter
	// keyed on RemoteAddr, say - saw 127.0.0.1 for every form-action login
	// (found by the audit of phase 7). The render service hands this back
	// on its api calls, and the internal listener, once the boot key
	// checked out, makes it the request's RemoteAddr
	peerHeader = "X-Borgo-Peer"
	// whose request it is to the limits of one client (ByClient): the render
	// service counts by it what goes on when its visitor has left
	clientHeader = "X-Borgo-Client"
	// how many requests of that client this front has in flight at most: what
	// the render service sees above it has left (visits.ts). Stated and not
	// guessed there: the two may run with an environment of their own each
	clientShareHeader = "X-Borgo-Client-Share"
	// "1" from a front that serves TLS itself; a client's is deleted
	frontTLSHeader = "X-Borgo-Front-Tls"
	// the hmac keys the session with 32 bytes; the key that guards the
	// listener carrying that session is held to the same floor
	internalKeyMinLen = 32
	defaultPublicPort = "3000"
	// how long the render service may take to answer with headers; the body
	// streams unbounded after that, an ssr page or an event stream alike
	defaultRenderTimeout = 30 * time.Second
	// a public port has clients that never finish: the old zero was safe
	// only because bun read every body before go saw it. Streams clear
	// their own deadlines (borgo.SSE), upgrades hijack the connection, and a
	// page that renders for a minute is broken whatever the deadline says
	defaultPublicTimeout = 60 * time.Second
	// BORGO_MAX_BODY's default, the number bun has always used
	defaultMaxBody = 32 << 20
	// borgo dev's fast-refresh channel, an event stream the browser opens in
	// dev and this process answers (dev_channel.go); the pokes below it are
	// posted to the internal listener and never come through here
	devChannelPath = "/__borgo/dev"
)

// internalKey reads BORGO_INTERNAL_KEY. Front mode refuses to start without
// one: the loopback listeners are reachable by every process on the box,
// and a key is what turns them from an api into a cable between two
// processes that recognise each other.
func internalKey() (string, error) {
	// the operator's, from a secret file, where the two halves are two
	// containers and no supervisor mints one for both (link.go)
	if file := os.Getenv("BORGO_INTERNAL_KEY_FILE"); file != "" {
		// the file is the link's, and only the link's. Its mode is not
		// asked about - a secret mount is 0444 by default in a container
		// that holds one user - so it is not read where the halves talk on
		// loopback and the machine may hold other users: there the
		// supervisor mints a key per boot, and no file is needed
		if strings.TrimSpace(os.Getenv("BORGO_LINK_DIR")) == "" {
			return "", fmt.Errorf("borgo: BORGO_INTERNAL_KEY_FILE: %s: a key in a file is for two halves joined by BORGO_LINK_DIR, which is not set. With both halves under one borgo start the key is minted at every boot: unset the variable [BORGO_E3124]", file)
		}
		return keyFromFile(file)
	}
	key := os.Getenv("BORGO_INTERNAL_KEY")
	if len(key) < internalKeyMinLen {
		return "", fmt.Errorf("borgo: BORGO_INTERNAL_KEY must be set to at least %d bytes in front mode: the supervisor mints one per boot (openssl rand -base64 48 by hand)", internalKeyMinLen)
	}
	return key, nil
}

// renderURL reads BORGO_RENDER_URL, where the bun render service listens,
// and is what decides the topology: a nil url with no error means nobody
// asked this binary to be a front, and it serves its api alone. A path,
// query or userinfo is refused - the url names a host, and anything else in
// it would be silently joined onto every forwarded request.
func renderURL() (*url.URL, error) {
	v := os.Getenv("BORGO_RENDER_URL")
	// BORGO_LINK_DIR alone makes the binary a front too: the render service
	// is on the directory's socket, and a front in a container of its own
	// is told nothing else
	link, err := linkFromEnv()
	if err != nil {
		return nil, err
	}
	if link != nil {
		if v != "" && !strings.HasPrefix(v, "unix:") {
			return nil, fmt.Errorf("borgo: BORGO_RENDER_URL=%q beside BORGO_LINK_DIR: the directory says the render service is on %s, and the two cannot both be where it is. Unset one [BORGO_E3120]", renderValueShown(v), link.socket(linkRenderSocket))
		}
		if v == "" {
			return unixRenderURL(link.socket(linkRenderSocket)), nil
		}
	}
	if v == "" {
		return nil, nil
	}
	all, err := renderURLs(v)
	if err != nil {
		return nil, err
	}
	return all[0], nil
}

// renderValueShown is a value of BORGO_RENDER_URL as a refusal may print
// it: where it points, and nothing that may be a secret. The error goes to
// the journal, and the value is refused often because of the credentials
// in it. A clean URL keeps its scheme and its host; the user, the
// password, the path, the query and the fragment are never printed. Of anything else
// - the scheme forgotten, one slash, a space - only the scheme, if one is
// written, and what reads as a host and a port after the last @.
var (
	renderScheme   = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9+.-]*):/+`)
	renderHostPort = regexp.MustCompile(`^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?`)
)

func renderValueShown(v string) string {
	// nothing that moves a terminal's cursor or reorders its text
	v = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == '\u2028' || r == '\u2029' {
			return -1
		}
		return r
	}, v))
	// in any case: the reader takes the lower-case one alone, and a value
	// it refuses is printed by the same rule
	if len(v) >= len("unix:") && strings.EqualFold(v[:len("unix:")], "unix:") {
		path, _, _ := strings.Cut(v[len("unix:"):], "?")
		path, _, _ = strings.Cut(path, "#")
		// a socket has no user: whatever stands before an @ is not the path
		if i := strings.LastIndex(path, "@"); i >= 0 {
			path = path[i+1:]
		}
		return "unix:" + path
	}
	// the secret ends at the last @, whatever is in it. A slash, a question
	// mark or a hash before that @ is either part of the secret or the end
	// of the host, with the @ in the path or the query: what follows the @
	// is then the host or the rest of a secret, and it is not printed
	if i := strings.LastIndex(v, "@"); i >= 0 {
		scheme, before := "", v[:i]
		if m := renderScheme.FindStringSubmatch(before); m != nil {
			scheme, before = m[1]+"://", before[len(m[0]):]
		}
		if strings.ContainsAny(strings.TrimLeft(before, "/"), "/?#") {
			return scheme + "(not shown)"
		}
		v = scheme + v[i+1:]
	}
	if u, err := url.Parse(v); err == nil && u.Scheme != "" && u.Host != "" && u.Opaque == "" {
		// no path: a render service is a host and a port, and a path
		// somebody wrote may be a token
		return (&url.URL{Scheme: u.Scheme, Host: u.Host}).String()
	}
	scheme := ""
	if m := renderScheme.FindStringSubmatch(v); m != nil {
		scheme, v = m[1]+"://", v[len(m[0]):]
	}
	v = strings.TrimLeft(v, "/")
	if i := strings.IndexAny(v, "/?#"); i >= 0 {
		v = v[:i]
	}
	if i := strings.LastIndex(v, "@"); i >= 0 {
		v = v[i+1:]
	}
	if host := renderHostPort.FindString(v); host != "" {
		return scheme + host
	}
	return scheme + "(not shown)"
}

func oneRenderURL(v string) (*url.URL, error) {
	if strings.HasPrefix(v, "unix:") {
		return renderSocketURL(v)
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: invalid url %q (want http://host:port)", renderValueShown(v))
	}
	if u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return nil, fmt.Errorf("borgo: BORGO_RENDER_URL: %q must name a host only, no path, query or credentials", renderValueShown(v))
	}
	u.Path = ""
	return u, nil
}

// envPublicPort reads PORT with envPort's grammar: refused, never defaulted
// onto a typo.
func envPublicPort() (string, error) {
	v := os.Getenv("PORT")
	if v == "" {
		return defaultPublicPort, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > 65535 || strings.Trim(v, "0123456789") != "" {
		return "", fmt.Errorf(`borgo: PORT: invalid port %q (want 0-65535; unset uses %s)`, v, defaultPublicPort)
	}
	return v, nil
}

// envMaxBody reads BORGO_MAX_BODY in bytes, the cap bun has always applied
// to what it read: 0 is no limit, a fraction or a sign is refused rather than
// floored (`=0.5` must not switch a limit off).
func envMaxBody() (int64, error) {
	v := os.Getenv("BORGO_MAX_BODY")
	if v == "" {
		return defaultMaxBody, nil
	}
	if strings.Trim(v, "0123456789") != "" {
		return 0, fmt.Errorf(`borgo: BORGO_MAX_BODY: invalid value %q (want a whole number of bytes; 0 means no limit; unset uses %d)`, v, defaultMaxBody)
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return 0, fmt.Errorf(`borgo: BORGO_MAX_BODY: invalid value %q (want a whole number of bytes; 0 means no limit; unset uses %d)`, v, defaultMaxBody)
	}
	return n, nil
}

// trustedProxies reads BORGO_TRUSTED_PROXIES: the peers whose X-Forwarded-*
// headers are believed. A comma-separated list of addresses or cidrs;
// "none" trusts nobody; "private" is loopback and the private ranges, the
// default of every release before 1.5.0, alone or beside addresses; unset is loopback alone - a
// reverse proxy on the same machine, the one topology in which nobody else
// can be the peer.
//
// Why not the private ranges any more (I5 of the attack round of 1.5.0): a
// private peer is not always a proxy. Docker Desktop, rootless Docker,
// Podman, and docker-proxy carrying IPv6 onto an IPv4 bridge all hand the
// app every visitor from the bridge's gateway, a private address, and
// every visitor could then write the X-Forwarded-For the app counted them
// by: one sign-in limit per header, which is no limit. Nothing on the wire
// tells that forwarder from a proxy in the next container, so the operator
// says which one theirs is. A proxy on a private network still forwarding
// with the variable unset is said once in the log (forwardedWatch).
//
// A public port cannot believe a header anyone on the internet can write,
// and the old front believed the first hop because the first hop was
// always bun.
func trustedProxies() ([]*net.IPNet, error) {
	v := strings.TrimSpace(os.Getenv("BORGO_TRUSTED_PROXIES"))
	if v == "" {
		v = loopbackProxies
	}
	if strings.EqualFold(v, "none") {
		return nil, nil
	}
	var parts []string
	for _, part := range strings.Split(v, ",") {
		// beside addresses too: a platform's proxy sits on a private network
		// and may write a public address of the app's own in the header
		if strings.EqualFold(strings.TrimSpace(part), "private") {
			part = privateProxies
		}
		parts = append(parts, strings.Split(part, ",")...)
	}
	var nets []*net.IPNet
	for _, part := range parts {
		s := strings.TrimSpace(part)
		if s == "" {
			continue
		}
		if !strings.Contains(s, "/") {
			ip := net.ParseIP(s)
			if ip == nil {
				return nil, fmt.Errorf(`borgo: BORGO_TRUSTED_PROXIES: %q is not an ip address or cidr (unset trusts loopback; "private" adds the private ranges; "none" trusts nobody)`, s)
			}
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			s = fmt.Sprintf("%s/%d", ip, bits)
		}
		_, n, err := net.ParseCIDR(s)
		if err != nil {
			return nil, fmt.Errorf(`borgo: BORGO_TRUSTED_PROXIES: %q is not an ip address or cidr (unset trusts loopback; "private" adds the private ranges; "none" trusts nobody)`, part)
		}
		nets = append(nets, n)
	}
	return nets, nil
}

const (
	loopbackProxies = "127.0.0.0/8,::1/128"
	privateProxies  = "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
)

// trustUnset: BORGO_TRUSTED_PROXIES says nothing, and loopback alone is
// believed
func trustUnset() bool { return strings.TrimSpace(os.Getenv("BORGO_TRUSTED_PROXIES")) == "" }

// privatePeer is what every release before 1.5.0 believed unasked: this
// machine and the private networks
func privatePeer(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate()
}

func peerTrusted(remoteAddr string, trusted []*net.IPNet) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, n := range trusted {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// keysEqual compares in constant time; a length mismatch is a mismatch, not
// a shortcut a timing can see.
func keysEqual(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// requireInternalKey guards the loopback listener: a request without this
// boot's key is answered 403 and logged with the peer, because a stranger on
// the box has found a listener that was never meant for it.
func requireInternalKey(key string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !keysEqual(r.Header.Get(internalKeyHeader), key) {
			log.Printf("borgo: internal listener refused %s %s from %s: missing or wrong %s", r.Method, r.URL.Path, r.RemoteAddr, internalKeyHeader)
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		// said, and nobody's to read: a handler that hands its headers on would
		// hand on the key of this listener
		r.Header.Del(internalKeyHeader)
		r = withBuildOfCall(r)
		// believed only past the key: the render service is restating what
		// the front saw, and nobody without the key gets this far
		if peer := r.Header.Get(peerHeader); peer != "" {
			r.Header.Del(peerHeader)
			if _, _, err := net.SplitHostPort(peer); err == nil {
				r = r.WithContext(r.Context())
				r.RemoteAddr = peer
			}
		}
		next.ServeHTTP(w, withStatedSite(withStatedLanguage(withStatedCountry(r))))
	})
}

// limitBody caps what a public handler may read: counted as it is read,
// never trusted from a declaration, so a chunked body cannot walk past it.
// Bind turns the reader's refusal into a 413 (BindError); a handler reading
// the body itself gets the error from Read.
func limitBody(maxBody int64, next http.Handler) http.Handler {
	if maxBody <= 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hasBody(r) {
			r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		}
		next.ServeHTTP(w, r)
	})
}

// frontOptions is what the public handler is configured with, read from the
// environment once by serveFront and handed in whole so tests can build the
// same handler without an environment.
type frontOptions struct {
	// the public port answers https itself (tls.go): said to the render
	// service on every request, which in another container cannot read it
	// off its own environment and must put Secure on the cookie it mints
	servesTLS bool
	// the double-submit check bun ran before proxying /api
	csrf bool
	// headers on every response this side writes; nil adds nothing
	security *securityConfig
	// bytes a public /api handler may read; 0 is no limit
	maxBody int64
	// bytes of a request target the door reads; 0 is the process's
	// BORGO_MAX_URL, or its default, and a negative number no limit
	maxURL int
	// requests the render service is asked at once; 0 is the process's
	// BORGO_MAX_RENDERS, or its default, and a negative number no limit
	maxRenders int
	// how long a request waits for a place among them; 0 is renderQueueWait
	renderWait time.Duration
	// the other processes of the render service, past the first: render_pool.go
	renderOthers []*url.URL
	// BORGO_RENDER_DOWN_EXIT: the process exits when the render service has
	// not answered its probe for this long; 0 never
	renderDownExit time.Duration
	// peers whose X-Forwarded-* are believed; nil believes nobody
	trusted []*net.IPNet
	// public/ as indexed at boot; nil forwards every file request
	assets *assetIndex
	// the page cache; nil in dev, where pages are never shared
	isr *isr
	// the counters behind /metrics; nil when BORGO_METRICS is off
	metrics *metrics
	// BORGO_ACCESS_LOG: one record per request, when it ends
	access bool
	// the api's patterns, which the access log names an /api path by
	apiPatterns []string
	// the request line, printed in dev only
	dev bool
	// api/middleware.go; nil when the app has none
	app *appMiddleware
	// the topic relay, answering /ws; nil forwards it like any other path
	ws http.Handler
	// borgo dev's fast-refresh channel, answered on /__borgo/dev; nil in production
	devCh *devChannel
	// BORGO_COUNTRY_HEADER and BORGO_GEOIP_DB; nil decides no country
	country *countryConfig
	// redirects.ts's hosts and trailing slash, read from the build at boot
	site bootSite
	// BORGO_CDN: a shared page says a cache further out may keep it
	cdn bool
	// BORGO_ASSET_ORIGIN, "" for the page's own
	assetOrigin string
	// the csp is borgo's own policy, not BORGO_CSP's
	ownCSP bool
	// BORGO_MIRRORS: the mirrors whose requests are believed, each by its key
	mirrors []mirrorTarget
	// BORGO_SERVER_TIMING
	timing bool
	// /_image, when images.ts turns runtime images on; nil answers it 404
	images http.Handler
	// BORGO_VITALS: the reports of visitors' browsers, answered on /_vitals;
	// nil leaves the address to the pages
	vitals *vitalsBook
	// the build this handler serves, one of several in the life of a front
	// that is reloaded (reload.go); nil in a test, and under borgo dev
	served *servedBuild
}

// front is the public handler: the api and the files in-process, the rest
// forwarded.
type front struct {
	// frontOptions.maxURL
	maxURL int
	// the bound on what the render service is asked at once; nil for none
	gate *renderGate
	// the places one client's unfinished bodies may hold: limits.go
	sending *clientCap
	// one client's share of the gate (renderShare)
	renders *clientCap
	// redirects.ts's hosts and trailing slash, as the build wrote them
	site bootSite
	api  http.Handler
	ws   http.Handler
	// borgo dev's fast-refresh channel, answered on /__borgo/dev; nil in production
	devCh    *devChannel
	assets   *assetIndex
	isr      *isr
	policies *policySource
	// whether the render service's build can talk to this one (bridge.go)
	bridge *bridgeCheck
	proxy  *httputil.ReverseProxy
	health http.Handler
	// /readyz: the status a load balancer reads, in ready.go
	ready   http.Handler
	metrics http.Handler
	// POST /_vitals, in vitals.go; nil when BORGO_VITALS is off
	vitals http.Handler
	dev    bool
	csrf   bool
	// serveGuarded behind the app's middleware
	guarded http.Handler
	// the app's middleware in front of captureSubject (permissions.go)
	whoIs http.Handler
	// the proxies whose X-Forwarded-Proto is believed, for the cache key
	trusted []*net.IPNet
	// api/middleware.go, asked whether it stands in front of a page a cdn
	// would otherwise keep; nil when the app has none
	app         *appMiddleware
	cdn         bool
	assetOrigin string
	ownCSP      bool
	// i18n.ts's rules when it chooses the language per request, else nil
	languages func() *languageRules
	// theme.ts's words, for SetTheme; nil in an app without the file
	themes func() *themeRules
	// /_image; nil when runtime images are off
	images http.Handler
	// the middleware in front of a picture of public/ it guards under the
	// file's own address, and that address read from a query of /_image
	guardedImage http.Handler
	imageSource  func(rawQuery string) string
}

// inProcess names what the api mux answers on the public port; /healthz
// and /metrics are the front's own, below.
func inProcess(cleaned string) bool {
	return cleaned == "/api" || strings.HasPrefix(cleaned, "/api/")
}

// internalName is a path the two processes use between themselves.
func internalName(cleaned string) bool {
	return cleaned == "/__borgo" || strings.HasPrefix(cleaned, "/__borgo/")
}

// monitorPath is the monitor a request asks for - /healthz, /readyz or
// /metrics - or "": the address as it was sent, byte for byte.
func monitorPath(r *http.Request) string {
	switch p := r.URL.EscapedPath(); p {
	case "/healthz", "/readyz", "/metrics":
		return p
	}
	return ""
}

// dropStatedNames deletes, from what a client sent, every name the two
// processes state to each other: the peer, the country, the language and the
// site, which a handler reads through borgo, and the key, the session, the
// locals, the shared-render mark and the strict-render one, which only the hop to the render
// service used to delete - so api/middleware.go and a handler in this
// process read a client's (found by the security matrix of 1.4.1). A mirror
// deletes the same list at its own door.
func dropStatedNames(r *http.Request) {
	for _, name := range [...]string{peerHeader, clientHeader, clientShareHeader, frontTLSHeader, countryHeader, languageHeader, siteHeader, internalKeyHeader, sessionHeader, pageHeader, localsHeader, sharedRenderHeader, strictRenderHeader, devCallerHeader, tenantHeader, bootHeader, fillHeader, purgedHeader, liveHeader} {
		r.Header.Del(name)
	}
}

// refuseNoTarget answers 400 to a request that names no page and no handler:
// CONNECT, which asks for a tunnel nothing here opens; a request-target of
// "*", which only OPTIONS may carry (and net/http answers that one itself);
// and PRI, the first line of the HTTP/2 preface, from a client that believes
// a port that speaks HTTP/1.1 speaks h2c. They used to travel on as the path
// "*" - to the render service, on the front. True when it answered.
func refuseNoTarget(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodConnect && r.Method != "PRI" && r.RequestURI != "*" && r.URL.Path != "*" {
		return false
	}
	// what follows a preface is frames, not a request: an HTTP/1.1
	// connection ends here. Over HTTP/2 the stream is answered and the
	// connection, which carries the client's other streams, stays
	if r.ProtoMajor < 2 {
		w.Header().Set("Connection", "close")
	}
	http.Error(w, "this request names no path: CONNECT and a request-target of * are not served", http.StatusBadRequest)
	return true
}

func (f *front) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if refuseNoTarget(w, r) {
		return
	}
	// decided on the cleaned path: go leaves dot segments in URL.Path and the
	// render service normalises them, so /x/../__borgo/routes would pass a
	// prefix test here and land on the routes handler there (found by the
	// verifier of the step that put go in front). The request itself travels as written; only
	// the decision is taken on what it will mean at the far end
	cleaned := path.Clean(r.URL.Path)
	// a name only this process may state, to the render service; a client
	// sending it is answered as if it had not, before any middleware or
	// handler reads it (found by the verifier of phase 7)
	// a proxy nobody named, before its headers are dropped: said once
	untrustedForwarded.see(r, f.trusted)
	dropStatedNames(r)
	// an address no page has, before anything keys, logs or forwards it
	if refuseLongURL(w, r, maxURL(f.maxURL)) {
		return
	}
	if slashAlias(r) {
		http.Error(w, "an encoded segment that steps up the path is refused", http.StatusBadRequest)
		return
	}
	// the names the two processes use between themselves are not urls: a
	// public request for one is answered as if it did not exist. One
	// exception, in dev only: the browser's fast-refresh channel lives on
	// the render service, and the browser can only reach it through here
	if internalName(cleaned) {
		// one exception, in dev only: the browser's fast-refresh channel,
		// answered here as an event stream. The orchestrator's pokes for it
		// go to the internal listener and never through here
		if f.dev && f.devCh != nil && cleaned == devChannelPath {
			if !f.devOwnHost(r) {
				http.Error(w, "borgo dev does not know this name: give it to the app as BORGO_ORIGIN, or open the page at localhost", http.StatusForbidden)
				return
			}
			f.devCh.ServeHTTP(w, r)
			return
		}
		// and, in dev only, the three addresses of the error overlay, which
		// the render service answers: to this machine, asked by a loopback
		// name, from one of the app's own pages or from no page
		if f.dev && devToolPath(cleaned) && r.URL.Path == cleaned {
			if !devToolCaller(r) {
				http.Error(w, "the dev tools answer this machine only", http.StatusForbidden)
				return
			}
			f.proxy.ServeHTTP(proxied(w, r), r)
			return
		}
		http.NotFound(w, r)
		return
	}
	// the front's own endpoints: out of the counters, like on the bun side.
	// On their exact address and no other spelling of it: matched on the
	// cleaned path, /metrics/ and /metrics%2F were /metrics too - past a
	// proxy told to keep "/metrics" off the internet, which compares the
	// address it was sent. Any other spelling is an address like any other:
	// redirected to its one spelling, or no page
	monitor := monitorPath(r)
	if monitor != "" {
		setKind(r, kindMonitor)
	}
	if monitor == "/healthz" {
		f.health.ServeHTTP(w, r)
		return
	}
	if monitor == "/readyz" {
		f.ready.ServeHTTP(w, r)
		return
	}
	if monitor == "/metrics" {
		if f.metrics == nil {
			// off is off: never a page named /metrics rendered for whoever asks
			http.NotFound(w, r)
			return
		}
		f.metrics.ServeHTTP(w, r)
		return
	}
	// a proxy that asks whether to order a certificate: on a name of its own
	// making, which is no tenant's
	if serveTenantAsk(w, r, f.trusted) {
		return
	}
	// hosts of redirects.ts: before anything reads the request, so a name the
	// site moved away from is answered by this and nothing else
	if f.serveHost(w, r, cleaned) {
		return
	}
	// sites.ts: the site the request is for, from its Host, once; a name no
	// site answers under is answered here and goes no further
	r, ok := f.serveSite(w, r)
	if !ok {
		return
	}
	// or whose it is, in an app with tenants, which has no sites.ts
	if w, r, ok = serveTenant(w, r, f.trusted); !ok {
		return
	}
	// the reports of the vitals script, the front's own like /metrics: no
	// middleware of the app reads them and no page answers there. After the
	// site is decided, so a report is filed under the site of its page, and a
	// name no site answers under is refused as every request of it is
	if cleaned == vitalsPath && f.vitals != nil {
		setKind(r, kindVitals)
		f.vitals.ServeHTTP(w, r)
		return
	}
	switch {
	case inProcess(cleaned):
		setKind(r, kindAPI)
	case f.ws != nil && cleaned == "/ws":
		setKind(r, kindWebSocket)
	default:
		r = f.navigates(r)
		setKind(r, pageKind(r))
	}
	// one spelling per page, before anything routes, caches or counts on it.
	// The render service applies the same rule (canonicalPath in router.ts),
	// and it applying it ALONE is what let one request for an alias turn the
	// cache off for the real page: see canonical.go. /api is exempt. And it
	// comes before the app's middleware, whose matcher must see one spelling
	// /_image is never a page and has one spelling: its picture is in the query
	if !inProcess(cleaned) && cleaned != imagePath {
		// no address has a "#" in it: what follows one is the browser's own. One written on the wire is kept in the query
		// here and cut off by the render service, so the two would read two addresses
		if strings.Contains(r.URL.RawQuery, "#") {
			http.Error(w, "a # in an address is refused: write %23", http.StatusBadRequest)
			return
		}
		spelled, slash, status := f.pageSpelling(r, cleaned)
		if redirectToSpelling(w, r, spelled, status) {
			setKind(r, kindRedirect)
			return
		}
		// trailingSlash = "always": /about/ is answered, and goes on as /about
		if slash {
			withoutTrailingSlash(r)
		}
		// this side decides on the decoded path, and the render service
		// routes the path as written, where %2F stays inside a segment: an
		// encoded slash made the two read different pages. /posts/x%2F..%2Fnews
		// was /news to the cache and the app's middleware and /posts/:slug to
		// the router - another page's render stored as /news for everyone,
		// and a guarded page served past its guard (found by hunt 3)
		if hasEncodedSlash(r.URL.EscapedPath()) {
			http.Error(w, "an encoded slash in a page path is refused: a param cannot carry a slash, put it in the query", http.StatusBadRequest)
			return
		}
	}
	// the language, decided when asked for: by the app's middleware with
	// borgo.Language, by the cache, by the hop that states it (language.go).
	// Nothing to decide once the table is read and declares no rules, which
	// is every app whose addresses carry their language: no memo is made
	if f.languages != nil && (f.policies == nil || f.policies.current.Load() == nil || f.languages() != nil) {
		r = withLanguage(r, f.languages)
	}
	// a picture of public/ at another size: the file is named in the query,
	// where no Matcher looks and no middleware that decides by path reads.
	// The middleware judges the file's own address - once, with this
	// request's method, headers and cookies - whether the Matcher names the
	// file or /_image, and what it lets through is that visitor's
	if cleaned == imagePath && f.guardedImage != nil {
		if source := f.imageSource(r.URL.RawQuery); source != "" {
			if f.app.covers(source) || f.app.covers(imagePath) {
				as := r.Clone(context.WithValue(r.Context(), guardedImageKey{}, r))
				as.URL.Path, as.URL.RawPath, as.URL.RawQuery = source, "", ""
				as.RequestURI = source
				f.guardedImage.ServeHTTP(w, as)
				return
			}
		}
	}
	if !inProcess(cleaned) {
		r = f.withPermissionPage(r, cleaned)
	}
	f.guarded.ServeHTTP(w, r)
}

// routeOwns: a route beats an extension-less file of the same name (decided
// 9/9 - the shadowing was an operator mistake wearing a feature's clothes).
// The render service used to apply it by probing the disk after its router
// came up empty; that probe served files this side had refused, so the rule
// is applied here, against the route table the render service hands over
// (found by hunt 3)
//
// The table is read for a path that could be a page, and only then: a
// request for /assets/app.js asks the render service nothing. The reading
// is handed back, because the label and the cache below ask the same table
// about the same path - read is false when it was not taken.
func (f *front) routeOwns(cleaned string) (owned bool, route pageRoute, read bool) {
	if f.policies == nil || strings.Contains(path.Base(cleaned), ".") {
		return false, pageRoute{}, false
	}
	route = f.policies.resolve(cleaned)
	// a catch-all is for the addresses nothing was written for, and a file of
	// public/ was: .well-known/apple-app-site-association under [[...all]]
	if route.catchAll && f.assets.has(cleaned) {
		return false, route, true
	}
	return route.owns(), route, true
}

// serveGuarded is everything the app's middleware stands in front of: the
// api, public files, the page cache and the render service, in that order.
func (f *front) serveGuarded(w http.ResponseWriter, r *http.Request) {
	cleaned := path.Clean(r.URL.Path)
	// the relay, behind the app's middleware, the shared session answer, the
	// deadlines (whose writer unwraps for the hijack) and the counters, as
	// every other guarded path is: the socket reads the session the front
	// verified, and the 101 sets the security headers itself
	if f.ws != nil && cleaned == "/ws" {
		setRouteLabel(r, "/ws")
		f.ws.ServeHTTP(w, r)
		return
	}
	if inProcess(cleaned) {
		if timing := timingOf(r); timing != nil {
			timing.apiStarted.Store(time.Now().UnixNano())
		}
		f.api.ServeHTTP(w, r)
		// the mux wrote the pattern it matched onto the request; a miss
		// is counted under the prefix, as the old front counted everything
		if r.Pattern != "" {
			setRouteLabel(r, r.Pattern)
		} else {
			setRouteLabel(r, "/api/*")
		}
		return
	}
	// a picture of the app at another size, behind the app's middleware like
	// every file of public/: a site that middleware keeps private keeps its
	// pictures private too
	if cleaned == imagePath {
		setRouteLabel(r, imagePath)
		if f.images == nil {
			http.NotFound(w, r)
			return
		}
		f.images.ServeHTTP(w, r)
		return
	}
	// a page request reads the table below in any case: a name hosts moves,
	// asked for before anything had read it, is answered here once it has
	if f.policies != nil && !f.site.known && pageLike(cleaned) && f.loadedTable() == nil {
		if _, ok := f.policies.routes(); ok && f.serveHost(w, r, cleaned) {
			return
		}
	}
	apart := f.bridge != nil && f.bridge.apart()
	// one reading of the route table and one match of the path for the
	// request, where there were three of each: taken by routeOwns when it
	// has to ask, and otherwise once the path is known not to be a file
	var route pageRoute
	read := false
	if f.assets != nil {
		var owned bool
		if owned, route, read = f.routeOwns(cleaned); !owned && f.assets.tryServe(w, r) {
			markFile(r)
			return
		}
		// a file of the build that is not there: /assets/ is what the build
		// wrote and nothing else, so the answer is known here. It was a
		// render each - the app's 404 page, drawn for a script tag of the
		// deploy before, or for a scanner. Not in dev, where the render
		// service answers for a build in the making, and not where a page
		// of the app lives under that name
		if !f.dev && (r.Method == http.MethodGet || r.Method == http.MethodHead) && (cleaned == "/assets" || strings.HasPrefix(cleaned, "/assets/")) && f.policies != nil {
			if !read {
				route, read = f.policies.resolve(cleaned), true
			}
			if route.loaded && !route.found {
				setKind(r, kindAsset)
				h := w.Header()
				h.Set("Content-Type", "text/plain; charset=utf-8")
				h.Set("X-Content-Type-Options", "nosniff")
				h.Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusNotFound)
				if r.Method != http.MethodHead {
					fmt.Fprint(w, "not found\n")
				}
				return
			}
		}
	}
	if f.policies != nil {
		if !read {
			route = f.policies.resolve(cleaned)
		}
		if route.found {
			setRouteLabel(r, route.pattern)
		}
	}
	// the runtime's note of a page it showed: nothing to render. Not checked
	// against the page table: a rewrite of middleware.ts shows a page at an
	// address the table has no entry for, and the note is the only line of it
	if viewNote(r) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if apart {
		bridgeApart(w)
		return
	}
	// the answer to a navigation, for whoever may ask for one (navigation.go):
	// behind the app's middleware like the document, ahead of all that answers.
	// (Asked again: the middleware may have written another address)
	if r = f.navigates(r); asksNavigation(r) {
		if refuseNavigation(w, r) {
			return
		}
		answersAlone(w.Header())
		sayWho(w.Header(), r)
	}
	// redirects.ts, read with the table just consulted: behind the app's
	// middleware like every door, ahead of the cache and the render, so a
	// moved address costs this answer and nothing more
	if f.policies != nil && f.serveRedirect(w, r) {
		return
	}
	// the app's word on the theme, in place of the visitor's cookie: for a
	// page alone, whose answer is painted by it - not a file the render
	// service answers, nor the post that chooses one
	if f.themes != nil && pageLike(cleaned) && cleaned != themePath {
		r = inChosenTheme(r, f.themes())
	}
	// a page that declared itself shareable: answered from the cache when
	// it can be; bypass means this visitor gets their own render, marked
	if f.isr != nil {
		// an address no route answers, in an app whose 404 page asked to be
		// kept: the visit of a document is answered with its copy. Not a
		// post, and not the data of a client navigation, which is no document
		asked := route.policy
		kept404 := !route.found && route.notFound != nil && (r.Method == http.MethodGet || r.Method == http.MethodHead) && !r.URL.Query().Has("__borgo")
		if kept404 {
			asked = route.notFound
		}
		if policy := sitePolicy(r, asked); (route.found || kept404) && policy != nil {
			// a session whose csrf cookie has ended with the browser
			// session: a shared copy mints no token, and the page's next
			// form post to /api would be refused. Its own render mints one,
			// and the copy serves it from the next request on (found by the
			// verifier of phase 5)
			// a page kept in more than one language is asked for in one of
			// its own, whichever way it is answered: the cached copy, a
			// render of the visitor's own, a copy the cache refused. The
			// loader reads one tag everywhere but under `borgo dev`
			r = inPageLanguage(w, r, policy)
			if f.csrf && needsCsrfToken(r) {
				r = markBypass(r)
			} else {
				r = withScheme(r, f.trusted)
				// whether a cache further out may keep what the cache
				// answers: never where the app's middleware stands in front,
				// since that cache would answer without running it. Nor
				// the loader data of a client navigation, which the cache
				// here shares too: a cdn that leaves the query out of its
				// key - Bunny's default - would answer a visit with json
				// A mirror (mirror_link.go) is such a cache, told by the same
				// decision whether BORGO_CDN is on or not
				// nor a kept 404: it is the answer to this address for this
				// visitor, and a cache further out keys on the address
				// Nor a mirror, in an app with tenants: it keeps the pages of
				// one site, and knows no tenant
				if (f.cdn || fromMirror(r) != nil) && !r.URL.Query().Has("__borgo") && !kept404 && (fromMirror(r) == nil || !tenant.On()) && !staleTenant(tenant.From(r.Context())) {
					reaches := purgeReaches
					if fromMirror(r) != nil {
						reaches = func(tagged bool) bool { return mirrorPurgeReaches(f.cdn, tagged) }
					} else if tenant.On() {
						reaches = tenantPurgeReaches
					}
					r = withEdge(r, edgeFor(policy, f.app != nil && f.app.covers(cleaned), languageVariesOnCookie(r), f.assetOrigin, f.ownCSP, reaches))
				}
				switch f.isr.handle(w, r, policy) {
				case isrServed:
					return
				case isrBypass:
					r = markBypass(r)
				}
			}
		}
	}
	f.draw(w, r, nil)
}

// draw has the render service answer a page as its visitor asks for it: the
// page, or the live parts of one that is kept (isr_live.go), which hold a place
// of within beside the one of the gate
func (f *front) draw(w http.ResponseWriter, r *http.Request, within *renderGate) {
	// what the app's middleware forwarded, encoded before the hop: locals.go
	r, ok := withEncodedLocals(w, r)
	if !ok {
		return
	}
	// where i18n.ts chooses the language per request, every page answered
	// says so - not only a cached one - or a cache further out that honours
	// Vary would hand one visitor's language to the next
	if language := Language(r); language != "" {
		sayLanguage(w.Header(), language, languageVariesOnCookie(r))
	}
	// the body before the place: a place is for rendering, not for waiting on
	// a client that is still sending
	bodyDone, ok := f.receiveBody(w, r)
	if !ok {
		return
	}
	defer bodyDone()
	// a place among the renders in flight, or the word to come back. A
	// request to upgrade takes one like any other: what it asks for is known
	// by its answer and not by its headers, which anybody can write - a plain
	// GET with an Upgrade was a render outside the limit. An open websocket
	// is not a render, so the place goes back with the 101 (ModifyResponse)
	// its client's share first, waited for as a place is: the client's own
	// requests are what frees one
	mine := func() {}
	if f.renders != nil {
		release, ok := f.renders.takeWithin(r, f.gate.wait)
		if !ok {
			if r.Context().Err() != nil {
				w.WriteHeader(statusClientClosed)
				return
			}
			rendersRefused.Add(1)
			rendersBusy(w)
			return
		}
		mine = release
	}
	// (after the share: a request that waits for its client's holds no place
	// another client waits for)
	if entered := within.enter(r.Context().Done()); !entered || !f.gate.enter(r.Context().Done()) {
		if entered {
			within.leave()
		}
		mine()
		if r.Context().Err() != nil {
			w.WriteHeader(statusClientClosed)
			return
		}
		rendersBusy(w)
		return
	}
	leave := sync.OnceFunc(func() {
		f.gate.leave()
		within.leave()
		mine()
	})
	defer leave()
	if r.Header.Get("Upgrade") != "" {
		r = r.WithContext(context.WithValue(r.Context(), renderPlaceKey{}, leave))
	}
	r, answered := openPage(r)
	defer answered()
	r, forTenant := openTenant(r)
	defer forTenant()
	f.proxy.ServeHTTP(proxied(w, r), r)
	traceOf(r).hopDone()
}

// livePlaces is how many places of the gate the live parts of kept pages may
// hold at once: three in four, and one at least. A page with a slow part holds
// its place for as long as the part takes, and the rest of the site is drawn
// in what is left. 0 without a gate
func livePlaces(gate *renderGate) int {
	if gate == nil {
		return 0
	}
	return max(1, cap(gate.slots)*3/4)
}

// liveParts is draw for the live parts of a kept page, within their places.
// With none free the page is shown with its fallbacks.
//
// A guard is asked as an uncached page is drawn: in a place of the gate and in
// none of these, or the slow parts of one page would keep every guard from
// being asked. Its parts want theirs once it has let the visitor in, and may
// do without for as long as the page waits for them (liveInPlace): what is
// ready by then never needed one
func (f *front) liveParts(places *renderGate) func(http.ResponseWriter, *http.Request) {
	if places == nil {
		return func(w http.ResponseWriter, r *http.Request) { f.draw(w, r, nil) }
	}
	soon := &renderGate{slots: places.slots, wait: liveInPlace}
	return func(w http.ResponseWriter, r *http.Request) {
		a := liveAskOf(r)
		if a == nil || !a.guarded {
			f.draw(w, r, places)
			return
		}
		ctx, stop := context.WithCancel(r.Context())
		defer stop()
		go func() {
			select {
			case <-ctx.Done():
				return
			case <-a.decided:
			}
			if a.verdict != liveLetIn {
				return
			}
			if !soon.enter(ctx.Done()) {
				stop()
				return
			}
			<-ctx.Done()
			soon.leave()
		}()
		f.draw(w, r.WithContext(ctx), nil)
	}
}

// renderPlaceKey carries the way to give back the place of a request that
// asked to upgrade
type renderPlaceKey struct{}

// newFrontHandler builds the public handler. api is the mounted route mux,
// already wrapped by Middleware; renderer is where everything else goes.
func newFrontHandler(api http.Handler, opts frontOptions, renderer *url.URL, key string, timeout time.Duration) http.Handler {
	if opts.csrf {
		api = csrfMiddleware(api, opts.dev)
	}
	api = guardRequests(limitBody(opts.maxBody, api))
	transport := http.DefaultTransport.(*http.Transport).Clone()
	// the render service on a socket, where BORGO_LINK_DIR put it: tcp as
	// before for every other host
	transport.DialContext = linkDial
	// and never through a proxy of the environment, which a name that is no
	// loopback address would otherwise be sent to
	transport.Proxy = func(r *http.Request) (*url.URL, error) {
		if linkSocketOf(r.URL.Host) != "" {
			return nil, nil
		}
		return http.ProxyFromEnvironment(r)
	}
	// one host, many concurrent pages: the default of two idle connections
	// per host would open a socket per request under any load
	transport.MaxIdleConnsPerHost = 256
	// what the render service is asked at once: bounded here, by the gate,
	// and on the wire, where nothing else of this process may open more
	// connections to it than the gate admits and its own few calls need
	wait := opts.renderWait
	if wait <= 0 {
		wait = renderQueueWait
	}
	gate := newRenderGate(maxRenders(opts.maxRenders), wait)
	if gate != nil {
		transport.MaxConnsPerHost = cap(gate.slots) + 16
	}
	// headers only: an ssr page streams for as long as it streams
	transport.ResponseHeaderTimeout = timeout
	// the render service compresses nothing the browser did not ask for, and
	// nothing here must decompress what it did
	transport.DisableCompression = true
	// one address for whoever asks, every process of the render service behind it
	renders := newRenderPool(transport, renderer, opts.renderOthers)
	// the routes written in TypeScript, on places and connections beside the
	// pages' own (typescript.go)
	if hasTypeScript() {
		places := typeScriptPlaces(maxRenders(opts.maxRenders))
		if gate != nil {
			transport.MaxConnsPerHost += places
		}
		lane := newTypeScriptLane(renderer, key, renders, places, wait, timeout)
		opts.served.whenServing(func() { typeScript.Store(lane) })
	}

	// the cache has its own conversations with the render service, on the
	// same transport: the policy table once per boot, shared renders on demand
	rc := newRenderClient(renderer, key, renders, func(in *http.Request, out http.Header) {
		forwardFacts(in, out, opts.trusted)
	}, timeout)
	// the policy table also names pages for the counters, cache or no cache
	policies := &policySource{fetch: rc.policies, fetchSite: rc.lastSite}
	opts.served.whenServing(func() { frontPolicies.Store(policies) })
	rc.bridge = bridgeCheckOf(policies)
	rc.bridge.look = rc.look
	opts.served.whenServing(rc.bridge.start)
	opts.served.holds(policies, rc, transport)
	// and it is told the boot stamp of every shared render too, not only of
	// what the proxy carried: a render service restarted under a live front
	// answers cached traffic without the proxy ever seeing a response
	rc.onBoot = policies.sawBoot
	if opts.isr != nil {
		opts.isr.render = rc.shared
	}
	probe := newRenderProbe(renderer, key, transport, opts.renderOthers...)
	if opts.renderDownExit > 0 && !opts.dev {
		every := opts.renderDownExit / 6
		if every > 5*time.Second {
			every = 5 * time.Second
		}
		go watchRenderDown(probe.reachability, opts.renderDownExit, every, opts.served.over(), func(why string) {
			log.Print("borgo: " + why)
			os.Exit(1)
		})
	}
	health := frontHealthz(probe)
	var metricsEndpoint http.Handler
	if opts.metrics != nil {
		metricsEndpoint = metricsHandler(opts.metrics, opts.trusted)
	}

	// the front the proxy answers for, set below: the spelling of a redirect
	// a loader or middleware.ts returned is its route table's
	var self *front
	// a guarded app serves a file under its one name: see assetIndex.exact
	if opts.app != nil && opts.assets != nil {
		opts.assets.exact = true
		if opts.assets.built != nil {
			opts.assets.built.exact = true
		}
	}
	renderDown := &renderOutage{log: sparseLog{every: time.Second}}
	var f *front
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(renderer)
			// SetURL points Host at the renderer; the render service builds
			// absolute urls, checks websocket origins and keys its page cache
			// on the host the browser asked for, so that one travels
			pr.Out.Host = pr.In.Host
			// what a trusted proxy in front stated is kept and this hop
			// appended: the chain, and the scheme it saw - or a
			// tls-terminating nginx would have every websocket origin
			// compared against "http" and refused. From an untrusted peer
			// the same headers are the client's own claims, and the
			// forwarded facts are rebuilt from the connection alone
			trusted := peerTrusted(pr.In.RemoteAddr, opts.trusted)
			if trusted {
				pr.Out.Header["X-Forwarded-For"] = pr.In.Header["X-Forwarded-For"]
			} else {
				// the proxy drops a client's X-Forwarded-*, and Forwarded;
				// X-Real-IP is the same claim under another name, and a
				// loader that read it read whatever the client typed
				pr.Out.Header.Del("X-Real-IP")
			}
			pr.SetXForwarded()
			// by schemeOf's rule, the one the cache key is built on
			pr.Out.Header.Set("X-Forwarded-Proto", schemeOf(pr.In, trusted))
			// a client presenting either name is a client forging a fact
			// only this process may state: Set replaces, so the delete is
			// the statement, not the mechanism
			pr.Out.Header.Del(sessionHeader)
			pr.Out.Header.Del(sharedRenderHeader)
			// the name of this request, for a question it asks (permissions.go)
			pr.Out.Header.Del(pageHeader)
			if name := openPageName(pr.In); name != "" {
				pr.Out.Header.Set(pageHeader, name)
			}
			pr.Out.Header.Set(internalKeyHeader, key)
			pr.Out.Header.Set(peerHeader, pr.In.RemoteAddr)
			pr.Out.Header.Set(clientHeader, ByClient(pr.In))
			pr.Out.Header.Del(clientShareHeader)
			if share := clientShare(gate); share != "" {
				pr.Out.Header.Set(clientShareHeader, share)
			}
			pr.Out.Header.Del(frontTLSHeader)
			if opts.servesTLS {
				pr.Out.Header.Set(frontTLSHeader, "1")
			}
			// in dev, whether the caller is the developer: asked of the
			// request as it arrived, before this hop wrote its own
			// X-Forwarded-*. Never in production, and never a client's word
			pr.Out.Header.Del(devCallerHeader)
			if opts.dev && devToolCaller(pr.In) {
				pr.Out.Header.Set(devCallerHeader, "1")
			} else if opts.dev && !f.devOwnHost(pr.In) {
				pr.Out.Header.Set(devCallerHeader, "0")
			}
			if country := Country(pr.In); country != "" {
				pr.Out.Header.Set(countryHeader, country)
			}
			// the language the front decided, the client's own spelling gone
			pr.Out.Header.Del(languageHeader)
			if language := Language(pr.In); language != "" {
				pr.Out.Header.Set(languageHeader, language)
			}
			// the site of sites.ts the front decided, the client's own spelling gone
			pr.Out.Header.Del(siteHeader)
			if id := Site(pr.In); id != "" {
				pr.Out.Header.Set(siteHeader, id)
			}
			stateTenant(pr.In.Context(), pr.Out.Header)
			statePurged(pr.Out.Header)
			if data, ok := sessionData(pr.In); ok {
				pr.Out.Header.Set(sessionHeader, base64.RawURLEncoding.EncodeToString(data))
			}
			// the hop is a span of the trace, and the render service's api
			// calls are its children
			if t := traceOf(pr.In); t != nil {
				t.toRender(pr.Out.Header, timingOf(pr.In))
			}
			// the same for the middleware's forwarded values: a client's own
			// spelling is a forged decision, deleted before ours is set
			pr.Out.Header.Del(localsHeader)
			if encoded := encodedLocals(pr.In); encoded != "" {
				pr.Out.Header.Set(localsHeader, encoded)
			}
			if ask := liveAskOf(pr.In); ask != nil {
				ask.put(pr.Out)
			}
		},
		// the render service sets neither; if it ever did, the names stay
		// between the two processes
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del(internalKeyHeader)
			res.Header.Del(sessionHeader)
			// a page that asked for a permission: said to the page cache,
			// which reads its own renders, and held to here for this one
			if _, asked := res.Header[privateRenderHeader]; asked {
				delete(res.Header, privateRenderHeader)
				keepPrivate(res.Header)
				if res.Request != nil {
					markAsked(res.Request.Context())
				}
			}
			// from here on a question comes too late, unless they are private
			if res.Request != nil && res.StatusCode != http.StatusSwitchingProtocols {
				markOf(res.Request.Context()).settle(res.Request, res.Header)
			}
			res.Header.Del(localsHeader)
			res.Header.Del(countryHeader)
			res.Header.Del(languageHeader)
			res.Header.Del(siteHeader)
			res.Header.Del(tenantHeader)
			if res.Request == nil || liveAskOf(res.Request) == nil {
				res.Header.Del(liveHeader)
			}
			// a proxied event stream ends with the server, like borgo.SSE's
			// own: Shutdown waits for every active request, and this one is a
			// ReverseProxy copy loop no latch reached, so with
			// BORGO_SHUTDOWN_TIMEOUT=0 the process never exited and with the
			// default it held the whole grace (found by the verifier of
			// phase 1). A document is not a stream and is left to finish
			if isEventStream(res.Header.Get("Content-Type")) && res.Request != nil {
				res.Body = endOnShutdown(res.Body, shutdownSignal(res.Request))
			}
			// an upgrade is the one response the wrapper around the public
			// port never sees: ReverseProxy hijacks the connection and writes
			// this response to the socket itself, headers and all. So the
			// headers go on here, where they are still a map. Everything else
			// is committed through securedWriter, which is where they belong
			// - by authorship, on the whole port, with no exceptions left
			if res.StatusCode == http.StatusSwitchingProtocols {
				opts.security.apply(res.Header)
				if res.Request != nil {
					if leave, ok := res.Request.Context().Value(renderPlaceKey{}).(func()); ok {
						leave()
					}
				}
			}
			if self != nil && res.StatusCode >= 300 && res.StatusCode < 400 {
				self.slashLocation(res.Header)
			}
			// the stamp says which boot of the render service answered: a new
			// one may declare new pages, and the policy table is asked again
			if policies != nil {
				policies.sawBoot(res.Header.Get(bootHeader))
			}
			res.Header.Del(bootHeader)
			// a head the render service could not measure: bun 1.4.4 frames
			// it as Content-Length: 0, which tells a crawler the page is
			// empty, where 1.4.0 left the length out (found releasing 0.30)
			if res.Header.Get(unmeasuredHeader) != "" {
				res.Header.Del(unmeasuredHeader)
				if res.Request != nil && res.Request.Method == http.MethodHead {
					res.Header.Del("Content-Length")
					res.ContentLength = -1
				}
			}
			if res.Request != nil {
				keepTheme(res.Header, res.Request)
			}
			if res.Request != nil && isBypass(res.Request) {
				res.Header.Set(cacheStateHeader, "bypass")
			}
			if res.Request != nil {
				if t := traceOf(res.Request); t != nil {
					t.rendered(res.StatusCode, timingOf(res.Request))
				}
			}
			return nil
		},
		// a head the render service would not read is refused here: render_head.go
		Transport: headLimited{renders},
		// the buffer a response body is copied through: without a pool
		// ReverseProxy makes one of 32 KiB for every proxied response
		BufferPool: proxyCopyBuffers,
		// every write reaches the client as it is made. ReverseProxy already
		// does that for a chunked response and an event stream, whatever
		// this says; what -1 decides is a response that declares its length
		// and writes it in parts, which at 0 would sit in a buffer until it
		// filled or ended
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// borgo dev starts the render service again at every save, and a
			// page loaded in that moment would stay on a line of text: it asks
			// again by itself, at the same address
			if opts.dev && r.Method == http.MethodGet {
				w.Header().Set("Refresh", "1")
			}
			renderDown.unavailable(w, r, err)
		},
	}
	rc.gate = gate
	f = &front{maxURL: opts.maxURL, gate: gate, sending: sendingCap(gate), renders: renderShare(gate), api: api, ws: opts.ws, devCh: opts.devCh, assets: opts.assets, isr: opts.isr, policies: policies, bridge: rc.bridge, proxy: proxy, health: health, ready: readyz(probe.reachability), metrics: metricsEndpoint, dev: opts.dev, csrf: opts.csrf, trusted: opts.trusted, app: opts.app, cdn: opts.cdn, assetOrigin: opts.assetOrigin, ownCSP: opts.ownCSP, site: opts.site, images: opts.images}
	if opts.vitals != nil {
		// a report is filed under the pattern of the page its path is, the
		// label the counters of requests use, so the two series join on it:
		// never the path, which may hold a token
		f.vitals = vitalsHandler(opts.vitals, opts.trusted, func(r *http.Request, p string) (string, string) {
			if route := policies.resolveWritten(p); route.found {
				return route.pattern, Site(r)
			}
			return "other", Site(r)
		})
	}
	self = f
	if opts.isr != nil {
		opts.isr.parts, opts.isr.partsWait = f.liveParts(newRenderGate(livePlaces(gate), wait)), timeout
		opts.isr.share = f.renders
		policies.onTable = opts.isr.newTable
	}
	// api/middleware.go in front of everything the front does not answer
	// itself; middleware.go says why each position is where it is
	f.guarded = withholdFromCrossSite(withAppMiddleware(opts.app, http.HandlerFunc(f.serveGuarded)))
	if permissions.Load() != nil {
		// who a new request for a page would be, by the same chain
		f.whoIs = withholdFromCrossSite(withAppMiddleware(opts.app, captureSubject))
	}
	if opts.app != nil && opts.images != nil {
		if ri, ok := opts.images.(*runtimeImages); ok {
			f.imageSource = ri.publicSource
			// what the middleware lets through is answered as the request
			// that was made, and to that visitor alone
			f.guardedImage = recoverMiddleware(opts.app.wrap(http.HandlerFunc(func(w http.ResponseWriter, as *http.Request) {
				asked, _ := as.Context().Value(guardedImageKey{}).(*http.Request)
				if asked == nil {
					http.NotFound(w, as)
					return
				}
				asked = asked.WithContext(as.Context())
				setRouteLabel(asked, imagePath)
				ri.ServeHTTP(w, asked)
			})))
		}
	}
	f.themes = rc.themes.Load
	// read with the route table, which the first page request loads
	f.languages = func() *languageRules {
		if rules := rc.languages.load(); rules != nil {
			return rules
		}
		if _, ok := policies.routes(); !ok {
			return nil
		}
		return rc.languages.load()
	}
	// every read of the session in one request shares one check: session_check.go
	h := withSessionOnce(f)
	// on the whole public port, including the proxy's own refusals: by
	// authorship, not by path. The counters sit outside the headers, so a
	// refusal the headers wrapper writes is counted too
	// deadlines on progress, not on the whole exchange: front_deadlines.go
	// observeRequests is the outermost layer, and collects the spilled
	// upload files of the port as withFormCleanup does on the others
	watch := observation{trusted: opts.trusted, accessLog: opts.access, country: opts.country, timing: opts.timing}
	if opts.access {
		watch.names = newPathNames(opts.apiPatterns, policies.current.Load)
	}
	// a mirror's statement about the visitor is read before anything reads
	// the visitor: the id, the access log, the country
	return acceptMirrors(opts.mirrors, observeRequests(opts.metrics, opts.dev, watch, opts.security.middleware(progressDeadlines(h))))
}

// proxyBufferSize is the size ReverseProxy allocates when it has no pool, so
// a proxied body is read and written in the same pieces as before.
const proxyBufferSize = 32 << 10

// copyBuffers hands ReverseProxy the buffer it copies one response body
// through and takes it back when the body has ended. A buffer is one
// response's between Get and Put, and only the bytes just read into it are
// ever written out of it. Held as array pointers, so parking one allocates
// nothing.
type copyBuffers struct{ pool sync.Pool }

var proxyCopyBuffers = &copyBuffers{}

func (c *copyBuffers) Get() []byte {
	if b, ok := c.pool.Get().(*[proxyBufferSize]byte); ok {
		return b[:]
	}
	return new([proxyBufferSize]byte)[:]
}

func (c *copyBuffers) Put(b []byte) {
	// only what Get handed out: a slice of another size is not parked
	if len(b) == proxyBufferSize {
		c.pool.Put((*[proxyBufferSize]byte)(b))
	}
}

// renderOutage is a front's own word on a render service that does not
// answer: one front, one line a second
type renderOutage struct{ log sparseLog }

func (o *renderOutage) unavailable(w http.ResponseWriter, r *http.Request, err error) {
	renderUnavailable(w, r, err, &o.log)
}

// statusClientClosed is what a request whose client left before its answer
// is recorded with, in the access log and the counters
const statusClientClosed = 499

// renderUnavailable answers for a render service that did not: the api is
// still up, so the page says so and asks the browser to come back rather
// than reading as an outage. A deadline reads as 504, anything else as 503.
func renderUnavailable(w http.ResponseWriter, r *http.Request, err error, said *sparseLog) {
	// the visitor went away first - a closed tab, a crawler's own deadline,
	// a connection the shutdown grace cut: nothing failed behind the front.
	// That was logged as the render service not answering and counted a 503,
	// a line and an error for every abandoned page, which a client could
	// write into the log at will (found by the 1.4 stability soak). 499 is
	// the render service's own word for it, and reaches nobody
	if errors.Is(err, context.Canceled) && r.Context().Err() != nil {
		w.WriteHeader(statusClientClosed)
		return
	}
	status := http.StatusServiceUnavailable
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		status = http.StatusGatewayTimeout
	}
	// once a moment, not once a request: while the render service is down
	// every page request comes here, and a line each was the outage written
	// into the log by whoever kept asking. The path as logText leaves it: a
	// %0A in one was a line of the log a client wrote
	said.say(fmt.Sprintf("borgo: render service did not answer %s %s: %s", logText(r.Method, 16), logText(r.URL.Path, logPathMax), logText(err.Error(), 300)), func(line string) { log.Print(line) })
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Retry-After", "2")
	w.WriteHeader(status)
	if status == http.StatusGatewayTimeout {
		fmt.Fprint(w, "the page took too long to render; the api is up - retry in a moment\n")
		return
	}
	fmt.Fprint(w, "the page service is unavailable; the api is up - retry in a moment\n")
}

// publicTimeouts gives the public server the deadlines newServer leaves at
// zero for the api behind bun, unless the operator set them.
func publicTimeouts(srv *http.Server) {
	if os.Getenv("BORGO_READ_TIMEOUT") == "" {
		srv.ReadTimeout = defaultPublicTimeout
	}
	if os.Getenv("BORGO_WRITE_TIMEOUT") == "" {
		srv.WriteTimeout = defaultPublicTimeout
	}
}

// forwardFacts states about the client what the proxy states on a forwarded
// request, for the shared renders the cache asks for: the same trust rule,
// so a loader building an absolute url builds the public one either way.
// forwardFacts states what this hop knows about the client. X-Forwarded-For,
// X-Forwarded-Host, X-Forwarded-Proto and Forwarded do NOT have to be
// stripped here first: httputil.ReverseProxy deletes those four from the
// outbound request before it calls Rewrite, which is why this function only
// sets. A borgo-owned list of the same four used to sit beside this one,
// reading like the guard while the standard library did the work - deleted,
// because a guard somebody may "keep working" without knowing where it lives
// is worse than no guard at all (the verifier of phase 1 found it dead).
type schemeKey struct{}

// withScheme records the scheme the front believes, by forwardFacts' rule,
// for the cache key to read
func withScheme(r *http.Request, trusted []*net.IPNet) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), schemeKey{}, schemeOf(r, peerTrusted(r.RemoteAddr, trusted))))
}

// schemeOf is the scheme of a request: the connection's, or the first one a
// believed proxy stated, normalised. One rule for the cache key and for what
// the render is told: the key took the first value lowercased while the
// render was handed the raw header (found by the verifier of hunt 3's fixes)
func schemeOf(r *http.Request, believed bool) string {
	// a mirror's statement, past its key (mirror_link.go): the scheme the
	// visitor reached the mirror with, which is the one the page is for
	if m := fromMirror(r); m != nil && m.proto != "" {
		return m.proto
	}
	// a connection that is TLS here is https, and no header makes it
	// anything else: a believed peer may say what the front cannot see, and
	// the front sees this
	if r.TLS != nil {
		return "https"
	}
	scheme := "http"
	if prior := r.Header.Get("X-Forwarded-Proto"); prior != "" && believed {
		first, _, _ := strings.Cut(prior, ",")
		if p := strings.ToLower(strings.TrimSpace(first)); p == "http" || p == "https" {
			scheme = p
		}
	}
	return scheme
}

// requestScheme is what withScheme recorded, or the connection's own
func requestScheme(r *http.Request) string {
	if s, ok := r.Context().Value(schemeKey{}).(string); ok {
		return s
	}
	if m := fromMirror(r); m != nil && m.proto != "" {
		return m.proto
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

func forwardFacts(in *http.Request, out http.Header, trusted []*net.IPNet) {
	peer, _, err := net.SplitHostPort(in.RemoteAddr)
	if err != nil {
		peer = in.RemoteAddr
	}
	believed := peerTrusted(in.RemoteAddr, trusted)
	chain := peer
	if prior := in.Header.Get("X-Forwarded-For"); believed && prior != "" {
		chain = prior + ", " + peer
	}
	out.Set("X-Forwarded-For", chain)
	out.Set("X-Forwarded-Host", in.Host)
	out.Set("X-Forwarded-Proto", schemeOf(in, believed))
	// a shared render is part of the trace of the request that asked for it
	if parent := Traceparent(in); parent != "" {
		out.Set(traceparentHeader, parent)
	}
}
