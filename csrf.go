package borgo

import (
	"encoding/hex"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// The /api half of borgo's csrf check. The bun front server used to run it
// before proxying; since the go front serves /api in process it runs here,
// before the handler. The action half stays in bun (csrfRejects in util.ts),
// which refuses a session without a readable token outright: a server action
// is only ever posted by a page borgo rendered.
//
// One double-submit token: a cookie minted on rendered pages, echoed in the
// X-CSRF-Token header by a call a page's script makes. A form cannot set the
// header and a cross-site fetch that does is preflighted without CORS
// approval. The attacker this closes is same-site cross-origin - a sibling
// subdomain - whom SameSite=Lax does not stop and who can also toss a
// duplicate cookie: hence the check is armed by the cookie's PRESENCE, not
// by a readable value, and an unreadable token refuses. No body is ever
// read: a refused request costs the handler nothing.
//
// Under the token there is the browser's own word. The cookie is issued to a
// browser that has a use for it - a page with a form field, a session - and
// not to every visitor of every page, so a visitor may hold none: a post a
// form can send, which the browser says another origin made, is refused
// whether or not a token is there to compare (foreignOrigin).

const (
	csrfCookie = "borgo_csrf"
	csrfHeader = "X-CSRF-Token"
	// where it is Secure: session.go says why
	hostCsrfCookie = hostPrefix + csrfCookie
)

// csrfEnforced reads BORGO_CSRF with the ParseBool grammar: unset is on,
// the rule bun applies. Before 2.0 unset was off under borgo dev
// (BORGO_DEV), and a form without its <CsrfField /> passed on the
// developer's machine and was refused in production; BORGO_CSRF=0 is still
// how to switch the check off, there or anywhere.
func csrfEnforced() (bool, error) {
	if v := os.Getenv("BORGO_CSRF"); v != "" {
		on, err := strconv.ParseBool(v)
		if err != nil {
			return false, fmt.Errorf(`borgo: BORGO_CSRF: invalid value %q (want "1"/"true" or "0"/"false"; unset means on)`, v)
		}
		return on, nil
	}
	// no longer what decides, and still refused when it cannot be read: a
	// typo here is a typo for everything else that reads it
	if v := os.Getenv("BORGO_DEV"); v != "" {
		if _, err := strconv.ParseBool(v); err != nil {
			return false, fmt.Errorf(`borgo: BORGO_DEV: invalid value %q (want "1"/"true" or "0"/"false")`, v)
		}
	}
	return true, nil
}

// unsafeMethod is RFC 9110 §9.2.1's complement: anything but the safe set
// may change state and carries the token.
func unsafeMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions, http.MethodTrace:
		return false
	}
	return true
}

// csrfCookieValue reads the token; duplicates that disagree read as "", the
// same as the session's rule for two cookies that both verify - nothing here
// can break the tie, and guessing may echo one an attacker planted.
//
// Textual, like bun's csrfCookieValue, and not r.CookiesNamed: net/http
// drops a cookie whose value fails RFC 6265, so a tossed `borgo_csrf=a b`
// beside the real token would be invisible here and a disagreeing duplicate
// there - and the two halves must give one verdict (found by the verifier).
//
// A token under the __Host- name is the only one looked at: a bare one beside
// it is a sibling's, and neither stops it nor stands in for it.
func csrfCookieValue(r *http.Request) (value string, present bool) {
	if value, present = csrfCookieNamed(r, hostCsrfCookie); present || hostCookiesOnly(tenant.From(r.Context())) {
		return value, present
	}
	return csrfCookieNamed(r, csrfCookie)
}

func csrfCookieNamed(r *http.Request, called string) (value string, present bool) {
	for _, header := range r.Header.Values("Cookie") {
		for _, part := range strings.Split(header, ";") {
			name, found, ok := strings.Cut(part, "=")
			if !ok || strings.TrimSpace(name) != called {
				continue
			}
			found = strings.TrimSpace(found)
			if present && found != value {
				return "", true
			}
			value, present = found, true
		}
	}
	return value, present
}

// apiCsrfRejects is the verdict: true means answer 403 and run nothing.
func apiCsrfRejects(r *http.Request) bool {
	if !unsafeMethod(r.Method) {
		return false
	}
	// a form on another origin, posted by a browser that says so: refused
	// before the token is looked at, since a visitor who was never issued
	// one would otherwise be nobody's to protect - a sign-in posted into
	// their browser from elsewhere is the case
	if r.Method == http.MethodPost && formSendable(r) && foreignOrigin(r) {
		return true
	}
	expected, present := csrfCookieValue(r)
	if !present {
		// a cookie-less client is not a browser this page armed - unless it
		// carries a session and a body a plain <form> can send: the csrf
		// cookie dies with the browser session while the session cookie
		// lives on, and since BindMultipart a form post reaches a handler
		// that reads it. A sibling subdomain posting one is the attacker
		// this file exists for (found by the verifier of phase 5)
		return r.Method == http.MethodPost && hasSessionCookie(r) && formSendable(r)
	}
	if expected == "" {
		return true
	}
	given := r.Header.Get(csrfHeader)
	if given == "" {
		return true
	}
	// the token as it is - what apiFetch reads from the cookie - or masked,
	// as a page writes it into a document (packages/borgo/src/csrf-mask.ts):
	// the two halves accept the same values
	if keysEqual(given, expected) {
		return false
	}
	plain, ok := unmaskCsrfToken(given)
	return !ok || !keysEqual(plain, expected)
}

// unmaskCsrfToken reads the form a page carries the token in, against
// BREACH: "m" + hex(pad) + hex(pad XOR token). A page is gzip-compressed and
// may reflect its address, and a secret that is the same bytes in every
// response can then be read a character at a time from the sizes of
// responses; masked with a fresh pad it is a different string every time.
// The bun half writes it and checks a form's field; this half takes it in
// the header too, so that both give one verdict on one value.
func unmaskCsrfToken(given string) (string, bool) {
	both, ok := strings.CutPrefix(given, "m")
	if !ok || both == "" || len(both)%4 != 0 {
		return "", false
	}
	raw, err := hex.DecodeString(both)
	if err != nil {
		return "", false
	}
	pad, masked := raw[:len(raw)/2], raw[len(raw)/2:]
	out := make([]byte, len(pad))
	for i := range pad {
		out[i] = pad[i] ^ masked[i]
	}
	return string(out), true
}

// needsCsrfToken: a session the /api guard arms for, holding no token to
// echo
func needsCsrfToken(r *http.Request) bool {
	_, present := csrfCookieValue(r)
	return !present && hasSessionCookie(r)
}

// foreignOrigin reports whether the browser says a page of another origin
// made this request. Sec-Fetch-Site is the browser's own statement and
// cannot be set by a page; it is sent over https and to localhost. Without
// it the Origin header is compared with the host asked for, which every
// browser sends with a cross-origin post. Neither header: not a browser, or
// one that says nothing, and nothing is concluded - a client with no
// cookies has no authority to borrow.
func foreignOrigin(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "same-origin", "none":
		return false
	case "":
	default:
		// cross-site, same-site (a sibling subdomain), or a value not known yet
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		// "null" among them: a sandboxed frame, a redirect across origins
		return true
	}
	// the same host over plain http is another origin: whoever sits on the
	// network writes that page. Only this direction is concluded - a proxy
	// that ends tls and does not say so leaves this side believing http of
	// a page that was https, and that is the app's own form
	if strings.EqualFold(u.Scheme, "http") && requestScheme(r) == "https" {
		return true
	}
	return !strings.EqualFold(withoutDefaultPort(u.Host, u.Scheme), withoutDefaultPort(r.Host, u.Scheme))
}

func hasSessionCookie(r *http.Request) bool {
	return cookieMentions(r, sessionCookie) && (len(r.CookiesNamed(sessionCookie)) > 0 || len(r.CookiesNamed(hostSessionCookie)) > 0)
}

// formSendable reports whether the body is one an HTML form can send
// cross-site without a preflight: the three CORS-safelisted types, and no
// type at all
func formSendable(r *http.Request) bool {
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	switch ct {
	case "", "multipart/form-data", "application/x-www-form-urlencoded", "text/plain":
		return true
	}
	return false
}

// csrfMiddleware guards the public /api path in front mode. Under borgo dev
// the refusal goes on to say which mistake it is and what to write instead;
// in production it is the three words it always was, which tell a stranger
// nothing of how the check is armed.
func csrfMiddleware(next http.Handler, dev bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if apiCsrfRejects(r) && !isCrossSite(r) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, "invalid csrf token")
			if dev {
				fmt.Fprintf(w, "\n\n%s %s: %s\n\n(this explanation is borgo dev's: in production the answer is the first line alone. docs/security.md has the check; BORGO_CSRF=0 switches it off.)\n", r.Method, r.URL.Path, apiCsrfRefusalCause(r))
			}
			return
		}
		next.ServeHTTP(w, r)
	})
}

// apiCsrfRefusalCause says, of a request apiCsrfRejects refused, which of
// its branches did and what the developer writes instead. The same order as
// the verdict: it explains that decision and makes none of its own.
func apiCsrfRefusalCause(r *http.Request) string {
	const viaForm = `a <form> cannot set the X-CSRF-Token header this route is guarded by. Either post the form to its page - <form method="post"> with <CsrfField /> inside, handled by the page's action, which calls the api - or send it from a script with apiFetch (import { apiFetch } from "borgo-framework"), which adds the header`
	if r.Method == http.MethodPost && formSendable(r) && foreignOrigin(r) {
		said := "Origin: " + r.Header.Get("Origin")
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" {
			said = "Sec-Fetch-Site: " + site
		}
		return "the browser says a page of another origin posted this (" + said + "), and a form post from another origin is refused whatever it carries. If that origin is yours, mount the route with //borgo:route ... cross-site (borgo.HandleCrossSite) and check the caller yourself; if it is this app behind a proxy, the proxy is changing the Host [BORGO_E3001]"
	}
	expected, present := csrfCookieValue(r)
	switch {
	case !present:
		return "the request carries a session and no borgo_csrf cookie, with a body a <form> can send; " + viaForm + " [BORGO_E3002]"
	case expected == "":
		return "the request carries two borgo_csrf cookies that disagree, which reads as no token. Clear the cookies of this host: another app on the same host or on a parent domain has set one [BORGO_E3003]"
	case r.Header.Get(csrfHeader) == "" && formSendable(r):
		return "this is a form posted straight to an /api route, with no X-CSRF-Token header; " + viaForm + " [BORGO_E3004]"
	case r.Header.Get(csrfHeader) == "":
		return `this request has no X-CSRF-Token header: it was not sent through apiFetch. Replace fetch(...) with apiFetch(...) (import { apiFetch } from "borgo-framework") or use the typed api client, which does; both add the header from the borgo_csrf cookie [BORGO_E3005]`
	}
	return "the X-CSRF-Token header does not match the borgo_csrf cookie. A header written by hand, or a token read before the cookie changed (a sign-in in another tab): let apiFetch read it at the moment of the call [BORGO_E3006]"
}
