package oidc

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/sealed"
)

// Flow is a sign-in through a provider put on borgo's session: Start sends
// the browser to the provider, Callback takes it back, checks everything,
// asks SignIn who the person is here and sets the session to what it
// answers; Logout ends the session, and the provider's too when it has a
// door for that.
//
//	var sso = &oidc.Flow[Me]{
//		Provider: &oidc.Provider{Issuer: env.OIDC_ISSUER, ClientID: ..., ClientSecret: ..., RedirectURL: origin + "/api/sso/callback"},
//		SignIn: func(ctx context.Context, r *http.Request, c oidc.Claims) (Me, error) {
//			return users.ByIdentity(ctx, c.Issuer, c.Subject) // or make one
//		},
//	}
//
//	borgo.Handle("GET /api/sso/start", sso.Start)
//	borgo.Handle("GET /api/sso/callback", sso.Callback)
//	borgo.Handle("POST /api/sso/logout", sso.Logout)
//
// The session is borgo's: GetSession[U] reads it, CheckSession can revoke
// it, RenewSession keeps it alive. What is remembered between the two
// halves of a sign-in - the state, the nonce, the PKCE verifier and where
// to go afterwards - is in a cookie of the browser that began it, scoped to
// the callback's path and good for ten minutes, and nowhere else: a link to
// the callback carrying somebody else's code signs nobody in.
type Flow[U any] struct {
	Provider *Provider
	// SignIn says who the person the provider vouched for is in this app:
	// the session to set. An error refuses the sign-in and is handed to
	// Fail. Find the account by Claims.Issuer and Claims.Subject; an address
	// is somebody's only when Claims.EmailVerified says so.
	SignIn func(ctx context.Context, r *http.Request, c Claims) (U, error)
	// Then, when set, is asked after SignIn what becomes of the sign-in:
	// false lets Callback set the session and send the browser to next, as
	// it does without Then; true says Then has answered the request itself
	// and Callback writes nothing more. It is where an app with a second
	// step of its own - a code by mail, a key - holds the sign-in: the
	// provider's word is half of it, Then sets a short cookie of the app's
	// instead of the session and sends the browser to the second step,
	// carrying next, and the second step calls Finish when it is passed.
	// next is the path the sign-in was going to, already checked to be one
	// of this site. An error is handed to Fail, as SignIn's is.
	Then func(w http.ResponseWriter, r *http.Request, who U, next string) (handled bool, err error)
	// SignOut ends the app's sessions a logout token names, for
	// BackChannel: every session of Logout.Subject when Logout.SessionID
	// is "", that one session of theirs otherwise - matched against the
	// Claims.SessionID the sign-in kept. borgo's session is a cookie the
	// server keeps no list of, so this is the app's: a CheckSession that
	// refuses what SignOut marked, a row deleted. An error answers the
	// provider 400, as the specification asks of a sign-out that failed
	SignOut func(ctx context.Context, l Logout) error
	// SeenLogout says whether a logout token's id was seen before and
	// remembers it until the token's time is over, for BackChannel's
	// replay check. Unset, the flow remembers in this process, which holds
	// for one instance; an app of several gives one on the store they
	// share. A token whose SignOut failed stays seen there, so a provider
	// that sends it again is refused: make SignOut reliable rather than
	// counting on a second try. id is 64 hexadecimal characters that hold
	// the token's id, its provider and the tenant: one store may serve all
	SeenLogout func(ctx context.Context, id string, until time.Time) (seen bool, err error)
	// how long the session lasts: seven days when unset, as Auth's
	MaxAge time.Duration
	// where a sign-in goes when Start was given no next, or one that is not
	// a path of this site: "/" when unset
	Next string
	// what a failed sign-in answers: a 303 to FailURL when that is set,
	// otherwise a 400 that says the sign-in could not be completed. err is
	// ErrState, a *ProviderError, an ErrToken, or SignIn's own
	Fail func(w http.ResponseWriter, r *http.Request, err error)
	// where Fail sends the browser when Fail is not set, with
	// ?error=<code> appended: "unavailable", "state", "provider", "token"
	// or "refused"
	FailURL string
	// where the provider sends the browser after Logout signed it out
	// there; registered with the provider. Unset, Logout ends this app's
	// session alone
	PostLogoutURL string
	// where Logout sends the browser when the provider is not asked: "/"
	// when unset
	LoggedOut string
	// the name of the cookie a sign-in in progress is kept in:
	// "borgo_oidc" when unset. Over https it is written with __Host- before
	// it, which no page of a sibling subdomain can set, and the unset one with
	// ten characters of the provider's after it, so that sign-ins with two
	// providers can be on their way at once; two Flows given one Cookie end
	// each other's
	Cookie string

	seen seenLogouts
}

// ErrState is a callback that does not belong to a sign-in this browser
// began: no cookie, another state, or no code.
var ErrState = errors.New("oidc: the sign-in was not begun in this browser")

// ErrUnavailable is a sign-in that could not begin: the provider's
// discovery document could not be read, or did not hold.
var ErrUnavailable = errors.New("oidc: the provider could not be reached")

// ProviderError is the provider's own refusal, as it sent the browser back
// with it: access_denied when the person said no.
type ProviderError struct {
	Code        string
	Description string
}

func (e *ProviderError) Error() string {
	if e.Description != "" {
		return fmt.Sprintf("oidc: the provider refused: %s (%s)", e.Code, e.Description)
	}
	return "oidc: the provider refused: " + e.Code
}

// what is remembered between the two halves of a sign-in
type trip struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	Next     string `json:"x"`
	// whose name the sign-in began under, in an app with tenants
	Tenant string `json:"t,omitempty"`
}

func tenantOf(r *http.Request) string {
	t, _ := borgo.TenantOf(r)
	return t.ID
}

const tripAge = 10 * time.Minute

func random(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic("oidc: no randomness: " + err.Error())
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func (f *Flow[U]) cookieName() string {
	name := f.Cookie
	if name == "" {
		name = "borgo_oidc"
	}
	if len(f.Provider.RedirectURL) <= 8 || !strings.EqualFold(f.Provider.RedirectURL[:8], "https://") {
		return name
	}
	// over https the name is one no page of a sibling subdomain can set,
	// which a browser grants to a cookie of the whole host alone. With no path
	// to tell one provider's from another's, the name does it
	if f.Cookie == "" {
		name += sealed.Suffix(f.client()...)
	}
	return "__Host-" + strings.TrimPrefix(name, "__Host-")
}

// the cookie is of the whole host over https, and of the callback's path
// where the callback is on plain http
func (f *Flow[U]) cookie(value string, maxAge int) *http.Cookie {
	path, secure := "/", false
	if u, err := url.Parse(f.Provider.RedirectURL); err == nil {
		if u.Path != "" {
			path = u.Path
		}
		secure = u.Scheme == "https"
	}
	if secure {
		path = "/"
	}
	return &http.Cookie{Name: f.cookieName(), Value: value, Path: path, MaxAge: maxAge, HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode}
}

// who may redeem what a sign-in left: this client of this provider, and the
// tenant sealed adds
func (f *Flow[U]) client() []string {
	return []string{f.Provider.Issuer, f.Provider.ClientID, f.Provider.RedirectURL}
}

// safeNext is a path of this site, or "": never another host, by any of
// the spellings a browser reads as one
func safeNext(raw string) string {
	if raw == "" || len(raw) > 2048 || !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.HasPrefix(raw, "/\\") {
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

// Start sends the browser to the provider. ?next=/path says where to go
// once signed in: a path of this site, or the Flow's Next.
func (f *Flow[U]) Start(w http.ResponseWriter, r *http.Request) {
	t := trip{State: random(24), Nonce: random(24), Verifier: random(48), Next: f.next(r.URL.Query().Get("next")), Tenant: tenantOf(r)}
	to, err := f.Provider.AuthURL(r.Context(), t.State, t.Nonce, t.Verifier)
	if err != nil {
		borgo.Log(r).Error("oidc: the provider could not be reached", "err", err)
		f.fail(w, r, fmt.Errorf("%w: %v", ErrUnavailable, err))
		return
	}
	kept, err := sealed.Seal(r.Context(), "oidc sign-in", t, time.Now().Add(tripAge), f.client()...)
	if err != nil {
		borgo.Log(r).Error("oidc: the sign-in could not begin", "err", err)
		f.fail(w, r, err)
		return
	}
	http.SetCookie(w, f.cookie(kept, int(tripAge/time.Second)))
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, to, http.StatusSeeOther)
}

// Callback is where the provider sends the browser back: the code is
// exchanged, the id token checked, SignIn asked, the session set, and the
// browser sent where Start was told.
func (f *Flow[U]) Callback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var t trip
	if c, err := r.Cookie(f.cookieName()); err == nil && !sealed.Open(r.Context(), "oidc sign-in", c.Value, &t, time.Now(), f.client()...) {
		t = trip{}
	}
	// the half of the sign-in this browser kept is spent, whatever happens
	http.SetCookie(w, f.cookie("", -1))
	q := r.URL.Query()
	if t.State == "" || t.Tenant != tenantOf(r) || subtle.ConstantTimeCompare([]byte(t.State), []byte(q.Get("state"))) != 1 {
		f.fail(w, r, ErrState)
		return
	}
	if code := q.Get("error"); code != "" {
		f.fail(w, r, &ProviderError{Code: clip(code, 64), Description: clip(q.Get("error_description"), 256)})
		return
	}
	if q.Get("code") == "" {
		f.fail(w, r, ErrState)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	claims, err := f.Provider.Exchange(ctx, q.Get("code"), t.Verifier, t.Nonce)
	if err != nil {
		borgo.Log(r).Warn("oidc: the sign-in was refused", "err", err)
		f.fail(w, r, err)
		return
	}
	if f.SignIn == nil {
		f.fail(w, r, errors.New("oidc: the Flow has no SignIn"))
		return
	}
	who, err := f.SignIn(ctx, r, claims)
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
		borgo.Log(r).Error("oidc: the session could not be set", "err", err)
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, f.next(next), http.StatusSeeOther)
	return nil
}

// Logout ends the session, and sends the browser to the provider to end
// its session there when the provider has a door for it and PostLogoutURL
// is set; to LoggedOut otherwise. Mount it on POST: a link that signs
// somebody out is one any page can make them follow.
func (f *Flow[U]) Logout(w http.ResponseWriter, r *http.Request) {
	borgo.ClearSession(w)
	w.Header().Set("Cache-Control", "no-store")
	to := safeNext(f.LoggedOut)
	if to == "" {
		to = "/"
	}
	if f.PostLogoutURL != "" {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		if end, err := f.Provider.EndSessionURL(ctx, "", f.PostLogoutURL); err != nil {
			borgo.Log(r).Warn("oidc: the provider's sign-out could not be found", "err", err)
		} else if end != "" {
			to = end
		}
	}
	http.Redirect(w, r, to, http.StatusSeeOther)
}

func (f *Flow[U]) fail(w http.ResponseWriter, r *http.Request, err error) {
	if f.Fail != nil {
		f.Fail(w, r, err)
		return
	}
	if f.FailURL != "" {
		code := "refused"
		var pe *ProviderError
		switch {
		case errors.Is(err, ErrUnavailable):
			code = "unavailable"
		case errors.Is(err, ErrState):
			code = "state"
		case errors.As(err, &pe):
			code = "provider"
		case errors.Is(err, ErrToken):
			code = "token"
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

func clip(s string, n int) string {
	if len(s) > n {
		s = strings.ToValidUTF8(s[:n], "")
	}
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
}

// the most a logout request's body may be: a form of one token, which no
// provider writes past a few KiB
const maxLogoutBody = 64 << 10

// BackChannel is the address the provider calls when somebody signs out
// there, or is disabled: OpenID Connect Back-Channel Logout 1.0. Register
// it with the provider as the client's backchannel_logout_uri, and mount it
// on POST. The caller is the provider's server, with no cookie of the
// app's and no browser's headers, which borgo's CSRF check lets through:
//
//	borgo.Handle("POST /api/sso/backchannel", sso.BackChannel)
//
// It reads the form's logout_token, believes it by VerifyLogout, refuses
// a token whose id was seen before (SeenLogout), and hands it to SignOut.
// It answers 200 with Cache-Control: no-store when the sessions were
// ended, and 400 with {"error": "invalid_request"} for a token it does not
// believe - or {"error": "server_error"} when SignOut failed - as section
// 2.8 asks. The reason is in the log, never in the answer.
func (f *Flow[U]) BackChannel(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	refuse := func(code string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"error":"` + code + `"}`))
	}
	if r.Method != http.MethodPost {
		refuse("invalid_request")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxLogoutBody)
	if err := r.ParseForm(); err != nil || r.PostForm.Get("logout_token") == "" {
		refuse("invalid_request")
		return
	}
	if f.SignOut == nil {
		borgo.Log(r).Error("oidc: a logout token came, and the Flow has no SignOut")
		refuse("server_error")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	l, err := f.Provider.VerifyLogout(ctx, r.PostForm.Get("logout_token"), time.Now())
	if err != nil {
		borgo.Log(r).Warn("oidc: a logout token was refused", "err", err)
		refuse("invalid_request")
		return
	}
	// remembered a minute past its time, the leeway VerifyLogout gives it
	until := l.Expires.Add(leeway)
	seen := f.seen.check
	if f.SeenLogout != nil {
		seen = f.SeenLogout
	}
	// an id is the provider's to choose: kept with whose it is, or the
	// provider of one tenant spends the ids of another's
	id, err := sealed.Key(ctx, "oidc logout", append(f.client(), l.Issuer, l.ID)...)
	if err != nil {
		borgo.Log(r).Error("oidc: a logout token is for no tenant", "err", err)
		refuse("server_error")
		return
	}
	replayed, err := seen(ctx, id, until)
	if err != nil {
		borgo.Log(r).Error("oidc: a logout token's id could not be checked", "err", err)
		refuse("server_error")
		return
	}
	if replayed {
		borgo.Log(r).Warn("oidc: a logout token was sent again", "jti", l.ID)
		refuse("invalid_request")
		return
	}
	if err := f.SignOut(ctx, l); err != nil {
		borgo.Log(r).Error("oidc: the sessions a logout token named could not be ended", "err", err)
		if f.SeenLogout == nil {
			// this process's memory can forget it, so a provider that tries
			// again is heard
			f.seen.forget(id)
		}
		refuse("server_error")
		return
	}
	w.WriteHeader(http.StatusOK)
}

// seenLogouts is the ids of the logout tokens this process believed, each
// until its token's time is over: at most maxSeenLogouts, the ones whose
// time is over swept when it is full, and past that the oldest dropped -
// a replay of a token forgotten so signs out again, which is what it asked
type seenLogouts struct {
	mu  sync.Mutex
	ids map[string]time.Time
}

const maxSeenLogouts = 10000

func (s *seenLogouts) check(_ context.Context, id string, until time.Time) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if end, ok := s.ids[id]; ok && now.Before(end) {
		return true, nil
	}
	if s.ids == nil {
		s.ids = map[string]time.Time{}
	}
	if len(s.ids) >= maxSeenLogouts {
		var oldest string
		var oldestEnd time.Time
		for k, end := range s.ids {
			if !now.Before(end) {
				delete(s.ids, k)
				continue
			}
			if oldest == "" || end.Before(oldestEnd) {
				oldest, oldestEnd = k, end
			}
		}
		if len(s.ids) >= maxSeenLogouts {
			delete(s.ids, oldest)
		}
	}
	s.ids[id] = until
	return false, nil
}

func (s *seenLogouts) forget(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.ids, id)
}
