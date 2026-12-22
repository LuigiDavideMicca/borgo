package oidc

import (
	"context"
	"testing"
	"time"
)

// a provider that names none of its keys, while it turns them: both are
// published, and a token is signed by either
func TestKeysWithoutAnIdAreEachTried(t *testing.T) {
	for _, alg := range []string{"RS256", "ES256"} {
		f, p := newIdP(t)
		now := time.Now()
		f.kid = ""
		delete(f.header, "kid")
		f.header["alg"] = alg
		other, _ := newIdP(t)
		f.published["next"] = rsaJWK("", &other.rsa.PublicKey)
		f.published["curve"] = ecJWK("", &other.ec.PublicKey)
		if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err != nil {
			t.Errorf("%s: signed by the one listed first: %v", alg, err)
		}
		// and one that signs with neither is believed under none
		third, _ := newIdP(t)
		f.rsa, f.ec = third.rsa, third.ec
		if _, err := p.Verify(context.Background(), f.token(), "n-1", now); err == nil {
			t.Errorf("%s: a token signed by no key of the provider was believed", alg)
		}
	}
}

// keys that have names, and a token that has none: which was meant is not
// guessed at
func TestATokenWithoutAnIdIsNotTriedOnNamedKeys(t *testing.T) {
	f, p := newIdP(t)
	other, _ := newIdP(t)
	f.published["k2"] = rsaJWK("k2", &other.rsa.PublicKey)
	delete(f.header, "kid")
	if _, err := p.Verify(context.Background(), f.token(), "n-1", time.Now()); err == nil {
		t.Error("believed")
	}
}
