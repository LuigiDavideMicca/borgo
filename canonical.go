package borgo

import (
	"net/http"
	"net/url"
	"path"
	"strings"
)

// One spelling per page, decided at the door.
//
// This is canonicalPath in packages/borgo/src/router.ts, mirrored: the render
// service has applied it since 0.21 because every alias the router accepted
// became its own page cache key - /ne%77s stored a second copy of /news, and
// a flood of spellings stored one render pair each (measured, 15 spellings ->
// 12 extra stored renders), while Revalidate("/news") dropped only the bare
// spelling and /news/ kept serving the pre-invalidation copy, under "manual"
// forever.
//
// It has to be here too, and not only there, because the cache moved here.
// The front keyed on the cleaned path and forwarded the path as written, so a
// single request for /news/ reached the render service, came back 308, and a
// 308 is unstorable: the refusal was recorded under the CANONICAL key and the
// real page was rendered per visitor for the rest of the window - forever for
// a "manual" page. One free unauthenticated request turned the cache off.
// Found by the verifier of phase 1.
//
// Answering the redirect here rather than forwarding it also keeps one rule
// for the whole app: an alias of a cacheable page and an alias of an ordinary
// page get the same 308, instead of one being answered 200 from a cache and
// the other redirected.
//
// The two halves must agree, so the rule is the rule there: only unreserved
// octets decode (rfc 3986 - %77 IS w), a kept triplet gets uppercase hex (the
// rfc's canonical form, so hex-case aliases collapse), %2F stays %2F because
// decoding it would change how many segments the path has, and a malformed
// escape passes through untouched. Go's server refuses a malformed escape
// before a handler sees it, but the mirror keeps the case so the tables match.
//
// Dot segments are this side's own addition: path.Clean resolves them, and it
// is also what collapses the slash runs and the trailing slash the mirror
// above would otherwise do by hand. A browser never sends "/x/../news", but
// the front is not only spoken to by browsers.
func canonicalPath(p string) string {
	if p == "" {
		return "/"
	}
	// nothing escaped, which is nearly every path: Clean alone, and it hands
	// back a path already clean
	if !strings.Contains(p, "%") {
		return path.Clean(p)
	}
	var b strings.Builder
	b.Grow(len(p))
	for i := 0; i < len(p); i++ {
		c := p[i]
		if c != '%' || i+2 >= len(p) || !isHexDigit(p[i+1]) || !isHexDigit(p[i+2]) {
			b.WriteByte(c)
			continue
		}
		triplet := p[i+1 : i+3]
		decoded := unhexDigit(triplet[0])<<4 | unhexDigit(triplet[1])
		if isUnreserved(decoded) {
			b.WriteByte(decoded)
		} else {
			b.WriteByte('%')
			b.WriteString(strings.ToUpper(triplet))
		}
		i += 2
	}
	return path.Clean(b.String())
}

// slashAlias: an escaped segment that decodes to hold a ".." - %2E%2E, or
// x%2F..%2F.. The app's middleware decides on the decoded, cleaned path and
// ServeMux matches the escaped one segment by segment, so such a segment was
// a step up to the guard and a param's value to the mux: the guard decided
// for /api/public while /api/admin/{id} ran, on every port (found by the
// verifiers of hunt 3's fixes, %2F first and then %2E%2E alone). A ".." is
// the one segment that removes a prefix the guard matched on: "." and empty
// segments only shorten the path, and the guard still covers what the mux
// routes. Literal dot segments never get here - the mux and the canonical
// rule redirect them first
func slashAlias(r *http.Request) bool {
	escaped := r.URL.EscapedPath()
	if !strings.Contains(escaped, "%") {
		return false
	}
	for _, segment := range strings.Split(escaped, "/") {
		if !strings.Contains(segment, "%") {
			continue
		}
		decoded, err := url.PathUnescape(segment)
		if err != nil {
			return true
		}
		for _, part := range strings.Split(decoded, "/") {
			if part == ".." {
				return true
			}
		}
	}
	return false
}

func refuseSlashAlias(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if slashAlias(r) {
			http.Error(w, "an encoded segment that steps up the path is refused", http.StatusBadRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// asked after the canonical redirect, which has uppercased every kept escape
func hasEncodedSlash(escaped string) bool {
	return strings.Contains(escaped, "%2F")
}

func isHexDigit(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func unhexDigit(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	default:
		return c - 'A' + 10
	}
}

// isUnreserved is rfc 3986 §2.3, which is UNRESERVED in router.ts.
func isUnreserved(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' ||
		c == '-' || c == '.' || c == '_' || c == '~'
}

// redirectToCanonical answers the 308 when the request named an alias, and
// reports whether it did. Permanent, and method-preserving: a form action
// posted to an alias must arrive at the page, not as a GET.
func redirectToCanonical(w http.ResponseWriter, r *http.Request, canonical string) bool {
	return redirectToSpelling(w, r, canonical, http.StatusPermanentRedirect)
}

// redirectToSpelling is redirectToCanonical with the status said: a 307 where
// the spelling is a guess a browser must not keep (hosts.go)
func redirectToSpelling(w http.ResponseWriter, r *http.Request, canonical string, status int) bool {
	if canonical == r.URL.EscapedPath() {
		return false
	}
	target := canonical
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	http.Redirect(w, r, target, status)
	return true
}
