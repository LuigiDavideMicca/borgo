package oidc

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo"
)

type me struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

// an app of the test's own: the three handlers on a mux, and /me reading
// the session borgo set
func newApp(t *testing.T, f *idp, p *Provider, configure func(*Flow[me])) (*httptest.Server, *Flow[me]) {
	t.Helper()
	t.Setenv("SESSION_SECRET", "a-test-secret-that-is-long-enough-to-sign")
	mux := http.NewServeMux()
	app := httptest.NewServer(mux)
	t.Cleanup(app.Close)
	p.RedirectURL = app.URL + "/api/sso/callback"
	flow := &Flow[me]{
		Provider: p,
		SignIn: func(ctx context.Context, r *http.Request, c Claims) (me, error) {
			if !c.EmailVerified {
				return me{}, errors.New("an address nobody verified")
			}
			return me{ID: c.Issuer + "|" + c.Subject, Email: c.Email}, nil
		},
	}
	if configure != nil {
		configure(flow)
	}
	mux.HandleFunc("GET /api/sso/start", flow.Start)
	mux.HandleFunc("GET /api/sso/callback", flow.Callback)
	mux.HandleFunc("POST /api/sso/logout", flow.Logout)
	mux.HandleFunc("GET /me", func(w http.ResponseWriter, r *http.Request) {
		who, ok := borgo.GetSession[me](r)
		if !ok {
			http.Error(w, "nobody", http.StatusUnauthorized)
			return
		}
		w.Write([]byte(who.ID + " " + who.Email))
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("page " + r.URL.Path)) })
	return app, flow
}

func browser(t *testing.T) *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar}
}

func body(t *testing.T, res *http.Response) string {
	t.Helper()
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return string(b)
}

// a browser follows the whole sign-in, across the app and the provider,
// and comes back signed in, where it asked to go
func TestASignInThroughTheProviderSetsBorgosSession(t *testing.T) {
	f, p := newIdP(t)
	app, _ := newApp(t, f, p, nil)
	b := browser(t)
	res, err := b.Get(app.URL + "/api/sso/start?next=/projects/7")
	if err != nil {
		t.Fatal(err)
	}
	if got := body(t, res); res.Request.URL.Path != "/projects/7" || got != "page /projects/7" {
		t.Fatalf("landed on %s: %q", res.Request.URL, got)
	}
	res, _ = b.Get(app.URL + "/me")
	if got := body(t, res); got != f.srv.URL+"|user-7 ada@example.test" {
		t.Fatalf("/me: %d %q", res.StatusCode, got)
	}
	// the sign-in's own cookie is spent
	u, _ := url.Parse(app.URL + "/api/sso/callback")
	for _, c := range b.Jar.Cookies(u) {
		if c.Name == "borgo_oidc" {
			t.Errorf("the sign-in's cookie outlived it: %v", c)
		}
	}
}

func TestACallbackThatIsNotThisBrowsersSignsNobodyIn(t *testing.T) {
	f, p := newIdP(t)
	app, _ := newApp(t, f, p, func(fl *Flow[me]) { fl.FailURL = "/login" })
	noRedirect := func(c *http.Client) *http.Client {
		c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		return c
	}
	// no cookie at all: a link somebody was sent
	res, _ := noRedirect(browser(t)).Get(app.URL + "/api/sso/callback?code=code-x&state=whatever")
	if res.StatusCode != http.StatusSeeOther || res.Header.Get("Location") != "/login?error=state" {
		t.Fatalf("no cookie: %d %s", res.StatusCode, res.Header.Get("Location"))
	}
	// this browser began a sign-in, and is handed another's state
	b := noRedirect(browser(t))
	res, _ = b.Get(app.URL + "/api/sso/start")
	if res.StatusCode != http.StatusSeeOther || !strings.HasPrefix(res.Header.Get("Location"), f.srv.URL+"/authorize?") {
		t.Fatalf("start: %d %s", res.StatusCode, res.Header.Get("Location"))
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Error("the redirect to the provider may be cached")
	}
	var cookie *http.Cookie
	for _, c := range res.Cookies() {
		if c.Name == "borgo_oidc" {
			cookie = c
		}
	}
	if cookie == nil || !cookie.HttpOnly || cookie.Path != "/api/sso/callback" || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != 600 {
		t.Fatalf("the sign-in's cookie: %+v", cookie)
	}
	res, _ = b.Get(app.URL + "/api/sso/callback?code=code-x&state=another")
	if res.Header.Get("Location") != "/login?error=state" {
		t.Fatalf("another state: %s", res.Header.Get("Location"))
	}
	// and it is spent: the right state afterwards finds no cookie
	res, _ = b.Get(app.URL + "/me")
	if res.StatusCode != http.StatusUnauthorized {
		t.Error("somebody is signed in")
	}
}

func TestTheProvidersRefusalAndSignInsRefusalAreFailures(t *testing.T) {
	f, p := newIdP(t)
	var failed error
	app, _ := newApp(t, f, p, func(fl *Flow[me]) {
		fl.Fail = func(w http.ResponseWriter, r *http.Request, err error) {
			failed = err
			http.Error(w, "no", http.StatusForbidden)
		}
	})
	f.refuseAll = "access_denied"
	res, _ := browser(t).Get(app.URL + "/api/sso/start")
	var pe *ProviderError
	if res.StatusCode != http.StatusForbidden || !errors.As(failed, &pe) || pe.Code != "access_denied" {
		t.Fatalf("the person said no: %d %v", res.StatusCode, failed)
	}
	f.refuseAll = ""
	f.claims["email_verified"] = false
	failed = nil
	b := browser(t)
	res, _ = b.Get(app.URL + "/api/sso/start")
	if res.StatusCode != http.StatusForbidden || failed == nil || failed.Error() != "an address nobody verified" {
		t.Fatalf("SignIn's refusal: %d %v", res.StatusCode, failed)
	}
	if res, _ := b.Get(app.URL + "/me"); res.StatusCode != http.StatusUnauthorized {
		t.Error("a refused sign-in set a session")
	}
}

// next is a path of this site, or the Flow's default: never another host
func TestNextNeverLeavesTheSite(t *testing.T) {
	for raw, want := range map[string]string{
		"/projects/7?tab=1":    "/projects/7?tab=1",
		"//evil.example/x":     "/home",
		"/\\evil.example":      "/home",
		"https://evil.example": "/home",
		"/a\nb":                "/home",
		"":                     "/home",
	} {
		fl := &Flow[me]{Next: "/home"}
		if got := fl.next(raw); got != want {
			t.Errorf("next %q: %q, want %q", raw, got, want)
		}
	}
	if got := (&Flow[me]{Next: "//evil.example"}).next(""); got != "/" {
		t.Errorf("a Next that leaves the site: %q", got)
	}
}

func TestLogoutEndsTheSessionHereAndAtTheProvider(t *testing.T) {
	f, p := newIdP(t)
	app, _ := newApp(t, f, p, func(fl *Flow[me]) { fl.PostLogoutURL = "https://app.example/goodbye" })
	b := browser(t)
	if res, _ := b.Get(app.URL + "/api/sso/start"); res.StatusCode != 200 {
		t.Fatal("not signed in")
	}
	b.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := b.Post(app.URL+"/api/sso/logout", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	loc, _ := url.Parse(res.Header.Get("Location"))
	if res.StatusCode != http.StatusSeeOther || !strings.HasPrefix(loc.String(), f.srv.URL+"/logout?") ||
		loc.Query().Get("client_id") != "borgo-app" || loc.Query().Get("post_logout_redirect_uri") != "https://app.example/goodbye" {
		t.Fatalf("logout: %d %s", res.StatusCode, loc)
	}
	if res, _ := b.Get(app.URL + "/me"); res.StatusCode != http.StatusUnauthorized {
		t.Error("the session outlived the logout")
	}
	// a provider with no door for it: this app's session alone, to LoggedOut
	f.noEnd = true
	f2, p2 := newIdP(t)
	f2.noEnd = true
	app2, _ := newApp(t, f2, p2, func(fl *Flow[me]) { fl.PostLogoutURL = "https://app.example/goodbye"; fl.LoggedOut = "/bye" })
	c := browser(t)
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, _ = c.Post(app2.URL+"/api/sso/logout", "", nil)
	if res.Header.Get("Location") != "/bye" {
		t.Fatalf("logout without the provider's door: %s", res.Header.Get("Location"))
	}
}

func TestAProviderThatCannotBeReachedFailsTheStart(t *testing.T) {
	f, p := newIdP(t)
	app, _ := newApp(t, f, p, func(fl *Flow[me]) { fl.FailURL = "/login?from=sso" })
	f.srv.Close()
	c := browser(t)
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, _ := c.Get(app.URL + "/api/sso/start")
	if res.Header.Get("Location") != "/login?from=sso&error=unavailable" {
		t.Fatalf("%d %s", res.StatusCode, res.Header.Get("Location"))
	}
}
