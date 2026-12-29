// Package sealed is what one request leaves with a browser for another to
// spend: the state of a sign-in on its way to a provider and back. A cookie is
// a thing anybody can write - a page of a sibling subdomain tosses one - so
// what is read back is what this app wrote, for this purpose, for the tenant
// and the provider that redeem it, and not past its time
// (docs/design/tenancy.md, "What one request writes and another redeems").
package sealed

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Secrets is the app's SESSION_SECRET, "" when it cannot be used, and the ones
// before it: set by package borgo, which decides what a usable one is.
var Secrets func() (now string, before []string)

// ErrNoSecret: nothing is sealed without a key.
var ErrNoSecret = errors.New("borgo: SESSION_SECRET must be set to at least 32 bytes (openssl rand -base64 48)")

type envelope struct {
	Until int64           `json:"u"`
	Data  json.RawMessage `json:"d"`
}

// bound is what a value is for: a purpose, the tenant of ctx and whatever else
// names who may redeem it. Every part goes in with its length
func bound(ctx context.Context, purpose string, of []string) ([]byte, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return nil, err
	}
	return parts(append([]string{purpose, scope}, of...)), nil
}

func parts(of []string) (out []byte) {
	for _, part := range of {
		out = binary.BigEndian.AppendUint32(out, uint32(len(part)))
		out = append(out, part...)
	}
	return out
}

func sign(secret string, about []byte, body string) []byte {
	// a key of its own: a seal is never a session's signature
	key := hmac.New(sha256.New, []byte(secret))
	key.Write([]byte("borgo sealed v1"))
	mac := hmac.New(sha256.New, key.Sum(nil))
	mac.Write(about)
	mac.Write([]byte(body))
	return mac.Sum(nil)
}

// Seal is v for whoever has the same purpose, tenant and of, until then.
func Seal(ctx context.Context, purpose string, v any, until time.Time, of ...string) (string, error) {
	now, _ := Secrets()
	if now == "" {
		return "", ErrNoSecret
	}
	about, err := bound(ctx, purpose, of)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(envelope{Until: until.UnixMilli(), Data: data})
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	return body + "." + base64.RawURLEncoding.EncodeToString(sign(now, about, body)), nil
}

// Open reads into v what Seal made, false for anything else.
func Open(ctx context.Context, purpose, value string, v any, at time.Time, of ...string) bool {
	now, before := Secrets()
	if now == "" {
		return false
	}
	about, err := bound(ctx, purpose, of)
	if err != nil {
		return false
	}
	body, tag, ok := strings.Cut(value, ".")
	if !ok {
		return false
	}
	given, err := base64.RawURLEncoding.DecodeString(tag)
	if err != nil {
		return false
	}
	for _, secret := range append([]string{now}, before...) {
		if !hmac.Equal(given, sign(secret, about, body)) {
			continue
		}
		raw, err := base64.RawURLEncoding.DecodeString(body)
		var e envelope
		return err == nil && json.Unmarshal(raw, &e) == nil && at.UnixMilli() < e.Until && json.Unmarshal(e.Data, v) == nil
	}
	return false
}

// Key is the name something is kept under in a store every instance and every
// tenant may share: 64 hexadecimal characters that hold what it is for, whose
// it is and what else is given, each with its length.
func Key(ctx context.Context, purpose string, of ...string) (string, error) {
	about, err := bound(ctx, purpose, of)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(about)
	return hex.EncodeToString(sum[:]), nil
}

// Suffix tells apart the cookies of two sign-ins that are on their way in one
// browser, each with a provider of its own: a __Host- cookie has no path to do
// it with. It is no secret, and nothing is believed for it: what the cookie
// holds is sealed for the same of.
func Suffix(of ...string) string {
	sum := sha256.Sum256(parts(of))
	return "_" + hex.EncodeToString(sum[:5])
}
