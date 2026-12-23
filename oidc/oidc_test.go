package oidc

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestTheWholeWalk(t *testing.T) {
	f, p := newIdP(t)
	if err := p.Usable(); err != nil {
		t.Fatal(err)
	}
	to, err := p.AuthURL(context.Background(), "state-12345678", "n-1", "the-verifier")
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(to)
	q := u.Query()
	if !strings.HasPrefix(to, f.srv.URL+"/authorize?") || q.Get("client_id") != "borgo-app" || q.Get("state") != "state-12345678" || q.Get("nonce") != "n-1" ||
		q.Get("code_challenge") != Challenge("the-verifier") || q.Get("code_challenge_method") != "S256" || q.Get("response_type") != "code" ||
		q.Get("redirect_uri") != p.RedirectURL || q.Get("scope") != "openid email profile" {
		t.Fatalf("the address to sign in at: %s", to)
	}
	f.codes["the-code"] = authorized{challenge: Challenge("the-verifier"), nonce: "n-1", redirect: p.RedirectURL}
	claims, err := p.Exchange(context.Background(), "the-code", "the-verifier", "n-1")
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != "user-7" || claims.Issuer != f.srv.URL || claims.Email != "ada@example.test" || !claims.EmailVerified || claims.Name != "Ada L." ||
		claims.IDToken == "" || string(claims.Raw["groups"]) != `["staff"]` {
		t.Fatalf("%+v", claims)
	}
	// no methods named: client_secret_basic, the standard's default
	if f.gotBasic != [2]string{"borgo-app", "s3cret"} || f.got.Get("client_secret") != "" || f.got.Get("code_verifier") != "the-verifier" || f.got.Get("grant_type") != "authorization_code" {
		t.Fatalf("the token endpoint was sent %v, basic %v", f.got, f.gotBasic)
	}
	if _, err := p.Exchange(context.Background(), "the-code", "the-verifier", "n-1"); err == nil {
		t.Error("a code spent once signed somebody in again")
	}
}

func TestTheClientSaysWhoItIsTheWayTheProviderTakes(t *testing.T) {
	f, p := newIdP(t)
	f.methods = []string{"client_secret_post"}
	f.codes["c"] = authorized{challenge: Challenge("v"), nonce: "n-1", redirect: p.RedirectURL}
	if _, err := p.Exchange(context.Background(), "c", "v", "n-1"); err != nil {
		t.Fatal(err)
	}
	if f.got.Get("client_id") != "borgo-app" || f.got.Get("client_secret") != "s3cret" || f.gotBasic != [2]string{} {
		t.Fatalf("post: %v %v", f.got, f.gotBasic)
	}
	// a public client: PKCE alone, its id in the form
	f2, p2 := newIdP(t)
	f2.secret, p2.ClientSecret = "", ""
	f2.codes["c"] = authorized{challenge: Challenge("v"), nonce: "n-1", redirect: p2.RedirectURL}
	if _, err := p2.Exchange(context.Background(), "c", "v", "n-1"); err != nil {
		t.Fatal(err)
	}
	if f2.got.Get("client_id") != "borgo-app" || f2.got.Has("client_secret") {
		t.Fatalf("public: %v", f2.got)
	}
	// scopes: openid is always asked
	p2.Scopes = []string{"email", "groups"}
	to, _ := p2.AuthURL(context.Background(), "s", "n", "v")
	if u, _ := url.Parse(to); u.Query().Get("scope") != "openid email groups" {
		t.Errorf("scope %q", u.Query().Get("scope"))
	}
}

// every way a token can be wrong, each on a token that is right otherwise
func TestATokenIsBelievedOnlyWhenEverythingAboutItHolds(t *testing.T) {
	now := time.Now()
	for name, spoil := range map[string]func(f *idp){
		"another issuer":        func(f *idp) { f.claims["iss"] = "https://evil.example" },
		"another audience":      func(f *idp) { f.claims["aud"] = "somebody-else" },
		"ours among several":    func(f *idp) { f.claims["aud"] = []string{"borgo-app", "other"}; f.claims["azp"] = "other" },
		"azp of another":        func(f *idp) { f.claims["azp"] = "other" },
		"past its time":         func(f *idp) { f.claims["exp"] = now.Add(-10 * time.Minute).Unix() },
		"no time at all":        func(f *idp) { delete(f.claims, "exp") },
		"from the future":       func(f *idp) { f.claims["iat"] = now.Add(time.Hour).Unix() },
		"not valid yet":         func(f *idp) { f.claims["nbf"] = now.Add(time.Hour).Unix() },
		"another sign-in":       func(f *idp) { f.claims["nonce"] = "n-2" },
		"no nonce":              func(f *idp) { delete(f.claims, "nonce") },
		"nobody":                func(f *idp) { f.claims["sub"] = "" },
		"an unknown key":        func(f *idp) { f.header["kid"] = "k9" },
		"alg none":              func(f *idp) { f.header["alg"] = "none" },
		"ES256 on an RSA key":   func(f *idp) { f.header["alg"] = "ES256" },
		"signed by another key": func(f *idp) { f.rsa, _ = rsa.GenerateKey(rand.Reader, 2048) },
	} {
		f, p := newIdP(t)
		// the keys are fetched before the provider is spoiled, as a running server would have
		if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
			t.Fatalf("%s: the token was not right to begin with: %v", name, err)
		}
		spoil(f)
		if c, err := p.Verify(context.Background(), f.token(), "n-1", now); err == nil {
			t.Errorf("%s: believed %+v", name, c)
		} else if !errors.Is(err, ErrToken) {
			t.Errorf("%s: %v is not an ErrToken", name, err)
		}
	}
	f, p := newIdP(t)
	// the classic: the public key used as an hmac secret
	f.header["alg"] = "HS256"
	signing := b64(f.header) + "." + b64(f.claims)
	mac := hmac.New(sha256.New, f.rsa.PublicKey.N.Bytes())
	mac.Write([]byte(signing))
	forged := signing + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if _, err := p.Verify(context.Background(), forged, "n-1", now); err == nil {
		t.Error("a token signed with the public key as a shared secret was believed")
	}
	for _, junk := range []string{"", "a.b", "a.b.c", "....", f.token() + ".x"} {
		if _, err := p.Verify(context.Background(), junk, "n-1", now); err == nil {
			t.Errorf("%q was believed", junk)
		}
	}
	// ours among several, with azp ours, is ours
	f, p = newIdP(t)
	f.claims["aud"] = []string{"borgo-app", "other"}
	f.claims["azp"] = "borgo-app"
	if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
		t.Errorf("a token for us among others: %v", err)
	}
	// an address the provider did not verify is said so
	f, p = newIdP(t)
	f.claims["email_verified"] = false
	if c, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil || c.EmailVerified {
		t.Errorf("an unverified address: %+v %v", c, err)
	}
	f.claims["email_verified"] = "true"
	if c, _ := p.Verify(context.Background(), f.token(), "n-1", now); !c.EmailVerified {
		t.Error(`"true" as a string was not read`)
	}
}

func TestAnES256TokenIsVerifiedWithItsCurve(t *testing.T) {
	f, p := newIdP(t)
	f.header["alg"] = "ES256"
	if c, err := p.Verify(context.Background(), f.token(), "n-1", time.Now()); err != nil || c.Subject != "user-7" {
		t.Fatalf("%+v %v", c, err)
	}
	// RS256 claimed on the EC key: refused, never verified another way
	f.header["alg"] = "RS256"
	if _, err := p.Verify(context.Background(), f.token(), "n-1", time.Now()); err == nil {
		t.Error("an RS256 token was believed against an EC key")
	}
	// a key that is not on the curve is no key
	bad := jwk{Kty: "EC", Crv: "P-256", X: base64.RawURLEncoding.EncodeToString(make([]byte, 32)), Y: base64.RawURLEncoding.EncodeToString(make([]byte, 32))}
	if bad.publicKey() != nil {
		t.Error("the point (0, 0) was taken as a key")
	}
	other, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	raw, _ := other.PublicKey.Bytes()
	if (jwk{Kty: "EC", Crv: "P-384", X: base64.RawURLEncoding.EncodeToString(raw[1:49]), Y: base64.RawURLEncoding.EncodeToString(raw[49:])}).publicKey() != nil {
		t.Error("a P-384 key was taken")
	}
	small, _ := rsa.GenerateKey(rand.Reader, 1024)
	if (jwk{Kty: "RSA", N: base64.RawURLEncoding.EncodeToString(small.N.Bytes()), E: "AQAB"}).publicKey() != nil {
		t.Error("a 1024-bit key was taken")
	}
	if (jwk{Kty: "RSA", Use: "enc", N: base64.RawURLEncoding.EncodeToString(make([]byte, 256)), E: "AQAB"}).publicKey() != nil {
		t.Error("an encryption key was taken for signatures")
	}
}

// the provider turns its keys: a token under the new id has them read
// again, and a token naming an id nobody has does not have them read on
// every request
func TestKeysAreFollowedWhenTheyTurnAndNotReadForEveryUnknownId(t *testing.T) {
	f, p := newIdP(t)
	now := time.Now()
	if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
		t.Fatal(err)
	}
	if f.jwksHits.Load() != 1 {
		t.Fatalf("keys read %d times for one token", f.jwksHits.Load())
	}
	for i := 0; i < 5; i++ {
		p.Verify(context.Background(), f.token(), "n-1", now)
	}
	if f.jwksHits.Load() != 1 {
		t.Fatalf("keys read %d times: they are cached", f.jwksHits.Load())
	}
	f.rotate(t, "k2")
	if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
		t.Fatalf("a token under the turned key: %v", err)
	}
	if f.jwksHits.Load() != 2 {
		t.Fatalf("keys read %d times after the turn", f.jwksHits.Load())
	}
	f.header["kid"] = "nobody-has-this"
	for i := 0; i < 20; i++ {
		if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err == nil {
			t.Fatal("a token under an unknown key was believed")
		}
	}
	if f.jwksHits.Load() != 3 {
		t.Fatalf("an unknown id had the keys read %d times, want once in %s", f.jwksHits.Load()-2, keyRetry)
	}
	// a token without a kid, from a provider with one key: that key
	delete(f.header, "kid")
	if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
		t.Fatalf("a token without a kid, one key: %v", err)
	}
}

func TestAProviderThatIsNotWhoItSaysOrNotHttpsIsNotUsed(t *testing.T) {
	f, p := newIdP(t)
	p.Issuer = f.srv.URL + "/" // the document says the address without the slash
	if _, err := p.AuthURL(context.Background(), "s", "n", "v"); err == nil {
		t.Error("a provider that calls itself something else was used")
	}
	for issuer, ok := range map[string]bool{
		"https://accounts.example": true, "http://127.0.0.1:9000": true, "http://localhost:9000": true, "http://[::1]:9000": true,
		"http://accounts.example": false, "http://10.0.0.5": false, "ftp://accounts.example": false, "": false, "accounts.example": false,
	} {
		q := &Provider{Issuer: issuer, ClientID: "a", ClientSecret: "b", RedirectURL: "https://app.example/cb"}
		if (q.Usable() == nil) != ok {
			t.Errorf("issuer %q: usable=%v, want %v", issuer, q.Usable() == nil, ok)
		}
	}
	if (&Provider{Issuer: "https://a.example", RedirectURL: "https://app.example/cb"}).Usable() == nil {
		t.Error("a provider with no client id was usable")
	}
	if (&Provider{Issuer: "https://a.example", ClientID: "a", RedirectURL: "http://app.example/cb"}).Usable() == nil {
		t.Error("a redirect over plain http to another machine was usable")
	}
}

// a redirect to plain http would hand the choice of the keys to the network
func TestARedirectOffHttpsIsNotFollowed(t *testing.T) {
	keys := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{"keys":[]}`)) })
	plain, secure := httptest.NewServer(keys), httptest.NewTLSServer(keys)
	defer plain.Close()
	defer secure.Close()
	issuer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, map[string]string{"/plain": plain.URL, "/secure": secure.URL, "/round": "/round"}[r.URL.Path], http.StatusFound)
	}))
	defer issuer.Close()
	own := issuer.Client()
	p := &Provider{Issuer: issuer.URL, HTTP: own}
	var v any
	if err := p.get(context.Background(), issuer.URL+"/plain", &v); err == nil {
		t.Errorf("an https provider's answer was read over http: %v", v)
	}
	if err := p.get(context.Background(), issuer.URL+"/secure", &v); err != nil {
		t.Errorf("from https to https: %v", err)
	}
	if err := p.get(context.Background(), issuer.URL+"/round", &v); err == nil {
		t.Error("a redirect to itself ended")
	}
	if own.CheckRedirect != nil {
		t.Error("the app's own client was changed")
	}
	if (&Provider{}).client().CheckRedirect == nil {
		t.Error("the client of a Provider that names none follows anything")
	}
	// one that decides for itself does
	asked := false
	own.CheckRedirect = func(*http.Request, []*http.Request) error { asked = true; return nil }
	if err := p.get(context.Background(), issuer.URL+"/plain", &v); err != nil || !asked {
		t.Errorf("the app's own CheckRedirect was not asked: %v", err)
	}
}
