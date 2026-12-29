package borgo

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"math"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// A CDN in front of the app, in three parts: the build's assets written
// under another origin (BORGO_ASSET_ORIGIN), the shared pages said to be
// shareable by a cache further out (BORGO_CDN), and an invalidation carried
// to that cache (purge.go). docs/cdn.md is the operator's side of all three.

const (
	assetOriginEnv = "BORGO_ASSET_ORIGIN"
	cdnEnv         = "BORGO_CDN"
)

// originShape is an origin and nothing else, as both halves read it: a
// scheme, a host of ascii letters, digits, dots and dashes (or a bracketed
// ipv6 address), a port, and at most the slash a copied url ends in. A
// grammar and not a url parser, so util.ts reads the same thing byte for
// byte: the two parsers disagree on ports, case and international names.
var originShape = regexp.MustCompile(`^(?i)(https?)://([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::([0-9]{1,5}))?/?$`)

// parseOrigin is an origin in its one spelling: lowercase, without the
// default port of its scheme and without a trailing slash.
func parseOrigin(name, v string) (string, error) {
	if err := envTextRefusal(name, v); err != nil {
		return "", err
	}
	m := originShape.FindStringSubmatch(v)
	if m == nil || strings.Trim(m[2], ".-") == "" {
		return "", fmt.Errorf(`borgo: %s: %q is not an origin (want a scheme and a host, https://cdn.example.com - no path, query or credentials)`, name, v)
	}
	scheme, host, port := strings.ToLower(m[1]), strings.ToLower(m[2]), m[3]
	if port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", fmt.Errorf(`borgo: %s: %q has no usable port (want 1-65535)`, name, v)
		}
		if (scheme == "https" && n == 443) || (scheme == "http" && n == 80) {
			port = ""
		} else {
			port = strconv.Itoa(n)
		}
	}
	if port != "" {
		host += ":" + port
	}
	return scheme + "://" + host, nil
}

// assetOriginFromEnv reads BORGO_ASSET_ORIGIN: "" when unset. Read at boot
// on both halves; the render service writes the asset urls under it, this
// side allows it in the default csp and answers the cdn's pull for /assets
// with a cors header.
func assetOriginFromEnv() (string, error) {
	v := os.Getenv(assetOriginEnv)
	if v == "" {
		return "", nil
	}
	return parseOrigin(assetOriginEnv, v)
}

// cdnFromEnv reads BORGO_CDN: whether the shared pages tell a cache further
// out that it may keep them. Off unless said: see shareAtEdge.
func cdnFromEnv() (bool, error) {
	if v := os.Getenv(cdnEnv); v != "" {
		if err := envTextRefusal(cdnEnv, v); err != nil {
			return false, err
		}
	}
	return boolEnv(cdnEnv)
}

// cspWithAssetOrigin adds the origin the build's files are served from to
// the four directives they are fetched under, and to nothing else: a script
// and a stylesheet, the fonts they name, the images of <Image>. connect-src
// stays 'self' - a dynamic import is a script, not a fetch. Applied to
// borgo's own policy only: a policy of the operator's is used as written.
// cspWithAssetOrigin in util.ts is the same function.
func cspWithAssetOrigin(policy, origin string) string {
	if origin == "" {
		return policy
	}
	parts := strings.Split(policy, ";")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		d := strings.TrimSpace(part)
		if d == "" {
			continue
		}
		switch name, _, _ := strings.Cut(d, " "); strings.ToLower(name) {
		case "script-src", "style-src", "font-src", "img-src":
			d += " " + origin
		}
		out = append(out, d)
	}
	return strings.Join(out, "; ")
}

// --- shared pages at the edge ----------------------------------------------

// edgeShare is what the front decided about one request for a shared page:
// that a cache further out may keep the answer, for how long, and under which
// keys. Carried on the request to the cache's replay, which is where the
// headers are written; absent, the replay is said private as before.
type edgeShare struct {
	// s-maxage; a manual page is kept a day, and only where a purge reaches
	seconds int
	// stale-while-revalidate, 0 for none
	stale int
	tags  []string
	// of a page that only an invalidation drops: whether one of a tag reaches
	tagged bool
	// the origin the build's scripts are written under, "" for the page's own
	assetOrigin string
	// the csp is borgo's own: the one policy whose nonce shareAtEdge knows how
	// to trade for hashes
	ownCSP bool
}

type edgeKey struct{}

func withEdge(r *http.Request, e *edgeShare) *http.Request {
	if e == nil {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), edgeKey{}, e))
}

func edgeFrom(r *http.Request) *edgeShare {
	e, _ := r.Context().Value(edgeKey{}).(*edgeShare)
	return e
}

// manualEdgeSeconds is how long a cache further out keeps a page that only
// an invalidation drops: a day, so a purge that never arrived is a day of an
// old page and not a year of it
const manualEdgeSeconds = 86400

// the longest s-maxage, and stale-while-revalidate, a cdn is told: a year
const maxEdgeSeconds = 365 * 86400

// edgeFor is the decision, or nil when the page is not to be kept outside
// this process. Not kept: a page api/middleware.go stands in front of - its
// guard runs here, and a cache further out would answer without it; a page
// in more than one language - chosen by Accept-Language, which the common
// cdns leave out of their key whatever Vary says; a page whose language
// i18n.ts may take from a cookie (localePrefix "never"), since no common cdn
// keys on Cookie either, and a mirror does not; a page of an app with
// theme.ts, kept here in one copy per borgo_theme cookie, for the same reason
// - shared at the edge or at a mirror, one visitor's dark copy would be every
// visitor's; and a manual page while some way of invalidating it - its path,
// a prefix, one of its tags - does not reach the cdn. reaches is purgeReaches
// for a cdn, and mirrorPurgeReaches for a mirror.
func edgeFor(policy *isrPolicy, guarded, languageByCookie bool, assetOrigin string, ownCSP bool, reaches func(tagged bool) bool) *edgeShare {
	if policy == nil || guarded || languageByCookie || len(policy.languages) > 1 || policy.theme != "" {
		return nil
	}
	e := &edgeShare{tags: policy.tags, assetOrigin: assetOrigin, ownCSP: ownCSP}
	if policy.manual {
		if !reaches(len(policy.tags) > 0) {
			return nil
		}
		e.seconds, e.tagged = manualEdgeSeconds, reaches(true)
		return e
	}
	// a year at most, which is also what keeps a revalidate of 1e300 from
	// overflowing the int it is written as
	e.seconds = maxEdgeSeconds
	if policy.seconds < maxEdgeSeconds {
		e.seconds = int(math.Ceil(policy.seconds))
	}
	if e.seconds < 1 {
		e.seconds = 1
	}
	e.stale = e.seconds
	return e
}

// aged is the decision for a copy this old: a cache further out keeps it for
// what is left of its window, not for a whole window from now, so the copy
// there is never fresher by the clock than the copy here. A manual copy has
// no window to run out.
func (e *edgeShare) aged(age time.Duration) *edgeShare {
	if e.stale == 0 {
		return e
	}
	left := *e
	left.seconds = e.seconds - int(age/time.Second)
	if left.seconds < 1 {
		left.seconds = 1
	}
	return &left
}

// the tag headers of three conventions: Fastly's (and Varnish's) list
// separated by spaces, Cloudflare's separated by commas, and the one Bunny
// reads, written the Cloudflare way
const (
	surrogateKeyHeader = "Surrogate-Key"
	cacheTagHeader     = "Cache-Tag"
	cdnTagHeader       = "CDN-Tag"
	// fastly's bound on one key; a longer tag is left off, not cut
	edgeTagMax = 1024
	// fastly's and cloudflare's bound on the whole header
	edgeTagsMax = 16 << 10
	// past this many inline scripts the hashes would make a csp header no
	// proxy is obliged to carry: the page is not shared at the edge
	edgeHashesMax = 128
)

// edgeTag is a tag in the spelling every cdn reads as one: letters, digits
// and -._~:/@ as they are, every other byte as %XX. A space or a comma would
// split the tag in two in one of the conventions above. The purge sends the
// same spelling.
func edgeTag(tag string) string {
	var b strings.Builder
	for i := 0; i < len(tag); i++ {
		c := tag[i]
		if 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || strings.IndexByte("-._~:/@", c) >= 0 {
			b.WriteByte(c)
			continue
		}
		fmt.Fprintf(&b, "%%%02X", c)
	}
	return b.String()
}

// shareAtEdge turns a replay's headers into ones a shared cache may store:
// public, nothing for a browser to keep (max-age=0: it asks again, and gets
// the copy from the nearest cache), s-maxage for the cache, the tags a purge
// names. It refuses - leaves the headers private - where sharing would cost
// the page its csp. fresh is the nonce this replay carries.
func shareAtEdge(h http.Header, entry *cachedPage, e *edgeShare, fresh string) bool {
	if entry.nonce != "" {
		// one response kept for everyone carries one nonce, and a nonce
		// anyone can read off the page allows a script that names it. The
		// copy's inline scripts cannot change without a render, so they are
		// allowed by their hashes instead, which is what a nonce stood for
		hashes, ok := entry.scriptHashes(e.assetOrigin)
		csp := h.Get("Content-Security-Policy")
		if !ok || !e.ownCSP || fresh == "" || strings.Contains(csp, "'strict-dynamic'") {
			return false
		}
		h.Set("Content-Security-Policy", strings.ReplaceAll(csp, "'nonce-"+fresh+"'", hashes))
	}
	value := "public, max-age=0, s-maxage=" + strconv.Itoa(e.seconds)
	if e.stale > 0 {
		value += ", stale-while-revalidate=" + strconv.Itoa(e.stale)
	}
	for k := range h {
		if sameField(k, "Cache-Control") {
			delete(h, k)
		}
	}
	h.Set("Cache-Control", value)
	if tags := edgeTags(e.tags); len(tags) > 0 {
		h.Set(surrogateKeyHeader, strings.Join(tags, " "))
		h.Set(cacheTagHeader, strings.Join(tags, ","))
		h.Set(cdnTagHeader, strings.Join(tags, ","))
	}
	// whatever set a cookie on the way - a session renewed by api/middleware.go
	// - makes the answer somebody's: private again, s-maxage gone
	privateIfCookies(h)
	return true
}

func edgeTags(tags []string) []string {
	var out []string
	total := 0
	for _, t := range tags {
		v := edgeTag(t)
		if v == "" || len(v) > edgeTagMax || total+len(v)+1 > edgeTagsMax {
			continue
		}
		total += len(v) + 1
		out = append(out, v)
	}
	return out
}

// scriptHashes is the csp source list that allows exactly what the copy's
// nonce allowed: a 'sha256-' of every inline script whose nonce is the
// render's, the text hashed as the browser's parser hands it over (a CR LF
// read as LF). False - the page is not shared at the edge - when that cannot
// be exact:
//
//   - any element carries a nonce that is not the render's, or a nonce with
//     no value. Under the per-answer nonce such a script was blocked; given a
//     hash it would run, for everyone the cdn serves. Content a loader passes
//     through - a cms's html - is where one comes from
//   - a nonced script's own text holds the nonce: every answer swaps a fresh
//     one in, so the hash of the stored text is not the hash of what is served
//   - a nonced <script src> names a host other than this one and the asset
//     origin: the default policy allows a src by where it comes from, and
//     that one would be blocked once its nonce went
//   - more than edgeHashesMax inline scripts
//
// The tags are read as a browser's tokenizer reads them (html_tags.go): a
// pattern over the bytes missed NONCE='x', nonce=x and a '>' in a quoted value.
// Computed once per copy.
func (p *cachedPage) scriptHashes(assetOrigin string) (string, bool) {
	p.edgeOnce.Do(func() {
		if p.nonce == "" {
			p.edgeOK = true
			return
		}
		var hashes []string
		seen := map[string]bool{}
		ok := true
		understood := scanHTMLTags(string(p.body), func(t htmlTag) bool {
			nonced := false
			for _, a := range t.attrs {
				if a.name != "nonce" {
					continue
				}
				if a.bare || a.value != p.nonce {
					ok = false
					return false
				}
				nonced = true
			}
			if !nonced || t.name != "script" {
				return true
			}
			if src, has := t.attr("src"); has {
				// as the url parser reads it: tabs and newlines anywhere
				// dropped, and a backslash is a slash, so /\host is //host
				url := strings.Map(func(r rune) rune {
					if r == '\t' || r == '\n' || r == '\r' {
						return -1
					}
					return r
				}, strings.TrimSpace(src.value))
				own := url == "/" || len(url) > 1 && url[0] == '/' && url[1] != '/' && url[1] != '\\'
				fromAssets := assetOrigin != "" && strings.HasPrefix(url, assetOrigin+"/")
				if !own && !fromAssets {
					ok = false
					return false
				}
				return true
			}
			if strings.Contains(t.text, p.nonce) {
				ok = false
				return false
			}
			text := strings.ReplaceAll(strings.ReplaceAll(t.text, "\r\n", "\n"), "\r", "\n")
			sum := sha256.Sum256([]byte(text))
			h := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
			if !seen[h] {
				seen[h] = true
				hashes = append(hashes, h)
			}
			if len(hashes) > edgeHashesMax {
				ok = false
				return false
			}
			return true
		})
		// svg, math, a script's text that opens a comment: the browser reads
		// those by rules the scanner does not model, so it cannot vouch
		if ok && understood {
			p.edgeHashes, p.edgeOK = strings.Join(hashes, " "), true
		}
	})
	return p.edgeHashes, p.edgeOK
}
