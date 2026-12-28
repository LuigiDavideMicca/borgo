package oidc

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// a logout token as section 2.4 of OpenID Connect Back-Channel Logout 1.0
// writes it: iss, aud, iat, exp, jti, the event, a sub and a sid, no nonce
func logoutClaims(f *idp) map[string]any {
	now := time.Now()
	return map[string]any{
		"iss": f.srv.URL, "aud": f.clientID, "iat": now.Unix(), "exp": now.Add(2 * time.Minute).Unix(),
		"jti": "logout-" + random(6), "sub": "user-7", "sid": "sess-42",
		"events": map[string]any{BackChannelEvent: map[string]any{}},
	}
}

func logoutHeader(f *idp) map[string]any {
	return map[string]any{"alg": "RS256", "kid": f.kid, "typ": "logout+jwt"}
}

func TestVerifyLogoutBelievesALogoutTokenAndSaysWhatItNames(t *testing.T) {
	f, p := newIdP(t)
	c := logoutClaims(f)
	l, err := p.VerifyLogout(context.Background(), f.signWith(logoutHeader(f), c), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if l.Issuer != f.srv.URL || l.Subject != "user-7" || l.SessionID != "sess-42" || l.ID != c["jti"] ||
		l.IssuedAt.Unix() != c["iat"] || l.Expires.Unix() != c["exp"] {
		t.Fatalf("%+v", l)
	}
	// a session alone, or a person alone, is enough
	for _, drop := range []string{"sub", "sid"} {
		c := logoutClaims(f)
		delete(c, drop)
		if _, err := p.VerifyLogout(context.Background(), f.signWith(logoutHeader(f), c), time.Now()); err != nil {
			t.Errorf("without %s: %v", drop, err)
		}
	}
	// the header's typ: absent, the recommended one, or the JWT most
	// providers write
	for _, typ := range []any{nil, "JWT", "logout+jwt", "application/logout+jwt"} {
		h := logoutHeader(f)
		if typ == nil {
			delete(h, "typ")
		} else {
			h["typ"] = typ
		}
		if _, err := p.VerifyLogout(context.Background(), f.signWith(h, logoutClaims(f)), time.Now()); err != nil {
			t.Errorf("typ %v: %v", typ, err)
		}
	}
	// an EC key, as for id tokens
	f.header["alg"] = "ES256"
	h := logoutHeader(f)
	h["alg"] = "ES256"
	p2 := &Provider{Issuer: p.Issuer, ClientID: p.ClientID, RedirectURL: p.RedirectURL}
	if _, err := p2.VerifyLogout(context.Background(), f.signWith(h, logoutClaims(f)), time.Now()); err != nil {
		t.Errorf("ES256: %v", err)
	}
}

// every requirement of section 2.6, and of section 2.4 on what the token
// holds, one at a time: each one broken is a refusal, and an ErrToken
func TestVerifyLogoutRefusesWhatTheSpecificationRefuses(t *testing.T) {
	f, p := newIdP(t)
	now := time.Now()
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	cases := map[string]func(h, c map[string]any) string{
		"a nonce, as an id token has": func(h, c map[string]any) string { c["nonce"] = "n-1"; return "" },
		"an empty nonce":              func(h, c map[string]any) string { c["nonce"] = ""; return "" },
		"no events":                   func(h, c map[string]any) string { delete(c, "events"); return "" },
		"another event": func(h, c map[string]any) string {
			c["events"] = map[string]any{"http://example.test/other": map[string]any{}}
			return ""
		},
		"the event not an object":  func(h, c map[string]any) string { c["events"] = map[string]any{BackChannelEvent: "yes"}; return "" },
		"the event null":           func(h, c map[string]any) string { c["events"] = map[string]any{BackChannelEvent: nil}; return "" },
		"events not an object":     func(h, c map[string]any) string { c["events"] = []string{BackChannelEvent}; return "" },
		"neither sub nor sid":      func(h, c map[string]any) string { delete(c, "sub"); delete(c, "sid"); return "" },
		"no jti":                   func(h, c map[string]any) string { delete(c, "jti"); return "" },
		"no iat":                   func(h, c map[string]any) string { delete(c, "iat"); return "" },
		"no exp":                   func(h, c map[string]any) string { delete(c, "exp"); return "" },
		"past its time":            func(h, c map[string]any) string { c["exp"] = now.Add(-2 * time.Minute).Unix(); return "" },
		"from the future":          func(h, c map[string]any) string { c["iat"] = now.Add(5 * time.Minute).Unix(); return "" },
		"another issuer":           func(h, c map[string]any) string { c["iss"] = "https://evil.example"; return "" },
		"another audience":         func(h, c map[string]any) string { c["aud"] = "someone-else"; return "" },
		"issued to another client": func(h, c map[string]any) string { c["aud"] = []string{f.clientID, "x"}; c["azp"] = "x"; return "" },
		"typed as an access token": func(h, c map[string]any) string { h["typ"] = "at+jwt"; return "" },
		"alg none": func(h, c map[string]any) string {
			h["alg"] = "none"
			return b64(h) + "." + b64(c) + "."
		},
		"HS256 with the key's bytes": func(h, c map[string]any) string {
			h["alg"] = "HS256"
			return b64(h) + "." + b64(c) + "." + base64.RawURLEncoding.EncodeToString([]byte("whatever"))
		},
		"signed by a key not the provider's": func(h, c map[string]any) string {
			f.mu.Lock()
			mine := f.rsa
			f.rsa = other
			f.mu.Unlock()
			tok := f.signWith(h, c)
			f.mu.Lock()
			f.rsa = mine
			f.mu.Unlock()
			return tok
		},
		"a claim changed after signing": func(h, c map[string]any) string {
			tok := f.signWith(h, c)
			parts := strings.Split(tok, ".")
			c["sub"] = "admin"
			return parts[0] + "." + b64(c) + "." + parts[2]
		},
		"not a token": func(h, c map[string]any) string { return "a.b" },
	}
	for name, breakIt := range cases {
		h, c := logoutHeader(f), logoutClaims(f)
		tok := breakIt(h, c)
		if tok == "" {
			tok = f.signWith(h, c)
		}
		_, err := p.VerifyLogout(context.Background(), tok, now)
		if err == nil || !errors.Is(err, ErrToken) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// an id token is never a logout token, nor a logout token an id token:
// the nonce tells them apart, whoever signed them
func TestAnIDTokenAndALogoutTokenAreNeverTakenForEachOther(t *testing.T) {
	f, p := newIdP(t)
	id := f.token() // carries the nonce n-1
	if _, err := p.VerifyLogout(context.Background(), id, time.Now()); !errors.Is(err, ErrToken) {
		t.Errorf("an id token passed for a logout token: %v", err)
	}
	logout := f.signWith(logoutHeader(f), logoutClaims(f))
	for _, nonce := range []string{"", "n-1"} {
		if _, err := p.Verify(context.Background(), logout, nonce, time.Now()); !errors.Is(err, ErrToken) {
			t.Errorf("a logout token passed for an id token (nonce %q): %v", nonce, err)
		}
	}
}

func TestAnIDTokensSessionIsInItsClaims(t *testing.T) {
	f, p := newIdP(t)
	f.claims["sid"] = "sess-42"
	c, err := p.Verify(context.Background(), f.token(), "n-1", time.Now())
	if err != nil || c.SessionID != "sess-42" {
		t.Fatalf("%q %v", c.SessionID, err)
	}
	delete(f.claims, "sid")
	if c, _ := p.Verify(context.Background(), f.token(), "n-1", time.Now()); c.SessionID != "" {
		t.Errorf("a session from nowhere: %q", c.SessionID)
	}
}

func TestDiscoverySaysWhetherTheProviderCallsBack(t *testing.T) {
	f, p := newIdP(t)
	if on, sid, err := p.BackChannelLogout(context.Background()); err != nil || on || sid {
		t.Errorf("a provider that says nothing: %v %v %v", on, sid, err)
	}
	f.backchannel = true
	p2 := &Provider{Issuer: p.Issuer, ClientID: p.ClientID, RedirectURL: p.RedirectURL}
	if on, sid, err := p2.BackChannelLogout(context.Background()); err != nil || !on || !sid {
		t.Errorf("a provider that does: %v %v %v", on, sid, err)
	}
}

func postLogout(t *testing.T, app *httptest.Server, token string) (int, string, http.Header) {
	t.Helper()
	res, err := http.PostForm(app.URL+"/api/sso/backchannel", url.Values{"logout_token": {token}})
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, body(t, res), res.Header
}

func TestBackChannelSignsOutWhatTheTokenNamesOnce(t *testing.T) {
	f, p := newIdP(t)
	var mu sync.Mutex
	var ended []Logout
	fail := false
	app, flow := newApp(t, f, p, func(fl *Flow[me]) {
		fl.SignOut = func(ctx context.Context, l Logout) error {
			mu.Lock()
			defer mu.Unlock()
			if fail {
				return errors.New("the database is away")
			}
			ended = append(ended, l)
			return nil
		}
	})
	app.Config.Handler.(*http.ServeMux).HandleFunc("POST /api/sso/backchannel", flow.BackChannel)

	tok := f.signWith(logoutHeader(f), logoutClaims(f))
	code, got, h := postLogout(t, app, tok)
	if code != 200 || h.Get("Cache-Control") != "no-store" || got != "" {
		t.Fatalf("a believed token: %d %q %v", code, got, h)
	}
	if len(ended) != 1 || ended[0].Subject != "user-7" || ended[0].SessionID != "sess-42" {
		t.Fatalf("signed out: %+v", ended)
	}
	// the same token again is a replay
	if code, got, _ := postLogout(t, app, tok); code != 400 || got != `{"error":"invalid_request"}` {
		t.Errorf("a replay: %d %q", code, got)
	}
	// a token not believed, and no token at all
	c := logoutClaims(f)
	c["nonce"] = "x"
	for _, bad := range []string{f.signWith(logoutHeader(f), c), "", "junk"} {
		if code, got, h := postLogout(t, app, bad); code != 400 || got != `{"error":"invalid_request"}` || h.Get("Content-Type") != "application/json" {
			t.Errorf("%q: %d %q", bad, code, got)
		}
	}
	// a sign-out that failed is a 400 too, and the provider may try again
	fail = true
	again := f.signWith(logoutHeader(f), logoutClaims(f))
	if code, got, _ := postLogout(t, app, again); code != 400 || got != `{"error":"server_error"}` {
		t.Errorf("a failed sign-out: %d %q", code, got)
	}
	fail = false
	if code, _, _ := postLogout(t, app, again); code != 200 {
		t.Errorf("the provider's second try: %d", code)
	}
	if len(ended) != 2 {
		t.Errorf("%d sign-outs", len(ended))
	}
	// a GET is not the provider's call
	rec := httptest.NewRecorder()
	flow.BackChannel(rec, httptest.NewRequest("GET", "/api/sso/backchannel?logout_token="+url.QueryEscape(again), nil))
	if rec.Code != 400 || len(ended) != 2 {
		t.Errorf("a GET: %d, %d sign-outs", rec.Code, len(ended))
	}
	// a body past what any provider sends is refused unread
	big := strings.Repeat("a", maxLogoutBody+1)
	if code, _, _ := postLogout(t, app, big); code != 400 {
		t.Errorf("a huge body: %d", code)
	}
}

func TestBackChannelAsksTheAppsReplayCheck(t *testing.T) {
	f, p := newIdP(t)
	asked := map[string]time.Time{}
	app, flow := newApp(t, f, p, func(fl *Flow[me]) {
		fl.SignOut = func(context.Context, Logout) error { return nil }
		fl.SeenLogout = func(ctx context.Context, id string, until time.Time) (bool, error) {
			_, seen := asked[id]
			asked[id] = until
			return seen, nil
		}
	})
	app.Config.Handler.(*http.ServeMux).HandleFunc("POST /api/sso/backchannel", flow.BackChannel)
	c := logoutClaims(f)
	tok := f.signWith(logoutHeader(f), c)
	if code, _, _ := postLogout(t, app, tok); code != 200 {
		t.Fatal(code)
	}
	var until time.Time
	for id, end := range asked {
		until = end
		if len(id) != 64 || id == c["jti"] {
			t.Errorf("remembered as %q: the token's id, with nothing of whose it is", id)
		}
	}
	if len(asked) != 1 || until.Before(time.Unix(c["exp"].(int64), 0)) {
		t.Errorf("remembered until %v, the token ends %v", until, c["exp"])
	}
	if code, _, _ := postLogout(t, app, tok); code != 400 {
		t.Errorf("the app's check said seen: %d", code)
	}
}

func TestBackChannelWithoutSignOutSignsNobodyOut(t *testing.T) {
	f, p := newIdP(t)
	app, flow := newApp(t, f, p, nil)
	app.Config.Handler.(*http.ServeMux).HandleFunc("POST /api/sso/backchannel", flow.BackChannel)
	if code, got, _ := postLogout(t, app, f.signWith(logoutHeader(f), logoutClaims(f))); code != 400 || got != `{"error":"server_error"}` {
		t.Errorf("%d %q", code, got)
	}
}

func TestTheMemoryOfLogoutsIsBounded(t *testing.T) {
	var s seenLogouts
	until := time.Now().Add(time.Hour)
	for i := 0; i < maxSeenLogouts+50; i++ {
		s.check(context.Background(), "id-"+random(6), until)
	}
	if len(s.ids) > maxSeenLogouts {
		t.Errorf("%d ids kept", len(s.ids))
	}
	if seen, _ := s.check(context.Background(), "fresh", until); seen {
		t.Error("an id never given was seen")
	}
	if seen, _ := s.check(context.Background(), "fresh", until); !seen {
		t.Error("an id given was not seen")
	}
	// one whose time is over is not remembered
	s.check(context.Background(), "old", time.Now().Add(-time.Second))
	if seen, _ := s.check(context.Background(), "old", until); seen {
		t.Error("an id past its time was seen")
	}
}
