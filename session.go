package borgo

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/sealed"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

const (
	sessionCookie = "borgo_session"
	// what the two cookies are called where they are Secure: a browser takes
	// this name from the host itself alone, never from a page of a sibling
	// subdomain with a Domain of the parent. The bare names are for plain
	// http - borgo dev on localhost - and are read over https until 3.0, for
	// who was signed in when the app was upgraded from 1.x
	// (docs/upgrading.md). packages/borgo/src/internal.ts says the same
	hostPrefix        = "__Host-"
	hostSessionCookie = hostPrefix + sessionCookie
	// browsers silently drop cookies over 4 KB, which would surface as a
	// login loop of 200 responses
	sessionCookieMaxLen = 4096
)

// The error is SESSION_SECURE's, a value not a panic: an embedder mounting
// these handlers on its own server never passes through CheckEnv. The cookie
// returned alongside it carries no Secure attribute and is only fit for
// deletion - SetSession refuses it, ClearSession uses it.
func newSessionCookie() (*http.Cookie, error) {
	secure, err := sessionSecure()
	return &http.Cookie{
		Name:     sessionCookie,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	}, err
}

// A value not understood is a refusal, not a silent fallback: a misread here
// fails open (a cookie sent back over plain http). Not an == "1" test, which
// read SESSION_SECURE=true as "not 1".
func sessionSecure() (bool, error) {
	v := os.Getenv("SESSION_SECURE")
	if v == "" {
		return unsetSessionSecure(), nil
	}
	secure, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf(`borgo: SESSION_SECURE: invalid value %q (want "1"/"true" or "0"/"false"; unset means secure when BORGO_ORIGIN is https, outside borgo dev)`, v)
	}
	return secure, nil
}

// unsetSessionSecure is what SESSION_SECURE means when nobody set it: an
// app whose declared origin is https is served over https, so its cookies
// are Secure - before 1.4.2 an operator who forgot the variable issued a
// session a browser sends back over plain http. Under borgo dev it stays
// off, where a Secure cookie on http://localhost is one Safari does not
// keep. util.ts's sessionSecure reads the same rule.
func unsetSessionSecure() bool {
	// the front answers https itself (tls.go): the port has no plain http
	// for a cookie to be sent over, under borgo dev as anywhere
	if tlsRequested() {
		return true
	}
	if dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); dev {
		return false
	}
	origin := os.Getenv("BORGO_ORIGIN")
	return len(origin) > len("https://") && strings.EqualFold(origin[:len("https://")], "https://")
}

// tenantSecure is unsetSessionSecure for an answer of a tenant: BORGO_ORIGIN
// is nobody's in an app with tenants, and each has the origin it is served
// under. server.ts asks the same of the csrf cookie
func tenantSecure(t *tenant.T) bool {
	if t == nil || os.Getenv("SESSION_SECURE") != "" {
		return false
	}
	if dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); dev {
		return false
	}
	return strings.HasPrefix(t.Origin, "https://")
}

// hostCookiesOnly: a tenant served over https. Its siblings are other
// customers, and it has no cookies of 1.x to go on reading
func hostCookiesOnly(t *tenant.T) bool {
	if t == nil {
		return false
	}
	secure, _ := sessionSecure()
	return secure || tenantSecure(t)
}

// dropOldSession deletes the cookie of 1.x beside a __Host- one, which would
// otherwise sign its visitor in again when that one is gone. A tenant's is
// never read
func dropOldSession(w http.ResponseWriter, beside *http.Cookie) {
	if beside.Name != hostSessionCookie || tenant.On() {
		return
	}
	old := *beside
	old.Name, old.Value, old.MaxAge = sessionCookie, "", -1
	http.SetCookie(w, &old)
}

type sessionEnvelope struct {
	Exp int64 `json:"exp"`
	// milliseconds, where exp is seconds: a revocation cutoff set in the same
	// second as a login must neither revoke the login nor spare a session
	// issued just before it. Absent from envelopes written before 0.30: zero
	Iat  int64           `json:"iat"`
	Data json.RawMessage `json:"data"`
}

// ErrNoSessionSecret is returned by SetSession when SESSION_SECRET is unset
// or shorter than sessionSecretMinLen.
var ErrNoSessionSecret = errors.New("borgo: SESSION_SECRET must be set to at least 32 bytes to use sessions (openssl rand -base64 48)")

// sessionsUsedAt is where the app was first seen to use sessions: the place
// borgogen found in api/, or whatever the app passed to UsesSessions itself.
// nil is an app that never said it has any.
var sessionsUsedAt atomic.Pointer[string]

// UsesSessions says this app signs or reads sessions, so that a boot without
// SESSION_SECRET is refused in production instead of answering the first
// sign-in with a 500 under a healthy /healthz. where names the place, and is
// repeated in the refusal: "api/auth.go:12: borgo.SetSession".
//
// borgo build and borgo dev write the call into api/borgo.gen.go when api/
// uses SetSession, GetSession, Authed, Auth, Signup, CheckSession or one of
// the oidc, saml and ldap modules. Call it yourself, before Serve, only when
// the sessions are written somewhere borgogen does not read: another package
// of the app, or a program with no api/ at all. An app that never calls it
// and has no such use boots without a key exactly as before.
func UsesSessions(where string) {
	sessionsUsedAt.CompareAndSwap(nil, &where)
}

// sessionsWithoutSecret is the boot's answer to an app that uses sessions
// and has no key. Production is refused; borgo dev is warned, every start,
// with the same words: the developer's machine is where to learn of it.
func sessionsWithoutSecret() error {
	where := sessionsUsedAt.Load()
	if where == nil || os.Getenv("SESSION_SECRET") != "" {
		return nil
	}
	at := ""
	if *where != "" {
		at = " (" + *where + ")"
	}
	if dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV")); dev {
		log.Printf("borgo: this app uses sessions%s and SESSION_SECRET is not set: every sign-in answers 500 until it is, and outside borgo dev the app refuses to start. Add it to .env: SESSION_SECRET=$(openssl rand -base64 48)", at)
		return nil
	}
	return fmt.Errorf("borgo: this app uses sessions%s and SESSION_SECRET is not set, so borgo refuses to start rather than answer the first sign-in with a 500. "+
		"Set it in the environment or in .env.production to at least %d bytes (openssl rand -base64 48) [BORGO_E2001]", at, sessionSecretMinLen)
}

// The output size of the hash it keys. Below it one captured cookie is an
// offline oracle on the key.
const sessionSecretMinLen = 32

// A secret too short is reported as absent, not as its own case: every guard
// that refuses without a secret then covers the weak key too, including for
// an embedder that never calls Serve.
//
// The missing-secret warning lives here, at the first session USE, not at
// boot: an app with no sessions - the minimal template, a plain api - was
// told at every start that routes it does not have would fail. An app that
// does use them still learns on request one, once, and the request itself
// fails closed beside the log line.
var noSecretWarned sync.Once

// what the sign-ins of oidc and saml leave with a browser is sealed under it
func init() {
	sealed.Secrets = func() (string, []string) { return sessionSecret(), previousSecrets() }
}

func sessionSecret() string {
	secret := os.Getenv("SESSION_SECRET")
	if len(secret) < sessionSecretMinLen {
		noSecretWarned.Do(func() {
			log.Print("borgo: SESSION_SECRET not set (or under 32 bytes): sessions and auth refuse until it is - openssl rand -base64 48")
		})
		return ""
	}
	return secret
}

// Rotating the key. SESSION_SECRET signs; SESSION_SECRET_PREVIOUS names the
// keys that signed before it, comma separated, and a cookie one of them
// signed is still read. So a rotation is: move the current key to PREVIOUS,
// set a new SESSION_SECRET, deploy - nobody is signed out - and take the old
// key out of PREVIOUS once the longest session it signed has run out, or at
// once if the key leaked, which is the one case where signing everybody out
// is the point.
//
// A previous key verifies and never signs: the next SetSession for that
// visitor is under the current one. One that is too short to be a key is
// refused at boot by CheckEnv, like SESSION_SECRET itself, and skipped here.
func previousSecrets() []string {
	raw := os.Getenv("SESSION_SECRET_PREVIOUS")
	if raw == "" {
		return nil
	}
	var keys []string
	for _, key := range strings.Split(raw, ",") {
		if key = strings.TrimSpace(key); len(key) >= sessionSecretMinLen {
			keys = append(keys, key)
		}
	}
	return keys
}

// previousSecretsRefusal is what CheckEnv says of SESSION_SECRET_PREVIOUS
func previousSecretsRefusal() error {
	raw := os.Getenv("SESSION_SECRET_PREVIOUS")
	if raw == "" {
		return nil
	}
	for i, key := range strings.Split(raw, ",") {
		if key = strings.TrimSpace(key); key != "" && len(key) < sessionSecretMinLen {
			return fmt.Errorf("borgo: SESSION_SECRET_PREVIOUS: key %d is %d bytes, and a key is at least %d - it is a SESSION_SECRET that was in use, comma separated from the others", i+1, len(key), sessionSecretMinLen)
		}
	}
	return nil
}

// signedByAny reports whether sig is the signature of payload under the
// current key or one that came before it. Each comparison takes the same
// time whatever the signature; how many keys there are is not a secret.
//
// of is what is signed after the payload: sessionFor
func signedByAny(payload, of, sig, secret string) bool {
	if hmac.Equal([]byte(sessionSign(payload, of, secret)), []byte(sig)) {
		return true
	}
	for _, old := range previousSecrets() {
		if hmac.Equal([]byte(sessionSign(payload, of, old)), []byte(sig)) {
			return true
		}
	}
	return false
}

// building an hmac is most of the cost of verifying a session. Pooled macs
// are rebuilt when the secret changes, so a rotation takes effect immediately.
type sessionSigner struct {
	secret string
	mac    hash.Hash
	buf    []byte
	sum    []byte
}

var sessionSigners sync.Pool

// sessionSign takes the key rather than reading it: a second read of mutable
// process state can disagree with the caller's check, and with an empty
// secret hmac.Equal on two empty slices is TRUE - a cookie shaped "<payload>."
// verified. The caller is responsible for having refused an unusable key.
func sessionSign(payload, of, secret string) string {
	s, _ := sessionSigners.Get().(*sessionSigner)
	if s == nil || s.secret != secret {
		s = &sessionSigner{secret: secret, mac: hmac.New(sha256.New, []byte(secret))}
	}
	s.mac.Reset()
	s.buf = append(append(s.buf[:0], payload...), of...)
	s.mac.Write(s.buf)
	s.sum = s.mac.Sum(s.sum[:0])
	sig := base64.RawURLEncoding.EncodeToString(s.sum)
	sessionSigners.Put(s)
	return sig
}

// sessionFor is what a session's signature is over after its payload: in an
// app with tenants whose it is, so that a cookie carried from one tenant's
// name to another's is no session there. A dot is in neither half, and a
// payload with no tenant after it is another message.
//
// host is the __Host- name, and is signed as well: a session issued under it
// is none under the name a sibling can set
func sessionFor(tenantID string, host bool) string {
	if host {
		return ".." + tenantID
	}
	if tenantID == "" {
		return ""
	}
	return "." + tenantID
}

// SetSession stores v, JSON-encoded and HMAC-signed with SESSION_SECRET, in
// an http-only cookie. The expiry is signed too, so a client cannot extend
// it. Set SESSION_SECURE=1 (or "true") to add the Secure attribute behind
// https. A maxAge of zero or less writes an already-expired session: the
// browser deletes the cookie, and a copy kept elsewhere does not verify.
func SetSession(w http.ResponseWriter, v any, maxAge time.Duration) error {
	secret := sessionSecret()
	if secret == "" {
		return ErrNoSessionSecret
	}
	cookie, err := newSessionCookie()
	if err != nil {
		return err
	}
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	// zero is "expired", not "expires now": Unix() truncates to the second and
	// GetSession's check is exclusive, so Exp == now stays valid for the rest
	// of the current second
	now := time.Now()
	exp := now.Add(maxAge)
	if maxAge <= 0 {
		exp = now.Add(-time.Second)
	}
	envelope, err := json.Marshal(sessionEnvelope{Exp: exp.Unix(), Iat: now.UnixMilli(), Data: data})
	if err != nil {
		return err
	}
	payload := base64.RawURLEncoding.EncodeToString(envelope)
	of := ""
	if tenant.On() {
		t := writerTenant(w)
		cookie.Secure = cookie.Secure || tenantSecure(t)
		if t == nil {
			return fmt.Errorf("borgo.SetSession: the answer is for no tenant, and a session signed for none would be read by none: %w", ErrTenantMissing)
		}
		of = t.ID
	}
	if cookie.Secure {
		cookie.Name = hostSessionCookie
	}
	cookie.Value = payload + "." + sessionSign(payload, sessionFor(of, cookie.Secure), secret)
	// -1 is what net/http serializes as Max-Age=0, the deletion; a MaxAge of 0
	// omits the attribute, a browser-session cookie, so no non-positive age
	// may reach it - a sub-second age would truncate to that same 0, and a
	// >68-year one would overflow the 32-bit int
	cookie.MaxAge = -1
	if maxAge > 0 {
		cookie.MaxAge = int(max(1, min(int64(maxAge/time.Second), math.MaxInt32)))
	}
	if n := len(cookie.String()); n > sessionCookieMaxLen {
		return fmt.Errorf("borgo: session cookie is %d bytes, over the %d-byte browser limit; store a smaller principal (see Auth.Principal)", n, sessionCookieMaxLen)
	}
	http.SetCookie(w, cookie)
	dropOldSession(w, cookie)
	// best effort: recoverMiddleware's exit is the airtight guard, and only
	// the pipeline borgo.Serve builds has it. On an embedder's own mux this
	// closes the common order, cache then session, and nothing can close the
	// rest - a handler may set Cache-Control after this returns
	privateIfCookies(w.Header())
	return nil
}

// GetSession verifies the session cookie's signature and expiry and decodes
// its payload into T. The second return is false for a missing, tampered or
// expired session.
func GetSession[T any](r *http.Request) (T, bool) {
	var zero T
	data, ok := sessionData(r)
	if !ok {
		return zero, false
	}
	var v T
	if json.Unmarshal(data, &v) != nil {
		return zero, false
	}
	return v, true
}

// sessionData is GetSession before the decode into T: the json the app
// stored, from a cookie whose signature verified, whose expiry has not
// passed, and which the app's CheckSession, if any, did not revoke. The
// front hands it to the render service as it is, so the app's loaders read
// the same bytes GetSession would - without the render service ever holding
// the key that made them trustworthy.
func sessionData(r *http.Request) (json.RawMessage, bool) {
	noteRead(r.Context(), "session")
	return sessionUnread(r)
}

// sessionUnread is sessionData for a caller that says itself whether the
// session was read (keepmark.go)
func sessionUnread(r *http.Request) (json.RawMessage, bool) {
	if sessionWithheld(r) {
		return nil, false
	}
	// what the app's middleware said of this request comes before any cookie
	if data, as := sessionAs(r); as {
		return data, data != nil
	}
	check := sessionCheck.Load()
	if check == nil {
		envelope, ok := verifiedEnvelope(r)
		return envelope.Data, ok
	}
	if r.Context().Value(inSessionCheckKey{}) != nil {
		envelope, ok := verifiedEnvelope(r)
		return envelope.Data, ok
	}
	if once, _ := r.Context().Value(sessionOnceKey{}).(*sessionOnce); once != nil {
		return once.read(r, *check)
	}
	// an embedder's own server: no door to share an answer through
	return checkedSession(r, *check)
}

func verifiedEnvelope(r *http.Request) (sessionEnvelope, bool) {
	payload, ok := sessionPayload(r)
	if !ok {
		return sessionEnvelope{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return sessionEnvelope{}, false
	}
	envelope, ok := decodeEnvelope(raw)
	if !ok || time.Now().Unix() > envelope.Exp {
		return sessionEnvelope{}, false
	}
	return envelope, true
}

// A request can carry several cookies of the same name (a sibling subdomain
// can toss one in) and r.Cookie hands back the first: enough to swap the
// victim's session for the attacker's own without touching a signature. Junk
// duplicates are skipped; a second cookie that also verifies is ambiguous, no
// session.
func sessionPayload(r *http.Request) (string, bool) {
	// a route open to other sites is lent no session: cross_site.go
	if sessionWithheld(r) {
		return "", false
	}
	// no cookie, no session to verify: asked before the secret, so the first
	// cookie-less page view of an app with no sessions is not told about a
	// secret it does not need - the front asks this of every request (found
	// by hunt 3)
	if !cookieMentions(r, sessionCookie) {
		return "", false
	}
	cookies, host := sessionCookies(r)
	if len(cookies) == 0 {
		return "", false
	}
	// hmac keyed on the empty string is a MAC anyone can compute: a deploy
	// that loses SESSION_SECRET must log everyone out, not let everyone in
	secret := sessionSecret()
	if secret == "" {
		return "", false
	}
	of := ""
	if tenant.On() {
		t := tenant.From(r.Context())
		if t == nil {
			return "", false
		}
		of = t.ID
	}
	whose := sessionFor(of, host)
	var found string
	var valid int
	for _, cookie := range cookies {
		// nothing this server issued is over the limit, so an oversized value
		// is junk: reject it before hashing it
		if len(cookie.Value) > sessionCookieMaxLen {
			continue
		}
		dot := strings.LastIndexByte(cookie.Value, '.')
		if dot < 0 {
			continue
		}
		payload, sig := cookie.Value[:dot], cookie.Value[dot+1:]
		if !signedByAny(payload, whose, sig, secret) {
			continue
		}
		if valid++; valid > 1 {
			return "", false
		}
		found = payload
	}
	return found, valid == 1
}

// sessionCookies are the ones that may hold this request's session. Where
// cookies are Secure those of the __Host- name, and beside them nothing else
// is looked at; with none, the bare name, unless this is a tenant's
func sessionCookies(r *http.Request) (cookies []*http.Cookie, host bool) {
	t := tenant.From(r.Context())
	// with no such cookie and no tenant there is nothing to choose, and the
	// environment is not read
	if held := cookieMentions(r, hostSessionCookie); held || t != nil {
		secure, _ := sessionSecure()
		if secure = secure || tenantSecure(t); secure {
			if held {
				cookies = r.CookiesNamed(hostSessionCookie)
			}
			if len(cookies) > 0 || t != nil {
				return cookies, true
			}
		}
	}
	return r.CookiesNamed(sessionCookie), false
}

// cookieMentions is whether a cookie may have the name: a look at the text,
// which costs nothing, before the parse
func cookieMentions(r *http.Request, name string) bool {
	for _, header := range r.Header["Cookie"] {
		if strings.Contains(header, name) {
			return true
		}
	}
	return false
}

// ClearSession deletes the session cookie.
func ClearSession(w http.ResponseWriter) {
	cookie, err := newSessionCookie()
	if err != nil {
		// deleting beats refusing: Secure does not gate this overwrite from an
		// https origin, and a logout that failed would leave the session live
		log.Printf("borgo: %v; clearing the session cookie without Secure", err)
	}
	if tenant.On() {
		cookie.Secure = cookie.Secure || tenantSecure(writerTenant(w))
	}
	if cookie.Secure {
		cookie.Name = hostSessionCookie
	}
	cookie.MaxAge = -1
	http.SetCookie(w, cookie)
	dropOldSession(w, cookie)
	// best effort, as in SetSession
	privateIfCookies(w.Header())
}

// decodeEnvelope reads the envelope SetSession writes, which reached here
// only through a signature that verified: json.Marshal of sessionEnvelope,
// always {"exp":N,"iat":N,"data":...} in that order. Read by hand, it costs
// a fraction of encoding/json's reflection on every session read. Any other
// shape - an envelope from before iat, or one a later version writes
// differently - goes to encoding/json, which reads whatever it is.
func decodeEnvelope(raw []byte) (sessionEnvelope, bool) {
	if e, ok := fastEnvelope(raw); ok {
		return e, true
	}
	var e sessionEnvelope
	if json.Unmarshal(raw, &e) != nil {
		return sessionEnvelope{}, false
	}
	return e, true
}

func fastEnvelope(raw []byte) (sessionEnvelope, bool) {
	var e sessionEnvelope
	rest, ok := envelopeInt(raw, `{"exp":`, &e.Exp)
	if !ok {
		return e, false
	}
	rest, ok = envelopeInt(rest, `,"iat":`, &e.Iat)
	if !ok {
		return e, false
	}
	const data = `,"data":`
	if len(rest) < len(data)+2 || string(rest[:len(data)]) != data || rest[len(rest)-1] != '}' {
		return e, false
	}
	// valid on its own: a field written after data would make it invalid
	// here, and the slow path would read the envelope instead
	e.Data = json.RawMessage(rest[len(data) : len(rest)-1])
	// and bare: encoding/json hands over the value without the space
	// around it, which json.Marshal never writes
	if isJSONSpace(e.Data[0]) || isJSONSpace(e.Data[len(e.Data)-1]) || !json.Valid(e.Data) {
		return sessionEnvelope{}, false
	}
	return e, true
}

// envelopeInt reads prefix, then an integer as json.Marshal writes one
func envelopeInt(b []byte, prefix string, into *int64) ([]byte, bool) {
	if len(b) < len(prefix) || string(b[:len(prefix)]) != prefix {
		return nil, false
	}
	b = b[len(prefix):]
	end := 0
	if end < len(b) && b[end] == '-' {
		end++
	}
	digits := end
	for end < len(b) && b[end] >= '0' && b[end] <= '9' {
		end++
	}
	// json has no leading zeros: 0 alone, never 00 or 01
	if end == digits || (b[digits] == '0' && end-digits > 1) {
		return nil, false
	}
	n, err := strconv.ParseInt(string(b[:end]), 10, 64)
	if err != nil {
		return nil, false
	}
	*into = n
	return b[end:], true
}

func isJSONSpace(c byte) bool {
	return c == 0x20 || c == 0x09 || c == 0x0a || c == 0x0d
}
