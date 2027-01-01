package borgo

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
)

// The security headers the bun front server has always put on what it
// answers, on the go side for front mode: the same three static headers on
// every response borgo authors, and the nonce-less csp on documents. The
// nonced csp of a rendered page stays where the render is until the page
// cache moves (phase 1, step 3); until then the render service still sets
// it, and this side adds nothing a response already carries.
//
// Authorship, not path: the old front learned that a path test for /api
// also exempted borgo's own 403 and 502 on that path, which then went out
// bare. Here every response written on the public port passes through, and
// "already present" is the only exemption.

// cspDefault is CSP_DEFAULT in util.ts, byte for byte; {nonce} is the
// per-render slot, absent from what this side applies.
const cspDefault = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
	"form-action 'self'; img-src 'self' data: blob:; font-src 'self' data:; " +
	"style-src 'self' 'unsafe-inline'; connect-src 'self'; script-src 'self'"

var staticSecurity = [...][2]string{
	{"X-Content-Type-Options", "nosniff"},
	{"Referrer-Policy", "strict-origin-when-cross-origin"},
	{"X-Frame-Options", "DENY"},
	// a page another origin opened, or opens, shares no window handle with
	// it; allow-popups, because same-origin would cut the popup an OAuth
	// sign-in opens off from the page that is waiting for it
	{"Cross-Origin-Opener-Policy", "same-origin-allow-popups"},
}

// a boolean spelling is the switch and never a policy: `false` must not ship
// Content-Security-Policy: false, which browsers discard while scanners count
var cspSwitchWords = map[string]bool{
	"0": true, "1": true, "t": true, "f": true, "true": true, "false": true, "yes": true, "no": true,
	"on": true, "off": true, "enable": true, "disable": true, "enabled": true, "disabled": true,
	"none": true, "null": true, "nil": true, "unset": true, "default": true,
}

type securityConfig struct {
	// nil: BORGO_SECURITY_HEADERS=0, nothing is added
	enabled bool
	// the csp applied to documents this side writes, without a nonce slot;
	// "" when BORGO_CSP=0
	csp string
	// SESSION_SECURE says the site is served over https: the one fact borgo
	// is told about the scheme, and what Strict-Transport-Security needs
	hsts bool
	// what Strict-Transport-Security says when it is sent
	hstsValue string
	// BORGO_PERMISSIONS_POLICY: sent as it is written, "" for none. No
	// default: which browser features an app uses is the app's to say, and
	// a guess would turn a camera or a map off in somebody's product
	permissions string
	// BORGO_NOINDEX: a deployment search engines are not to list, a staging
	// copy or a preview. Apart from enabled: BORGO_SECURITY_HEADERS=0 must not
	// put one in an index
	noindex bool
	// the policy is borgo's own, not BORGO_CSP's: the one the asset origin is
	// added to, and the one a page shared at the edge trades its nonce in
	ownCSP bool
	// BORGO_CSP as written, without its nonce slot: useAssetOrigin fills
	// its {asset-origin}
	cspTemplate string
	// BORGO_CDN: a response that leaves saying nothing of caching is said
	// private, so a cache further out keeps only what was meant for it
	cdn bool
}

// useAssetOrigin allows the origin the build's files are written under: in
// borgo's own policy, in the four directives they are fetched under; in a
// policy of the operator's, where it says {asset-origin} and nowhere else
func (c *securityConfig) useAssetOrigin(origin string) {
	if c == nil || c.csp == "" {
		return
	}
	if c.ownCSP {
		c.csp = cspWithAssetOrigin(c.csp, origin)
		return
	}
	c.csp = fillAssetOrigin(c.cspTemplate, origin)
}

// fillAssetOrigin writes the origin where a policy says {asset-origin}; with
// none, the placeholder goes with the space before it
func fillAssetOrigin(policy, origin string) string {
	if origin == "" {
		return strings.ReplaceAll(strings.ReplaceAll(policy, " "+assetOriginSlot, ""), assetOriginSlot, "")
	}
	return strings.ReplaceAll(policy, assetOriginSlot, origin)
}

// the slot of BORGO_ASSET_ORIGIN in a BORGO_CSP of the operator's
const assetOriginSlot = "{asset-origin}"

// what /robots.txt answers under BORGO_NOINDEX, whatever public/ holds: the
// production file names the production sitemap
const noindexRobots = "User-agent: *\nDisallow: /\n"

func noindexFromEnv() (bool, error) {
	v := os.Getenv("BORGO_NOINDEX")
	if v == "" {
		return false, nil
	}
	if err := envTextRefusal("BORGO_NOINDEX", v); err != nil {
		return false, err
	}
	on, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf(`borgo: BORGO_NOINDEX: invalid value %q (want "1"/"true" or "0"/"false"; unset means search engines may list the site)`, v)
	}
	return on, nil
}

// the header's whole grammar, as far as an operator writes it
var hstsShape = regexp.MustCompile(`(?i)^max-age=[0-9]{1,10}(\s*;\s*(includeSubDomains|preload))*$`)

// a year, and this host alone: includeSubDomains and preload are promises
// about names borgo knows nothing of, and the proxy is where they are made
const hstsValue = "max-age=31536000"

// envTextRefusal is envText in util.ts: a control character is refused for
// every variable alike, because a .env authored on windows puts \r on every
// line and a header value would carry it or silently drop it.
func envTextRefusal(name, v string) error {
	for i, r := range v {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("borgo: %s: invalid value %q (a control character at position %d; a trailing \\r is what a .env file authored on windows puts on every line - strip it rather than letting borgo guess)", name, v, i)
		}
	}
	return nil
}

// cspSetting is BORGO_CSP's grammar, mirrored from util.ts: a switch word
// turns the header off or asks for the default, one bare word is refused
// because a mistyped switch and a valueless directive share that shape, and
// anything else is the operator's policy with {nonce} as the per-render slot.
func cspSetting() (policy string, enabled bool, err error) {
	raw := os.Getenv("BORGO_CSP")
	if raw == "" {
		return cspDefault, true, nil
	}
	if err := envTextRefusal("BORGO_CSP", raw); err != nil {
		return "", false, err
	}
	if on, err := strconv.ParseBool(raw); err == nil {
		if !on {
			return "", false, nil
		}
		return cspDefault, true, nil
	}
	bare := strings.TrimSpace(strings.Join(strings.FieldsFunc(raw, func(r rune) bool { return r == ';' || r == ' ' || r == '\t' }), " "))
	if cspSwitchWords[strings.ToLower(bare)] {
		return "", false, fmt.Errorf(`borgo: BORGO_CSP: %q is a switch word borgo does not read (want "1"/"true" or "0"/"false")`, raw)
	}
	if !strings.Contains(raw, ";") && len(strings.Fields(raw)) < 2 {
		return "", false, fmt.Errorf("borgo: BORGO_CSP: %q is a single bare word, which is the one shape a mistyped switch and a valueless directive share - so borgo cannot tell which you meant. If you wanted the header off, write \"0\" or \"false\" (\"1\"/\"true\" asks for borgo's own policy, unset means the same). If it was a policy, it is missing the punctuation that makes it one: give the directive a value (%q) or end it with a semicolon (%q), both of which are valid csp", raw, raw+" 'none'", raw+";")
	}
	return raw, true, nil
}

// securityFromEnv reads BORGO_SECURITY_HEADERS and BORGO_CSP once, before a
// port is bound: unset and empty keep every header, unreadable refuses.
func securityFromEnv() (*securityConfig, error) {
	noindex, err := noindexFromEnv()
	if err != nil {
		return nil, err
	}
	if v := os.Getenv("BORGO_SECURITY_HEADERS"); v != "" {
		if err := envTextRefusal("BORGO_SECURITY_HEADERS", v); err != nil {
			return nil, err
		}
		on, err := strconv.ParseBool(v)
		if err != nil {
			return nil, fmt.Errorf(`borgo: BORGO_SECURITY_HEADERS: invalid value %q (want "1"/"true" or "0"/"false"; unset means every header on)`, v)
		}
		if !on {
			return &securityConfig{enabled: false, noindex: noindex}, nil
		}
	}
	policy, enabled, err := cspSetting()
	if err != nil {
		return nil, err
	}
	// a SESSION_SECURE that does not parse is refused where sessions read it
	secure, _ := sessionSecure()
	cfg := &securityConfig{enabled: true, hsts: secure, hstsValue: hstsValue, noindex: noindex}
	// BORGO_HSTS says it apart from the cookies: off behind a proxy that
	// sends its own, on where https ends before a SESSION_SECURE nobody set,
	// or the whole value - includeSubDomains, preload - when the operator
	// can promise it for the names involved
	if v := os.Getenv("BORGO_HSTS"); v != "" {
		if err := envTextRefusal("BORGO_HSTS", v); err != nil {
			return nil, err
		}
		if on, err := strconv.ParseBool(v); err == nil {
			cfg.hsts = on
		} else if hstsShape.MatchString(v) {
			cfg.hsts, cfg.hstsValue = true, v
		} else {
			return nil, fmt.Errorf(`borgo: BORGO_HSTS: invalid value %q (want "1" or "0", or the header's own value starting with max-age=; unset follows SESSION_SECURE)`, v)
		}
	}
	if v := os.Getenv("BORGO_PERMISSIONS_POLICY"); v != "" {
		if err := envTextRefusal("BORGO_PERMISSIONS_POLICY", v); err != nil {
			return nil, err
		}
		cfg.permissions = v
	}
	if enabled {
		cfg.cspTemplate = strings.ReplaceAll(policy, "{nonce}", "")
		cfg.ownCSP = policy == cspDefault
		// a policy is never sent with its slot unfilled, whoever calls
		// useAssetOrigin afterwards
		cfg.csp = fillAssetOrigin(cfg.cspTemplate, "")
	}
	return cfg, nil
}

// the most headers apply can add: the static ones, hsts, the permissions
// policy and the csp
const securityHeadersMax = len(staticSecurity) + 3

// absentHeaders adds a header where the response has none, as
// `if h.Get(k) == "" { h.Set(k, v) }` does, for keys written here in their
// canonical form - which Get and Set would otherwise fold again on every
// response, to find them unchanged. The values of one response share one
// backing array instead of a slice each: every header is a slice of
// capacity one, so an Add by whoever comes after reallocates its own and
// never writes into its neighbour.
type absentHeaders struct {
	h      http.Header
	values []string
}

func (a *absentHeaders) add(canonicalKey, value string) {
	if v := a.h[canonicalKey]; len(v) > 0 && v[0] != "" {
		return
	}
	a.set(canonicalKey, value)
}

func (a *absentHeaders) set(canonicalKey, value string) {
	if a.values == nil {
		a.values = make([]string, 0, securityHeadersMax)
	}
	a.values = append(a.values, value)
	n := len(a.values)
	a.h[canonicalKey] = a.values[n-1 : n : n]
}

// apply adds what is absent. rfc 9110 §8.3.1: the media type is compared
// case-insensitively, an action or loader guard may hand back TEXT/HTML.
func (c *securityConfig) apply(h http.Header) {
	if c == nil {
		return
	}
	// unspoken is private: a cdn that caches by its own defaults - Bunny
	// keeps what carries no Cache-Control - must not keep an api's answer or
	// a 404 for everyone. Whatever the response said itself is left alone
	if c.cdn && !hasField(h, "Cache-Control") {
		h["Cache-Control"] = []string{"private, no-store"}
	}
	if c.noindex {
		// set, not added: the operator's word for the deployment wins over a page's
		for k := range h {
			if k != "X-Robots-Tag" && strings.EqualFold(k, "X-Robots-Tag") {
				delete(h, k)
			}
		}
		h["X-Robots-Tag"] = []string{"noindex, nofollow"}
	}
	if !c.enabled {
		return
	}
	absent := absentHeaders{h: h}
	for _, kv := range staticSecurity {
		absent.add(kv[0], kv[1])
	}
	// a browser ignores it over plain http, so it is sent only where the
	// deployment said the cookies are Secure: the first visit over https is
	// then the last one a downgrade can intercept
	if c.hsts {
		absent.add("Strict-Transport-Security", c.hstsValue)
	}
	if c.permissions != "" {
		absent.add("Permissions-Policy", c.permissions)
	}
	if c.csp == "" || h.Get("Content-Security-Policy") != "" {
		return
	}
	ct := strings.ToLower(h.Get("Content-Type"))
	if strings.HasPrefix(ct, "text/html") || strings.HasPrefix(ct, "image/svg+xml") {
		absent.set("Content-Security-Policy", c.csp)
	}
}

// secureMiddleware applies the config to every response the wrapped handler
// commits, at the moment its headers are decided.
func (c *securityConfig) middleware(next http.Handler) http.Handler {
	if c == nil || (!c.enabled && !c.noindex && !c.cdn) {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sw := &securedWriter{ResponseWriter: w, cfg: c}
		// any case: on a disk that ignores it, /ROBOTS.TXT is the production file
		if c.noindex && strings.EqualFold(r.URL.Path, "/robots.txt") && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			sw.Header().Set("Content-Type", "text/plain; charset=utf-8")
			sw.Header().Set("Cache-Control", "no-cache")
			sw.Header().Set("Content-Length", strconv.Itoa(len(noindexRobots)))
			sw.WriteHeader(http.StatusOK)
			if r.Method == http.MethodGet {
				io.WriteString(sw, noindexRobots)
			}
			return
		}
		next.ServeHTTP(sw, r)
	})
}

// securedWriter adds the headers on the first commit, whichever path takes
// it: WriteHeader, Write, or Flush. Unwrap keeps ResponseController and the
// flusher reaching the real writer, as recoverWriter does.
type securedWriter struct {
	http.ResponseWriter
	cfg       *securityConfig
	committed bool
	taken     bool // the connection was taken: hijack.go
}

func (s *securedWriter) commit() {
	if s.committed {
		return
	}
	s.committed = true
	s.cfg.apply(s.Header())
}

func (s *securedWriter) WriteHeader(code int) {
	// a 1xx is not the response, and the reverse proxy clears the map after
	// passing one on: applied then, nothing would reach the response itself
	// a 101 is the final answer to net/http, and the last one this writer sees
	if code >= 100 && code < 200 && code != http.StatusSwitchingProtocols {
		s.ResponseWriter.WriteHeader(code)
		return
	}
	s.commit()
	s.ResponseWriter.WriteHeader(code)
}

func (s *securedWriter) Write(b []byte) (int, error) {
	s.commit()
	return s.ResponseWriter.Write(b)
}

func (s *securedWriter) Flush() { s.FlushError() }

// FlushError is what http.ResponseController asks for: whether it went out
func (s *securedWriter) FlushError() error {
	if s.taken {
		return http.ErrHijacked
	}
	s.commit()
	return http.NewResponseController(s.ResponseWriter).Flush()
}

func (s *securedWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }
