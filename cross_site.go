package borgo

import (
	"context"
	"maps"
	"net/http"
	"runtime"
	"strings"
	"sync/atomic"
)

// A route another site's page may post to. A SAML identity provider answers
// by having the browser post a form from its own page, a payment page sends
// somebody back the same way: the csrf check refuses such a post on every
// other route, and it is what these are for. What the check protects is the
// authority a browser lends a request without being asked - its cookies - so
// a route that gives up the check gives up the cookies with it.

var (
	// the patterns HandleCrossSite registered; guarded by routesMu
	crossSite = map[string]bool{}
	// the mounted routes, when one of them is cross-site: nil is an app that
	// has none, which pays for this read of a pointer on a POST and nothing else
	crossSiteTable atomic.Pointer[crossSiteRoutes]
)

type crossSiteRoutes struct {
	// the whole table and not the cross-site routes alone: which pattern
	// answers a path is the mux's to say, and one that knew fewer patterns
	// would say "cross-site" of a path a more specific route answers
	mux      *http.ServeMux
	patterns map[string]bool
}

// HandleCrossSite is Handle for a route that takes a POST from any site: the
// address a SAML identity provider, or a payment page, has the browser post
// its answer to. borgo's csrf check, which refuses a form another origin
// posted, lets it through - this route, and no other.
//
//	borgo.HandleCrossSite("POST /api/saml/acs", sso.ACS)
//
// The request comes with no authority of the browser's: its cookies are
// taken off it before api/middleware.go and the handler read them, and
// GetSession answers that there is nobody, a session WithSession put there
// included. The handler believes what the body proves - a signature - and
// nothing about who sent it. It should not call SetSession either: any site
// can post here, so the answer of somebody else's sign-in can be posted into
// a visitor's browser. Send the browser on to a GET of this site, where its
// cookies are, and decide there.
//
// Body limits, rate limits, metrics and the access log are every route's.
// The pattern is a POST's; anything else panics, as Handle does.
func HandleCrossSite(pattern string, h http.HandlerFunc) {
	if patternRe.MatchString(pattern) && !strings.HasPrefix(pattern, "POST ") {
		panic(`borgo.HandleCrossSite: a route open to other sites is a POST's, the one method their forms can send; got "` + pattern + `"`)
	}
	_, file, line, _ := runtime.Caller(1)
	register("borgo.HandleCrossSite", pattern, h, true, file, line)
	recordOwner("cross-site route", pattern, "")
}

// mountCrossSite is called with routesMu held, when the routes are mounted
func mountCrossSite(mux *http.ServeMux) {
	if len(crossSite) == 0 {
		crossSiteTable.Store(nil)
		return
	}
	crossSiteTable.Store(&crossSiteRoutes{mux: mux, patterns: maps.Clone(crossSite)})
}

// isCrossSite: the route the mux would answer this request with was
// registered by HandleCrossSite
func isCrossSite(r *http.Request) bool {
	t := crossSiteTable.Load()
	if t == nil || r.Method != http.MethodPost {
		return false
	}
	_, pattern := t.mux.Handler(r)
	return t.patterns[pattern]
}

type withheldKey struct{}

// sessionWithheld: the request is a cross-site route's, and nobody's
func sessionWithheld(r *http.Request) bool {
	return r.Context().Value(withheldKey{}) != nil
}

// withholdSession is the request without the browser's authority: no
// cookie, and a mark no read of the session goes past
func withholdSession(r *http.Request) *http.Request {
	if sessionWithheld(r) && len(r.Header["Cookie"]) == 0 {
		return r
	}
	r = r.WithContext(context.WithValue(r.Context(), withheldKey{}, true))
	r.Header = maps.Clone(r.Header)
	delete(r.Header, "Cookie")
	return r
}

// withholdFromCrossSite stands in front of api/middleware.go, which runs
// before a route is matched and would read, or renew, a session the route is
// not lent. Built after the routes are mounted: none cross-site, no wrapper.
func withholdFromCrossSite(next http.Handler) http.Handler {
	if crossSiteTable.Load() == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isCrossSite(r) {
			r = withholdSession(r)
		}
		next.ServeHTTP(w, r)
	})
}
