package oidc

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// idp is a provider of the tests' own, on this machine: discovery, an
// authorize door that says yes at once, a token door that checks PKCE and
// the client, keys that can be turned, and a sign-out door
type idp struct {
	srv *httptest.Server

	mu     sync.Mutex
	rsa    *rsa.PrivateKey
	ec     *ecdsa.PrivateKey
	kid    string
	claims map[string]any
	header map[string]any
	// keys published besides the signing one, by id
	published map[string]any
	// code -> what the authorize request carried
	codes map[string]authorized
	// what the token endpoint was sent, and how the client said who it was
	got       url.Values
	gotBasic  [2]string
	methods   []string
	jwksHits  atomic.Int64
	noEnd     bool
	clientID  string
	secret    string
	refuseAll string
	// the refresh token the token endpoint takes, and whether discovery
	// says back-channel logout is spoken
	refresh     string
	backchannel bool
}

type authorized struct {
	challenge, nonce, redirect string
}

func b64(v any) string {
	raw, _ := json.Marshal(v)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func rsaJWK(kid string, key *rsa.PublicKey) map[string]any {
	return map[string]any{"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256",
		"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
		"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())}
}

func ecJWK(kid string, key *ecdsa.PublicKey) map[string]any {
	raw, _ := key.Bytes() // 0x04 || x || y
	return map[string]any{"kty": "EC", "kid": kid, "use": "sig", "crv": "P-256", "alg": "ES256",
		"x": base64.RawURLEncoding.EncodeToString(raw[1:33]), "y": base64.RawURLEncoding.EncodeToString(raw[33:])}
}

// sign a token with the current key and claims
func (f *idp) token() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tokenLocked()
}

func (f *idp) tokenLocked() string {
	signing := b64(f.header) + "." + b64(f.claims)
	sum := sha256.Sum256([]byte(signing))
	var sig []byte
	if f.header["alg"] == "ES256" {
		r, s, _ := ecdsa.Sign(rand.Reader, f.ec, sum[:])
		sig = make([]byte, 64)
		r.FillBytes(sig[:32])
		s.FillBytes(sig[32:])
	} else {
		sig, _ = rsa.SignPKCS1v15(rand.Reader, f.rsa, crypto.SHA256, sum[:])
	}
	return signing + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func newIdP(t *testing.T) (*idp, *Provider) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	f := &idp{rsa: key, ec: ec, kid: "k1", header: map[string]any{"alg": "RS256", "kid": "k1", "typ": "JWT"},
		published: map[string]any{}, codes: map[string]authorized{}, clientID: "borgo-app", secret: "s3cret"}
	mux := http.NewServeMux()
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		doc := map[string]any{
			"issuer": f.srv.URL, "authorization_endpoint": f.srv.URL + "/authorize", "token_endpoint": f.srv.URL + "/token", "jwks_uri": f.srv.URL + "/keys",
		}
		if !f.noEnd {
			doc["end_session_endpoint"] = f.srv.URL + "/logout"
		}
		if f.methods != nil {
			doc["token_endpoint_auth_methods_supported"] = f.methods
		}
		if f.backchannel {
			doc["backchannel_logout_supported"] = true
			doc["backchannel_logout_session_supported"] = true
		}
		json.NewEncoder(w).Encode(doc)
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		f.jwksHits.Add(1)
		f.mu.Lock()
		defer f.mu.Unlock()
		keys := []any{}
		if f.header["alg"] == "ES256" {
			keys = append(keys, ecJWK(f.kid, &f.ec.PublicKey))
		} else {
			keys = append(keys, rsaJWK(f.kid, &f.rsa.PublicKey))
		}
		for _, k := range f.published {
			keys = append(keys, k)
		}
		json.NewEncoder(w).Encode(map[string]any{"keys": keys})
	})
	// says yes at once, as a person who is already signed in there would
	mux.HandleFunc("/authorize", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if f.refuseAll != "" {
			http.Redirect(w, r, q.Get("redirect_uri")+"?error="+f.refuseAll+"&state="+url.QueryEscape(q.Get("state")), http.StatusFound)
			return
		}
		if q.Get("client_id") != f.clientID || q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" {
			http.Error(w, "bad authorize request", http.StatusBadRequest)
			return
		}
		code := "code-" + q.Get("state")[:8]
		f.mu.Lock()
		f.codes[code] = authorized{challenge: q.Get("code_challenge"), nonce: q.Get("nonce"), redirect: q.Get("redirect_uri")}
		f.mu.Unlock()
		http.Redirect(w, r, q.Get("redirect_uri")+"?code="+code+"&state="+url.QueryEscape(q.Get("state")), http.StatusFound)
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		f.got = r.PostForm
		id, secret, basic := r.BasicAuth()
		if basic {
			id, _ = url.QueryUnescape(id)
			secret, _ = url.QueryUnescape(secret)
			f.gotBasic = [2]string{id, secret}
		} else {
			id, secret = r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
		}
		if r.PostForm.Get("grant_type") == "refresh_token" {
			if id != f.clientID || (f.secret != "" && secret != f.secret) || f.refresh == "" || r.PostForm.Get("refresh_token") != f.refresh {
				w.WriteHeader(http.StatusBadRequest)
				w.Write([]byte(`{"error":"invalid_grant","error_description":"Session not active"}`))
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"access_token": "access-2", "token_type": "Bearer", "expires_in": "300"})
			return
		}
		a, ok := f.codes[r.PostForm.Get("code")]
		// a code is good once
		delete(f.codes, r.PostForm.Get("code"))
		if !ok || id != f.clientID || (f.secret != "" && secret != f.secret) || Challenge(r.PostForm.Get("code_verifier")) != a.challenge || r.PostForm.Get("redirect_uri") != a.redirect {
			w.WriteHeader(http.StatusBadRequest)
			w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		f.claims["nonce"] = a.nonce
		json.NewEncoder(w).Encode(map[string]any{"id_token": f.tokenLocked(), "access_token": "x", "token_type": "Bearer", "refresh_token": "refresh-1", "expires_in": 3600})
	})
	mux.HandleFunc("/logout", func(w http.ResponseWriter, r *http.Request) {
		to := r.URL.Query().Get("post_logout_redirect_uri")
		if to == "" {
			w.Write([]byte("signed out at the provider"))
			return
		}
		http.Redirect(w, r, to, http.StatusFound)
	})
	p := &Provider{Issuer: f.srv.URL, ClientID: f.clientID, ClientSecret: f.secret, RedirectURL: "https://app.example/api/sso/callback"}
	f.claims = map[string]any{
		"iss": f.srv.URL, "aud": f.clientID, "sub": "user-7", "nonce": "n-1",
		"exp": time.Now().Add(5 * time.Minute).Unix(), "iat": time.Now().Unix(),
		"email": "Ada@Example.Test", "email_verified": true, "name": "Ada L.", "groups": []string{"staff"},
	}
	return f, p
}

// rotate: a new signing key under a new id, the old one gone
func (f *idp) rotate(t *testing.T, kid string) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	f.rsa, f.kid = key, kid
	f.header["kid"] = kid
	f.mu.Unlock()
}

// signWith signs any header and claims with the provider's current key
func (f *idp) signWith(header, claims map[string]any) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	h, c := f.header, f.claims
	f.header, f.claims = header, claims
	defer func() { f.header, f.claims = h, c }()
	return f.tokenLocked()
}
