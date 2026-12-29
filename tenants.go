package borgo

import (
	"container/list"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Many customers from one app (docs/design/tenancy.md). The app has one
// function from a host name to a tenant; the front asks it once for a request,
// before anything else reads the request, and what it answered goes with the
// request to the end. What borgo keeps is under the tenant of its context:
// the names are made in internal/tenant and nowhere else.

const (
	// the tenant of a page, stated to the render service: a name the front
	// holds the tenant under while the page is answered, a dot, and what the
	// page may know. A call back to the api states the name alone, and
	// nothing is decided again
	tenantHeader = "X-Borgo-Tenant"

	tenantTTLEnv     = "BORGO_TENANT_TTL"
	tenantAskKeyEnv  = "BORGO_TENANT_ASK_KEY"
	defaultTenantTTL = 30 * time.Second
	// how many names are remembered, of those that have a tenant and of
	// those that have none: two memories, so invented names push out only
	// each other
	tenantNamesMost     = 10_000
	tenantLookupTimeout = 3 * time.Second
	// what the browser is sent of a tenant, in every document: a
	// configuration, not content
	tenantPublicMost = 3 << 10
)

// ErrNoTenant is what the function under //borgo:tenant answers for a name no
// customer has: a 404, and nothing is rendered. Any other error is "it could
// not be decided", a 503.
var ErrNoTenant = tenant.ErrGone

// ErrTenantMissing is the error of whatever works for one tenant and was given
// a context that names none, in an app with tenants.
var ErrTenantMissing = tenant.ErrNone

// Tenant is one customer, as the function under //borgo:tenant answers it.
type Tenant[Public, Private any] struct {
	// ID names the tenant in everything borgo keeps for it. It never changes
	// and is never given to another customer: the primary key, not the slug.
	// Lower-case letters, digits and hyphens, at most 64 (ValidTenantID).
	ID string
	// Origin is what the tenant's absolute addresses are written under -
	// canonical links, sitemap, feeds, cards, passkeys:
	// "https://shop.example.com". Every name of the tenant then shares one
	// copy of a cached page. Empty, it is the name each request asked for.
	Origin string
	// Public is sent to the browser in every document, as JSON: useTenant()
	// reads it. At most 3 KiB, Theme included. Nothing secret.
	Public Public
	// Private stays in the Go process: TenantSecrets reads it, and no page
	// and no loader is ever sent it.
	Private Private
	// Theme is CSS custom properties, written on :root of every document:
	// {"--brand": "#0b7a75"}.
	Theme map[string]string
	// MailFrom is the sender of a letter that names none.
	MailFrom string
}

// TenantInfo is what a handler reads of the tenant of its request.
type TenantInfo struct {
	ID       string
	Origin   string
	MailFrom string
}

// ValidTenantID says whether id may be a Tenant's ID.
func ValidTenantID(id string) bool { return tenant.Refusal(id) == "" }

type tenantFunc func(ctx context.Context, name string) (*tenant.T, error)

// tenantLookup is the app's function and what is remembered of its answers
type tenantLookup struct {
	ask  tenantFunc
	byID tenantFunc
	ttl  time.Duration
	now  func() time.Time

	mu      sync.Mutex
	known   hostMemory
	none    hostMemory
	flights map[string]*tenantFlight
	lanes   tenantLanes
	said    sparseLog
	missed  sparseLog
}

type tenantFlight struct {
	// slow when it is to wait with a flood's, asked when its turn has come,
	// done when it is answered
	slow, asked, done chan struct{}
	t                 *tenant.T
	err               error
}

// tenants is the app's; nil in an app without //borgo:tenant
var tenants atomic.Pointer[tenantLookup]

// HandleTenants registers the function that says whose a host name is.
// borgogen calls it in the generated mounting, for the function that carries
// //borgo:tenant: an app writes the directive, not this call.
func HandleTenants[Public, Private any](ask func(ctx context.Context, host string) (Tenant[Public, Private], error)) {
	if ask == nil {
		panic("borgo.HandleTenants: nil function")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.HandleTenants: registered after borgo.Serve: the server is already mounted; register it in init() or before calling Serve")
	}
	if !tenants.CompareAndSwap(nil, newTenantLookup(tenantAsker(ask))) {
		panic("borgo.HandleTenants: a function is already registered: an app has one")
	}
	tenant.Set(true)
	recordOwner("tenant lookup", "HandleTenants", "")
}

// HandleTenantsByID registers the function that finds a tenant by its ID, for
// work with no request: a job, borgo.InTenant. borgogen calls it for the
// function that carries //borgo:tenant-by-id.
func HandleTenantsByID[Public, Private any](ask func(ctx context.Context, id string) (Tenant[Public, Private], error)) {
	if ask == nil {
		panic("borgo.HandleTenantsByID: nil function")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.HandleTenantsByID: registered after borgo.Serve: the server is already mounted; register it in init() or before calling Serve")
	}
	l := tenants.Load()
	if l == nil {
		panic("borgo.HandleTenantsByID: there is no function by host: call HandleTenants first")
	}
	if l.byID != nil {
		panic("borgo.HandleTenantsByID: one is already registered: an app has one")
	}
	byID := tenantAsker(ask)
	l.byID = byID
	find := func(ctx context.Context, id string) (*tenant.T, error) {
		age := tenantAge()
		t, err := askTenant(ctx, byID, id)
		if err != nil {
			return nil, err
		}
		if t.ID != id {
			return nil, fmt.Errorf("borgo: //borgo:tenant-by-id was asked for the tenant %q and answered %q", id, t.ID)
		}
		t.Age = age
		return t, nil
	}
	tenant.ByID.Store(&find)
	recordOwner("tenant lookup by id", "HandleTenantsByID", "")
}

func newTenantLookup(ask tenantFunc) *tenantLookup {
	return &tenantLookup{
		ask: ask, ttl: defaultTenantTTL, now: time.Now,
		known: newHostMemory(), none: newHostMemory(),
		flights: map[string]*tenantFlight{}, lanes: newTenantLanes(),
		said: sparseLog{every: time.Second}, missed: sparseLog{every: time.Minute},
	}
}

// tenantAsker is the app's function with its answer checked: one borgo could
// not keep apart from another is no answer
func tenantAsker[P, S any](ask func(context.Context, string) (Tenant[P, S], error)) tenantFunc {
	return func(ctx context.Context, name string) (*tenant.T, error) {
		said, err := ask(ctx, name)
		if err != nil {
			return nil, err
		}
		if why := tenant.Refusal(said.ID); why != "" {
			return nil, fmt.Errorf("the tenant's ID %s %s", jsQuote(logText(said.ID, 80)), why)
		}
		t := &tenant.T{ID: said.ID, Public: said.Public, Private: said.Private, MailFrom: said.MailFrom, Memo: &tenantMemo{}}
		if said.Origin != "" {
			origin, _, ok := hostOrigin(strings.TrimSuffix(said.Origin, "/"))
			if !ok || origin != strings.ToLower(origin) {
				return nil, fmt.Errorf("the Origin %s of the tenant %s is not a scheme and a host in lower case, https://shop.example.com", jsQuote(logText(said.Origin, 200)), said.ID)
			}
			t.Origin = origin
		}
		if t.PublicJSON, err = json.Marshal(said.Public); err != nil {
			return nil, fmt.Errorf("the Public of the tenant %s is not JSON: %w", said.ID, err)
		}
		size := len(t.PublicJSON)
		names := make([]string, 0, len(said.Theme))
		for name, value := range said.Theme {
			if !themePropertyRe.MatchString(name) || !themeValueRe.MatchString(value) || themeCallRe.MatchString(value) || strings.Contains(value, "/*") {
				return nil, fmt.Errorf("the Theme of the tenant %s has %s: %s, and it holds custom properties whose values load nothing and close nothing: \"--brand\": \"#0b7a75\"", said.ID, jsQuote(logText(name, 80)), jsQuote(logText(value, 80)))
			}
			names = append(names, name)
			size += len(name) + len(value) + 6
		}
		if size > tenantPublicMost {
			return nil, fmt.Errorf("the Public and the Theme of the tenant %s are %d bytes, over the %d every document may carry: keep an address in it and load the rest", said.ID, size, tenantPublicMost)
		}
		sort.Strings(names)
		for _, name := range names {
			t.Theme = append(t.Theme, [2]string{name, said.Theme[name]})
		}
		return t, nil
	}
}

var (
	themePropertyRe = regexp.MustCompile(`^--[a-z0-9][a-z0-9-]{0,62}$`)
	// what a colour, a length, a font list, a shadow or a calc() is written
	// with: no brace, semicolon, quote, backslash, angle bracket, colon or @
	themeValueRe = regexp.MustCompile(`^[A-Za-z0-9#(),.%/ _+*-]{1,200}$`)
	// and nothing that names an address
	themeCallRe = regexp.MustCompile(`(?i)(url|image|image-set|src|expression|element|paint|attr|env)\s*\(`)
)

// tenantMemo is what the front derives from one answer of the lookup, and
// lives as long as that answer
type tenantMemo struct {
	mu       sync.Mutex
	policies map[*isrPolicy]*isrPolicy
}

// --- the lookup --------------------------------------------------------------

type hostEntry struct {
	host  string
	t     *tenant.T
	until time.Time
}

// hostMemory is names and answers, the least lately used going first
type hostMemory struct {
	byHost map[string]*list.Element
	order  *list.List
}

func newHostMemory() hostMemory {
	return hostMemory{byHost: map[string]*list.Element{}, order: list.New()}
}

func (m *hostMemory) get(host string) *hostEntry {
	e := m.byHost[host]
	if e == nil {
		return nil
	}
	m.order.MoveToFront(e)
	return e.Value.(*hostEntry)
}

func (m *hostMemory) put(entry *hostEntry) {
	m.drop(entry.host)
	m.byHost[entry.host] = m.order.PushFront(entry)
	if m.order.Len() > tenantNamesMost {
		m.drop(m.order.Back().Value.(*hostEntry).host)
	}
}

func (m *hostMemory) drop(host string) {
	if e := m.byHost[host]; e != nil {
		m.order.Remove(e)
		delete(m.byHost, host)
	}
}

// expire ends the answer of a name, and of every name of an id
func (m *hostMemory) expire(what string) {
	for e := m.order.Front(); e != nil; e = e.Next() {
		if entry := e.Value.(*hostEntry); entry.host == what || entry.t.ID == what {
			// another entry: this one may be being read
			e.Value = &hostEntry{host: entry.host, t: entry.t}
		}
	}
}

var errTenantUndecided = errors.New("the tenant could not be decided")

// resolve is whose a name is: ErrNoTenant for nobody's, any other error when
// it could not be decided. client is who asked, for the bound on names never
// seen; "" is under none of its own.
func (l *tenantLookup) resolve(ctx context.Context, host, client string) (*tenant.T, error) {
	for {
		t, err := l.resolveOnce(ctx, host, client)
		if err != errTenantAskAgain {
			return t, err
		}
	}
}

// errTenantAskAgain: the question this visitor had joined went to the slow
// lane of whoever began it
var errTenantAskAgain = errors.New("ask again")

func (l *tenantLookup) resolveOnce(ctx context.Context, host, client string) (*tenant.T, error) {
	now := l.now()
	l.mu.Lock()
	known := l.known.get(host)
	if known != nil && now.Before(known.until) && !staleTenant(known.t) {
		l.mu.Unlock()
		return known.t, nil
	}
	if known == nil {
		if none := l.none.get(host); none != nil && now.Before(none.until) {
			l.mu.Unlock()
			return nil, ErrNoTenant
		}
	}
	flight := l.flights[host]
	// a visitor within its budget does not wait where a flood does: its own
	// question takes the place of that one, which goes on for who began it
	var slow chan struct{}
	if flight != nil && !isClosed(flight.asked) && !l.lanes.over(client) {
		if slow = flight.slow; isClosed(slow) {
			flight = nil
		}
	}
	if flight == nil {
		flight, slow = &tenantFlight{slow: make(chan struct{}), asked: make(chan struct{}), done: make(chan struct{})}, nil
		l.flights[host] = flight
		go l.fly(flight, host, client, known != nil)
	}
	l.mu.Unlock()
	select {
	case <-flight.asked:
	case <-slow:
		return nil, errTenantAskAgain
	case <-ctx.Done():
		return nil, fmt.Errorf("%w: %w", errTenantUndecided, ctx.Err())
	}
	late := time.NewTimer(tenantLookupTimeout)
	defer late.Stop()
	select {
	case <-flight.done:
		return flight.t, flight.err
	case <-late.C:
		return nil, fmt.Errorf("%w: no answer in %s", errTenantUndecided, tenantLookupTimeout)
	case <-ctx.Done():
		return nil, fmt.Errorf("%w: %w", errTenantUndecided, ctx.Err())
	}
}

func isClosed(c <-chan struct{}) bool {
	select {
	case <-c:
		return true
	default:
		return false
	}
}

// fly asks the app about one name, and remembers the answer unless the name
// was forgotten meanwhile
func (l *tenantLookup) fly(flight *tenantFlight, host, client string, known bool) {
	lane := l.lanes.enter(known, client, flight.slow)
	close(flight.asked)
	if lane == nil {
		flight.err = fmt.Errorf("%w: too many names are waiting to be asked about", errTenantUndecided)
	} else {
		age := tenantAge()
		if flight.t, flight.err = askTenant(context.Background(), l.ask, host); flight.err == nil {
			flight.t.Host, flight.t.Age = host, age
		}
	}
	now := l.now()
	l.mu.Lock()
	// the number of what is open under the name, when it was let in for
	// somebody else
	moved := uint64(0)
	if l.flights[host] == flight {
		delete(l.flights, host)
		if was := l.known.get(host); was != nil {
			if flight.t != nil && flight.t.ID != was.t.ID || errors.Is(flight.err, ErrNoTenant) {
				moved = ageTenant(host)
				if flight.t != nil {
					// this answer is the one that says so: a ForgetTenant since
					// it was asked for would have ended the flight
					flight.t.Age = moved
				}
			}
		}
		switch {
		case flight.err == nil:
			l.none.drop(host)
			l.known.put(&hostEntry{host: host, t: flight.t, until: now.Add(l.ttl)})
		case errors.Is(flight.err, ErrNoTenant):
			l.known.drop(host)
			l.none.put(&hostEntry{host: host, until: now.Add(l.ttl / 3)})
		}
	}
	l.mu.Unlock()
	if moved > 0 {
		endForgotten(host, moved)
	}
	if errors.Is(flight.err, ErrNoTenant) && !known && client != "" {
		if l.lanes.misses.failed(client); l.lanes.misses.wait(client) > 0 {
			l.sayMisses(client)
		}
	}
	if lane != nil {
		lane.give()
	}
	close(flight.done)
	if flight.err != nil && !errors.Is(flight.err, ErrNoTenant) {
		l.said.say(fmt.Sprintf("borgo: //borgo:tenant did not decide whose %s is, and its requests are answered 503: %s", logText(host, 260), logText(flight.err.Error(), 500)), func(line string) { log.Print(line) })
	}
}

// sayMisses names an address whose invented names are over the budget: it is
// either a stranger, or a proxy nobody declared that stands for everybody
func (l *tenantLookup) sayMisses(client string) {
	l.missed.say(fmt.Sprintf("borgo: %s asked for more than %d names in a minute that no tenant has, and names it asks for that were never seen are now looked up slowly. "+
		"If it is your reverse proxy, name it in BORGO_TRUSTED_PROXIES: until then every visitor is counted as the proxy", logText(client, 64), tenantMissesPerPeer), func(line string) { log.Print(line) })
}

func askTenant(ctx context.Context, ask tenantFunc, name string) (t *tenant.T, err error) {
	ctx, stop := context.WithTimeout(ctx, tenantLookupTimeout)
	defer stop()
	defer func() {
		if p := recover(); p != nil {
			log.Printf("borgo: the function that decides the tenant panicked: %v\n%s", p, debug.Stack())
			t, err = nil, fmt.Errorf("%w: it panicked", errTenantUndecided)
		}
	}()
	if t, err = ask(ctx, name); err == nil && t == nil {
		err = errTenantUndecided
	}
	return t, err
}

// forget drops what is known of a name, or of every name of an id. An answer
// on its way is not kept, and nobody who asks from now on waits for it
func (l *tenantLookup) forget(what string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	clear(l.flights)
	// the names stay, with nothing to answer: one that had a tenant is asked
	// about ahead of any that never had
	l.known.expire(what)
	l.none.drop(what)
	// a name that had nobody may be the one the id was just given
	l.none = newHostMemory()
}

// tenantHost is the name a request asked for, as the function is given it: ""
// for a Host that is no name. An IPv6 address is without its brackets.
func tenantHost(hostport string) string {
	if _, port, err := net.SplitHostPort(hostport); err == nil && strings.Trim(port, "0123456789") != "" {
		return ""
	}
	host := requestHost(hostport)
	if host == "" || len(host) > 253 {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.String()
	}
	if host != "localhost" && !tenantHostRe.MatchString(host) {
		return ""
	}
	return host
}

var tenantHostRe = regexp.MustCompile(`^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$`)

// --- the door ----------------------------------------------------------------

// serveTenant decides whose a request is, for every door of the process: false
// when it was answered. In an app without tenants it is one atomic read.
func serveTenant(w http.ResponseWriter, r *http.Request, trusted []*net.IPNet) (http.ResponseWriter, *http.Request, bool) {
	l := tenants.Load()
	if l == nil {
		return w, r, true
	}
	host := tenantHost(r.Host)
	t, err := (*tenant.T)(nil), ErrNoTenant
	if host != "" {
		t, err = l.resolve(r.Context(), host, ByClient(r))
	}
	if err != nil {
		refuseTenant(w, r, err)
		return w, r, false
	}
	if t.Origin == "" {
		scheme := schemeOf(r, peerTrusted(r.RemoteAddr, trusted))
		own := *t
		own.Origin, own.ByHost = scheme+"://"+originHost(r, host, scheme), true
		t = &own
	}
	if l := labelOf(r); l != nil {
		l.site, l.ofTenant = t.ID, true
	}
	w, r = inTenantRequest(w, r, t)
	return w, r, true
}

// originHost is the host of the origin of a tenant that names none: the name
// it was looked up by. A port is the client's own word, and would be in every
// link and in the key of every copy, so it is left out - but under borgo dev,
// and on this machine when it is the one the request arrived on.
func originHost(r *http.Request, host, scheme string) string {
	written := host
	if strings.Contains(host, ":") {
		written = "[" + host + "]"
	}
	_, port, err := net.SplitHostPort(r.Host)
	if err != nil || port == "" || port == "443" && scheme == "https" || port == "80" && scheme == "http" {
		return written
	}
	if dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); dev {
		return written + ":" + port
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		if at, ok := r.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr); ok && strconv.Itoa(at.Port) == port {
			return written + ":" + port
		}
	}
	return written
}

func refuseTenant(w http.ResponseWriter, r *http.Request, err error) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	if errors.Is(err, ErrNoTenant) {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprintln(w, "nothing is served under that name")
		return
	}
	if r.Context().Err() != nil {
		w.WriteHeader(statusClientClosed)
		return
	}
	h.Set("Retry-After", "2")
	w.WriteHeader(http.StatusServiceUnavailable)
	fmt.Fprintln(w, "it could not be found out whose this name is: retry in a moment")
}

// inTenantRequest is the request and its answer as t's: the context for
// whatever reads the request, the writer for SetSession, which is given no
// request
func inTenantRequest(w http.ResponseWriter, r *http.Request, t *tenant.T) (http.ResponseWriter, *http.Request) {
	r = r.WithContext(tenant.With(r.Context(), t))
	if s, ok := w.(*statusWriter); ok {
		s.tenant = t
		return w, r
	}
	return &statusWriter{ResponseWriter: w, tenant: t}, r
}

// writerTenant is the tenant an answer is for, through whatever wraps it
func writerTenant(w http.ResponseWriter) *tenant.T {
	for w != nil {
		if held, ok := w.(tenant.Writer); ok {
			if t := held.BorgoTenant(); t != nil {
				return t
			}
		}
		under, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return nil
		}
		w = under.Unwrap()
	}
	return nil
}

func (s *statusWriter) BorgoTenant() *tenant.T { return s.tenant }

// the tenants of the pages being answered, by the name stated for each
var openTenants sync.Map // name -> *tenant.T

type openTenantKey struct{}

// openTenant names the tenant of a page for as long as it is answered
func openTenant(r *http.Request) (*http.Request, func()) {
	t := tenant.From(r.Context())
	if t == nil {
		return r, func() {}
	}
	name := mintNonce()
	openTenants.Store(name, t)
	return r.WithContext(context.WithValue(r.Context(), openTenantKey{}, name)), func() { openTenants.Delete(name) }
}

// stateTenant writes the header for the render service, or takes a client's off
func stateTenant(ctx context.Context, h http.Header) {
	h.Del(tenantHeader)
	t := tenant.From(ctx)
	name, _ := ctx.Value(openTenantKey{}).(string)
	if t == nil || name == "" {
		return
	}
	said, err := json.Marshal(struct {
		ID     string          `json:"id"`
		Origin string          `json:"origin"`
		Data   json.RawMessage `json:"data"`
		Theme  [][2]string     `json:"theme,omitempty"`
	}{t.ID, t.Origin, t.PublicJSON, t.Theme})
	if err == nil {
		h.Set(tenantHeader, name+"."+base64.RawURLEncoding.EncodeToString(said))
	}
}

// statedTenant is the internal listener's: a call of a page is for the page's
// tenant, held under the name the call states. False for an /api call that
// states none while the app has tenants: the app's own fetch, or a page that
// has ended. It is answered here, and never as everybody's.
func statedTenant(w http.ResponseWriter, r *http.Request) (http.ResponseWriter, *http.Request, bool) {
	stated := r.Header.Get(tenantHeader)
	r.Header.Del(tenantHeader)
	if tenants.Load() == nil {
		return w, r, true
	}
	name, _, _ := strings.Cut(stated, ".")
	if held, ok := openTenants.Load(name); ok {
		w, r = inTenantRequest(w, r, held.(*tenant.T))
		return w, r, true
	}
	if !inProcess(r.URL.Path) {
		return w, r, true
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusMisdirectedRequest, map[string]string{"error": "the call names no tenant: call the api with the api of the loader, the action or the component's context, while its page is being answered"})
	return w, r, false
}

// tenantsAtBoot is what Serve refuses of an app with tenants
func tenantsAtBoot(sites *siteTable) error {
	ttl, err := envDuration(tenantTTLEnv, defaultTenantTTL)
	if err != nil {
		return err
	}
	key := os.Getenv(tenantAskKeyEnv)
	l := tenants.Load()
	if l == nil {
		if key != "" {
			return fmt.Errorf("borgo: %s is set, and the app has no //borgo:tenant to ask: unset it", tenantAskKeyEnv)
		}
		return nil
	}
	if ttl <= 0 {
		return fmt.Errorf("borgo: %s is %s: an answer is kept for a moment, or every request of every tenant is a question to the app's store", tenantTTLEnv, ttl)
	}
	if key != "" && len(key) < internalKeyMinLen {
		return fmt.Errorf("borgo: %s is %d bytes, and a key is at least %d (openssl rand -base64 48)", tenantAskKeyEnv, len(key), internalKeyMinLen)
	}
	if sites != nil {
		return errors.New("borgo: the app has sites.ts and a function under //borgo:tenant, two answers to whose a host name is: sites.ts is for the few sites the developer writes, //borgo:tenant for the customers that come and go. Keep one; the product's own names can be a tenant the function answers")
	}
	l.mu.Lock()
	l.ttl = ttl
	l.mu.Unlock()
	return nil
}

// --- what the app reads --------------------------------------------------------

// TenantOf is the tenant a request is for, as the front decided it from the
// request's Host; a handler a loader calls has the tenant of the loader's
// page. False in an app without //borgo:tenant.
//
//	t, _ := borgo.TenantOf(r)
//	rows, err := db.QueryContext(r.Context(), `select ... where tenant_id = $1`, t.ID)
func TenantOf(r *http.Request) (TenantInfo, bool) { return TenantFrom(r.Context()) }

// TenantFrom is TenantOf from a context: a request's, a job's, or one InTenant
// made. False where there is none, and across tenants.
func TenantFrom(ctx context.Context) (TenantInfo, bool) {
	t := tenant.From(ctx)
	if t == nil {
		return TenantInfo{}, false
	}
	return TenantInfo{ID: t.ID, Origin: t.Origin, MailFrom: t.MailFrom}, true
}

// TenantConfig is the Public configuration of the tenant of ctx, of the type
// the function under //borgo:tenant gives it. False with no tenant and for
// another type.
func TenantConfig[Public any](ctx context.Context) (Public, bool) {
	var none Public
	if t := tenant.From(ctx); t != nil {
		if v, ok := t.Public.(Public); ok {
			return v, true
		}
	}
	return none, false
}

// TenantSecrets is TenantConfig for the Private configuration, which is read
// in Go and nowhere else.
func TenantSecrets[Private any](ctx context.Context) (Private, bool) {
	var none Private
	if t := tenant.From(ctx); t != nil {
		if v, ok := t.Private.(Private); ok {
			return v, true
		}
	}
	return none, false
}

// InTenant is ctx for work on behalf of one tenant, where no request says
// which: a cron that goes through the customers, a command, an operator's
// handler. The tenant is looked up with the function under
// //borgo:tenant-by-id, and one the app no longer has is ErrNoTenant; an app
// without that function gets an error.
func InTenant(ctx context.Context, id string) (context.Context, error) {
	if !tenant.On() {
		return nil, errors.New("borgo.InTenant: the app has no function under //borgo:tenant")
	}
	if why := tenant.Refusal(id); why != "" {
		return nil, fmt.Errorf("borgo.InTenant: %s is no tenant's ID: it %s", jsQuote(logText(id, 80)), why)
	}
	return tenant.Resume(ctx, id, tenant.Finder())
}

// AcrossTenants is ctx for work that is of no one tenant on purpose: the
// operator's list of every job, a tag dropped for everybody. why is for
// whoever reads the code, and is required. It gives nothing in an app without
// tenants, and takes nothing away.
func AcrossTenants(ctx context.Context, why string) context.Context {
	if strings.TrimSpace(why) == "" {
		panic("borgo.AcrossTenants: say why the work is across tenants")
	}
	return tenant.Across(ctx, why)
}

// --- forgetting ----------------------------------------------------------------

type tenantFanOutFunc func(message json.RawMessage) error

var tenantFanOut atomic.Pointer[tenantFanOutFunc]

// FanOutTenants sets where ForgetTenant tells the other instances, as FanOut
// does for events; the listening end calls DeliverTenants. Called before Serve.
func FanOutTenants(send func(message json.RawMessage) error) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.FanOutTenants: called after borgo.Serve: call it in init() or before calling Serve")
	}
	if send == nil {
		tenantFanOut.Store(nil)
	} else {
		f := tenantFanOutFunc(send)
		tenantFanOut.Store(&f)
	}
	recordOwner("tenant fan-out", "FanOutTenants", "")
}

type tenantMessage struct {
	V      int      `json:"v"`
	Forget []string `json:"forget"`
}

// DeliverTenants is what the listening end of FanOutTenants calls with what
// the bus brought.
func DeliverTenants(message json.RawMessage) error {
	var m tenantMessage
	if json.Unmarshal(message, &m) != nil || m.V != 1 || len(m.Forget) == 0 {
		return errors.New("borgo.DeliverTenants: not a message borgo.FanOutTenants handed on")
	}
	for _, name := range m.Forget {
		forgetTenantHere(name)
	}
	return nil
}

// ForgetTenant drops what is remembered of a tenant, by its ID, or of one host
// name: the next request asks //borgo:tenant again. Called once the change is
// stored - a customer suspended, a domain moved, a configuration edited. For a
// domain that moves from A to B, name the domain, or both ids.
//
// With an ID it drops the tenant's cached pages too, here and at the CDN, and
// closes its websockets and its event streams - those opened under the name,
// for a host - which come back and are judged afresh. The error is
// the bus's (FanOutTenants), and what was forgotten here stays so; without a
// bus the other instances learn within BORGO_TENANT_TTL.
func ForgetTenant(idsOrHosts ...string) error {
	if !tenant.On() {
		return errors.New("borgo.ForgetTenant: the app has no function under //borgo:tenant")
	}
	names := make([]string, 0, len(idsOrHosts))
	for _, name := range idsOrHosts {
		if tenant.Refusal(name) != "" {
			host := tenantHost(name)
			if host == "" {
				return fmt.Errorf("borgo.ForgetTenant: %s is neither a tenant's ID nor a host name", jsQuote(logText(name, 80)))
			}
			name = host
		}
		names = append(names, name)
	}
	for _, name := range names {
		forgetTenantHere(name)
		if tenant.Refusal(name) == "" {
			emitPurge(purgeKindTag, tenantTag(name))
		}
	}
	if send := tenantFanOut.Load(); send != nil && len(names) > 0 {
		message, _ := json.Marshal(tenantMessage{V: 1, Forget: names})
		if err := (*send)(message); err != nil {
			return fmt.Errorf("borgo.ForgetTenant: forgotten in this process, and borgo.FanOutTenants could not tell the other instances: %w", err)
		}
	}
	return nil
}

func forgetTenantHere(name string) {
	if l := tenants.Load(); l != nil {
		l.forget(name)
	}
	defer endForgotten(name, ageTenant(name))
	if tenant.Refusal(name) != "" {
		return
	}
	purges.note(name, "")
	if i := localIsr(); i != nil {
		i.invalidateTag(tenantTag(name))
	}
}

// --- the page cache --------------------------------------------------------------

// tenantTag is the tag of every shared answer of a tenant; everyTenantTag is
// on those of all of them, for a purge across tenants
func tenantTag(id string) string { return strings.TrimSuffix(tenant.ScopeOf(id), "/") }

const everyTenantTag = "tenant:*"

// tenantTags is a page's tags as the tenant's own. The two that a purge of a
// path or of the tenant goes by come first: a header with no room for all
// leaves out the last
func tenantTags(t *tenant.T, tags []string) []string {
	out := make([]string, 0, len(tags)+2)
	out = append(out, tenantTag(t.ID), everyTenantTag)
	for _, tag := range tags {
		out = append(out, tenant.ScopeOf(t.ID)+tag)
	}
	return out
}

// tenantPolicy is a page's policy with the tenant's tags in place of its own,
// made once for each answer of the lookup
func tenantPolicy(t *tenant.T, policy *isrPolicy) *isrPolicy {
	memo, _ := t.Memo.(*tenantMemo)
	if memo == nil {
		own := *policy
		own.tags = tenantTags(t, policy.tags)
		return &own
	}
	memo.mu.Lock()
	defer memo.mu.Unlock()
	if own := memo.policies[policy]; own != nil {
		return own
	}
	own := *policy
	own.tags = tenantTags(t, policy.tags)
	if memo.policies == nil {
		memo.policies = map[*isrPolicy]*isrPolicy{}
	}
	memo.policies[policy] = &own
	return &own
}

// tenantKeyHost is the first half of a cached page's key: the tenant, and the
// name it was asked under when the tenant names no origin of its own, since
// the copy then holds that name
func tenantKeyHost(t *tenant.T, anyHost bool) string {
	if t.ByHost && !anyHost {
		return tenant.ScopeOf(t.ID) + t.Origin
	}
	return tenant.ScopeOf(t.ID)
}

// tenantPurgeReaches: in an app with tenants every invalidation reaches the
// cdn as a tag, so it is the tag's template that lets it keep a page
func tenantPurgeReaches(bool) bool {
	k := purgeCovered.Load()
	return k != nil && k.tag
}

// noTenantNamed is the error of a call that has no context, in an app with
// tenants, nil in any other
func noTenantNamed(call, instead string) error {
	if !tenant.On() {
		return nil
	}
	return fmt.Errorf("borgo.%s: this app has tenants, and the call names none: use borgo.%s, with the request's context, borgo.InTenant's or borgo.AcrossTenants'", call, instead)
}

// RevalidateIn is Revalidate for the tenant of ctx, whose copies it drops and
// nobody else's; with AcrossTenants, everybody's. In an app without tenants it
// is Revalidate.
func RevalidateIn(ctx context.Context, path string) error {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return err
	}
	if scope == "" {
		return Revalidate(path)
	}
	if !strings.HasPrefix(path, "/") {
		return fmt.Errorf("borgo.RevalidateIn: %q is not a path: a page is named as it is requested, starting with /", path)
	}
	tag, of := everyTenantTag, ""
	if t := tenant.From(ctx); t != nil {
		tag, of = tenantTag(t.ID), t.ID
	} else {
		scope = ""
	}
	if revalidatePath(path) == "/*" {
		purges.note(of, "")
	}
	if i := localIsr(); i != nil {
		i.invalidatePathOf(scope, path)
	}
	emitPurge(purgeKindTag, tag)
	return nil
}

// RevalidateTagIn is RevalidateTag for the tenant of ctx, and with
// AcrossTenants for every tenant. In an app without tenants it is
// RevalidateTag.
func RevalidateTagIn(ctx context.Context, tag string) error {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return err
	}
	if scope == "" {
		return RevalidateTag(tag)
	}
	if tag = normalizeTag(tag); tag == "" {
		return fmt.Errorf("borgo.RevalidateTagIn: an empty tag names no pages")
	}
	if t := tenant.From(ctx); t != nil {
		purges.note(t.ID, tag)
		if i := localIsr(); i != nil {
			i.invalidateTag(scope + tag)
		}
		emitPurge(purgeKindTag, scope+tag)
		return nil
	}
	purges.note("", tag)
	if i := localIsr(); i != nil {
		for _, of := range i.tagsOfTenants(tag) {
			i.invalidateTag(of)
		}
	}
	emitPurge(purgeKindTag, everyTenantTag)
	return nil
}

// --- the proxy that issues certificates --------------------------------------------

const tenantAskPath = "/_tenant/ask"

// serveTenantAsk answers a proxy that asks, before it orders a certificate,
// whether a name is one of ours: 200, 404, or 503 when it could not be
// decided. To anybody without the key it is an address nothing is at, whatever
// the name, so it tells nobody who the customers are
func serveTenantAsk(w http.ResponseWriter, r *http.Request, trusted []*net.IPNet) bool {
	if r.URL.Path != tenantAskPath || tenants.Load() == nil {
		return false
	}
	setKind(r, kindMonitor)
	key := os.Getenv(tenantAskKeyEnv)
	q, err := url.ParseQuery(r.URL.RawQuery)
	// in the address of the proxy's setting before the host, http://ask:KEY@...,
	// it comes as a header and is in no request line; ?key= is for a proxy that
	// cannot say it so
	said := q.Get("key")
	if _, password, ok := r.BasicAuth(); ok && said == "" {
		said = password
	}
	if key == "" || err != nil || !keysEqual(said, key) || !peerTrusted(r.RemoteAddr, trusted) || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		refuseTenant(w, r, ErrNoTenant)
		return true
	}
	host := tenantHost(q.Get("domain"))
	if host == "" || net.ParseIP(host) != nil {
		refuseTenant(w, r, ErrNoTenant)
		return true
	}
	if _, err := tenants.Load().resolve(r.Context(), host, tenantAskClient); err != nil {
		refuseTenant(w, r, err)
		return true
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	return true
}
