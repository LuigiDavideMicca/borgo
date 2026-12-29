package saml

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo"
	"github.com/LuigiDavideMicca/borgo/internal/sealed"
	"github.com/LuigiDavideMicca/borgo/internal/tenant"
)

// Flow is a sign-in through a SAML provider put on borgo's session, in the
// shape of oidc.Flow:
//
//	var sso = &saml.Flow[Me]{
//		Provider: provider, // saml.New
//		SignIn: func(ctx context.Context, r *http.Request, a saml.Assertion) (Me, error) {
//			return users.ByIdentity(ctx, a.Issuer, a.NameID) // or make one
//		},
//	}
//
//	borgo.Handle("GET /api/saml/metadata", sso.Metadata)
//	borgo.Handle("GET /api/saml/start", sso.Start)
//	borgo.HandleCrossSite("POST /api/saml/acs", sso.ACS)
//	borgo.Handle("GET /api/saml/callback", sso.Callback)
//
// It has one stop more than OpenID Connect's. The provider posts its answer
// from its own page, and a browser sends no SameSite=Lax cookie with another
// site's post: ACS can check what the answer says and not whose browser it
// came in. So it keeps the answer for two minutes under a random token and
// sends the browser on to Callback, beside it in the same directory, where
// the cookie Start left is read again: the answer must be to the request
// this browser made. Somebody else's answer posted into a visitor's browser,
// to sign them in as another, finds no request there and signs nobody in.
type Flow[U any] struct {
	Provider *Provider
	// SignIn says who the person the provider vouched for is in this app:
	// the session to set. An error refuses the sign-in and is handed to Fail
	SignIn func(ctx context.Context, r *http.Request, a Assertion) (U, error)
	// Then, when set, is asked after SignIn what becomes of the sign-in:
	// false lets Callback set the session and send the browser to next; true
	// says Then has answered the request itself, for an app with a second
	// step of its own, which calls Finish when that is passed
	Then func(w http.ResponseWriter, r *http.Request, who U, next string) (handled bool, err error)
	// how long the session lasts: seven days when unset, as Auth's
	MaxAge time.Duration
	// where a sign-in goes when Start was given no next, or one that is not
	// a path of this site, and where one the provider began goes: "/" when
	// unset. The RelayState a provider sends is not read
	Next string
	// what a failed sign-in answers: a 303 to FailURL when that is set,
	// otherwise a 400. err is ErrState, ErrUnavailable, ErrInvalid or
	// SignIn's own
	Fail func(w http.ResponseWriter, r *http.Request, err error)
	// where Fail sends the browser when Fail is not set, with
	// ?error=<code> appended: "unavailable", "state", "answer" or "refused"
	FailURL string
}

// ErrState is an answer that does not belong to a sign-in this browser
// began: no cookie, another request's, one that waited too long, or a
// sign-in the provider began where Config.IdPInitiated is off.
var ErrState = errors.New("saml: the sign-in was not begun in this browser")

const (
	cookieName = "borgo_saml"
	tripAge    = 10 * time.Minute
	// how long an answer waits for its browser, which is a redirect away
	waitAge = 2 * time.Minute
	// a form's body: base64's + and / are three bytes each when a form
	// writes them, and a RelayState comes beside it
	maxBody = 2 * maxResponse
)

// what the browser that began a sign-in keeps of it
type trip struct {
	Request string `json:"r"`
	Next    string `json:"x"`
}

// what waits in the Store for that browser, and who may take it: the tenant
// and the client of the provider it was accepted for
type waiting struct {
	Request   string    `json:"r"`
	Assertion Assertion `json:"a"`
	Tenant    string    `json:"t,omitempty"`
	EntityID  string    `json:"e"`
	ACSURL    string    `json:"u"`
}

// storeKey is the name of something in the Store, which every tenant and every
// provider of the app may share: it holds whose it is and for which client of
// which provider, so that what was accepted at one is nowhere at another
func (p *Provider) storeKey(ctx context.Context, what string, parts ...string) (string, error) {
	return sealed.Key(ctx, "saml "+what, append([]string{p.cfg.EntityID, p.cfg.ACSURL}, parts...)...)
}

func tenantOf(r *http.Request) string {
	t, _ := borgo.TenantOf(r)
	return t.ID
}

// here refuses, in an app with tenants, a request under another name than the
// one the provider answers to: the Provider is one tenant's, and an app that
// picked the wrong one signs nobody in
func (p *Provider) here(r *http.Request) error {
	if !tenant.On() {
		return nil
	}
	u, err := url.Parse(p.cfg.ACSURL)
	if err != nil || tenantOf(r) == "" || !strings.EqualFold(hostname(r.Host), u.Hostname()) {
		return ErrState
	}
	return nil
}

func hostname(hostport string) string {
	u := url.URL{Host: hostport}
	return strings.TrimSuffix(u.Hostname(), ".")
}

// callback is the address of Callback: the ACS's, its last segment changed
func (p *Provider) callback() *url.URL {
	u, _ := url.Parse(p.cfg.ACSURL)
	return &url.URL{Scheme: u.Scheme, Host: u.Host, Path: path.Join(path.Dir(path.Clean(u.Path)), "callback")}
}

func (f *Flow[U]) cookie(value string, maxAge int) *http.Cookie {
	u := f.Provider.callback()
	c := &http.Cookie{Name: f.cookieName(), Value: value, Path: u.Path, MaxAge: maxAge, HttpOnly: true, Secure: u.Scheme == "https", SameSite: http.SameSiteLaxMode}
	if c.Secure {
		c.Path = "/"
	}
	return c
}

// over https the name is one no page of a sibling subdomain can set, which a
// browser grants to a cookie of the whole host alone. With no path to tell one
// provider's from another's, the name does it
func (f *Flow[U]) cookieName() string {
	if f.Provider.callback().Scheme == "https" {
		return "__Host-" + cookieName + sealed.Suffix(f.Provider.cfg.EntityID, f.Provider.cfg.ACSURL)
	}
	return cookieName
}

// safeNext is a path of this site, or "": never another host, by any of
// the spellings a browser reads as one
func safeNext(raw string) string {
	if raw == "" || len(raw) > 2048 || !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") {
		return ""
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < 0x20 || raw[i] == 0x7f || raw[i] == '\\' {
			return ""
		}
	}
	return raw
}

func (f *Flow[U]) next(raw string) string {
	if n := safeNext(raw); n != "" {
		return n
	}
	if n := safeNext(f.Next); n != "" {
		return n
	}
	return "/"
}

// Metadata answers with this app's metadata, for the provider to read: its
// entity ID, the address of ACS, its certificate.
func (f *Flow[U]) Metadata(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/samlmetadata+xml")
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Write(f.Provider.metadata())
}

// Start sends the browser to the provider. ?next=/path says where to go
// once signed in: a path of this site, or the Flow's Next.
func (f *Flow[U]) Start(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	to, id, err := f.Provider.authURL(r.Context())
	if err != nil {
		borgo.Log(r).Error("saml: the sign-in could not begin", "err", err)
		f.fail(w, r, err)
		return
	}
	kept, err := sealed.Seal(r.Context(), "saml sign-in", trip{Request: id, Next: f.next(r.URL.Query().Get("next"))}, time.Now().Add(tripAge), f.Provider.cfg.EntityID, f.Provider.cfg.ACSURL)
	if err != nil {
		borgo.Log(r).Error("saml: the sign-in could not begin", "err", err)
		f.fail(w, r, err)
		return
	}
	http.SetCookie(w, f.cookie(kept, int(tripAge/time.Second)))
	http.Redirect(w, r, to, http.StatusSeeOther)
}

// ACS is the assertion consumer service: where the provider has the browser
// post its answer. Mount it with borgo.HandleCrossSite, at the path of
// Config.ACSURL. The answer is checked and kept, nobody is signed in yet,
// and the browser is sent to Callback.
func (f *Flow[U]) ACS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if err := f.Provider.here(r); err != nil {
		borgo.Log(r).Warn("saml: an answer was posted under another name than the provider's ACSURL, and was refused")
		f.fail(w, r, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseForm(); err != nil {
		f.fail(w, r, invalid("the form could not be read"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	a, request, err := f.Provider.verify(ctx, r.PostForm.Get("SAMLResponse"))
	if err != nil {
		borgo.Log(r).Warn("saml: an answer was refused", "err", err)
		f.fail(w, r, err)
		return
	}
	if request == "" && !f.Provider.cfg.IdPInitiated {
		borgo.Log(r).Warn("saml: a sign-in the provider began was refused: Config.IdPInitiated is off")
		f.fail(w, r, ErrState)
		return
	}
	raw, err := json.Marshal(waiting{Request: request, Assertion: a, Tenant: tenantOf(r), EntityID: f.Provider.cfg.EntityID, ACSURL: f.Provider.cfg.ACSURL})
	if err != nil {
		f.fail(w, r, err)
		return
	}
	// the store holds the token's hash: whoever reads it there cannot come
	// back with it
	token := rand.Text()
	at, err := f.Provider.storeKey(ctx, "waiting", token)
	if err != nil {
		f.fail(w, r, err)
		return
	}
	if err := f.Provider.cfg.Store.Put(ctx, at, raw, f.Provider.now().Add(waitAge)); err != nil {
		borgo.Log(r).Error("saml: the answer could not be kept", "err", err)
		f.fail(w, r, fmt.Errorf("%w: %v", ErrUnavailable, err))
		return
	}
	http.Redirect(w, r, f.Provider.callback().Path+"?t="+token, http.StatusSeeOther)
}

// Callback is where ACS sends the browser, on GET at ".../callback" beside
// it: the answer is matched to the request this browser made, SignIn asked,
// the session set, and the browser sent where Start was told.
func (f *Flow[U]) Callback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var t trip
	if c, err := r.Cookie(f.cookieName()); err == nil && !sealed.Open(r.Context(), "saml sign-in", c.Value, &t, time.Now(), f.Provider.cfg.EntityID, f.Provider.cfg.ACSURL) {
		t = trip{}
	}
	// the half of the sign-in this browser kept is spent, whatever happens
	http.SetCookie(w, f.cookie("", -1))
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	at, err := f.Provider.storeKey(ctx, "waiting", r.URL.Query().Get("t"))
	if err == nil {
		err = f.Provider.here(r)
	}
	if err != nil {
		f.fail(w, r, err)
		return
	}
	raw, err := f.Provider.cfg.Store.Take(ctx, at)
	if err != nil {
		borgo.Log(r).Error("saml: the answer could not be read back", "err", err)
		f.fail(w, r, fmt.Errorf("%w: %v", ErrUnavailable, err))
		return
	}
	var got waiting
	if raw == nil || json.Unmarshal(raw, &got) != nil {
		f.fail(w, r, ErrState)
		return
	}
	// the key says it already; a Store that answers with another row does not
	if got.Tenant != tenantOf(r) || got.EntityID != f.Provider.cfg.EntityID || got.ACSURL != f.Provider.cfg.ACSURL {
		borgo.Log(r).Warn("saml: an answer accepted for another tenant or another provider was refused")
		f.fail(w, r, ErrState)
		return
	}
	if got.Request == "" {
		// begun at the provider: a next left by a sign-in begun here is not its
		t = trip{}
		if !f.Provider.cfg.IdPInitiated {
			f.fail(w, r, ErrState)
			return
		}
	} else if subtle.ConstantTimeCompare([]byte(t.Request), []byte(got.Request)) != 1 {
		borgo.Log(r).Warn("saml: an answer came to a browser that did not ask for it, and was refused")
		f.fail(w, r, ErrState)
		return
	}
	if f.SignIn == nil {
		f.fail(w, r, errors.New("saml: the Flow has no SignIn"))
		return
	}
	who, err := f.SignIn(ctx, r, got.Assertion)
	if err != nil {
		f.fail(w, r, err)
		return
	}
	next := f.next(t.Next)
	if f.Then != nil {
		handled, err := f.Then(w, r, who, next)
		if err != nil {
			f.fail(w, r, err)
			return
		}
		if handled {
			return
		}
	}
	if err := f.Finish(w, r, who, next); err != nil {
		f.fail(w, r, err)
	}
}

// Finish is the end of a sign-in: the session set to who for MaxAge, and
// the browser sent to next - a path of this site, or the Flow's Next.
// Callback ends with it; an app whose Then held the sign-in for a second
// step calls it when that step is passed. On an error nothing is written,
// and the caller answers.
func (f *Flow[U]) Finish(w http.ResponseWriter, r *http.Request, who U, next string) error {
	maxAge := f.MaxAge
	if maxAge <= 0 {
		maxAge = 7 * 24 * time.Hour
	}
	if err := borgo.SetSession(w, who, maxAge); err != nil {
		borgo.Log(r).Error("saml: the session could not be set", "err", err)
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, f.next(next), http.StatusSeeOther)
	return nil
}

func (f *Flow[U]) fail(w http.ResponseWriter, r *http.Request, err error) {
	if f.Fail != nil {
		f.Fail(w, r, err)
		return
	}
	if f.FailURL != "" {
		code := "refused"
		switch {
		case errors.Is(err, ErrUnavailable):
			code = "unavailable"
		case errors.Is(err, ErrState):
			code = "state"
		case errors.Is(err, ErrInvalid):
			code = "answer"
		}
		sep := "?"
		if strings.Contains(f.FailURL, "?") {
			sep = "&"
		}
		http.Redirect(w, r, f.FailURL+sep+"error="+code, http.StatusSeeOther)
		return
	}
	http.Error(w, "the sign-in could not be completed", http.StatusBadRequest)
}

// memory is the Store of one process. What is in it was signed by the
// provider: a stranger cannot fill it
type memory struct {
	mu    sync.Mutex
	held  map[string]held
	swept time.Time
}

type held struct {
	answer []byte
	until  time.Time
}

func (m *memory) put(key string, h held) (had bool) {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.held == nil {
		m.held = map[string]held{}
	}
	if now.Sub(m.swept) > time.Minute {
		m.swept = now
		for k, old := range m.held {
			if !now.Before(old.until) {
				delete(m.held, k)
			}
		}
	}
	if _, had = m.held[key]; !had {
		m.held[key] = h
	}
	return had
}

func (m *memory) Seen(_ context.Context, key string, until time.Time) (bool, error) {
	return m.put(key, held{until: until}), nil
}

func (m *memory) Put(_ context.Context, key string, answer []byte, until time.Time) error {
	m.put(key, held{answer: answer, until: until})
	return nil
}

func (m *memory) Take(_ context.Context, key string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	h := m.held[key]
	delete(m.held, key)
	if !time.Now().Before(h.until) {
		return nil, nil
	}
	return h.answer, nil
}
