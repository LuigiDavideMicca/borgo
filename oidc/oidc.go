// Package oidc signs somebody in through an identity provider that speaks
// OpenID Connect - Google, Microsoft Entra, Okta, Keycloak, Authentik, an
// organisation's own: the authorization code flow with PKCE, a state and a
// nonce for each sign-in, and an id token whose signature, issuer,
// audience, time and nonce are all checked before a word of it is believed.
//
// Provider is the protocol: where the provider's doors are (discovery, read
// once an hour), its keys (read when a token names one not seen yet, so a
// provider that turns its keys is followed), the address to send a browser
// to, the exchange of a code, the checks of a token. Flow is the protocol
// put on borgo's session: three handlers, and a SignIn of the app's own
// that says who the person the provider vouched for is here.
//
// It is the standard library alone, like the rest of borgo, and it began
// as piazza's sign-in through a provider.
package oidc

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Provider is one identity provider, and this app as a client of it.
type Provider struct {
	// as the provider writes it in its own tokens: compared, not normalised
	Issuer   string
	ClientID string
	// empty for a public client, which PKCE alone stands for
	ClientSecret string
	// where the provider sends the browser back: registered with it
	RedirectURL string
	// what is asked for: "openid email profile" when empty. "openid" is
	// added when it is missing
	Scopes []string
	// the client the provider is called with: one with a ten-second timeout
	// when nil. Without a CheckRedirect of its own it follows no redirect
	// from https to http
	HTTP *http.Client

	mu      sync.Mutex
	found   *endpoints
	foundAt time.Time
	keys    map[string][]crypto.PublicKey
	keysAt  time.Time
	// when the keys were last read for a key nobody had: not again within
	// keyRetry, so a token naming keys that do not exist cannot have this
	// server ask the provider for its keys on every request
	missedAt time.Time
}

type endpoints struct {
	Issuer        string   `json:"issuer"`
	Authorization string   `json:"authorization_endpoint"`
	Token         string   `json:"token_endpoint"`
	JWKS          string   `json:"jwks_uri"`
	EndSession    string   `json:"end_session_endpoint"`
	AuthMethods   []string `json:"token_endpoint_auth_methods_supported"`
	// OpenID Connect Back-Channel Logout 1.0, section 2.1
	BackChannel        bool `json:"backchannel_logout_supported"`
	BackChannelSession bool `json:"backchannel_logout_session_supported"`
}

const (
	// how long the discovery document is believed
	discoveryAge = time.Hour
	// how long the keys are kept before they are read again, whatever the
	// tokens name
	keysAge = 24 * time.Hour
	// the least time between two readings of the keys for an unknown id
	keyRetry = 10 * time.Second
	// leeway on the token's times, for two clocks that disagree a little
	leeway = time.Minute
	// what is read of any answer of the provider's
	maxAnswer = 1 << 20
)

// Claims is what an id token says of the person, once it is believed.
type Claims struct {
	// who the person is at the provider: with Issuer, the one stable name
	// to keep an account by. An address can change hands; this does not
	Subject string
	Issuer  string
	// lower-cased and trimmed; believe it as a person's address only when
	// EmailVerified is true
	Email         string
	EmailVerified bool
	Name          string
	// the token as it was received, for an RP-initiated logout's
	// id_token_hint; a credential, to keep only server-side
	IDToken string
	// the provider's session this sign-in belongs to, the token's `sid`:
	// "" when the provider names none. Kept beside the app's own session,
	// it is what a logout token naming a session (VerifyLogout) is matched
	// against, so that one sign-out at the provider ends that session
	// alone and not every one the person has
	SessionID string
	// what the token endpoint answered beside the id token, for an app that
	// asks the provider again later - Refresh, or the userinfo endpoint
	// with the access token. Set by Exchange; zero from Verify, which sees
	// an id token alone. Credentials, to keep only server-side
	Tokens Tokens
	// every claim of the token, for those the fields above do not name -
	// groups, a tenant, a locale
	Raw map[string]json.RawMessage
}

// Tokens is what a token endpoint answers beside the id token.
type Tokens struct {
	AccessToken string
	// "" when the provider gave none: most give one only when the scopes
	// asked for include offline_access, or the client is set up for it
	RefreshToken string
	// "Bearer", as the provider wrote it
	TokenType string
	// when the access token ends, from expires_in; zero when the provider
	// did not say
	Expiry time.Time
	// the scopes granted, when the provider says they differ from those
	// asked for
	Scope string
}

// ErrToken is what every refusal of a token is - an id token's by Verify,
// a logout token's by VerifyLogout: errors.Is(err, ErrToken).
var ErrToken = errors.New("oidc: the token is not believed")

func tokenRefused(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrToken, fmt.Sprintf(format, args...))
}

func (p *Provider) client() *http.Client {
	if p.HTTP == nil {
		return &http.Client{Timeout: 10 * time.Second, CheckRedirect: stayOnHTTPS}
	}
	if p.HTTP.CheckRedirect != nil {
		return p.HTTP
	}
	// the app's client, which may be used elsewhere, is left as it is
	own := *p.HTTP
	own.CheckRedirect = stayOnHTTPS
	return &own
}

// https all the way: a redirect to http would hand the choice of the keys,
// or the client's secret, to the network
func stayOnHTTPS(r *http.Request, via []*http.Request) error {
	if !secureOrLocal(r.URL) || (via[0].URL.Scheme == "https" && r.URL.Scheme != "https") {
		return errors.New("oidc: the provider redirects to an address that is not https")
	}
	if len(via) >= 5 {
		return errors.New("oidc: too many redirects")
	}
	return nil
}

// Usable says why a provider's settings cannot be used, or nil. The issuer
// is https; plain http is taken for this machine alone, where a test's
// provider lives. Call it at boot, and refuse to start on an error.
func (p *Provider) Usable() error {
	u, err := url.Parse(p.Issuer)
	if err != nil || u.Host == "" {
		return fmt.Errorf("oidc: the issuer %q is not an address", p.Issuer)
	}
	if !secureOrLocal(u) {
		return fmt.Errorf("oidc: the issuer must be https")
	}
	if p.ClientID == "" || p.RedirectURL == "" {
		return errors.New("oidc: a client id and a redirect address are needed")
	}
	r, err := url.Parse(p.RedirectURL)
	if err != nil || r.Host == "" || !secureOrLocal(r) {
		return fmt.Errorf("oidc: the redirect address %q must be an https address, or http on this machine", p.RedirectURL)
	}
	return nil
}

func secureOrLocal(u *url.URL) bool {
	if u.Scheme == "https" {
		return true
	}
	ip := net.ParseIP(u.Hostname())
	return u.Scheme == "http" && (u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback()))
}

func (p *Provider) get(ctx context.Context, address string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	res, err := p.client().Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("oidc: %s answered %d", address, res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, maxAnswer)).Decode(into)
}

// discover reads where the provider's doors are, once an hour
func (p *Provider) discover(ctx context.Context) (*endpoints, error) {
	p.mu.Lock()
	if p.found != nil && time.Since(p.foundAt) < discoveryAge {
		defer p.mu.Unlock()
		return p.found, nil
	}
	p.mu.Unlock()
	var e endpoints
	if err := p.get(ctx, strings.TrimRight(p.Issuer, "/")+"/.well-known/openid-configuration", &e); err != nil {
		return nil, err
	}
	// a document that names another issuer is another provider's
	if e.Issuer != p.Issuer {
		return nil, fmt.Errorf("oidc: the provider calls itself %q, not %q", e.Issuer, p.Issuer)
	}
	if e.Authorization == "" || e.Token == "" || e.JWKS == "" {
		return nil, errors.New("oidc: the provider's configuration lacks an endpoint")
	}
	// the doors it names are https too, as its own address must be
	for _, door := range []string{e.Authorization, e.Token, e.JWKS} {
		u, err := url.Parse(door)
		if err != nil || u.Host == "" || !secureOrLocal(u) {
			return nil, fmt.Errorf("oidc: the provider names %q, which is not an https address", door)
		}
	}
	p.mu.Lock()
	p.found, p.foundAt = &e, time.Now()
	p.mu.Unlock()
	return &e, nil
}

// Challenge is the S256 code challenge of a verifier.
func Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (p *Provider) scope() string {
	scopes := p.Scopes
	if len(scopes) == 0 {
		scopes = []string{"openid", "email", "profile"}
	}
	for _, s := range scopes {
		if s == "openid" {
			return strings.Join(scopes, " ")
		}
	}
	return strings.Join(append([]string{"openid"}, scopes...), " ")
}

// AuthURL is where the browser is sent to sign in. state, nonce and
// verifier are this sign-in's own, kept by the browser that begins it and
// nowhere else: Flow makes and keeps them.
func (p *Provider) AuthURL(ctx context.Context, state, nonce, verifier string) (string, error) {
	e, err := p.discover(ctx)
	if err != nil {
		return "", err
	}
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {p.ClientID},
		"redirect_uri":          {p.RedirectURL},
		"scope":                 {p.scope()},
		"state":                 {state},
		"nonce":                 {nonce},
		"code_challenge":        {Challenge(verifier)},
		"code_challenge_method": {"S256"},
	}
	sep := "?"
	if strings.Contains(e.Authorization, "?") {
		sep = "&"
	}
	return e.Authorization + sep + q.Encode(), nil
}

// basicAuth: client_secret_basic, the default the standard names, unless
// the provider says it takes only client_secret_post
func (e *endpoints) basicAuth() bool {
	if len(e.AuthMethods) == 0 {
		return true
	}
	post := false
	for _, m := range e.AuthMethods {
		if m == "client_secret_basic" {
			return true
		}
		post = post || m == "client_secret_post"
	}
	return !post
}

// Exchange turns the code the browser came back with into what the
// provider says of the person, checked by Verify, with the tokens the
// provider answered beside it in Claims.Tokens.
func (p *Provider) Exchange(ctx context.Context, code, verifier, nonce string) (Claims, error) {
	out, err := p.tokenRequest(ctx, url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {p.RedirectURL},
		"code_verifier": {verifier},
	})
	var refused *ProviderError
	if errors.As(err, &refused) {
		// the provider's own refusal on the callback is a ProviderError, and
		// Flow's FailURL says "provider" for it; the token endpoint's refusal
		// of a code has always been "refused", and stays so
		return Claims{}, fmt.Errorf("oidc: the token endpoint refused the code: %s", refused.Code)
	}
	if err != nil {
		return Claims{}, err
	}
	if out.IDToken == "" {
		return Claims{}, errors.New("oidc: the provider sent no id token")
	}
	claims, err := p.Verify(ctx, out.IDToken, nonce, time.Now())
	if err != nil {
		return Claims{}, err
	}
	claims.Tokens = out.tokens(time.Now())
	return claims, nil
}

// Refresh asks the provider for new tokens with a refresh token an
// Exchange was given: the way an app asks, hours or days after a sign-in,
// whether the provider still stands behind it. A provider that has
// disabled the person, or ended their session there, refuses with a
// *ProviderError - invalid_grant, as a rule - and the app signs them out;
// an error of any other kind is the provider not answering, which says
// nothing about the person. The refresh token of the answer is the one
// given when the provider sends no new one. An id token the provider may
// send with the answer is not read.
func (p *Provider) Refresh(ctx context.Context, refreshToken string) (Tokens, error) {
	if refreshToken == "" {
		return Tokens{}, errors.New("oidc: no refresh token to refresh with")
	}
	out, err := p.tokenRequest(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {refreshToken},
	})
	if err != nil {
		return Tokens{}, err
	}
	if out.AccessToken == "" {
		return Tokens{}, errors.New("oidc: the provider sent no access token")
	}
	t := out.tokens(time.Now())
	if t.RefreshToken == "" {
		t.RefreshToken = refreshToken
	}
	return t, nil
}

// what a token endpoint answers (RFC 6749 5.1, OpenID Connect Core 3.1.3.3)
type tokenAnswer struct {
	IDToken      string `json:"id_token"`
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	TokenType    string `json:"token_type"`
	// a number, though some providers write it as a string: read either,
	// and a value that is neither is no expiry rather than no answer
	ExpiresIn json.RawMessage `json:"expires_in"`
	Scope     string          `json:"scope"`
}

func (a tokenAnswer) tokens(now time.Time) Tokens {
	t := Tokens{AccessToken: a.AccessToken, RefreshToken: a.RefreshToken, TokenType: a.TokenType, Scope: a.Scope}
	if secs, err := strconv.ParseInt(strings.Trim(string(a.ExpiresIn), `"`), 10, 64); err == nil && secs > 0 && secs < 10*365*24*3600 {
		t.Expiry = now.Add(time.Duration(secs) * time.Second)
	}
	return t
}

// tokenRequest posts form to the token endpoint as this client:
// client_secret_basic unless the provider takes only client_secret_post,
// the client id alone for a public client. A refusal the provider explains
// (RFC 6749 5.2) is a *ProviderError
func (p *Provider) tokenRequest(ctx context.Context, form url.Values) (tokenAnswer, error) {
	e, err := p.discover(ctx)
	if err != nil {
		return tokenAnswer{}, err
	}
	basic := p.ClientSecret != "" && e.basicAuth()
	if !basic {
		form.Set("client_id", p.ClientID)
		if p.ClientSecret != "" {
			form.Set("client_secret", p.ClientSecret)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.Token, strings.NewReader(form.Encode()))
	if err != nil {
		return tokenAnswer{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	if basic {
		// RFC 6749 2.3.1: each half form-encoded before it is joined
		req.SetBasicAuth(url.QueryEscape(p.ClientID), url.QueryEscape(p.ClientSecret))
	}
	res, err := p.client().Do(req)
	if err != nil {
		return tokenAnswer{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		var refusal struct {
			Error       string `json:"error"`
			Description string `json:"error_description"`
		}
		if res.StatusCode == http.StatusBadRequest || res.StatusCode == http.StatusUnauthorized {
			if json.NewDecoder(io.LimitReader(res.Body, maxAnswer)).Decode(&refusal) == nil && refusal.Error != "" {
				return tokenAnswer{}, &ProviderError{Code: clip(refusal.Error, 64), Description: clip(refusal.Description, 256)}
			}
		}
		return tokenAnswer{}, fmt.Errorf("oidc: the token endpoint answered %d", res.StatusCode)
	}
	var out tokenAnswer
	if err := json.NewDecoder(io.LimitReader(res.Body, maxAnswer)).Decode(&out); err != nil {
		return tokenAnswer{}, errors.New("oidc: the token endpoint's answer is not json")
	}
	return out, nil
}

// BackChannelLogout says what the provider's discovery document says of
// OpenID Connect Back-Channel Logout: whether it can call the app when
// somebody signs out there, or is disabled (supported), and whether the
// logout token it sends then names the session (withSession) or only the
// person. For an admin page to say whether a sign-out at the provider
// reaches the app at all.
func (p *Provider) BackChannelLogout(ctx context.Context) (supported, withSession bool, err error) {
	e, err := p.discover(ctx)
	if err != nil {
		return false, false, err
	}
	return e.BackChannel, e.BackChannel && e.BackChannelSession, nil
}

// EndSessionURL is where to send the browser to sign out at the provider
// too, back to postLogout afterwards - "" when the provider has no such
// door. idTokenHint, the IDToken of the sign-in, may be "".
func (p *Provider) EndSessionURL(ctx context.Context, idTokenHint, postLogout string) (string, error) {
	e, err := p.discover(ctx)
	if err != nil {
		return "", err
	}
	if e.EndSession == "" {
		return "", nil
	}
	u, err := url.Parse(e.EndSession)
	if err != nil || u.Host == "" || !secureOrLocal(u) {
		return "", fmt.Errorf("oidc: the provider names %q, which is not an https address", e.EndSession)
	}
	q := u.Query()
	q.Set("client_id", p.ClientID)
	if idTokenHint != "" {
		q.Set("id_token_hint", idTokenHint)
	}
	if postLogout != "" {
		q.Set("post_logout_redirect_uri", postLogout)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

type jwk struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`
	E   string `json:"e"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

// publicKey is a key of the set as one this package verifies with, or nil:
// RSA of 2048 bits or more, or EC on P-256. Anything else is skipped
func (k jwk) publicKey() crypto.PublicKey {
	if k.Use != "" && k.Use != "sig" {
		return nil
	}
	switch k.Kty {
	case "RSA":
		n, errN := base64.RawURLEncoding.DecodeString(k.N)
		eb, errE := base64.RawURLEncoding.DecodeString(k.E)
		if errN != nil || errE != nil || len(n) < 256 || len(eb) == 0 || len(eb) > 4 {
			return nil // under 2048 bits is not a key to trust
		}
		exp := 0
		for _, b := range eb {
			exp = exp<<8 | int(b)
		}
		if exp < 3 || exp%2 == 0 {
			return nil
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: exp}
	case "EC":
		if k.Crv != "P-256" {
			return nil
		}
		x, errX := base64.RawURLEncoding.DecodeString(k.X)
		y, errY := base64.RawURLEncoding.DecodeString(k.Y)
		if errX != nil || errY != nil || len(x) != 32 || len(y) != 32 {
			return nil
		}
		// the point is checked to be on the curve here, or refused
		key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append(append([]byte{4}, x...), y...))
		if err != nil {
			return nil
		}
		return key
	}
	return nil
}

// keysFor is the keys a token that names kid may be signed with: one, but for
// a provider that gives several the same name, or none of them any
func (p *Provider) keysFor(ctx context.Context, kid string) ([]crypto.PublicKey, error) {
	p.mu.Lock()
	k, fresh := p.pick(kid), time.Since(p.keysAt) < keysAge
	retry := time.Since(p.missedAt) >= keyRetry
	known := p.keys != nil
	p.mu.Unlock()
	if k != nil && fresh {
		return k, nil
	}
	if k == nil && !retry && known {
		return nil, tokenRefused("the provider has no key %q", kid)
	}
	e, err := p.discover(ctx)
	if err != nil {
		return nil, err
	}
	// an id nobody has seen: the provider may have turned its keys
	var set struct {
		Keys []jwk `json:"keys"`
	}
	if err := p.get(ctx, e.JWKS, &set); err != nil {
		if k != nil {
			// the keys are old, and could not be read again: the one known
			// still verifies what it signed
			return k, nil
		}
		return nil, err
	}
	keys := map[string][]crypto.PublicKey{}
	for _, j := range set.Keys {
		if pub := j.publicKey(); pub != nil {
			keys[j.Kid] = append(keys[j.Kid], pub)
		}
	}
	p.mu.Lock()
	p.keys, p.keysAt = keys, time.Now()
	k = p.pick(kid)
	if k == nil {
		p.missedAt = time.Now()
	}
	p.mu.Unlock()
	if k == nil {
		return nil, tokenRefused("the provider has no key %q", kid)
	}
	return k, nil
}

// pick is the keys a token names, with the lock held. A token that names
// none is verified with the keys that have no name, or with the one key of a
// set of one, and no other
func (p *Provider) pick(kid string) []crypto.PublicKey {
	if k := p.keys[kid]; k != nil {
		return k
	}
	if kid == "" && len(p.keys) == 1 {
		for _, k := range p.keys {
			return k
		}
	}
	return nil
}

// one audience or several: the standard allows both
type audience []string

func (a *audience) UnmarshalJSON(raw []byte) error {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		*a = audience{one}
		return nil
	}
	var many []string
	if err := json.Unmarshal(raw, &many); err != nil {
		return err
	}
	*a = many
	return nil
}

// Verify believes an id token only if this provider signed it, for this
// client, for this sign-in, and it is not past its time. The algorithm is
// RS256 or ES256, as the key the token names allows, and never what the
// token proposes instead: "none" and HS256 are refused before any key is
// looked at. Every refusal is an ErrToken.
func (p *Provider) Verify(ctx context.Context, token, nonce string, now time.Time) (Claims, error) {
	_, rawBody, err := p.signed(ctx, token)
	if err != nil {
		return Claims{}, err
	}
	var body struct {
		standard
		Nonce         string `json:"nonce"`
		Sid           string `json:"sid"`
		Email         string `json:"email"`
		EmailVerified any    `json:"email_verified"`
		Name          string `json:"name"`
	}
	if json.Unmarshal(rawBody, &body) != nil {
		return Claims{}, tokenRefused("not a token")
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(rawBody, &raw) != nil {
		return Claims{}, tokenRefused("not a token")
	}
	if err := p.believe(body.standard, now); err != nil {
		return Claims{}, err
	}
	switch {
	case nonce == "" || body.Nonce != nonce:
		return Claims{}, tokenRefused("the token is not for this sign-in")
	case body.Sub == "":
		return Claims{}, tokenRefused("the token names nobody")
	}
	// some providers write the boolean as a string
	verified := body.EmailVerified == true || body.EmailVerified == "true"
	return Claims{
		Subject:       body.Sub,
		Issuer:        body.Iss,
		Email:         strings.ToLower(strings.TrimSpace(body.Email)),
		EmailVerified: verified,
		Name:          strings.TrimSpace(body.Name),
		IDToken:       token,
		SessionID:     body.Sid,
		Raw:           raw,
	}, nil
}

// the claims an id token and a logout token are both checked by
type standard struct {
	Iss string   `json:"iss"`
	Aud audience `json:"aud"`
	Azp string   `json:"azp"`
	Exp float64  `json:"exp"`
	Iat float64  `json:"iat"`
	Nbf float64  `json:"nbf"`
	Sub string   `json:"sub"`
}

// believe checks what any token of this provider's for this client must
// hold: the issuer, the audience, and the times, with a minute's leeway
func (p *Provider) believe(body standard, now time.Time) error {
	mine := false
	for _, a := range body.Aud {
		if a == p.ClientID {
			mine = true
		}
	}
	switch {
	case body.Iss != p.Issuer:
		return tokenRefused("the token is from %q", body.Iss)
	case !mine:
		return tokenRefused("the token is for another application")
	case len(body.Aud) > 1 && body.Azp != p.ClientID:
		return tokenRefused("the token was issued to another application")
	case body.Azp != "" && body.Azp != p.ClientID:
		return tokenRefused("the token was issued to another application")
	case body.Exp == 0 || now.After(time.Unix(int64(body.Exp), 0).Add(leeway)):
		return tokenRefused("the token is past its time")
	case body.Iat != 0 && time.Unix(int64(body.Iat), 0).After(now.Add(leeway)):
		return tokenRefused("the token is from the future")
	case body.Nbf != 0 && time.Unix(int64(body.Nbf), 0).After(now.Add(leeway)):
		return tokenRefused("the token is not valid yet")
	}
	return nil
}

// what a token's header says, of what this package reads
type tokenHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	Typ string `json:"typ"`
}

// signed is the header and the body of a token this provider signed: the
// algorithm RS256 or ES256, as the key the token names allows, and never
// what the token proposes instead. Every refusal is an ErrToken
func (p *Provider) signed(ctx context.Context, token string) (tokenHeader, []byte, error) {
	var header tokenHeader
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return header, nil, tokenRefused("not a token")
	}
	rawHeader, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil || json.Unmarshal(rawHeader, &header) != nil {
		return header, nil, tokenRefused("not a token")
	}
	if header.Alg != "RS256" && header.Alg != "ES256" {
		return header, nil, tokenRefused("a token signed with %q is not taken", header.Alg)
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return header, nil, tokenRefused("not a token")
	}
	keys, err := p.keysFor(ctx, header.Kid)
	if err != nil {
		return header, nil, err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !slices.ContainsFunc(keys, func(key crypto.PublicKey) bool { return signedWith(key, header.Alg, sum[:], signature) }) {
		return header, nil, tokenRefused("the token's signature is not the provider's")
	}
	rawBody, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return header, nil, tokenRefused("not a token")
	}
	return header, rawBody, nil
}

// signedWith is whether sum was signed with key, by the algorithm the key is
// for; a token that says another is not verified another way
func signedWith(key crypto.PublicKey, alg string, sum, signature []byte) bool {
	switch k := key.(type) {
	case *rsa.PublicKey:
		return alg == "RS256" && rsa.VerifyPKCS1v15(k, crypto.SHA256, sum, signature) == nil
	case *ecdsa.PublicKey:
		return alg == "ES256" && len(signature) == 64 &&
			ecdsa.Verify(k, sum, new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:]))
	}
	return false
}
