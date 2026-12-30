package borgo

import (
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// The addresses of borgo dev's error overlay: the errors of the session as
// JSON, a browser's report of one, and "open in editor". The render service
// answers them (packages/borgo/src/dev-errors.ts); the front passes them on
// in dev alone - in production every /__borgo/ name is a 404 - and only for
// a caller it can tell is the developer.
var devForwardedNames = [...]string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-Ip"}

// devCallerHeader is what the front says to the render service, in dev, of a
// request whose caller devToolCaller accepts: the render service shows the
// whole of an error - the lines of the source, the session's token - to that
// caller and to nobody else: "1". "0" is a request for a name that is not the
// app's (devOwnHost), which is told nothing of an error. Deleted from what a client sent, like every
// name the two processes state to each other.
const devCallerHeader = "X-Borgo-Dev-Caller"

// devOwnHost: whether the name a request asks for can be this dev session's
// at all. A page of another site whose name is pointed at this machine is of
// the session's origin to the browser, and reads what it is answered; such a
// name is one the public dns serves, or one a machine of the same network
// answers for, with no dot or under .local. So a loopback name, an address
// and this machine's own name are the session's, and any other is one the app
// gives itself: BORGO_ORIGIN, redirects.ts, sites.ts.
func (f *front) devOwnHost(r *http.Request) bool {
	host := requestHost(r.Host)
	if loopbackName(host) || net.ParseIP(host) != nil || strings.HasPrefix(host, "fe80:") || ownMachineName(host) {
		return true
	}
	if origin, err := url.Parse(os.Getenv("BORGO_ORIGIN")); err == nil && strings.EqualFold(origin.Hostname(), host) {
		return true
	}
	if f.site.rules.sites.answers(host) {
		return true
	}
	hosts := f.hostRules()
	if hosts == nil {
		return false
	}
	_, known := hosts.exact[host]
	return known || host == hosts.canonicalHost || hosts.sites.answers(host)
}

// a variable for the tests
var machineName = os.Hostname

// ownMachineName: laptop, or laptop.local as a phone on the network asks for it
func ownMachineName(host string) bool {
	name, err := machineName()
	if err != nil || name == "" {
		return false
	}
	short, _, _ := strings.Cut(name, ".")
	return strings.EqualFold(host, name) || strings.EqualFold(host, short) || strings.EqualFold(host, short+".local")
}

func devToolPath(cleaned string) bool {
	switch cleaned {
	case "/__borgo/dev/errors.json", "/__borgo/dev/error", "/__borgo/dev/open":
		return true
	// the bar of the dev tools, the list of the panels packages add to it, and
	// what its inspector says of a page (packages/borgo/src/dev-panels.ts,
	// dev-inspect.ts), and where Intarsio's page is not react-dom's (second-drawing.ts)
	case "/__borgo/dev/panels.js", "/__borgo/dev/panels.json", "/__borgo/dev/inspect.json", "/__borgo/dev/compare.json", "/__borgo/dev/unsent.json":
		return true
	}
	// a panel's module, by its id: one name under the folder, and no folder below
	if id, ok := strings.CutPrefix(cleaned, "/__borgo/dev/panels/"); ok {
		return id != "" && !strings.Contains(id, "/")
	}
	return false
}

// devToolCaller: the connection comes from this machine, the name it asked
// for is a loopback one - a public name pointed at 127.0.0.1 is not - and a
// browser, when it says where the request was written, says this same
// origin. "open in editor" starts a program: a page of another site open in
// the developer's browser must not be able to ask for it, and a phone on the
// same network must not either, whatever BORGO_HOST the session listens on.
//
// And nothing stands in between: a reverse proxy or a tunnel on this machine
// connects from 127.0.0.1 and may write whatever Host it is told to, so the
// two checks above pass for anybody it lets in. What such a program adds to
// a request says it is there - Forwarded, X-Forwarded-*, X-Real-IP - and a
// request that carries any of them is not the developer's own browser or
// tool, whatever else it says.
func devToolCaller(r *http.Request) bool {
	for _, name := range devForwardedNames {
		if _, sent := r.Header[name]; sent {
			return false
		}
	}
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
