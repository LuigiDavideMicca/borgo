package oidc

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/sealed"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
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

// tenantWriter is the answer of a tenant's request, as the front makes it
type tenantWriter struct {
	*httptest.ResponseRecorder
	of *tenant.T
}

func (w tenantWriter) BorgoTenant() *tenant.T { return w.of }

func atTenant(h http.HandlerFunc, id string, r *http.Request) *http.Response {
	of := &tenant.T{ID: id, Origin: "https://" + id + ".example.com"}
	w := tenantWriter{httptest.NewRecorder(), of}
	h(w, r.WithContext(tenant.With(r.Context(), of)))
	return w.Result()
}

// The cookie of a sign-in in progress is a thing a page of a sibling subdomain
// can write: what is redeemed is what this app wrote, for this tenant, for
// this client of this provider, and not yet over.
func TestASignInIsRedeemedByTheTenantAndTheClientItWasBegunFor(t *testing.T) {
	f, p := newIdP(t)
	_, flow := newApp(t, f, p, func(fl *Flow[me]) { fl.FailURL = "/login" })
	p.RedirectURL = "https://a.example.com/api/sso/callback"
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(false) })
	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	begin := func() (cookie *http.Cookie, back string) {
		t.Helper()
		res := atTenant(flow.Start, "a", httptest.NewRequest("GET", "https://a.example.com/api/sso/start", nil))
		if len(res.Cookies()) != 1 {
			t.Fatalf("start: %d %v", res.StatusCode, res.Header)
		}
		at, err := noRedirect.Get(res.Header.Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(at.Header.Get("Location"))
		return res.Cookies()[0], u.RawQuery
	}
	call := func(id string, c *http.Cookie, query string) (signedIn bool, at string) {
		r := httptest.NewRequest("GET", "https://"+id+".example.com/api/sso/callback?"+query, nil)
		r.AddCookie(c)
		res := atTenant(flow.Callback, id, r)
		for _, c := range res.Cookies() {
			signedIn = signedIn || strings.Contains(c.Name, "borgo_session") && c.MaxAge > 0
		}
		return signedIn, res.Header.Get("Location")
	}
	cookie, query := begin()
	if !strings.HasPrefix(cookie.Name, "__Host-borgo_oidc") || cookie.Path != "/" || !cookie.Secure || cookie.Domain != "" {
		t.Errorf("a sibling could toss %v", cookie)
	}
	if in, _ := call("b", cookie, query); in {
		t.Error("begun at a, and signed in at b")
	}
	if in, at := call("a", cookie, query); !in {
		t.Errorf("begun at a, and not signed in there: %s", at)
	}
	// written by hand, as the flow kept it before
	_, query = begin()
	state, _ := url.ParseQuery(query)
	raw, _ := json.Marshal(trip{State: state.Get("state"), Next: "/", Tenant: "a"})
	for _, value := range []string{base64.RawURLEncoding.EncodeToString(raw), base64.RawURLEncoding.EncodeToString(raw) + ".", base64.RawURLEncoding.EncodeToString(raw) + ".AAAA"} {
		if in, at := call("a", &http.Cookie{Name: cookie.Name, Value: value}, query); in || at != "/login?error=state" {
			t.Errorf("a cookie written by hand: signed in %v, %s", in, at)
		}
	}
	// sealed for b and begun at a: the tenant inside is compared as well
	_, query = begin()
	state, _ = url.ParseQuery(query)
	atB := tenant.With(context.Background(), &tenant.T{ID: "b"})
	forged, err := sealed.Seal(atB, "oidc sign-in", trip{State: state.Get("state"), Next: "/", Tenant: "a"}, time.Now().Add(time.Minute), flow.client()...)
	if err != nil {
		t.Fatal(err)
	}
	if in, at := call("b", &http.Cookie{Name: cookie.Name, Value: forged}, query); in || at != "/login?error=state" {
		t.Errorf("a trip of a, sealed for b: signed in %v, %s", in, at)
	}
	// under the name a sibling can set
	cookie, query = begin()
	if in, _ := call("a", &http.Cookie{Name: strings.TrimPrefix(cookie.Name, "__Host-"), Value: cookie.Value}, query); in {
		t.Error("read under the name a sibling can set")
	}
	// another client of the same provider
	cookie, query = begin()
	id := p.ClientID
	p.ClientID = "another"
	if _, at := call("a", cookie, query); at != "/login?error=state" {
		t.Errorf("begun for one client and redeemed by another: %s", at)
	}
	p.ClientID = id
}

func TestTheProviderOfOneTenantSpendsNoLogoutOfAnother(t *testing.T) {
	f, p := newIdP(t)
	seen := map[string]bool{}
	_, flow := newApp(t, f, p, func(fl *Flow[me]) {
		fl.SignOut = func(context.Context, Logout) error { return nil }
		fl.SeenLogout = func(_ context.Context, id string, _ time.Time) (bool, error) {
			was := seen[id]
			seen[id] = true
			return was, nil
		}
	})
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(false) })
	token := url.Values{"logout_token": {f.signWith(logoutHeader(f), logoutClaims(f))}}.Encode()
	for _, c := range []struct {
		id   string
		want int
	}{{"a", 200}, {"b", 200}, {"a", 400}} {
		r := httptest.NewRequest("POST", "/api/sso/backchannel", strings.NewReader(token))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if res := atTenant(flow.BackChannel, c.id, r); res.StatusCode != c.want {
			t.Errorf("at %s: %d, want %d", c.id, res.StatusCode, c.want)
		}
	}
}

// Google in one tab and GitHub in another: over https the cookie is of the
// whole host, and one does not write over the other's.
func TestSignInsWithTwoProvidersInTwoTabs(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 40))
	names := map[string]bool{}
	for _, c := range []struct{ name, cookie string }{{"google", ""}, {"github", ""}, {"google", "mine"}} {
		_, p := newIdP(t)
		p.RedirectURL = "https://app.test/api/" + c.name + "/callback"
		flow := &Flow[me]{Provider: p, Cookie: c.cookie}
		w := httptest.NewRecorder()
		flow.Start(w, httptest.NewRequest("GET", "https://app.test/api/start", nil))
		set := w.Result().Cookies()
		if len(set) != 1 || !strings.HasPrefix(set[0].Name, "__Host-") {
			t.Fatalf("%s: %v", c.name, set)
		}
		if c.cookie != "" && set[0].Name != "__Host-mine" {
			t.Errorf("a name the app chose: %s", set[0].Name)
		}
		names[set[0].Name] = true
		// the same flow finds its own again
		w = httptest.NewRecorder()
		flow.Start(w, httptest.NewRequest("GET", "https://app.test/api/start", nil))
		if again := w.Result().Cookies()[0].Name; again != set[0].Name {
			t.Errorf("%s, then %s", set[0].Name, again)
		}
	}
	if len(names) != 3 {
		t.Errorf("one sign-in ends another: %v", names)
	}
}
