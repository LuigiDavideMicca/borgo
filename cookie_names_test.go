package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

type cookieWho struct{ ID int }

type writerOf struct {
	*httptest.ResponseRecorder
	t *tenant.T
}

func (w writerOf) BorgoTenant() *tenant.T { return w.t }

func cookiesOf(t *testing.T, w interface{ Header() http.Header }) map[string]*http.Cookie {
	t.Helper()
	got := map[string]*http.Cookie{}
	for _, c := range (&http.Response{Header: w.Header()}).Cookies() {
		got[c.Name] = c
	}
	return got
}

func signedAs(t *testing.T, id int) map[string]*http.Cookie {
	t.Helper()
	w := httptest.NewRecorder()
	if err := SetSession(w, cookieWho{id}, time.Hour); err != nil {
		t.Fatal(err)
	}
	return cookiesOf(t, w)
}

func whoWith(cookies ...*http.Cookie) (int, bool) {
	r := httptest.NewRequest("GET", "https://app.example/", nil)
	for _, c := range cookies {
		r.AddCookie(&http.Cookie{Name: c.Name, Value: c.Value})
	}
	who, ok := GetSession[cookieWho](r)
	return who.ID, ok
}

// Over https a cookie has the name no page of a sibling subdomain can write.
func TestASessionOverHTTPSHasANameASiblingCannotSet(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	t.Setenv("SESSION_SECURE", "0")
	before := signedAs(t, 1)["borgo_session"]
	if before == nil || before.Secure {
		t.Fatalf("over http: %+v", before)
	}
	t.Setenv("SESSION_SECURE", "1")
	set := signedAs(t, 2)
	now := set["__Host-borgo_session"]
	if now == nil || !now.Secure || !now.HttpOnly || now.Path != "/" || now.Domain != "" {
		t.Fatalf("over https: %+v", now)
	}
	if old := set["borgo_session"]; old == nil || old.MaxAge >= 0 {
		t.Errorf("the one of 1.x was left to outlive it: %+v", old)
	}
	if id, ok := whoWith(now); !ok || id != 2 {
		t.Errorf("read back: %d %v", id, ok)
	}
	// signed before the upgrade, and still signed in
	if id, ok := whoWith(before); !ok || id != 1 {
		t.Errorf("a session of 1.x: %d %v", id, ok)
	}
	// tossed beside the real one: neither taken for it, nor ambiguous
	if id, ok := whoWith(before, now); !ok || id != 2 {
		t.Errorf("beside a tossed one: %d %v", id, ok)
	}
	// a session of this server under the name anybody can set
	if id, ok := whoWith(&http.Cookie{Name: "borgo_session", Value: now.Value}); ok {
		t.Errorf("a new session was read under the old name: %d", id)
	}
	w := httptest.NewRecorder()
	ClearSession(w)
	gone := cookiesOf(t, w)
	for _, name := range []string{"__Host-borgo_session", "borgo_session"} {
		if c := gone[name]; c == nil || c.MaxAge >= 0 {
			t.Errorf("signed out, and %s stayed: %+v", name, c)
		}
	}
	// back to http: the name that was written there is the one that is read
	t.Setenv("SESSION_SECURE", "0")
	if id, ok := whoWith(now, before); !ok || id != 1 {
		t.Errorf("over http: %d %v", id, ok)
	}
}

func TestATenantOverHTTPSReadsNoCookieASiblingCouldSet(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(false) })
	of := &tenant.T{ID: "a", Origin: "https://a.example"}
	a := tenant.With(context.Background(), of)
	w := writerOf{httptest.NewRecorder(), of}
	if err := SetSession(w, cookieWho{1}, time.Hour); err != nil {
		t.Fatal(err)
	}
	set := cookiesOf(t, w)
	now := set["__Host-borgo_session"]
	if now == nil || len(set) != 1 {
		t.Fatalf("%v", set)
	}
	old := &http.Cookie{Name: "borgo_session", Value: strings.SplitN(now.Value, ".", 2)[0]}
	old.Value += "." + sessionSign(old.Value, sessionFor(of.ID, false), sessionSecret())
	read := func(c *http.Cookie) bool {
		r := httptest.NewRequest("GET", "https://a.example/", nil).WithContext(a)
		r.AddCookie(c)
		_, ok := GetSession[cookieWho](r)
		return ok
	}
	if !read(now) || read(old) {
		t.Errorf("its own %v, one a sibling can set %v", read(now), read(old))
	}
	// the token too: one that is tossed arms nothing and matches nothing
	post := func(cookie, token string) bool {
		r := httptest.NewRequest("POST", "https://a.example/api/x", strings.NewReader("a=b")).WithContext(a)
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Cookie", now.Name+"="+now.Value+"; "+cookie)
		r.Header.Set(csrfHeader, token)
		return !apiCsrfRejects(r)
	}
	if post("borgo_csrf=x", "x") {
		t.Error("a tossed token was taken")
	}
	if !post("borgo_csrf=x; __Host-borgo_csrf=y", "y") {
		t.Error("a tossed token stopped the real one")
	}
}

func TestATossedTokenDoesNotStopTheRealOne(t *testing.T) {
	for cookie, want := range map[string]string{
		"borgo_csrf=a": "a", "borgo_csrf=a; borgo_csrf=b": "",
		"__Host-borgo_csrf=a": "a", "borgo_csrf=x; __Host-borgo_csrf=a; borgo_csrf=y": "a",
		"__Host-borgo_csrf=a; __Host-borgo_csrf=b; borgo_csrf=x": "",
	} {
		r := httptest.NewRequest("POST", "/api/x", nil)
		r.Header.Set("Cookie", cookie)
		if got, present := csrfCookieValue(r); got != want || !present {
			t.Errorf("%s: %q %v, want %q", cookie, got, present, want)
		}
	}
}
