package borgo

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A2 of the attack round of 1.5.0: logout cleared the cookie and nothing
// else, so a copy of the cookie taken before kept verifying. OnLogout is
// where an app that keeps sessions on the server ends one; these hold when
// it runs, with what, and that a sign-out the store did not take is not
// answered as done.

type sessionWithID struct {
	Name string `json:"name"`
	SID  string `json:"sid"`
}

func signedInRequest(t *testing.T, principal any) *http.Request {
	t.Helper()
	rec := httptest.NewRecorder()
	if err := SetSession(rec, principal, time.Hour); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
	for _, c := range rec.Result().Cookies() {
		r.AddCookie(c)
	}
	return r
}

func TestOnLogoutEndsTheSessionTheRequestCarriesBeforeTheCookieGoes(t *testing.T) {
	auth, _ := testAuth(t)
	revoked := map[string]bool{}
	var seen SessionInfo
	auth.OnLogout = func(r *http.Request, s SessionInfo) error {
		var p sessionWithID
		if err := json.Unmarshal(s.Data, &p); err != nil {
			return err
		}
		seen = s
		revoked[p.SID] = true
		return nil
	}
	r := signedInRequest(t, sessionWithID{Name: "luigi", SID: "s-1"})
	w := httptest.NewRecorder()
	auth.LogoutHandler(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("want 204, got %d", w.Code)
	}
	if !revoked["s-1"] {
		t.Fatalf("OnLogout was not told of session s-1: %v", revoked)
	}
	if seen.IssuedAt.IsZero() {
		t.Error("the session's IssuedAt was not handed over")
	}
	if c := w.Result().Cookies(); len(c) != 1 || c[0].MaxAge != -1 {
		t.Fatalf("the cookie must still be cleared: %+v", c)
	}
}

func TestOnLogoutIsNotCalledWithoutASession(t *testing.T) {
	auth, _ := testAuth(t)
	called := false
	auth.OnLogout = func(*http.Request, SessionInfo) error { called = true; return nil }
	for name, r := range map[string]*http.Request{
		"no cookie": httptest.NewRequest(http.MethodPost, "/api/logout", nil),
		"a forged cookie": func() *http.Request {
			r := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
			r.Header.Set("Cookie", sessionCookie+"=eyJmb3JnZWQiOnRydWV9.bm90LWEtc2lnbmF0dXJl")
			return r
		}(),
	} {
		w := httptest.NewRecorder()
		auth.LogoutHandler(w, r)
		if w.Code != http.StatusNoContent {
			t.Errorf("%s: want 204, got %d", name, w.Code)
		}
		if called {
			t.Errorf("%s: OnLogout ran for a session nobody signed", name)
		}
	}
}

func TestASignOutTheStoreDidNotTakeKeepsTheCookie(t *testing.T) {
	for name, hook := range map[string]func(*http.Request, SessionInfo) error{
		"an error": func(*http.Request, SessionInfo) error { return errors.New("database is down") },
		"a panic":  func(*http.Request, SessionInfo) error { panic("store exploded") },
	} {
		t.Run(name, func(t *testing.T) {
			auth, _ := testAuth(t)
			auth.OnLogout = hook
			var events []AuthEventKind
			auth.OnEvent = func(_ *http.Request, e AuthEvent) { events = append(events, e.Kind) }
			w := httptest.NewRecorder()
			auth.LogoutHandler(w, signedInRequest(t, sessionWithID{Name: "luigi", SID: "s-2"}))
			if w.Code != http.StatusServiceUnavailable {
				t.Fatalf("want 503, got %d", w.Code)
			}
			if w.Header().Get("Retry-After") != "1" {
				t.Error("want Retry-After: 1")
			}
			if strings.Contains(w.Header().Get("Set-Cookie"), sessionCookie) {
				t.Errorf("the cookie was cleared although the session lives on: %q", w.Header().Get("Set-Cookie"))
			}
			if len(events) != 0 {
				t.Errorf("a sign-out that did not happen was reported: %v", events)
			}
		})
	}
}

func TestWithoutOnLogoutTheCookieIsAllThereIs(t *testing.T) {
	auth, _ := testAuth(t)
	w := httptest.NewRecorder()
	auth.LogoutHandler(w, signedInRequest(t, sessionWithID{Name: "luigi", SID: "s-3"}))
	if w.Code != http.StatusNoContent {
		t.Fatalf("want 204, got %d", w.Code)
	}
}
