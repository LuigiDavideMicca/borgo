// Package modules is what borgo's own modules, those with a go.mod of their
// own in this repository, need of borgo and an app does not: package saml
// seals the state of a sign-in with it. Go lets nothing outside a module's
// path import its internal packages, and since 2.0 their paths, borgo/saml/v2,
// are not below borgo's. Not for an app to call: no promise is made about it,
// and any release may change it.
package modules

import (
	"context"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/sealed"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Seal is v for whoever has the same purpose, tenant and of, until then,
// signed with a key made from SESSION_SECRET.
func Seal(ctx context.Context, purpose string, v any, until time.Time, of ...string) (string, error) {
	return sealed.Seal(ctx, purpose, v, until, of...)
}

// Open reads into v what Seal made, false for anything else.
func Open(ctx context.Context, purpose, value string, v any, at time.Time, of ...string) bool {
	return sealed.Open(ctx, purpose, value, v, at, of...)
}

// Key is the name something is kept under in a store that instances and
// tenants may share.
func Key(ctx context.Context, purpose string, of ...string) (string, error) {
	return sealed.Key(ctx, purpose, of...)
}

// Suffix is the end of a cookie's name, for the cookies of two providers in
// one browser.
func Suffix(of ...string) string { return sealed.Suffix(of...) }

// Tenants says whether the app has tenants.
func Tenants() bool { return tenant.On() }
