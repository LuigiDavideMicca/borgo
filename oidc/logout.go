package oidc

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// BackChannelEvent is the member of a logout token's events claim that
// makes it one: OpenID Connect Back-Channel Logout 1.0, section 2.4.
const BackChannelEvent = "http://schemas.openid.net/event/backchannel-logout"

// Logout is what a logout token the provider signed for this client says:
// sign this person, or this session of theirs, out of the app. The
// provider sends one to the address the app registered with it when
// somebody signs out there, or is disabled - OpenID Connect Back-Channel
// Logout 1.0, which Keycloak, Auth0 and Okta among others speak.
type Logout struct {
	Issuer string
	// who is signed out, as Claims.Subject named them at sign-in: "" when
	// the token names a session only
	Subject string
	// the provider's session that ended, as Claims.SessionID named it at
	// sign-in: "" when the token names the person only, and every session
	// of theirs is to end
	SessionID string
	// the token's jti: the same logout token seen twice is a replay, and
	// the receiver's to refuse. Flow.BackChannel does
	ID       string
	IssuedAt time.Time
	// until when the token is believed: a replay check need remember ID no
	// longer than this
	Expires time.Time
}

// VerifyLogout believes a logout token only as section 2.6 of the
// back-channel logout specification says: signed by a key of the
// provider's, as an id token is (RS256 or ES256 as the key allows, never
// "none"); from the provider, for this client, issued and not expired -
// iss, aud and azp, iat and exp, with a minute's leeway, as for an id
// token, and iat and exp both there; naming a subject, a session, or both;
// carrying the back-channel logout event in its events claim; and with no
// nonce, which the specification forbids so that an id token can never
// pass for a logout token, nor a logout token for an id token. A typ in
// the header, when there is one, is logout+jwt or JWT - the one the
// specification recommends, and the one most providers write.
//
// Whether the token's jti was seen before is not checked here: that needs
// a memory shared by every instance of the app, and is the caller's -
// Flow.BackChannel keeps one in its process. Every refusal is an ErrToken.
func (p *Provider) VerifyLogout(ctx context.Context, token string, now time.Time) (Logout, error) {
	header, rawBody, err := p.signed(ctx, token)
	if err != nil {
		return Logout{}, err
	}
	switch strings.ToLower(header.Typ) {
	case "", "jwt", "logout+jwt", "application/logout+jwt":
	default:
		// a token typed as something else - an access token, at+jwt - is
		// not this one, whatever else it says
		return Logout{}, tokenRefused("a token of type %q is not a logout token", header.Typ)
	}
	var body struct {
		standard
		Sid    string                     `json:"sid"`
		Jti    string                     `json:"jti"`
		Events map[string]json.RawMessage `json:"events"`
	}
	if json.Unmarshal(rawBody, &body) != nil {
		return Logout{}, tokenRefused("not a token")
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(rawBody, &raw) != nil {
		return Logout{}, tokenRefused("not a token")
	}
	// before anything else of it is read: an id token is never a logout
	// token, whoever signed it
	if _, has := raw["nonce"]; has {
		return Logout{}, tokenRefused("a token with a nonce is not a logout token")
	}
	if err := p.believe(body.standard, now); err != nil {
		return Logout{}, err
	}
	event, isLogout := body.Events[BackChannelEvent]
	var member map[string]json.RawMessage
	switch {
	case body.Iat == 0:
		return Logout{}, tokenRefused("the logout token says not when it was issued")
	case !isLogout || json.Unmarshal(event, &member) != nil || member == nil:
		return Logout{}, tokenRefused("the token carries no back-channel logout event")
	case body.Sub == "" && body.Sid == "":
		return Logout{}, tokenRefused("the logout token names nobody and no session")
	case body.Jti == "":
		return Logout{}, tokenRefused("the logout token has no jti")
	case len(body.Jti) > 256:
		return Logout{}, tokenRefused("the logout token's jti is longer than any provider's")
	}
	return Logout{
		Issuer:    body.Iss,
		Subject:   body.Sub,
		SessionID: body.Sid,
		ID:        body.Jti,
		IssuedAt:  time.Unix(int64(body.Iat), 0),
		Expires:   time.Unix(int64(body.Exp), 0),
	}, nil
}
