package borgo

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// The addresses of borgo dev's error overlay: the errors of the session as
// JSON, a browser's report of one, and "open in editor". The render service
// answers them (packages/borgo/src/dev-errors.ts); the front passes them on
// in dev alone - in production every /__borgo/ name is a 404 - and only for
// a caller it can tell is the developer.
func devToolPath(cleaned string) bool {
	switch cleaned {
	case "/__borgo/dev/errors.json", "/__borgo/dev/error", "/__borgo/dev/open":
		return true
	}
	return false
}

// devToolCaller: the connection comes from this machine, the name it asked
// for is a loopback one - a public name pointed at 127.0.0.1 is not - and a
// browser, when it says where the request was written, says this same
// origin. "open in editor" starts a program: a page of another site open in
// the developer's browser must not be able to ask for it, and a phone on the
// same network must not either, whatever BORGO_HOST the session listens on.
func devToolCaller(r *http.Request) bool {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = r.RemoteAddr
	}
	if ip := net.ParseIP(peer); ip == nil || !ip.IsLoopback() {
		return false
	}
	name := r.Host
	if h, _, err := net.SplitHostPort(r.Host); err == nil {
		name = h
	}
	if !loopbackName(strings.ToLower(strings.Trim(name, "[]"))) {
		return false
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		from, err := url.Parse(origin)
		if err != nil || !strings.EqualFold(from.Host, r.Host) {
			return false
		}
	}
	return true
}
