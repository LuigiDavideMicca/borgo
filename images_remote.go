package borgo

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// A picture of another site, for /_image: fetched by the front from an
// address images.ts lists and from no other, decoded, drawn again at a width
// of the list and answered as the front's own encoding of it. The bytes the
// other site sent never leave as they came, and neither does anything else it
// said: no header of its answer reaches the visitor.
//
// What stands between a visitor's query and a request made from inside the
// server's network:
//
//   - the address is one images.ts allows - scheme, host, port and the start
//     of the path - spelled in the one way parseRemoteSrc takes, so there is
//     no second spelling to slip past the list or to fill a cache with;
//   - the name is resolved here, every address it answers with is checked,
//     and the connection is made to the address that was checked - never to
//     the name again, which could answer differently a moment later;
//   - a redirect is a new address and goes through all of the above, three
//     times at most;
//   - the answer is read up to a size, within a time, and is a picture this
//     server decodes or is refused before a pixel is decoded.

const (
	// redirects followed for one picture
	maxRemoteRedirects = 3
	// fetches at once from one host, and those waiting behind them
	remoteHostFetches = 4
	remoteHostQueue   = 16
	// fetches at once in all
	remoteFetches = 16
	// how long a fetch that failed is not tried again
	remoteFailureFor = 30 * time.Second
	// how long a picture that was fetched once is kept current when the
	// other site stops answering
	remoteStaleFor = time.Minute
	// what is remembered: pictures fetched, addresses that failed, hosts
	maxRemoteRecords  = 4096
	maxRemoteFailures = 1024
	maxRemoteHosts    = 256
)

// remotePattern is one line of images.ts's runtime.remote: where a picture
// may be fetched from
type remotePattern struct {
	// "https", or "http" when images.ts says so in as many letters
	Protocol string `json:"protocol"`
	// a name, an address, or "*.example.com" for every name under one
	Hostname string `json:"hostname"`
	// 0 is the protocol's own
	Port int `json:"port"`
	// the start of the path: "/" for any
	Pathname string `json:"pathname"`
	// whether the address may carry a query
	Query bool `json:"query"`
}

// imageRemoteSettings is the remote part of .borgo/images.json
type imageRemoteSettings struct {
	Patterns []remotePattern `json:"patterns"`
	// the most bytes a picture of another site may be
	MaxBytes int64 `json:"maxBytes"`
	// seconds one fetch may take, redirects included
	Timeout int `json:"timeout"`
	// seconds a fetched picture is taken as current before it is asked for again
	Revalidate int `json:"revalidate"`
}

func (s *imageRemoteSettings) check(file string) error {
	if len(s.Patterns) == 0 || len(s.Patterns) > 64 {
		return fmt.Errorf("borgo: %s: remote lists %d addresses, and takes 1 to 64 - run borgo build again", file, len(s.Patterns))
	}
	if s.MaxBytes < 1024 || s.MaxBytes > maxImageSourceBytes || s.Timeout < 1 || s.Timeout > 60 || s.Revalidate < 0 || s.Revalidate > 31_536_000 {
		return fmt.Errorf("borgo: %s: the remote settings are out of range - run borgo build again", file)
	}
	for _, p := range s.Patterns {
		host := strings.TrimPrefix(p.Hostname, "*.")
		if (p.Protocol != "https" && p.Protocol != "http") || !validRemoteHost(host) || p.Port < 0 || p.Port > 65535 ||
			!strings.HasPrefix(p.Pathname, "/") || !validRemotePath(p.Pathname) {
			return fmt.Errorf("borgo: %s: remote names %s://%s%s, which is no address the build writes - run borgo build again", file, p.Protocol, p.Hostname, p.Pathname)
		}
		// "*.com" would be every site there is
		if strings.HasPrefix(p.Hostname, "*.") && (!strings.Contains(host, ".") || isIPLiteral(host)) {
			return fmt.Errorf("borgo: %s: remote names %s, which is wider than one site's names - run borgo build again", file, p.Hostname)
		}
	}
	return nil
}

// remoteURL is an address parseRemoteSrc took
type remoteURL struct {
	scheme, host string
	port         int // 0 for the scheme's own
	path, query  string
	hasQuery     bool
}

func (u remoteURL) String() string {
	s := u.scheme + "://" + u.hostport() + u.path
	if u.hasQuery {
		s += "?" + u.query
	}
	return s
}

func (u remoteURL) hostport() string {
	h := u.host
	if strings.Contains(h, ":") {
		h = "[" + h + "]"
	}
	if u.port != 0 {
		h += ":" + strconv.Itoa(u.port)
	}
	return h
}

// forLog is the address without its query, which may be a signature
func (u remoteURL) forLog() string { return u.scheme + "://" + u.hostport() + u.path }

func isIPLiteral(host string) bool {
	_, err := netip.ParseAddr(host)
	return err == nil
}

// validRemoteHost is a host spelled the one way it is taken: an address as
// netip writes it, or a name in lower case - letters, digits and hyphens in
// labels, the last label not a number, so that "127.1" and "0x7f.0.0.1", which
// some resolvers read as addresses, are no names
func validRemoteHost(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		// an ipv4 address inside an ipv6 one has two spellings, and is an
		// address of the list above either way
		return addr.Zone() == "" && !addr.Is4In6() && addr.String() == host
	}
	if host == "localhost" {
		return true
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return false
	}
	for _, l := range labels {
		if l == "" || len(l) > 63 || l[0] == '-' || l[len(l)-1] == '-' {
			return false
		}
		for i := 0; i < len(l); i++ {
			c := l[i]
			if !(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c != '-' {
				return false
			}
		}
	}
	last := labels[len(labels)-1]
	letter := false
	for i := 0; i < len(last); i++ {
		if last[i] >= 'a' && last[i] <= 'z' {
			letter = true
		}
	}
	return letter
}

// validRemotePath is a path or a query spelled the one way it is taken: the
// characters a URL writes as themselves, a percent sign only before two
// upper-case hex digits, and behind one never a character that is written as
// itself, a slash, a backslash or a control character - so a path has one
// spelling, and none that another server would read as a different path
func validRemotePath(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case strings.IndexByte("-._~!$&'()*+,;=:@/?", c) >= 0:
		case c == '%':
			if i+2 >= len(s) {
				return false
			}
			hi, lo := unhexUpper(s[i+1]), unhexUpper(s[i+2])
			if hi < 0 || lo < 0 {
				return false
			}
			b := byte(hi<<4 | lo)
			if b < 0x20 || b == 0x7f || b == '/' || b == '\\' || b == '.' || b == '-' || b == '_' || b == '~' ||
				(b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') {
				return false
			}
			i += 2
		default:
			return false
		}
	}
	return true
}

func unhexUpper(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

var errRemoteSpelling = errors.New("not an address of a picture as it is written")

// parseRemoteSrc reads the address of a picture of another site, and takes it
// only in one spelling: scheme and host in lower case, no user, no fragment,
// the port left out when it is the scheme's own, no "." or ".." segment
func parseRemoteSrc(src string) (remoteURL, error) {
	var u remoteURL
	rest, ok := strings.CutPrefix(src, "https://")
	u.scheme = "https"
	if !ok {
		if rest, ok = strings.CutPrefix(src, "http://"); !ok {
			return u, errRemoteSpelling
		}
		u.scheme = "http"
	}
	slash := strings.IndexByte(rest, '/')
	if slash <= 0 {
		// "https://host" has no path: its one spelling is "https://host/"
		return u, errRemoteSpelling
	}
	authority, tail := rest[:slash], rest[slash:]
	if strings.ContainsAny(authority, "@?#\\ ") {
		return u, errRemoteSpelling
	}
	host, port := authority, ""
	if strings.HasPrefix(authority, "[") {
		end := strings.IndexByte(authority, ']')
		if end < 0 {
			return u, errRemoteSpelling
		}
		host, port = authority[1:end], authority[end+1:]
		if !strings.Contains(host, ":") {
			return u, errRemoteSpelling
		}
		if port != "" {
			if port[0] != ':' {
				return u, errRemoteSpelling
			}
			port = port[1:]
			if port == "" {
				return u, errRemoteSpelling
			}
		}
	} else if i := strings.IndexByte(authority, ':'); i >= 0 {
		host, port = authority[:i], authority[i+1:]
		if port == "" || strings.Contains(host, ":") {
			return u, errRemoteSpelling
		}
	}
	if !validRemoteHost(host) {
		return u, errRemoteSpelling
	}
	u.host = host
	if port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || strconv.Itoa(n) != port || n < 1 || n > 65535 {
			return u, errRemoteSpelling
		}
		if (u.scheme == "https" && n == 443) || (u.scheme == "http" && n == 80) {
			return u, errRemoteSpelling
		}
		u.port = n
	}
	if strings.ContainsRune(tail, '#') {
		return u, errRemoteSpelling
	}
	u.path = tail
	if q := strings.IndexByte(tail, '?'); q >= 0 {
		u.path, u.query, u.hasQuery = tail[:q], tail[q+1:], true
	}
	if !validRemotePath(u.path) || strings.Contains(u.path, "?") || !validRemotePath(u.query) {
		return u, errRemoteSpelling
	}
	for _, seg := range strings.Split(u.path[1:], "/") {
		if seg == "." || seg == ".." {
			return u, errRemoteSpelling
		}
	}
	return u, nil
}

// matches is whether u is an address p allows
func (p remotePattern) matches(u remoteURL) bool {
	if p.Protocol != u.scheme || p.Port != u.port {
		return false
	}
	if suffix, wild := strings.CutPrefix(p.Hostname, "*."); wild {
		// every name under suffix, and never suffix itself: "*.example.com"
		// is not "example.com", and not "evilexample.com"
		if isIPLiteral(u.host) || !strings.HasSuffix(u.host, "."+suffix) || len(u.host) == len(suffix)+1 {
			return false
		}
	} else if p.Hostname != u.host {
		return false
	}
	if u.hasQuery && !p.Query {
		return false
	}
	if strings.HasSuffix(p.Pathname, "/") {
		return strings.HasPrefix(u.path, p.Pathname)
	}
	// "/media" is "/media" and what lies under it, not "/media-private"
	return u.path == p.Pathname || strings.HasPrefix(u.path, p.Pathname+"/")
}

// remoteBlocked are the addresses no picture is fetched from, whatever name
// led to them: this machine, the network it stands in, and the ranges that
// are another way of writing those
var remoteBlocked = func() []netip.Prefix {
	var out []netip.Prefix
	for _, p := range []string{
		"0.0.0.0/8",          // this network
		"10.0.0.0/8",         // private
		"100.64.0.0/10",      // carrier-grade nat
		"127.0.0.0/8",        // loopback
		"169.254.0.0/16",     // link-local, the metadata service of a cloud among them
		"172.16.0.0/12",      // private
		"192.0.0.0/24",       // protocol assignments
		"192.0.2.0/24",       // documentation
		"192.88.99.0/24",     // 6to4 relays
		"192.168.0.0/16",     // private
		"198.18.0.0/15",      // benchmarking
		"198.51.100.0/24",    // documentation
		"203.0.113.0/24",     // documentation
		"224.0.0.0/4",        // multicast
		"240.0.0.0/4",        // reserved, broadcast
		"::/128",             // unspecified
		"::1/128",            // loopback
		"::ffff:0:0/96",      // ipv4-mapped: unmapped before it is looked up, refused if it is not
		"64:ff9b::/96",       // nat64: an ipv4 address in other clothes
		"64:ff9b:1::/48",     // local nat64
		"100::/64",           // discard
		"2001::/23",          // protocol assignments, teredo among them
		"2001:db8::/32",      // documentation
		"2002::/16",          // 6to4: an ipv4 address in other clothes
		"fc00::/7",           // unique local, the metadata service of a cloud among them
		"fe80::/10",          // link-local
		"fec0::/10",          // site-local
		"ff00::/8",           // multicast
	} {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}()

// remoteAddrAllowed is whether a picture may be fetched from addr
func remoteAddrAllowed(addr netip.Addr) bool {
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	// ::ffff:127.0.0.1 is 127.0.0.1
	addr = addr.Unmap()
	for _, p := range remoteBlocked {
		if p.Contains(addr) {
			return false
		}
	}
	return addr.IsGlobalUnicast()
}

// remoteError is a picture of another site that was not had: the status the
// visitor is answered, in a few words, and why, for the log alone
type remoteError struct {
	status int
	msg    string
	result string
	reason string
}

func (e *remoteError) Error() string { return e.msg + ": " + e.reason }

func remoteRefused(reason string) *remoteError {
	return &remoteError{http.StatusBadGateway, "the picture could not be fetched", "refused", reason}
}

// remoteRecord is a picture that was fetched: what its bytes hash to, and
// until when that is believed without asking
type remoteRecord struct {
	version string
	etag    string
	fetched time.Time
	fresh   time.Time
}

type remoteFailure struct {
	err   error
	until time.Time
}

type remoteFlight struct {
	done chan struct{}
	rec  *remoteRecord
	data []byte
	err  error
}

type remoteGate struct {
	slots   chan struct{}
	waiting atomic.Int32
	used    time.Time
}

// remoteImages fetches the pictures of the addresses images.ts lists
type remoteImages struct {
	settings imageRemoteSettings
	maxPixels int64
	cache     *imageCache
	client    *http.Client
	// dev is borgo dev: the one place a pattern that names this machine is
	// honoured, for a cms on the developer's own
	dev bool
	// the resolver, and what may be fetched from an address a host resolved
	// to: the tests' to replace
	lookup    func(ctx context.Context, host string) ([]netip.Addr, error)
	allowAddr func(host string, addr netip.Addr) bool
	now       func() time.Time

	all chan struct{}

	mu       sync.Mutex
	records  map[string]*remoteRecord
	failures map[string]remoteFailure
	flights  map[string]*remoteFlight
	gates    map[string]*remoteGate
}

// counted on /metrics: how the fetches of pictures of other sites ended, and
// the bytes they brought
var (
	remoteFetchResults = [...]string{"ok", "not_modified", "refused", "not_found", "failed", "too_large", "not_image", "timeout", "busy"}
	remoteFetchCounts  [len(remoteFetchResults)]atomic.Int64
	remoteFetchBytes   atomic.Int64
)

func countRemoteFetch(result string) {
	for i, name := range remoteFetchResults {
		if name == result {
			remoteFetchCounts[i].Add(1)
			return
		}
	}
}

// renderRemoteImageMetrics is the series of the remote fetches, written only
// once one was made: an app without remote images has no such lines
func renderRemoteImageMetrics(b *strings.Builder) {
	var total int64
	for i := range remoteFetchCounts {
		total += remoteFetchCounts[i].Load()
	}
	if total == 0 {
		return
	}
	b.WriteString("# HELP borgo_image_remote_fetches_total fetches of pictures of other sites by /_image, by how they ended\n# TYPE borgo_image_remote_fetches_total counter\n")
	for i, name := range remoteFetchResults {
		fmt.Fprintf(b, "borgo_image_remote_fetches_total{result=%q} %d\n", name, remoteFetchCounts[i].Load())
	}
	fmt.Fprintf(b, "# HELP borgo_image_remote_bytes_total bytes of pictures fetched from other sites by /_image\n# TYPE borgo_image_remote_bytes_total counter\nborgo_image_remote_bytes_total %d\n", remoteFetchBytes.Load())
}

func newRemoteImages(settings imageRemoteSettings, maxPixels int64, cache *imageCache) *remoteImages {
	r := &remoteImages{
		settings:  settings,
		maxPixels: maxPixels,
		cache:     cache,
		now:       time.Now,
		all:       make(chan struct{}, remoteFetches),
		records:   map[string]*remoteRecord{},
		failures:  map[string]remoteFailure{},
		flights:   map[string]*remoteFlight{},
		gates:     map[string]*remoteGate{},
	}
	r.lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	r.allowAddr = r.addrAllowed
	transport := &http.Transport{
		// no proxy of the environment: a proxy would be handed the name, and
		// the check of the address made here would be of the proxy's
		Proxy:                  nil,
		DialContext:            r.dial,
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  time.Duration(settings.Timeout) * time.Second,
		MaxResponseHeaderBytes: 64 << 10,
		MaxIdleConns:           32,
		MaxIdleConnsPerHost:    2,
		MaxConnsPerHost:        remoteHostFetches,
		IdleConnTimeout:        30 * time.Second,
		// asked for as it is: a compressed answer is a size nobody stated
		DisableCompression: true,
	}
	r.client = &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRemoteRedirects {
				return remoteRefused(fmt.Sprintf("more than %d redirects", maxRemoteRedirects))
			}
			// a redirect is a new address: it is on the list, in the one
			// spelling, or it is not followed
			u, err := parseRemoteSrc(req.URL.String())
			if err != nil || !r.allowed(u) {
				return remoteRefused("redirected to an address images.ts does not list: " + req.URL.Scheme + "://" + req.URL.Host)
			}
			// nothing of the first request travels on but what every fetch sends
			req.Header = remoteRequestHeader("")
			return nil
		},
	}
	return r
}

// allowed is whether images.ts lists u. A pattern that names this machine is
// one only under borgo dev
func (r *remoteImages) allowed(u remoteURL) bool {
	for _, p := range r.settings.Patterns {
		if p.matches(u) {
			if remoteLoopbackHost(p.Hostname) && !r.dev {
				continue
			}
			return true
		}
	}
	return false
}

func remoteLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.Unmap().IsLoopback()
}

// addrAllowed is whether a picture of host may be fetched from addr: a
// public address, or under borgo dev this machine's own for a host that is
// written as this machine
func (r *remoteImages) addrAllowed(host string, addr netip.Addr) bool {
	if remoteAddrAllowed(addr) {
		return true
	}
	return r.dev && remoteLoopbackHost(host) && addr.Unmap().IsLoopback()
}

// dial connects to the host of a fetch: the name is resolved here, every
// address it has is checked, and the connection goes to one that was - by
// its number, so that no second answer of the resolver is ever used
func (r *remoteImages) dial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, remoteRefused("no host and port in " + address)
	}
	var addrs []netip.Addr
	if literal, err := netip.ParseAddr(host); err == nil {
		addrs = []netip.Addr{literal}
	} else {
		addrs, err = r.lookup(ctx, host)
		if err != nil {
			return nil, &remoteError{http.StatusBadGateway, "the picture could not be fetched", "failed", "resolving " + host + ": " + err.Error()}
		}
	}
	if len(addrs) == 0 {
		return nil, &remoteError{http.StatusBadGateway, "the picture could not be fetched", "failed", host + " has no address"}
	}
	// one address that is not allowed refuses the name: a name that answers
	// with a public address and a private one is not asked which it meant
	for _, a := range addrs {
		if !r.allowAddr(host, a) {
			return nil, remoteRefused(host + " resolves to " + a.String() + ", which is not an address pictures are fetched from")
		}
	}
	var last error
	for _, a := range addrs {
		a := a.Unmap()
		dialer := &net.Dialer{
			Timeout: 5 * time.Second,
			// the last word: the socket itself is refused an address other
			// than the one that was checked
			Control: func(_, to string, _ syscall.RawConn) error {
				ap, err := netip.ParseAddrPort(to)
				if err != nil || ap.Addr().Unmap() != a || !r.allowAddr(host, ap.Addr()) {
					return remoteRefused("the connection was to " + to + ", not to the address that was checked")
				}
				return nil
			},
		}
		conn, err := dialer.DialContext(ctx, "tcp", netip.AddrPortFrom(a, mustPort(port)).String())
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, last
}

func mustPort(port string) uint16 {
	n, _ := strconv.ParseUint(port, 10, 16)
	return uint16(n)
}

// remoteRequestHeader is everything a fetch says of itself: nothing of the
// visitor who asked - no cookie, no address, no credentials
func remoteRequestHeader(etag string) http.Header {
	h := http.Header{}
	h.Set("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif")
	h.Set("Accept-Encoding", "identity")
	h.Set("User-Agent", "borgo-image/"+Version)
	if etag != "" {
		h.Set("If-None-Match", etag)
	}
	return h
}

// gate is the host's turnstile
func (r *remoteImages) gate(host string) *remoteGate {
	r.mu.Lock()
	defer r.mu.Unlock()
	g := r.gates[host]
	if g == nil {
		if len(r.gates) >= maxRemoteHosts {
			// the one longest unused that nobody stands at
			var oldest string
			for name, other := range r.gates {
				if len(other.slots) == 0 && other.waiting.Load() == 0 && (oldest == "" || other.used.Before(r.gates[oldest].used)) {
					oldest = name
				}
			}
			delete(r.gates, oldest)
		}
		g = &remoteGate{slots: make(chan struct{}, remoteHostFetches)}
		r.gates[host] = g
	}
	g.used = r.now()
	return g
}

var errRemoteBusy = &remoteError{http.StatusServiceUnavailable, "too many pictures are being fetched: try again", "busy", "the host's queue is full"}

// fetch asks the other site for the picture once, and reads it within the
// limits. notModified is the site saying the picture it was asked about by
// etag is still that one
func (r *remoteImages) fetch(ctx context.Context, u remoteURL, etag string) (data []byte, newEtag string, notModified bool, err error) {
	g := r.gate(u.hostport())
	if g.waiting.Add(1) > remoteHostQueue {
		g.waiting.Add(-1)
		return nil, "", false, errRemoteBusy
	}
	select {
	case g.slots <- struct{}{}:
		g.waiting.Add(-1)
	case <-ctx.Done():
		g.waiting.Add(-1)
		return nil, "", false, ctx.Err()
	}
	defer func() { <-g.slots }()
	select {
	case r.all <- struct{}{}:
	case <-ctx.Done():
		return nil, "", false, ctx.Err()
	}
	defer func() { <-r.all }()

	ctx, cancel := context.WithTimeout(ctx, time.Duration(r.settings.Timeout)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "", false, remoteRefused(err.Error())
	}
	req.Header = remoteRequestHeader(etag)
	res, err := r.client.Do(req)
	if err != nil {
		return nil, "", false, remoteFetchError(ctx, err)
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusNotModified && etag != "":
		return nil, etag, true, nil
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
		return nil, "", false, &remoteError{http.StatusNotFound, "no such picture", "not_found", "the site answered " + strconv.Itoa(res.StatusCode)}
	case res.StatusCode != http.StatusOK:
		return nil, "", false, &remoteError{http.StatusBadGateway, "the picture could not be fetched", "failed", "the site answered " + strconv.Itoa(res.StatusCode)}
	}
	// asked for as it is, and taken only so: a body in another coding is a
	// few bytes that say they are many
	if enc := res.Header.Get("Content-Encoding"); enc != "" && !strings.EqualFold(enc, "identity") {
		return nil, "", false, remoteRefused("the answer is Content-Encoding: " + enc)
	}
	tooLarge := &remoteError{http.StatusRequestEntityTooLarge, "the picture is larger than this server fetches", "too_large", "more than " + strconv.FormatInt(r.settings.MaxBytes, 10) + " bytes"}
	if res.ContentLength > r.settings.MaxBytes {
		return nil, "", false, tooLarge
	}
	data, err = io.ReadAll(io.LimitReader(res.Body, r.settings.MaxBytes+1))
	if err != nil {
		return nil, "", false, remoteFetchError(ctx, err)
	}
	if int64(len(data)) > r.settings.MaxBytes {
		return nil, "", false, tooLarge
	}
	// what it is, is what its bytes are: the type the site states is not asked
	if _, _, err := inspectPicture(data, r.maxPixels, maxImageSide); err != nil {
		if errors.Is(err, errPictureTooBig) {
			return nil, "", false, &remoteError{http.StatusRequestEntityTooLarge, "the picture has more pixels than this server decodes", "too_large", err.Error()}
		}
		return nil, "", false, &remoteError{http.StatusUnsupportedMediaType, "not a picture this server reads", "not_image", "the bytes are no jpeg, png, gif, webp or avif"}
	}
	newEtag = res.Header.Get("ETag")
	if len(newEtag) > 256 || strings.ContainsAny(newEtag, "\r\n") {
		newEtag = ""
	}
	return data, newEtag, false, nil
}

// remoteFetchError names a fetch that did not come back
func remoteFetchError(ctx context.Context, err error) error {
	var re *remoteError
	if errors.As(err, &re) {
		return re
	}
	var timeout interface{ Timeout() bool }
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()) {
		return &remoteError{http.StatusGatewayTimeout, "the picture took too long to fetch", "timeout", err.Error()}
	}
	return &remoteError{http.StatusBadGateway, "the picture could not be fetched", "failed", err.Error()}
}

func remoteVersion(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:12])
}

// source is the picture src names, fetched if it is not had or no longer
// believed: its version is what its bytes hash to, so a picture that changed
// at its address is new files here, and one that did not is the old ones
func (r *remoteImages) source(ctx context.Context, src string, u remoteURL) (imageSource, error) {
	rec, err := r.current(ctx, src, u)
	if err != nil {
		return imageSource{}, err
	}
	tag, name := imageTag(src), "o-"+rec.version
	return imageSource{
		version: rec.version,
		modTime: rec.fetched,
		open: func(ctx context.Context) ([]byte, error) {
			if data, ok := r.cache.read(tag, name, "orig"); ok && remoteVersion(data) == rec.version {
				return data, nil
			}
			// dropped from the disk since: asked for again, whole
			_, data, err := r.refresh(ctx, src, u, true)
			return data, err
		},
	}, nil
}

// current is the record of src that is believed now
func (r *remoteImages) current(ctx context.Context, src string, u remoteURL) (*remoteRecord, error) {
	now := r.now()
	r.mu.Lock()
	if rec := r.records[src]; rec != nil && now.Before(rec.fresh) {
		r.mu.Unlock()
		return rec, nil
	}
	if f, ok := r.failures[src]; ok {
		if now.Before(f.until) {
			r.mu.Unlock()
			return nil, f.err
		}
		delete(r.failures, src)
	}
	r.mu.Unlock()
	rec, _, err := r.refresh(ctx, src, u, false)
	return rec, err
}

// refresh fetches src, once however many ask. whole asks for the bytes
// whatever the site's etag says
func (r *remoteImages) refresh(ctx context.Context, src string, u remoteURL, whole bool) (*remoteRecord, []byte, error) {
	r.mu.Lock()
	if fl := r.flights[src]; fl != nil {
		r.mu.Unlock()
		select {
		case <-fl.done:
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		}
		if fl.err == nil && whole && fl.data == nil {
			// the flight joined was a "still the same": ask again for the bytes
			return r.refresh(ctx, src, u, true)
		}
		return fl.rec, fl.data, fl.err
	}
	fl := &remoteFlight{done: make(chan struct{}), err: errors.New("the fetch did not finish")}
	r.flights[src] = fl
	old := r.records[src]
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.flights, src)
		r.mu.Unlock()
		close(fl.done)
	}()

	etag := ""
	if old != nil && !whole {
		etag = old.etag
	}
	// the fetch is everybody's who waits for it: a visitor who leaves does
	// not fail the others. Bounded by the timeout all the same
	data, newEtag, same, err := r.fetch(context.WithoutCancel(ctx), u, etag)
	now := r.now()
	fresh := now.Add(time.Duration(r.settings.Revalidate) * time.Second)
	switch {
	case err != nil:
		var re *remoteError
		if !errors.As(err, &re) {
			re = &remoteError{http.StatusBadGateway, "the picture could not be fetched", "failed", err.Error()}
		}
		countRemoteFetch(re.result)
		log.Printf("borgo: /_image: fetching %s: %s", u.forLog(), re.reason)
		if old != nil && re.result != "not_found" && re.result != "not_image" && re.result != "too_large" && re.result != "refused" && !whole {
			// the site is not answering: the picture had is kept a while
			// longer rather than lost with it
			r.mu.Lock()
			old.fresh = now.Add(remoteStaleFor)
			r.mu.Unlock()
			fl.rec, fl.err = old, nil
			return old, nil, nil
		}
		r.mu.Lock()
		delete(r.records, src)
		if len(r.failures) >= maxRemoteFailures {
			for k, f := range r.failures {
				if !now.Before(f.until) {
					delete(r.failures, k)
				}
			}
			if len(r.failures) >= maxRemoteFailures {
				clear(r.failures)
			}
		}
		if re.result != "busy" {
			r.failures[src] = remoteFailure{err: re, until: now.Add(remoteFailureFor)}
		}
		r.mu.Unlock()
		fl.err = re
		return nil, nil, re
	case same:
		countRemoteFetch("not_modified")
		r.mu.Lock()
		old.fresh = fresh
		r.mu.Unlock()
		fl.rec, fl.err = old, nil
		return old, nil, nil
	}
	countRemoteFetch("ok")
	remoteFetchBytes.Add(int64(len(data)))
	rec := &remoteRecord{version: remoteVersion(data), etag: newEtag, fetched: now, fresh: fresh}
	if old != nil && old.version == rec.version {
		// the same picture: the time it was first had stays, and with it the
		// Last-Modified its sizes are answered with
		rec.fetched = old.fetched
	}
	if err := r.cache.put(imageTag(src), "o-"+rec.version, "orig", data); err != nil {
		log.Printf("borgo: /_image: keeping %s: %v", u.forLog(), err)
	}
	r.mu.Lock()
	if len(r.records) >= maxRemoteRecords {
		var oldest string
		for k, other := range r.records {
			if oldest == "" || other.fetched.Before(r.records[oldest].fetched) {
				oldest = k
			}
		}
		delete(r.records, oldest)
	}
	r.records[src] = rec
	r.mu.Unlock()
	fl.rec, fl.data, fl.err = rec, data, nil
	return rec, data, nil
}

// forget drops what is believed of src, so the next request asks the site
func (r *remoteImages) forget(src string) {
	r.mu.Lock()
	delete(r.records, src)
	delete(r.failures, src)
	r.mu.Unlock()
}

// keep url imported where only its errors are named
var _ = url.Parse

// announce says, once at boot, what of the list is not honoured here
func (r *remoteImages) announce() {
	if r.dev {
		return
	}
	for _, p := range r.settings.Patterns {
		if remoteLoopbackHost(p.Hostname) {
			log.Printf("borgo: images.ts lists %s://%s among runtime.remote: this machine is fetched from under borgo dev alone, and the line is not honoured here", p.Protocol, p.Hostname)
		}
	}
}
