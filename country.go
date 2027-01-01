package borgo

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
)

// The visitor's country, from what the operator configured: a header the
// CDN or proxy in front writes (BORGO_COUNTRY_HEADER), believed only from a
// peer in BORGO_TRUSTED_PROXIES, and a local GeoIP database (BORGO_GEOIP_DB),
// in the order BORGO_COUNTRY_ORDER names. Computed once per request, on the
// server: nothing leaves it, and nothing reaches the browser unless the app
// puts it there.

// the country the front decided, restated by the render service on a
// loader's api call; believed only past the internal key
const countryHeader = "X-Borgo-Country"

type countryConfig struct {
	header   string
	geo      *geoDB
	geoFirst bool
	trusted  []*net.IPNet
}

func (c *countryConfig) enabled() bool { return c != nil && (c.header != "" || c.geo != nil) }

func (c *countryConfig) resolve(r *http.Request) string {
	if !c.enabled() {
		return ""
	}
	if c.geoFirst {
		if country := c.fromGeo(r); country != "" {
			return country
		}
		return c.fromHeader(r)
	}
	if country := c.fromHeader(r); country != "" {
		return country
	}
	return c.fromGeo(r)
}

// a client that reaches the port itself writes whatever header it likes, so
// the header is read only from a proxy the operator named
func (c *countryConfig) fromHeader(r *http.Request) string {
	if c.header == "" || !peerTrusted(r.RemoteAddr, c.trusted) {
		return ""
	}
	values := r.Header.Values(c.header)
	if len(values) != 1 {
		return ""
	}
	return countryCode(values[0])
}

func (c *countryConfig) fromGeo(r *http.Request) string {
	if c.geo == nil {
		return ""
	}
	ip := net.ParseIP(clientAddress(r, c.trusted))
	if ip == nil {
		return ""
	}
	return countryCode(c.geo.country(ip))
}

// countryCode is an ISO 3166-1 alpha-2 code in upper case, or "": what is
// not two letters, and the codes that name no country - Cloudflare's XX
// (unknown) and T1 (Tor), ZZ, EU and AP, and the user-assigned AA, QM-QZ
// and XA-XZ, except XK, which Cloudflare and MaxMind use for Kosovo.
func countryCode(v string) string {
	v = strings.TrimSpace(v)
	if len(v) != 2 {
		return ""
	}
	a, b := v[0]&^0x20, v[1]&^0x20
	if a < 'A' || a > 'Z' || b < 'A' || b > 'Z' {
		return ""
	}
	code := string([]byte{a, b})
	switch {
	case code == "XK":
		return code
	case code == "AA", code == "ZZ", code == "EU", code == "AP", a == 'X', a == 'Q' && b >= 'M':
		return ""
	}
	return code
}

// countryFromEnv reads the three variables. A value that is set and says
// nothing - blank, a name Go keeps out of the headers - is refused, never
// read as unset.
func countryFromEnv(trusted []*net.IPNet) (*countryConfig, error) {
	c := &countryConfig{trusted: trusted}
	if raw := os.Getenv("BORGO_COUNTRY_HEADER"); raw != "" {
		name := strings.TrimSpace(raw)
		if !headerToken(name) || unreadableHeader(name) {
			return nil, fmt.Errorf("borgo: BORGO_COUNTRY_HEADER: %q is not a header name a proxy can write (CF-IPCountry, CloudFront-Viewer-Country, X-Vercel-IP-Country...)", raw)
		}
		c.header = http.CanonicalHeaderKey(name)
	}
	if raw := os.Getenv("BORGO_COUNTRY_ORDER"); raw != "" {
		parts := strings.Split(raw, ",")
		for i := range parts {
			parts[i] = strings.ToLower(strings.TrimSpace(parts[i]))
		}
		switch strings.Join(parts, ",") {
		case "header,geoip":
		case "geoip,header":
			c.geoFirst = true
		default:
			return nil, fmt.Errorf(`borgo: BORGO_COUNTRY_ORDER: invalid value %q (want "header,geoip" or "geoip,header"; unset means header,geoip)`, raw)
		}
	}
	if path := os.Getenv("BORGO_GEOIP_DB"); path != "" {
		geo, err := openGeoDB(path)
		if err != nil {
			return nil, fmt.Errorf("borgo: BORGO_GEOIP_DB: %s: %w", path, err)
		}
		c.geo = geo
	}
	return c, nil
}

// borgo's own names, the ones Go or a proxy takes off a request before a
// handler could read them, and the ones that already mean something else
func unreadableHeader(name string) bool {
	lower := strings.ReplaceAll(strings.ToLower(name), "_", "-")
	if strings.HasPrefix(lower, "x-borgo-") || strings.HasPrefix(lower, "proxy-") || strings.HasPrefix(lower, "x-forwarded-") {
		return true
	}
	switch lower {
	case "host", "connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade", "content-length",
		"content-type", "cookie", "authorization", "expect", "forwarded", "x-real-ip", "x-request-id":
		return true
	}
	return false
}

func headerToken(name string) bool {
	for i := 0; i < len(name); i++ {
		c := name[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("!#$%&'*+-.^_`|~", c) >= 0) {
			return false
		}
	}
	return name != ""
}

// what Serve read at boot; before it, or without it, the environment read once
var (
	countrySettings atomic.Pointer[countryConfig]
	countryEnvOnce  sync.Once
	countryEnv      *countryConfig
)

func processCountry() *countryConfig {
	if c := countrySettings.Load(); c != nil {
		return c
	}
	countryEnvOnce.Do(func() {
		// unreadable settings decide no country, never a guessed one
		countryEnv, _ = countryFromEnv(processTrust())
	})
	return countryEnv
}

type countryKey struct{}

// countryMemo is the request's country, decided the first time it is asked
// for, from the request as it reached the door
type countryMemo struct {
	once  sync.Once
	conf  *countryConfig
	req   *http.Request
	value string
}

func (m *countryMemo) get() string {
	m.once.Do(func() {
		if m.req != nil {
			m.value = m.conf.resolve(m.req)
			m.req = nil
		}
	})
	return m.value
}

func withCountry(r *http.Request, conf *countryConfig) *http.Request {
	if !conf.enabled() {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), countryKey{}, &countryMemo{conf: conf, req: conf.snapshot(r)}))
}

// snapshot is what the decision reads, as it reached the door: a handler or
// a middleware that rewrites the headers later does not move it
func (c *countryConfig) snapshot(r *http.Request) *http.Request {
	snap := &http.Request{RemoteAddr: r.RemoteAddr, Header: http.Header{}}
	for _, name := range []string{c.header, "X-Forwarded-For"} {
		if values := r.Header.Values(name); name != "" && len(values) > 0 {
			snap.Header[http.CanonicalHeaderKey(name)] = slices.Clone(values)
		}
	}
	return snap
}

// withStatedCountry is the internal listener's: the render service restates
// what the front decided, and nothing is decided again there
func withStatedCountry(r *http.Request) *http.Request {
	stated := countryCode(r.Header.Get(countryHeader))
	r.Header.Del(countryHeader)
	return r.WithContext(context.WithValue(r.Context(), countryKey{}, &countryMemo{value: stated}))
}

// Country is the visitor's country, as an ISO 3166-1 alpha-2 code in upper
// case - "IT", "US" - or "" when it is not known or nothing is configured to
// tell. Decided once per request by the front from BORGO_COUNTRY_HEADER and
// BORGO_GEOIP_DB; a handler a loader calls reads the country of the page
// request it belongs to.
func Country(r *http.Request) string {
	noteRead(r.Context(), "country")
	if m, ok := r.Context().Value(countryKey{}).(*countryMemo); ok {
		return m.get()
	}
	return processCountry().resolve(r)
}
