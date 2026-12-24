// Package passkeytest is an authenticator and a browser for tests: it makes
// real keys, writes real attestation objects and signs real assertions, so
// that an app's passkey routes are tested from the options they send to the
// session they set, with no device and no browser.
//
//	auth := &passkeytest.Authenticator{Origin: "https://app.example.com"}
//	answer, err := auth.Create(options) // what navigator.credentials.create(...).toJSON() is
//	answer, err = auth.Get(options)     // and navigator.credentials.get
//
// Before and After change what is about to be signed and what was signed:
// for the tests of what must be refused.
//
// Experimental: for tests, and it changes with what they need.
package passkeytest

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
)

// The flags of the authenticator data.
const (
	FlagUP byte = 0x01
	FlagUV byte = 0x04
	FlagBE byte = 0x08
	FlagBS byte = 0x10
	FlagAT byte = 0x40
	FlagED byte = 0x80
)

// Authenticator is a device and the browser in front of it.
type Authenticator struct {
	// the page's origin, as the browser reports it
	Origin string
	// -7 (ES256) or -257 (RS256) for the keys it makes; the first of those
	// the options offer when 0
	Alg int
	// the person is verified at each use: the UV flag
	UserVerified bool
	// its credentials may be synced, and are: the BE and BS flags
	BackupEligible, BackedUp bool
	// keeps a counter, one more at each use; without it the count is 0 for good
	Counts bool
	// the model it says it is: all zero unless set
	AAGUID [16]byte
	// the key of a new credential as COSE, in place of the true one
	COSEKey func(pub crypto.PublicKey) []byte
	// changes what is about to be vouched for and signed
	Before func(p *Parts)
	// changes the answer after it was signed
	After func(r *Response)
	// the credentials it holds
	Keys []*Key
}

// Key is a credential in the authenticator.
type Key struct {
	ID         []byte
	RPID       string
	UserHandle []byte
	Alg        int
	Private    crypto.Signer
	Count      uint32
}

// Parts is what a ceremony's answer is made of, before it is signed.
type Parts struct {
	// the client data
	Type, Challenge, Origin string
	CrossOrigin             bool
	// the authenticator data
	RPID      string
	Flags     byte
	SignCount uint32
	// CBOR after the authenticator data, with FlagED
	Extensions []byte
	// the attestation's format and statement, at a registration
	Format    string
	Statement []byte
}

// Response is a ceremony's answer; JSON is what the browser would post.
type Response struct {
	ID                []byte
	Type              string
	ClientDataJSON    []byte
	AttestationObject []byte
	AuthenticatorData []byte
	Signature         []byte
	UserHandle        []byte
	Transports        []string
}

var b64 = base64.RawURLEncoding

// JSON is the answer as PublicKeyCredential.toJSON writes it.
func (r Response) JSON() []byte {
	resp := map[string]any{"clientDataJSON": b64.EncodeToString(r.ClientDataJSON)}
	if r.AttestationObject != nil {
		resp["attestationObject"] = b64.EncodeToString(r.AttestationObject)
		resp["transports"] = r.Transports
	} else {
		resp["authenticatorData"] = b64.EncodeToString(r.AuthenticatorData)
		resp["signature"] = b64.EncodeToString(r.Signature)
		if r.UserHandle != nil {
			resp["userHandle"] = b64.EncodeToString(r.UserHandle)
		}
	}
	out, _ := json.Marshal(map[string]any{
		"id": b64.EncodeToString(r.ID), "rawId": b64.EncodeToString(r.ID), "type": r.Type,
		"authenticatorAttachment": "platform", "clientExtensionResults": map[string]any{}, "response": resp,
	})
	return out
}

func (a *Authenticator) flags() byte {
	f := FlagUP
	if a.UserVerified {
		f |= FlagUV
	}
	if a.BackupEligible {
		f |= FlagBE
	}
	if a.BackedUp {
		f |= FlagBS
	}
	return f
}

// Create answers the options of a registration, as
// navigator.credentials.create does, and keeps the new credential.
func (a *Authenticator) Create(options []byte) ([]byte, error) {
	r, err := a.CreateResponse(options)
	return r.JSON(), err
}

// CreateResponse is Create, with the answer in its parts.
func (a *Authenticator) CreateResponse(options []byte) (Response, error) {
	var o struct {
		RP        struct{ ID string }
		User      struct{ ID string }
		Challenge string
		Params    []struct{ Alg int }   `json:"pubKeyCredParams"`
		Exclude   []struct{ ID string } `json:"excludeCredentials"`
	}
	if err := json.Unmarshal(options, &o); err != nil {
		return Response{}, err
	}
	for _, e := range o.Exclude {
		for _, k := range a.Keys {
			if b64.EncodeToString(k.ID) == e.ID {
				return Response{}, errors.New("passkeytest: InvalidStateError: the authenticator already holds a credential of this account")
			}
		}
	}
	alg := a.Alg
	if alg == 0 {
		if len(o.Params) == 0 {
			return Response{}, errors.New("passkeytest: the options offer no algorithm")
		}
		alg = o.Params[0].Alg
	}
	var priv crypto.Signer
	var err error
	switch alg {
	case -7:
		priv, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	case -257:
		priv, err = rsa.GenerateKey(rand.Reader, 2048)
	default:
		return Response{}, fmt.Errorf("passkeytest: no key of algorithm %d is made", alg)
	}
	if err != nil {
		return Response{}, err
	}
	handle, err := b64.DecodeString(o.User.ID)
	if err != nil {
		return Response{}, err
	}
	key := &Key{ID: make([]byte, 20), RPID: o.RP.ID, UserHandle: handle, Alg: alg, Private: priv}
	rand.Read(key.ID)
	if a.Counts {
		key.Count = 1
	}
	p := Parts{
		Type: "webauthn.create", Challenge: o.Challenge, Origin: a.Origin,
		RPID: o.RP.ID, Flags: a.flags() | FlagAT, SignCount: key.Count, Format: "none", Statement: Map(),
	}
	if a.Before != nil {
		a.Before(&p)
	}
	cose := COSEKey(priv.Public())
	if a.COSEKey != nil {
		cose = a.COSEKey(priv.Public())
	}
	var attested []byte
	if p.Flags&FlagAT != 0 {
		attested = Attested(a.AAGUID, key.ID, cose)
	}
	r := Response{
		ID: key.ID, Type: "public-key", ClientDataJSON: ClientData(p.Type, p.Challenge, p.Origin, p.CrossOrigin),
		AttestationObject: AttestationObject(p.Format, p.Statement, AuthData(p.RPID, p.Flags, p.SignCount, attested, p.Extensions)),
		Transports:        []string{"internal", "hybrid"},
	}
	if a.After != nil {
		a.After(&r)
	}
	a.Keys = append(a.Keys, key)
	return r, nil
}

// Get answers the options of a sign-in, as navigator.credentials.get does:
// with the first credential it holds that the options allow, or, when they
// name none, the first it holds for the relying party.
func (a *Authenticator) Get(options []byte) ([]byte, error) {
	r, err := a.GetResponse(options)
	return r.JSON(), err
}

// GetResponse is Get, with the answer in its parts.
func (a *Authenticator) GetResponse(options []byte) (Response, error) {
	var o struct {
		RPID      string `json:"rpId"`
		Challenge string
		Allow     []struct{ ID string } `json:"allowCredentials"`
	}
	if err := json.Unmarshal(options, &o); err != nil {
		return Response{}, err
	}
	var key *Key
	for _, k := range a.Keys {
		allowed := len(o.Allow) == 0
		for _, al := range o.Allow {
			allowed = allowed || al.ID == b64.EncodeToString(k.ID)
		}
		if allowed && k.RPID == o.RPID {
			key = k
			break
		}
	}
	if key == nil {
		return Response{}, errors.New("passkeytest: NotAllowedError: the authenticator holds no credential the options allow")
	}
	if a.Counts {
		key.Count++
	}
	p := Parts{Type: "webauthn.get", Challenge: o.Challenge, Origin: a.Origin, RPID: o.RPID, Flags: a.flags(), SignCount: key.Count}
	if a.Before != nil {
		a.Before(&p)
	}
	r := Response{
		ID: key.ID, Type: "public-key", ClientDataJSON: ClientData(p.Type, p.Challenge, p.Origin, p.CrossOrigin),
		AuthenticatorData: AuthData(p.RPID, p.Flags, p.SignCount, nil, p.Extensions), UserHandle: key.UserHandle,
	}
	sig, err := Sign(key.Private, r.AuthenticatorData, r.ClientDataJSON)
	if err != nil {
		return Response{}, err
	}
	r.Signature = sig
	if a.After != nil {
		a.After(&r)
	}
	return r, nil
}

// Sign is an assertion's signature: over the authenticator data and the hash
// of the client data, ASN.1 for ECDSA, PKCS #1 v1.5 for RSA.
func Sign(priv crypto.Signer, authData, clientDataJSON []byte) ([]byte, error) {
	cd := sha256.Sum256(clientDataJSON)
	digest := sha256.Sum256(append(append([]byte{}, authData...), cd[:]...))
	return priv.Sign(rand.Reader, digest[:], crypto.SHA256)
}

// ClientData is the client data a browser writes.
func ClientData(typ, challenge, origin string, crossOrigin bool) []byte {
	out, _ := json.Marshal(struct {
		Type        string `json:"type"`
		Challenge   string `json:"challenge"`
		Origin      string `json:"origin"`
		CrossOrigin bool   `json:"crossOrigin"`
	}{typ, challenge, origin, crossOrigin})
	return out
}

// AuthData is authenticator data: the hash of the relying party's id, the
// flags, the counter, then the attested credential and the extensions, each
// only if given - the flags are written as they are, whatever follows.
func AuthData(rpID string, flags byte, signCount uint32, attested, extensions []byte) []byte {
	h := sha256.Sum256([]byte(rpID))
	out := append(h[:], flags)
	out = binary.BigEndian.AppendUint32(out, signCount)
	return append(append(out, attested...), extensions...)
}

// Attested is the attested credential data: the model, the credential's id
// with its length, and its key as COSE.
func Attested(aaguid [16]byte, credentialID, coseKey []byte) []byte {
	out := append(aaguid[:], byte(len(credentialID)>>8), byte(len(credentialID)))
	return append(append(out, credentialID...), coseKey...)
}

// AttestationObject is the CBOR a registration answers with. statement is a
// CBOR map: Map() for the format "none".
func AttestationObject(format string, statement, authData []byte) []byte {
	return Map(Text("fmt"), Text(format), Text("attStmt"), statement, Text("authData"), Bytes(authData))
}

// COSEKey is a P-256 or an RSA public key as a COSE_Key, for ES256 and
// RS256; nil for any other key.
func COSEKey(pub crypto.PublicKey) []byte {
	switch k := pub.(type) {
	case *ecdsa.PublicKey:
		point, err := k.Bytes()
		if err != nil || len(point) != 65 {
			return nil
		}
		return Map(Int(1), Int(2), Int(3), Int(-7), Int(-1), Int(1), Int(-2), Bytes(point[1:33]), Int(-3), Bytes(point[33:]))
	case *rsa.PublicKey:
		return Map(Int(1), Int(3), Int(3), Int(-257), Int(-1), Bytes(k.N.Bytes()), Int(-2), Bytes(big.NewInt(int64(k.E)).Bytes()))
	}
	return nil
}

func head(major byte, n uint64) []byte {
	switch {
	case n < 24:
		return []byte{major<<5 | byte(n)}
	case n < 1<<8:
		return []byte{major<<5 | 24, byte(n)}
	case n < 1<<16:
		return binary.BigEndian.AppendUint16([]byte{major<<5 | 25}, uint16(n))
	case n < 1<<32:
		return binary.BigEndian.AppendUint32([]byte{major<<5 | 26}, uint32(n))
	}
	return binary.BigEndian.AppendUint64([]byte{major<<5 | 27}, n)
}

// Int is an integer in CBOR.
func Int(n int64) []byte {
	if n < 0 {
		return head(1, uint64(-1-n))
	}
	return head(0, uint64(n))
}

// Bytes is a byte string in CBOR.
func Bytes(b []byte) []byte { return append(head(2, uint64(len(b))), b...) }

// Text is a text string in CBOR.
func Text(s string) []byte { return append(head(3, uint64(len(s))), s...) }

// Array is an array of items already in CBOR.
func Array(items ...[]byte) []byte {
	out := head(4, uint64(len(items)))
	for _, it := range items {
		out = append(out, it...)
	}
	return out
}

// Map is a map of keys and values already in CBOR, a key and then its value,
// in the order given. It panics on a key with no value.
func Map(keysAndValues ...[]byte) []byte {
	if len(keysAndValues)%2 != 0 {
		panic("passkeytest: Map: a key with no value")
	}
	out := head(5, uint64(len(keysAndValues)/2))
	for _, kv := range keysAndValues {
		out = append(out, kv...)
	}
	return out
}
