package borgo

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

type crossSiteMe struct {
	ID int `json:"id"`
}

// crossSiteFront is a front over the registry the test filled, as serveFront
// builds it, with what each handler saw of the session written in its answer
func crossSiteFront(t *testing.T, app *appMiddleware, m *metrics, maxBody int64) http.Handler {
	t.Helper()
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	restoreRegistry(t)
	routesMu.Lock()
	before, beforeCross := routes, crossSite
	routes, crossSite = map[string]http.HandlerFunc{}, map[string]bool{}
	routesMu.Unlock()
	t.Cleanup(func() {
		routesMu.Lock()
		routes, crossSite = before, beforeCross
		routesMu.Unlock()
		crossSiteTable.Store(nil)
	})
	says := func(name string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			RenewSession[crossSiteMe](w, r, 0, time.Hour)
			me, ok := GetSession[crossSiteMe](r)
			_, once := verifiedEnvelope(r)
			_, err := r.Cookie(sessionCookie)
			out := name + ": nobody"
			if ok || me.ID != 0 || once || err == nil || len(r.Cookies()) > 0 {
				out = name + ": somebody"
			}
			if err := r.ParseForm(); err != nil {
				BindError(w, err)
				return
			}
			w.Write([]byte(out))
		}
	}
	base := "/" + t.Name()
	routes["POST /api"+base+"/transfer"] = says("transfer")
	routes["GET /api"+base+"/{x}"] = says("get")
	// the pattern that would swallow its neighbour, were the neighbour not
	// the more specific of the two
	HandleCrossSite("POST /api"+base+"/{x}", says("acs"))
	mux, _, _ := mountRoutes()
	u, _ := url.Parse("http://127.0.0.1:1")
	return newFrontHandler(Middleware(mux), frontOptions{csrf: true, app: app, metrics: m, maxBody: maxBody}, u, testInternalKey, testRenderWait)
}

// the victim's browser as it sends a form a page of another site posted,
// every cookie included, as SameSite=None or an old browser would
func victimsForm(t *testing.T, path, body string) *http.Request {
	t.Helper()
	rec := httptest.NewRecorder()
	if err := SetSession(rec, crossSiteMe{ID: 7}, time.Hour); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.Header.Set("Origin", "https://idp.example")
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	r.AddCookie(rec.Result().Cookies()[0])
	r.AddCookie(&http.Cookie{Name: csrfCookie, Value: "victims-token"})
	r.AddCookie(&http.Cookie{Name: "app_second_session", Value: "x"})
	return r
}

func crossSiteAnswer(h http.Handler, r *http.Request) (int, string, http.Header) {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w.Code, w.Body.String(), w.Header()
}

func TestACrossSiteRouteTakesAPostFromAnySiteAndLendsItNoSession(t *testing.T) {
	m := newMetrics(time.Now())
	front := crossSiteFront(t, nil, m, 64)
	base := "/api/" + t.Name()
	code, body, h := crossSiteAnswer(front, victimsForm(t, base+"/acs", "a=b"))
	if code != 200 || body != "acs: nobody" {
		t.Fatalf("%d %q", code, body)
	}
	if h.Get("Set-Cookie") != "" {
		t.Errorf("a session was renewed for another site's post: %q", h.Get("Set-Cookie"))
	}
	// counted under its pattern, and its body bounded, as every route's
	if text := m.render(time.Now()); !strings.Contains(text, `route="POST `+base+`/{x}",status="200"`) {
		t.Errorf("not counted under its pattern:\n%s", text)
	}
	if code, _, _ := crossSiteAnswer(front, victimsForm(t, base+"/acs", "a="+strings.Repeat("b", 100))); code != http.StatusRequestEntityTooLarge {
		t.Errorf("a body past the limit: %d", code)
	}
}

func TestEveryOtherRouteStaysProtectedBesideACrossSiteOne(t *testing.T) {
	front := crossSiteFront(t, nil, nil, 0)
	base := "/api/" + t.Name()
	for _, path := range []string{
		base + "/transfer",
		// the more specific route, by every spelling that could be read as the other
		base + "/./transfer", base + "/x/../transfer", base + "//transfer", base + "/%74ransfer", base + "/transfer/",
		base + "/acs/../transfer", "/api/healthz-nobody",
	} {
		code, body, _ := crossSiteAnswer(front, victimsForm(t, path, "a=b"))
		if strings.Contains(body, "transfer") && code == 200 {
			t.Errorf("%s: another site's post reached it: %d %q", path, code, body)
		}
	}
	if code, body, _ := crossSiteAnswer(front, victimsForm(t, base+"/transfer", "a=b")); code != 403 || body != "invalid csrf token" {
		t.Errorf("the neighbour: %d %q", code, body)
	}
	// only its own method: a PUT is refused as before
	r := victimsForm(t, base+"/acs", "a=b")
	r.Method = "PUT"
	if code, _, _ := crossSiteAnswer(front, r); code != 403 {
		t.Errorf("a PUT at its address: %d", code)
	}
	// and the GET of the same path has its session
	g := victimsForm(t, base+"/acs", "")
	g.Method, g.Body = "GET", http.NoBody
	if _, body, _ := crossSiteAnswer(front, g); body != "get: somebody" {
		t.Errorf("the GET beside it: %q", body)
	}
}

// api/middleware.go runs before the route: it is lent no session either, a
// session it sets itself is not read, and a path it rewrites is judged as
// what it became
func TestTheAppsMiddlewareIsLentNoSessionForACrossSiteRoute(t *testing.T) {
	base := "/api/" + t.Name()
	saw := ""
	app := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			saw = "nobody"
			if _, ok := GetSession[crossSiteMe](r); ok || r.Header.Get("Cookie") != "" {
				saw = "somebody"
			}
			switch {
			case r.URL.Query().Has("as"):
				r = WithSession(r, crossSiteMe{ID: 9})
			case r.URL.Query().Has("away"):
				r.URL.Path = base + "/transfer"
			case r.URL.Query().Has("toward"):
				r.URL.Path = base + "/acs"
			}
			next.ServeHTTP(w, r)
		})
	}}
	front := crossSiteFront(t, app, nil, 0)
	for path, want := range map[string]struct {
		code      int
		body, saw string
	}{
		base + "/acs":      {200, "acs: nobody", "nobody"},
		base + "/acs?as":   {200, "acs: nobody", "nobody"},
		base + "/acs?away": {403, "invalid csrf token", "nobody"},
		// it was the transfer's when the middleware saw it, and is the
		// cross-site route's when it is answered
		base + "/transfer?toward": {200, "acs: nobody", "somebody"},
	} {
		code, body, _ := crossSiteAnswer(front, victimsForm(t, path, "a=b"))
		if code != want.code || body != want.body || saw != want.saw {
			t.Errorf("%s: %d %q, the middleware saw %s; want %+v", path, code, body, saw, want)
		}
	}
}

// an api served alone has no csrf check to be let through: the session is
// withheld there too, and on the internal listener the loaders call
func TestACrossSiteRouteIsLentNoSessionOnAnyPort(t *testing.T) {
	crossSiteFront(t, nil, nil, 0)
	path := "/api/" + t.Name() + "/acs"
	mux := crossSiteTable.Load().mux
	alone := apiOnlyHandler(nil, 0, nil, mux, nil)
	if _, body, _ := crossSiteAnswer(alone, victimsForm(t, path, "a=b")); body != "acs: nobody" {
		t.Errorf("an api alone: %q", body)
	}
	inside := internalHandler(testInternalKey, nil, Middleware(mux), nil)
	r := victimsForm(t, path, "a=b")
	r.Header.Set(internalKeyHeader, testInternalKey)
	if _, body, _ := crossSiteAnswer(inside, r); body != "acs: nobody" {
		t.Errorf("the internal listener: %q", body)
	}
	// the handler alone, as a test of the app's or its own server calls it
	if _, body, _ := crossSiteAnswer(mux, victimsForm(t, path, "a=b")); body != "acs: nobody" {
		t.Errorf("the mux alone: %q", body)
	}
}

func TestHandleCrossSiteRefusesWhatItIsNotFor(t *testing.T) {
	h := func(http.ResponseWriter, *http.Request) {}
	for pattern, want := range map[string]string{
		"GET /api/acs":    "a POST",
		"DELETE /api/acs": "a POST",
		"/api/acs":        `"METHOD /path"`,
	} {
		func() {
			defer func() {
				msg, _ := recover().(string)
				if !strings.HasPrefix(msg, "borgo.HandleCrossSite: ") || !strings.Contains(msg, want) {
					t.Errorf("%q: %q", pattern, msg)
				}
			}()
			HandleCrossSite(pattern, h)
		}()
	}
	func() {
		defer func() {
			if msg, _ := recover().(string); !strings.Contains(msg, "nil handler") {
				t.Errorf("nil: %q", msg)
			}
		}()
		HandleCrossSite("POST /api/"+t.Name(), nil)
	}()
}
