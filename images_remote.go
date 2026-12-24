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
	// fetches at once in all, and those waiting behind them in all: a list
	// with a wildcard is as many hosts as somebody cares to name
	remoteFetches = 16
	remoteWaiting = 64
	// how long a fetch that failed is not tried again
	remoteFailureFor = 30 * time.Second
	// how long a picture that was fetched once is kept current when the
	// other site stops answering, before it is asked about again - and how
	// long past its revalidate at the very most, counted from the last time
	// the site vouched for it
	remoteStaleFor = time.Minute
	remoteStaleMax = 24 * time.Hour
	// addresses of one host that led nowhere, within the window, before the
	// host's new addresses are fetched one at a time
	remoteHostMisses = 32
	remoteMissWindow = 30 * time.Second
	// fetches made on one visitor's word in a minute, for pictures not had
	// yet, and how many of them may lead nowhere
	remoteClientFetches = 120
	remoteClientMisses  = 30
	remoteClientWindow  = time.Minute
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
	// written by a dev build alone: the patterns that name this machine are
	// honoured, where the process is borgo dev's too. A production build
	// writes no such line, whatever the process is told
	Loopback bool `json:"loopback,omitempty"`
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
			!strings.HasPrefix(p.Pathname, "/") || !validRemotePath(p.Pathname) || dotSegment(p.Pathname) {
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
// itself, a slash, a backslash, a percent sign or a control character - so a
// path has one spelling, and none that another server, decoding once more
// than this one, would read as a different path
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
			if b < 0x20 || b == 0x7f || b == '/' || b == '\\' || b == '%' || b == '.' || b == '-' || b == '_' || b == '~' ||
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
	if dotSegment(u.path) {
		return u, errRemoteSpelling
	}
	return u, nil
}

// dotSegment is whether a path has a segment that some server reads as "."
// or "..": the two themselves, and the two with a parameter behind a
// semicolon, which a servlet container takes off before it walks the path
func dotSegment(path string) bool {
	for _, seg := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		name, _, _ := strings.Cut(seg, ";")
		if name == "." || name == ".." {
			return true
		}
	}
	return false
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
		"168.63.129.16/32",   // the wire server of a cloud, a public number that answers from inside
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
		"::/96",              // unspecified, loopback, and ipv4-compatible: any ipv4 address in other clothes
		"::ffff:0:0/96",      // ipv4-mapped: unmapped before it is looked up, refused if it is not
		"::ffff:0:0:0/96",    // ipv4-translated: an ipv4 address in other clothes
		"64:ff9b::/96",       // nat64: an ipv4 address in other clothes
		"64:ff9b:1::/48",     // local nat64
		"100::/64",           // discard
		"2001::/23",          // protocol assignments, teredo among them
		"2001:db8::/32",      // documentation
		"2002::/16",          // 6to4: an ipv4 address in other clothes
		"3fff::/20",          // documentation
		"5f00::/16",          // segment routing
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
	// the site did not answer, which is not the site saying no: a picture
	// had from it before may be shown a while longer
	down bool
	// seconds after which asking again is worth it
	retry int
}

func (e *remoteError) Error() string { return e.msg + ": " + e.reason }

func remoteRefused(reason string) *remoteError {
	return &remoteError{status: http.StatusBadGateway, msg: "the picture could not be fetched", result: "refused", reason: reason}
}

func remoteFailed(reason string, down bool) *remoteError {
	return &remoteError{status: http.StatusBadGateway, msg: "the picture could not be fetched", result: "failed", reason: reason, down: down}
}

// said is a reason as a log line takes it: one line, of a length
func said(reason string) string {
	reason = strings.Map(func(c rune) rune {
		if c < 0x20 || c == 0x7f {
			return ' '
		}
		return c
	}, reason)
	if len(reason) > 300 {
		reason = reason[:300]
	}
	return reason
}

// remoteRecord is a picture that was fetched: what its bytes hash to, and
// until when that is believed without asking
type remoteRecord struct {
	version string
	etag    string
	fetched time.Time
	fresh   time.Time
	// the last time the site sent it, or said it is still this one
	validated time.Time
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
	slots chan struct{}
	// the one fetch at a time of an address not had yet, while the host is
	// over its budget of addresses that led nowhere
	lane    chan struct{}
	waiting atomic.Int32
	// the rest under remoteImages.mu. standing: who is in line or fetching -
	// a gate somebody stands at is not forgotten
	standing    int
	used        time.Time
	misses      int
	missesSince time.Time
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
	// the addresses of this machine's own interfaces
	ownAddrs func() []netip.Addr

	all     chan struct{}
	waiting atomic.Int32
	// what one visitor may have fetched in a minute, and how much of it may
	// lead nowhere
	perClient, missesPerClient *attemptLimiter

	mu       sync.Mutex
	records  map[string]*remoteRecord
	failures map[string]remoteFailure
	flights  map[string]*remoteFlight
	gates    map[string]*remoteGate
}

// counted on /metrics: how the fetches of pictures of other sites ended, and
// the bytes they brought
var (
	remoteFetchResults = [...]string{"ok", "not_modified", "refused", "not_found", "denied", "failed", "too_large", "not_image", "timeout", "busy", "limited"}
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
	r.ownAddrs = machineAddrs()
	clock := func() time.Time { return r.now() }
	r.perClient = &attemptLimiter{most: remoteClientFetches, per: remoteClientWindow, now: clock, book: map[string]*attemptWindow{}}
	r.missesPerClient = &attemptLimiter{most: remoteClientMisses, per: remoteClientWindow, now: clock, book: map[string]*attemptWindow{}}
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

// setDev is whether this machine may be fetched from: where the process is
// borgo dev's and the build was a dev build, the two together. BORGO_DEV in
// the environment of a production build opens nothing
func (r *remoteImages) setDev(process bool) { r.dev = process && r.settings.Loopback }

// addrAllowed is whether a picture of host may be fetched from addr: a
// public address that is not one of this machine's own, or under borgo dev
// this machine's loopback for a host that is written as this machine
func (r *remoteImages) addrAllowed(host string, addr netip.Addr) bool {
	if r.dev && remoteLoopbackHost(host) && addr.Unmap().IsLoopback() {
		return true
	}
	if !remoteAddrAllowed(addr) {
		return false
	}
	// the public address of this machine leads to this machine: to what
	// listens on every interface and trusts whoever is already inside
	for _, own := range r.ownAddrs() {
		if own == addr.Unmap() {
			return false
		}
	}
	return true
}

// machineAddrs reads the addresses of this machine's interfaces, and again
// when what it read is half a minute old: an address may come and go
func machineAddrs() func() []netip.Addr {
	var (
		mu   sync.Mutex
		at   time.Time
		have []netip.Addr
	)
	return func() []netip.Addr {
		mu.Lock()
		defer mu.Unlock()
		if !at.IsZero() && time.Since(at) < 30*time.Second {
			return have
		}
		at, have = time.Now(), nil
		addrs, err := net.InterfaceAddrs()
		if err != nil {
			return nil
		}
		for _, a := range addrs {
			if ipnet, ok := a.(*net.IPNet); ok {
				if addr, ok := netip.AddrFromSlice(ipnet.IP); ok {
					have = append(have, addr.Unmap())
				}
			}
		}
		return have
	}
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
			return nil, remoteFailed("resolving "+host+": "+err.Error(), true)
		}
	}
	if len(addrs) == 0 {
		return nil, remoteFailed(host+" has no address", true)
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

// enter is the host's turnstile, with the caller counted as standing at it;
// nil when as many hosts are remembered as may be and somebody stands at each
func (r *remoteImages) enter(host string) *remoteGate {
	r.mu.Lock()
	defer r.mu.Unlock()
	g := r.gates[host]
	if g == nil {
		if len(r.gates) >= maxRemoteHosts {
			// the one longest unused that nobody stands at
			var oldest string
			for name, other := range r.gates {
				if other.standing == 0 && (oldest == "" || other.used.Before(r.gates[oldest].used)) {
					oldest = name
				}
			}
			if oldest == "" {
				return nil
			}
			delete(r.gates, oldest)
		}
		g = &remoteGate{slots: make(chan struct{}, remoteHostFetches), lane: make(chan struct{}, 1)}
		r.gates[host] = g
	}
	g.standing++
	g.used = r.now()
	return g
}

func (r *remoteImages) leave(g *remoteGate) {
	r.mu.Lock()
	g.standing--
	r.mu.Unlock()
}

// overBudget is whether the host's addresses have led nowhere too often of late
func (r *remoteImages) overBudget(g *remoteGate) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.now().Sub(g.missesSince) > remoteMissWindow {
		g.misses = 0
	}
	return g.misses >= remoteHostMisses
}

// missed counts an address of host that was not had and led nowhere
func (r *remoteImages) missed(host string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	g := r.gates[host]
	if g == nil {
		return
	}
	now := r.now()
	if g.misses == 0 || now.Sub(g.missesSince) > remoteMissWindow {
		g.misses, g.missesSince = 0, now
	}
	g.misses++
}

func remoteBusy(reason string) *remoteError {
	return &remoteError{status: http.StatusServiceUnavailable, msg: "too many pictures are being fetched: try again", result: "busy", reason: reason, down: true, retry: 2}
}

// turn waits for the caller's turn to fetch from host, within ctx, and
// answers what gives the turn back. had is a picture asked about again: it
// has a copy to show meanwhile and never stands in line - it takes a turn
// that is free, or is told there is none. A picture not had yet stands in
// the host's line, which has a length, and in the line of all, which has one
// too; of a host whose addresses keep leading nowhere, one such at a time
func (r *remoteImages) turn(ctx context.Context, host string, had bool) (func(), error) {
	g := r.enter(host)
	if g == nil {
		return nil, remoteBusy("fetches are standing at every host that is remembered")
	}
	var held []chan struct{}
	release := func() {
		for _, c := range held {
			<-c
		}
		r.leave(g)
	}
	take := func(c chan struct{}) bool {
		select {
		case c <- struct{}{}:
			held = append(held, c)
			return true
		default:
			return false
		}
	}
	if had {
		if take(g.slots) && take(r.all) {
			return release, nil
		}
		release()
		return nil, remoteBusy("no fetch is free for a picture that is had")
	}
	if r.overBudget(g) && !take(g.lane) {
		release()
		return nil, remoteBusy("the host's addresses keep leading nowhere: its new ones are fetched one at a time")
	}
	if !take(g.slots) {
		if g.waiting.Add(1) > remoteHostQueue {
			g.waiting.Add(-1)
			release()
			return nil, remoteBusy("the host's line is full")
		}
		select {
		case g.slots <- struct{}{}:
			held = append(held, g.slots)
			g.waiting.Add(-1)
		case <-ctx.Done():
			g.waiting.Add(-1)
			release()
			return nil, remoteBusy("no turn came within the time of a fetch")
		}
	}
	if !take(r.all) {
		if r.waiting.Add(1) > remoteWaiting {
			r.waiting.Add(-1)
			release()
			return nil, remoteBusy("the line of all fetches is full")
		}
		select {
		case r.all <- struct{}{}:
			held = append(held, r.all)
			r.waiting.Add(-1)
		case <-ctx.Done():
			r.waiting.Add(-1)
			release()
			return nil, remoteBusy("no turn came within the time of a fetch")
		}
	}
	return release, nil
}

// fetch asks the other site for the picture once, and reads it within the
// limits. ctx carries the time the whole of it may take, the wait for a turn
// included. notModified is the site saying the picture it was asked about by
// etag is still that one
func (r *remoteImages) fetch(ctx context.Context, u remoteURL, etag string, had bool) (data []byte, newEtag string, notModified bool, err error) {
	release, err := r.turn(ctx, u.hostport(), had)
	if err != nil {
		return nil, "", false, err
	}
	defer release()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		// the error would name the address, query and all
		return nil, "", false, remoteRefused("the address is not one a request is made of")
	}
	req.Header = remoteRequestHeader(etag)
	res, err := r.client.Do(req)
	if err != nil {
		return nil, "", false, remoteFetchError(ctx, err)
	}
	defer res.Body.Close()
	answered := "the site answered " + strconv.Itoa(res.StatusCode)
	switch {
	case res.StatusCode == http.StatusNotModified && etag != "":
		return nil, etag, true, nil
	case res.StatusCode == http.StatusOK:
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
		return nil, "", false, &remoteError{status: http.StatusNotFound, msg: "no such picture", result: "not_found", reason: answered}
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusUnavailableForLegalReasons:
		// the site says no: what was had of it is not shown past that
		return nil, "", false, &remoteError{status: http.StatusBadGateway, msg: "the picture could not be fetched", result: "denied", reason: answered}
	default:
		// a site that is down or pressed is not a site saying no
		return nil, "", false, remoteFailed(answered, res.StatusCode >= 500 || res.StatusCode == http.StatusTooManyRequests)
	}
	// asked for as it is, and taken only so: a body in another coding is a
	// few bytes that say they are many
	if enc := res.Header.Get("Content-Encoding"); enc != "" && !strings.EqualFold(enc, "identity") {
		return nil, "", false, remoteRefused("the answer is Content-Encoding: " + enc)
	}
	tooLarge := &remoteError{status: http.StatusRequestEntityTooLarge, msg: "the picture is larger than this server fetches", result: "too_large", reason: "more than " + strconv.FormatInt(r.settings.MaxBytes, 10) + " bytes"}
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
	notPicture := &remoteError{status: http.StatusUnsupportedMediaType, msg: "not a picture this server reads", result: "not_image", reason: "the bytes are no jpeg, png, gif, webp or avif"}
	// what it is, is what its bytes are: the type the site states is not
	// asked. And the bytes of another site go to no decoder but one that runs
	// shut in - go's own code, or WebAssembly - not even for their header
	if format, dec := pictureDecoder(data); format != "" && !dec.Sandboxed {
		notPicture.reason = "the bytes are " + format + ", and the decoder registered for it does not say it runs shut in: a build without -tags nodynamic decodes with a library of the host, which is handed no bytes of another site - borgo build passes the tag"
		return nil, "", false, notPicture
	}
	if _, _, err := inspectPicture(data, r.maxPixels, maxImageSide); err != nil {
		if errors.Is(err, errPictureTooBig) {
			return nil, "", false, &remoteError{status: http.StatusRequestEntityTooLarge, msg: "the picture has more pixels than this server decodes", result: "too_large", reason: err.Error()}
		}
		if errors.Is(err, errPictureScans) {
			notPicture.reason = err.Error()
		}
		return nil, "", false, notPicture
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
	late := errors.Is(ctx.Err(), context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout())
	// the client's error names the address it asked, query and all, and the
	// query may be a signature: what is kept is what went wrong
	for {
		var asked *url.Error
		if !errors.As(err, &asked) || asked.Err == nil {
			break
		}
		err = asked.Err
	}
	if late {
		return &remoteError{status: http.StatusGatewayTimeout, msg: "the picture took too long to fetch", result: "timeout", reason: err.Error(), down: true}
	}
	return remoteFailed(err.Error(), true)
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
	had := r.records[src] != nil
	r.mu.Unlock()
	// a fetch for a picture not had yet is made on a visitor's word: one
	// visitor's word is good for so many in a minute, and for fewer that
	// lead nowhere
	client, _ := ctx.Value(imageClientKey{}).(string)
	if !had && client != "" {
		wait := max(r.perClient.wait(client), r.missesPerClient.wait(client))
		if wait > 0 {
			countRemoteFetch("limited")
			return nil, &remoteError{status: http.StatusTooManyRequests, msg: "too many new pictures asked for: try again", result: "limited", reason: "one visitor's fetches in a minute", retry: int(wait/time.Second) + 1}
		}
		r.perClient.failed(client)
	}
	rec, _, err := r.refresh(ctx, src, u, false)
	var re *remoteError
	if !had && client != "" && errors.As(err, &re) && re.result != "busy" {
		r.missesPerClient.failed(client)
	}
	return rec, err
}

// imageClientKey carries who asked, as ClientIP names them, to the fetches
// made on their word
type imageClientKey struct{}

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
	// not fail the others. Its time begins here, before the wait for a turn:
	// the line is inside the time of a fetch, not in front of it
	fetching, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Duration(r.settings.Timeout)*time.Second)
	data, newEtag, same, err := r.fetch(fetching, u, etag, old != nil)
	cancel()
	now := r.now()
	revalidate := time.Duration(r.settings.Revalidate) * time.Second
	fresh := now.Add(revalidate)
	switch {
	case err != nil:
		var re *remoteError
		if !errors.As(err, &re) {
			re = remoteFailed(said(err.Error()), true)
		}
		countRemoteFetch(re.result)
		log.Printf("borgo: /_image: fetching %s: %s", u.forLog(), said(re.reason))
		if old == nil && re.result != "busy" {
			r.missed(u.hostport())
		}
		// the site is not answering: the picture had is kept a while longer
		// rather than lost with it - while it is the site that is down, not
		// the site that says no, and not past a day from the last time it
		// vouched for the picture
		if old != nil && !whole && re.down && now.Before(old.validated.Add(revalidate+remoteStaleMax)) {
			r.mu.Lock()
			old.fresh = now.Add(remoteStaleFor)
			r.mu.Unlock()
			fl.rec, fl.err = old, nil
			return old, nil, nil
		}
		if old != nil && !whole && r.cache != nil {
			// what was made of it goes with it
			r.cache.forget(imageTag(src))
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
		old.fresh, old.validated = fresh, now
		r.mu.Unlock()
		fl.rec, fl.err = old, nil
		return old, nil, nil
	}
	countRemoteFetch("ok")
	remoteFetchBytes.Add(int64(len(data)))
	rec := &remoteRecord{version: remoteVersion(data), etag: newEtag, fetched: now, fresh: fresh, validated: now}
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
