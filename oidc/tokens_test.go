package oidc

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// what the token endpoint answered beside the id token reaches SignIn, so
// an app can keep the refresh token and ask the provider again later
func TestExchangeHandsOverTheProvidersTokens(t *testing.T) {
	f, p := newIdP(t)
	var got Claims
	app, _ := newApp(t, f, p, func(fl *Flow[me]) {
		fl.SignIn = func(ctx context.Context, r *http.Request, c Claims) (me, error) {
			got = c
			return me{ID: c.Subject}, nil
		}
	})
	before := time.Now()
	if _, err := browser(t).Get(app.URL + "/api/sso/start"); err != nil {
		t.Fatal(err)
	}
	tk := got.Tokens
	if tk.AccessToken != "x" || tk.RefreshToken != "refresh-1" || tk.TokenType != "Bearer" {
		t.Fatalf("%+v", tk)
	}
	if tk.Expiry.Before(before.Add(59*time.Minute)) || tk.Expiry.After(time.Now().Add(61*time.Minute)) {
		t.Errorf("expiry %v", tk.Expiry)
	}
}

func TestRefreshSaysWhetherTheProviderStillStandsBehindTheSignIn(t *testing.T) {
	f, p := newIdP(t)
	f.refresh = "refresh-1"
	tk, err := p.Refresh(context.Background(), "refresh-1")
	if err != nil {
		t.Fatal(err)
	}
	// expires_in written as a string, and no new refresh token: the old one stays
	if tk.AccessToken != "access-2" || tk.RefreshToken != "refresh-1" || tk.Expiry.IsZero() {
		t.Errorf("%+v", tk)
	}
	if f.got.Get("grant_type") != "refresh_token" || f.gotBasic != [2]string{"borgo-app", "s3cret"} {
		t.Errorf("asked with %v as %v", f.got, f.gotBasic)
	}
	// the person was disabled, or their session ended, at the provider
	f.refresh = ""
	_, err = p.Refresh(context.Background(), "refresh-1")
	var pe *ProviderError
	if !errors.As(err, &pe) || pe.Code != "invalid_grant" || pe.Description != "Session not active" {
		t.Errorf("a refused refresh: %v", err)
	}
	if _, err := p.Refresh(context.Background(), ""); err == nil {
		t.Error("a refresh with no token")
	}
	// a provider that does not answer is not a refusal of the person
	f.srv.Close()
	p2 := &Provider{Issuer: p.Issuer, ClientID: p.ClientID, RedirectURL: p.RedirectURL}
	if _, err := p2.Refresh(context.Background(), "refresh-1"); err == nil || errors.As(err, &pe) {
		t.Errorf("an unreachable provider: %v", err)
	}
}

// the token endpoint's refusal of a code stays "refused" for FailURL, as
// it was before the endpoint's own words were read
func TestARefusedCodeIsStillRefusedNotTheProvidersWord(t *testing.T) {
	_, p := newIdP(t)
	_, err := p.Exchange(context.Background(), "no-such-code", "v", "n")
	var pe *ProviderError
	if err == nil || errors.As(err, &pe) || !strings.Contains(err.Error(), "invalid_grant") {
		t.Errorf("%v", err)
	}
}

// Then holds the sign-in for a second step of the app's: no session, the
// app's own answer, the next the trip carried; Finish completes it later
func TestThenHoldsASignInForASecondStep(t *testing.T) {
	f, p := newIdP(t)
	var held me
	var heldNext string
	app, flow := newApp(t, f, p, func(fl *Flow[me]) {
		fl.Then = func(w http.ResponseWriter, r *http.Request, who me, next string) (bool, error) {
			if who.Email == "pass@example.test" {
				return false, nil
			}
			held, heldNext = who, next
			http.Redirect(w, r, "/login/code?next="+url.QueryEscape(next), http.StatusSeeOther)
			return true, nil
		}
	})
	app.Config.Handler.(*http.ServeMux).HandleFunc("POST /login/code", func(w http.ResponseWriter, r *http.Request) {
		if err := flow.Finish(w, r, held, heldNext); err != nil {
			http.Error(w, err.Error(), 500)
		}
	})
	b := browser(t)
	res, err := b.Get(app.URL + "/api/sso/start?next=/projects/7")
	if err != nil {
		t.Fatal(err)
	}
	if got := body(t, res); res.Request.URL.Path != "/login/code" || res.Request.URL.Query().Get("next") != "/projects/7" {
		t.Fatalf("landed on %s: %q", res.Request.URL, got)
	}
	if held.ID != f.srv.URL+"|user-7" || heldNext != "/projects/7" {
		t.Fatalf("held %+v for %q", held, heldNext)
	}
	res, _ = b.Get(app.URL + "/me")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("signed in before the second step: %d %s", res.StatusCode, body(t, res))
	}
	// the second step passed
	res, err = b.Post(app.URL+"/login/code", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := body(t, res); res.Request.URL.Path != "/projects/7" {
		t.Fatalf("after the second step: %s %q", res.Request.URL, got)
	}
	res, _ = b.Get(app.URL + "/me")
	if got := body(t, res); got != f.srv.URL+"|user-7 ada@example.test" {
		t.Fatalf("/me: %d %q", res.StatusCode, got)
	}

	// Then letting it through: the session at once, as without Then
	f.claims["email"] = "pass@example.test"
	b = browser(t)
	res, _ = b.Get(app.URL + "/api/sso/start?next=/x")
	if body(t, res); res.Request.URL.Path != "/x" {
		t.Fatalf("let through to %s", res.Request.URL)
	}
	res, _ = b.Get(app.URL + "/me")
	if res.StatusCode != 200 {
		t.Errorf("not signed in: %d", res.StatusCode)
	}
}

func TestThenRefusingIsAFailure(t *testing.T) {
	f, p := newIdP(t)
	app, _ := newApp(t, f, p, func(fl *Flow[me]) {
		fl.FailURL = "/login"
		fl.Then = func(w http.ResponseWriter, r *http.Request, who me, next string) (bool, error) {
			return false, errors.New("this account has no second step set up")
		}
	})
	b := browser(t)
	res, _ := b.Get(app.URL + "/api/sso/start")
	if body(t, res); res.Request.URL.Path != "/login" || res.Request.URL.Query().Get("error") != "refused" {
		t.Fatalf("%s", res.Request.URL)
	}
	res, _ = b.Get(app.URL + "/me")
	if res.StatusCode != http.StatusUnauthorized {
		t.Errorf("signed in: %d", res.StatusCode)
	}
}
