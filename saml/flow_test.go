package saml

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/saml/v2/samltest"
	"github.com/LuigiDavideMicca/borgo/v2"
)

func TestMain(m *testing.M) {
	os.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	os.Exit(m.Run())
}

type me struct {
	Name string `json:"name"`
}

func flowOf(r *rig) *Flow[me] {
	return &Flow[me]{Provider: r.sp, FailURL: "/login", SignIn: func(_ context.Context, _ *http.Request, a Assertion) (me, error) {
		return me{a.NameID}, nil
	}}
}

// browser keeps the cookies a site set, and sends them back to that site's
// pages by their path; with another site's post it sends none
type browser struct {
	t       *testing.T
	cookies map[string]*http.Cookie
}

func (b *browser) sees(res *http.Response) {
	if b.cookies == nil {
		b.cookies = map[string]*http.Cookie{}
	}
	for _, c := range res.Cookies() {
		if c.MaxAge < 0 {
			delete(b.cookies, c.Name)
			continue
		}
		b.cookies[c.Name] = c
	}
}

func (b *browser) get(h http.HandlerFunc, target string) *http.Response {
	b.t.Helper()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	for _, c := range b.cookies {
		if strings.HasPrefix(req.URL.Path, c.Path) {
			req.AddCookie(c)
		}
	}
	rec := httptest.NewRecorder()
	h(rec, req)
	b.sees(rec.Result())
	return rec.Result()
}

func (b *browser) post(h http.HandlerFunc, form url.Values) *http.Response {
	b.t.Helper()
	req := httptest.NewRequest(http.MethodPost, acs, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Origin", "https://idp.test")
	rec := httptest.NewRecorder()
	h(rec, req)
	b.sees(rec.Result())
	return rec.Result()
}

func (b *browser) starts(f *Flow[me], next string) (request string) {
	b.t.Helper()
	res := b.get(f.Start, "/api/saml/start?next="+url.QueryEscape(next))
	request, err := samltest.RequestID(res.Header.Get("Location"))
	if err != nil || request == "" {
		b.t.Fatalf("start: %d, %v", res.StatusCode, err)
	}
	return request
}

func (r *rig) form(request, name string) url.Values {
	return url.Values{"SAMLResponse": {r.post(r.answer(func(a *samltest.Answer) { a.InResponseTo, a.NameID = request, name }))}}
}

func goesTo(t *testing.T, what string, res *http.Response, want string) string {
	t.Helper()
	at := res.Header.Get("Location")
	if res.StatusCode != http.StatusSeeOther || !strings.HasPrefix(at, want) {
		t.Fatalf("%s: %d to %q, want %q", what, res.StatusCode, at, want)
	}
	return at
}

func signedIn(res *http.Response) bool {
	for _, c := range res.Cookies() {
		if strings.Contains(c.Name, "borgo_session") && c.MaxAge > 0 {
			return true
		}
	}
	return false
}

func TestASignInThroughTheFlow(t *testing.T) {
	r := newRig(t, true)
	f := flowOf(r)
	b := &browser{t: t}
	request := b.starts(f, "/invoices?page=2")
	c := b.cookies[f.cookieName()]
	if c == nil || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteLaxMode || c.Path != "/" {
		t.Fatalf("the cookie: %+v", c)
	}
	res := b.post(f.ACS, r.form(request, "ada"))
	if signedIn(res) {
		t.Fatal("the post itself signed somebody in")
	}
	at := goesTo(t, "acs", res, "/api/saml/callback?t=")
	res = b.get(f.Callback, at)
	goesTo(t, "callback", res, "/invoices?page=2")
	if !signedIn(res) {
		t.Fatal("no session")
	}
	// once, and the half in the browser is spent with it
	if len(b.cookies) != 1 { // the session
		t.Error("the cookie stayed")
	}
	goesTo(t, "the callback again", b.get(f.Callback, at), "/login?error=state")
	goesTo(t, "the answer again", b.post(f.ACS, r.form(request, "ada")), "/api/saml/callback") // another assertion: a new one is signed each time
}

// The attacker signs in at the provider as themselves, keeps the answer or
// the address ACS sent them to, and has the visitor's browser open it: the
// visitor would then work, and write, in the attacker's account.
func TestAnAnswerSignsInTheBrowserThatAskedAndNoOther(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	attacker, visitor := &browser{t: t}, &browser{t: t}

	request := attacker.starts(f, "/")
	at := goesTo(t, "acs", attacker.post(f.ACS, r.form(request, "eve")), "/api/saml/callback?t=")
	res := visitor.get(f.Callback, at)
	goesTo(t, "the attacker's address", res, "/login?error=state")
	if signedIn(res) {
		t.Fatal("signed in as the attacker")
	}
	goesTo(t, "and spent by it", attacker.get(f.Callback, at), "/login?error=state")

	// with a sign-in of the visitor's own under way as well
	visitor.starts(f, "/")
	request = attacker.starts(f, "/")
	at = goesTo(t, "acs", visitor.post(f.ACS, r.form(request, "eve")), "/api/saml/callback?t=")
	res = visitor.get(f.Callback, at)
	goesTo(t, "the attacker's answer, posted by the visitor", res, "/login?error=state")
	if signedIn(res) {
		t.Fatal("signed in as the attacker")
	}

	// a cookie of an empty request against an answer of none
	visitor.cookies = map[string]*http.Cookie{f.cookieName(): f.cookie("e30", 60)}
	goesTo(t, "an unsolicited answer", visitor.post(f.ACS, r.form("", "eve")), "/login?error=state")
	goesTo(t, "a token nobody gave", visitor.get(f.Callback, "/api/saml/callback?t=x"), "/login?error=state")
	goesTo(t, "no token", visitor.get(f.Callback, "/api/saml/callback"), "/login?error=state")
}

func TestASignInTheProviderBeganIsTakenWhereItIsAskedFor(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	r.sp.cfg.IdPInitiated = true
	b := &browser{t: t}
	b.starts(f, "/left/behind")
	form := r.form("", "ada")
	form.Set("RelayState", "https://evil.test/")
	at := goesTo(t, "acs", b.post(f.ACS, form), "/api/saml/callback?t=")
	res := b.get(f.Callback, at)
	if goesTo(t, "callback", res, "/"); res.Header.Get("Location") != "/" || !signedIn(res) {
		t.Fatalf("to %q", res.Header.Get("Location"))
	}
	// an answer to a request is still matched with the browser
	request := (&browser{t: t}).starts(f, "/")
	at = goesTo(t, "acs", b.post(f.ACS, r.form(request, "eve")), "/api/saml/callback?t=")
	goesTo(t, "another browser's", b.get(f.Callback, at), "/login?error=state")
}

func TestTheFlowSendsNobodyToAnotherSite(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	for _, next := range []string{"https://evil.test", "//evil.test", `/\evil.test`, "/\t/evil.test", "javascript:alert(1)", "/" + strings.Repeat("a", 3000)} {
		b := &browser{t: t}
		form := r.form(b.starts(f, next), "ada")
		form.Set("RelayState", next)
		res := b.get(f.Callback, goesTo(t, "acs", b.post(f.ACS, form), "/api/saml/callback?t="))
		if at := res.Header.Get("Location"); at != "/" {
			t.Errorf("next %.40q went to %q", next, at)
		}
	}
}

func TestTheFlowSaysWhatWentWrong(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	b := &browser{t: t}
	junk := url.Values{"SAMLResponse": {"anKr"}}
	goesTo(t, "junk", b.post(f.ACS, junk), "/login?error=answer")
	goesTo(t, "nothing", b.post(f.ACS, url.Values{}), "/login?error=answer")
	goesTo(t, "too much", b.post(f.ACS, url.Values{"SAMLResponse": {strings.Repeat("A", 2*maxBody)}}), "/login?error=answer")

	f.SignIn = func(context.Context, *http.Request, Assertion) (me, error) {
		return me{}, errors.New("nobody's account")
	}
	at := goesTo(t, "acs", b.post(f.ACS, r.form(b.starts(f, "/"), "ada")), "/api/saml/callback?t=")
	goesTo(t, "SignIn refuses", b.get(f.Callback, at), "/login?error=refused")

	r.sp.cfg.Store = downStore{}
	goesTo(t, "the store is down", b.post(f.ACS, r.form(b.starts(f, "/"), "ada")), "/login?error=unavailable")
	goesTo(t, "the store is down, on the way back", b.get(f.Callback, "/api/saml/callback?t=x"), "/login?error=unavailable")

	f.FailURL = ""
	if res := b.post(f.ACS, junk); res.StatusCode != http.StatusBadRequest {
		t.Errorf("without FailURL: %d", res.StatusCode)
	}
	var got error
	f.Fail = func(w http.ResponseWriter, _ *http.Request, err error) { got = err; w.WriteHeader(http.StatusTeapot) }
	if res := b.post(f.ACS, junk); res.StatusCode != http.StatusTeapot || !errors.Is(got, ErrInvalid) {
		t.Errorf("Fail: %d, %v", res.StatusCode, got)
	}
}

func TestThenHoldsTheSignInForASecondStep(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	f.Then = func(w http.ResponseWriter, _ *http.Request, who me, next string) (bool, error) {
		if who.Name == "ada" {
			w.Header().Set("Location", "/second?next="+url.QueryEscape(next))
			w.WriteHeader(http.StatusSeeOther)
			return true, nil
		}
		return false, nil
	}
	for name, want := range map[string]string{"ada": "/second?next=%2Fx", "bob": "/x"} {
		b := &browser{t: t}
		at := goesTo(t, "acs", b.post(f.ACS, r.form(b.starts(f, "/x"), name)), "/api/saml/callback?t=")
		res := b.get(f.Callback, at)
		goesTo(t, name, res, want)
		if signedIn(res) != (name == "bob") {
			t.Errorf("%s: signed in %v", name, signedIn(res))
		}
	}
}

// Twenty requests with one answer at one moment: one is taken.
func TestAnAnswerIsUsedOnceHoweverManyComeAtOnce(t *testing.T) {
	r := newRig(t, false)
	posted := r.post(r.answer(nil))
	var wg sync.WaitGroup
	var mu sync.Mutex
	taken := 0
	for range 20 {
		wg.Go(func() {
			if _, err := r.verify(posted); err == nil {
				mu.Lock()
				taken++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if taken != 1 {
		t.Fatalf("taken %d times", taken)
	}
}

func TestTheMemoryForgets(t *testing.T) {
	m := &memory{}
	ctx := context.Background()
	m.Put(ctx, "old", []byte("x"), time.Now().Add(-time.Second))
	if got, _ := m.Take(ctx, "old"); got != nil {
		t.Error("an answer past its time was given back")
	}
	m.Seen(ctx, "gone", time.Now().Add(-time.Second))
	m.swept = time.Time{}
	m.Seen(ctx, "new", time.Now().Add(time.Hour))
	if len(m.held) != 1 {
		t.Errorf("%d held", len(m.held))
	}
}

func freePort(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	return port
}

// The whole of it as an app mounts it, over HTTP and with borgo's own CSRF
// check in front: the provider's post comes from another site, with that
// site's Origin and without a token, and goes through; the same post to a
// route that did not ask for it does not.
func TestMountedInAnApp(t *testing.T) {
	r := newRig(t, false)
	f := flowOf(r)
	borgo.Handle("GET /api/saml/metadata", f.Metadata)
	borgo.Handle("GET /api/saml/start", f.Start)
	borgo.HandleCrossSite("POST /api/saml/acs", f.ACS)
	borgo.Handle("GET /api/saml/callback", f.Callback)
	borgo.Handle("POST /api/other", f.ACS)

	t.Setenv("BORGO_HOST", "127.0.0.1")
	port, apiPort := freePort(t), freePort(t)
	t.Setenv("PORT", port)
	t.Setenv("API_PORT", apiPort)
	renderer := httptest.NewServer(http.NotFoundHandler())
	defer renderer.Close()
	t.Setenv("BORGO_RENDER_URL", renderer.URL)
	t.Setenv("BORGO_INTERNAL_KEY", strings.Repeat("0123456789abcdef", 4))
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- borgo.ServeContext(ctx) }()
	defer func() { stop(); <-done }()
	base := "http://127.0.0.1:" + port
	client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var res *http.Response
	var err error
	for range 300 {
		if res, err = client.Get(base + "/api/saml/start?next=/in"); err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	request, err := samltest.RequestID(res.Header.Get("Location"))
	if err != nil {
		t.Fatalf("start: %d %v", res.StatusCode, err)
	}
	half := res.Cookies()[0]
	post := func(path string) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, base+path, strings.NewReader(r.form(request, "ada").Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Origin", "https://idp.test")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	if res := post("/api/other"); res.StatusCode != http.StatusForbidden {
		t.Errorf("a route that did not ask for it: %d", res.StatusCode)
	}
	at := goesTo(t, "acs", post("/api/saml/acs"), "/api/saml/callback?t=")
	req, _ := http.NewRequest(http.MethodGet, base+at, nil)
	req.AddCookie(half)
	if res, err = client.Do(req); err != nil {
		t.Fatal(err)
	}
	goesTo(t, "callback", res, "/in")
	if !signedIn(res) {
		t.Errorf("no session: %v", res.Cookies())
	}
}

// Two providers in two tabs: over https the cookie is of the whole host, and
// one sign-in does not write over the other's.
func TestSignInsWithTwoProvidersInTwoTabs(t *testing.T) {
	names := map[string]bool{}
	for _, at := range []string{"okta", "entra"} {
		r := newRig(t, false)
		file := filepath.Join(t.TempDir(), "idp.xml")
		if err := os.WriteFile(file, r.idp.Metadata(), 0o600); err != nil {
			t.Fatal(err)
		}
		sp, err := New(Config{EntityID: spID, ACSURL: "https://app.example.com/api/" + at + "/acs", MetadataFile: file})
		if err != nil {
			t.Fatal(err)
		}
		r.sp = sp
		w := httptest.NewRecorder()
		flowOf(r).Start(w, httptest.NewRequest("GET", "https://app.example.com/api/"+at+"/start", nil))
		set := w.Result().Cookies()
		if len(set) != 1 || !strings.HasPrefix(set[0].Name, "__Host-borgo_saml") {
			t.Fatalf("%s: %v", at, set)
		}
		names[set[0].Name] = true
	}
	if len(names) != 2 {
		t.Errorf("one sign-in ends another: %v", names)
	}
}
