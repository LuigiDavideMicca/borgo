// Package passkey signs somebody in with a passkey: WebAuthn, the relying
// party's half. The browser and the authenticator - a phone, a laptop's
// fingerprint reader, a security key - do theirs through
// navigator.credentials; this package writes the options they are given and
// checks what they answer.
//
// There are two ceremonies, each of two requests. Registration:
// BeginRegistration writes the options and a Ceremony for the app to keep,
// FinishRegistration checks the answer against it and returns the Credential
// to store. Sign-in: BeginLogin, then FinishLogin with the stored Credential
// the answer names, which returns what to write back to it.
//
// Before a credential or a signature is believed: the challenge is the one
// this server gave, for this ceremony, within its time; the origin is one of
// the app's; the authenticator answered for this relying party; somebody
// was present, and verified when the app requires it; the signature is the
// stored key's, over exactly what was sent; and the counter has not gone
// back.
//
// It is the standard library alone, like the rest of borgo: the CBOR an
// authenticator writes is read by a small reader of its own, and the keys
// are ES256 and RS256. An attestation is not checked: the options ask for
// none, and no statement is trusted.
package passkey

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

var (
	// ErrInvalid is every refusal of what a browser sent: errors.Is finds
	// it under each of them, and the text after it says which check failed -
	// for the log, not for the person.
	ErrInvalid = errors.New("passkey: the answer proves nothing")
	// ErrChallenge is an answer to a ceremony that is not in progress: no
	// Ceremony, one that is over, one of the other kind, or a challenge that
	// is not its own. It is an ErrInvalid too.
	ErrChallenge = errors.New("passkey: no such ceremony in progress")
	// ErrUnsupported is a credential whose key is not ES256 on P-256 or
	// RS256 of 2048 bits or more. It is an ErrInvalid too.
	ErrUnsupported = errors.New("passkey: a key of a kind that is not read")
	// ErrCloned is a signature that is good and a counter that has not
	// moved on from the stored one: the credential's private key may be in
	// two places. FinishLogin returns it with the Login filled, every other
	// check passed, for an app that would rather warn than refuse. It is an
	// ErrInvalid too.
	ErrCloned = errors.New("passkey: the counter went back: the credential may have been copied")
)

func refuse(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalid}, args...)...)
}

func unsupported(format string, args ...any) error {
	return fmt.Errorf("%w: %w: "+format, append([]any{ErrInvalid, ErrUnsupported}, args...)...)
}

func stale(format string, args ...any) error {
	return fmt.Errorf("%w: %w: "+format, append([]any{ErrInvalid, ErrChallenge}, args...)...)
}

// What the app asks about user verification: a fingerprint, a face, a PIN.
const (
	// refused without it
	VerificationRequired = "required"
	// asked for, and a credential that cannot is still taken: the default
	VerificationPreferred   = "preferred"
	VerificationDiscouraged = "discouraged"
)

// Config is the relying party: this app, as authenticators know it.
type Config struct {
	// the relying party's id: a domain, the app's host or a parent of it,
	// with no scheme and no port. A credential is bound to it for good:
	// change it and every passkey is lost
	RPID string
	// shown by the authenticator beside the account
	RPName string
	// every origin the app is served from, as a browser writes it:
	// "https://app.example.com", "http://localhost:3000". Compared exactly
	Origins []string
	// VerificationPreferred when empty
	UserVerification string
	// whether the authenticator keeps the account, so that a sign-in needs
	// no username: "required", "preferred" or "discouraged"; "preferred"
	// when empty
	ResidentKey string
	// how long a ceremony may take from Begin to Finish; five minutes when
	// unset
	Timeout time.Duration
	// takes an answer given in a frame of another site's: refused unless set
	CrossOrigin bool
	// the tenant For made it for
	of string
	// UsernamelessWithoutVerification takes a sign-in with no username -
	// BeginLogin with no credentials - from an authenticator that did not
	// verify the person. Such a sign-in is the passkey and nothing else, so
	// without this it is asked for with userVerification "required" and
	// refused without it, whatever UserVerification says: an authenticator
	// that only knows somebody touched it would otherwise be the whole of
	// an account for whoever holds it
	UsernamelessWithoutVerification bool
}

// For is c for the tenant of ctx, in an app with tenants: the RPID and the one
// origin are the tenant's own name, so a passkey made at one tenant's is
// neither offered nor accepted at another's, which one RPID above them all
// would allow. Every Begin and Finish of such an app is on what it returns.
// In an app without tenants it is c.
func (c *Config) For(ctx context.Context) (*Config, error) {
	if !tenant.On() {
		return c, nil
	}
	t := tenant.From(ctx)
	if t == nil {
		return nil, tenant.ErrNone
	}
	u, err := url.Parse(t.Origin)
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("passkey: nothing says what name the tenant %s is under", t.ID)
	}
	own := *c
	own.RPID, own.Origins, own.of = u.Hostname(), []string{t.Origin}, t.ID
	return &own, nil
}

// Usable says what is wrong with the settings, or nil.
func (c *Config) Usable() error {
	if c.of == "" && tenant.On() {
		return errors.New("passkey: this app has tenants, and the Config is of none: call these on what c.For(r.Context()) returns")
	}
	if c.RPID == "" || c.RPID != strings.ToLower(c.RPID) || strings.ContainsAny(c.RPID, ":/@ ") || net.ParseIP(c.RPID) != nil {
		return fmt.Errorf("passkey: the RPID %q is not a domain: lower case, no scheme, no port, not an address", c.RPID)
	}
	if c.RPName == "" {
		return errors.New("passkey: no RPName: authenticators show it")
	}
	if len(c.Origins) == 0 {
		return errors.New("passkey: no Origins: an answer from anywhere would be refused")
	}
	for _, o := range c.Origins {
		u, err := url.Parse(o)
		if err != nil || u.Host == "" || u.Scheme+"://"+u.Host != o || o != strings.ToLower(o) {
			return fmt.Errorf("passkey: the origin %q is not a scheme, a host and perhaps a port, in lower case", o)
		}
		host := u.Hostname()
		local := host == "localhost" || strings.HasSuffix(host, ".localhost")
		if u.Scheme != "https" && !(u.Scheme == "http" && local) {
			return fmt.Errorf("passkey: the origin %q is neither https nor http on localhost", o)
		}
		if host != c.RPID && !strings.HasSuffix(host, "."+c.RPID) {
			return fmt.Errorf("passkey: the origin %q is not on the RPID %q or under it: no browser would answer", o, c.RPID)
		}
	}
	for _, v := range []string{c.UserVerification, c.ResidentKey} {
		switch v {
		case "", VerificationRequired, VerificationPreferred, VerificationDiscouraged:
		default:
			return fmt.Errorf("passkey: %q is not required, preferred or discouraged", v)
		}
	}
	if c.Timeout < 0 {
		return errors.New("passkey: a Timeout below zero")
	}
	return nil
}

func (c *Config) timeout() time.Duration {
	if c.Timeout > 0 {
		return c.Timeout
	}
	return 5 * time.Minute
}

func (c *Config) verification() string {
	if c.UserVerification == "" {
		return VerificationPreferred
	}
	return c.UserVerification
}

// allowedKey is a credential's id as a Ceremony remembers it: its hash, so
// that the ceremony - often kept in a session's cookie - is 43 bytes larger
// for each credential, whatever the size of the ids
func allowedKey(id []byte) string {
	sum := sha256.Sum256(id)
	return b64.EncodeToString(sum[:])
}

// loginVerification is what a sign-in asks of the authenticator: for one
// with no username, that the person is verified, unless the app said that
// holding the authenticator is enough
func (c *Config) loginVerification(usernameless bool) string {
	if usernameless && !c.UsernamelessWithoutVerification {
		return VerificationRequired
	}
	return c.verification()
}

// User is who a credential is made for.
type User struct {
	// 1 to 64 bytes that name the account and say nothing about it: random,
	// made once and kept - not the email, not a number that counts users.
	// The authenticator stores it and hands it back at a sign-in without a
	// username
	ID []byte
	// what tells this account from another of the same person's: the email
	// or the username
	Name string
	// the person's name; Name when empty
	DisplayName string
}

// Ceremony is what the server remembers between Begin and Finish: keep it
// where the browser cannot change it - the session, or a row - and spend it
// once, taking it away before Finish is called.
type Ceremony struct {
	// "create" or "get"
	Kind      string    `json:"kind"`
	Challenge string    `json:"challenge"`
	UserID    []byte    `json:"userId,omitempty"`
	Expires   time.Time `json:"expires"`
	// of a sign-in begun for some credentials: the SHA-256 of each id, in
	// base64url. Empty for a sign-in with no username
	Allowed []string `json:"allowed,omitempty"`
	// the name it was begun under, and the tenant in an app that has them:
	// a ceremony of one finished on the Config of another is refused
	RPID   string `json:"rpId"`
	Tenant string `json:"tenant,omitempty"`
}

const (
	kindCreate = "create"
	kindGet    = "get"
)

// Credential is a passkey as the app stores it: one row, found by ID.
type Credential struct {
	// 1 to 1023 bytes, the authenticator's choice
	ID []byte `json:"id"`
	// PKIX, DER
	PublicKey []byte `json:"publicKey"`
	// AlgES256 or AlgRS256
	Alg int `json:"alg"`
	// the authenticator's counter at its last use; 0 for good on the many
	// that keep none
	SignCount uint32 `json:"signCount"`
	// how the authenticator is reached - "internal", "hybrid", "usb", "nfc",
	// "ble" - as the browser said: given back in the options, it spares the
	// person a prompt
	Transports []string `json:"transports,omitempty"`
	// may be synced to the person's other devices: fixed for a credential's life
	BackupEligible bool `json:"backupEligible"`
	// is synced now
	BackedUp bool `json:"backedUp"`
	// the person was verified when it was made
	UserVerified bool `json:"userVerified"`
	// the authenticator's model, as it says itself: 16 bytes nobody vouched
	// for, all zero from most
	AAGUID []byte `json:"aaguid,omitempty"`
}

var b64 = base64.RawURLEncoding.Strict()

func (c *Config) newCeremony(kind string, userID []byte, d time.Duration) Ceremony {
	raw := make([]byte, 32)
	rand.Read(raw)
	return Ceremony{Kind: kind, Challenge: b64.EncodeToString(raw), UserID: userID, Expires: time.Now().Add(d), RPID: c.RPID, Tenant: c.of}
}

type descriptor struct {
	Type       string   `json:"type"`
	ID         string   `json:"id"`
	Transports []string `json:"transports,omitempty"`
}

func descriptors(creds []Credential) []descriptor {
	out := make([]descriptor, 0, len(creds))
	for _, c := range creds {
		out = append(out, descriptor{Type: "public-key", ID: b64.EncodeToString(c.ID), Transports: c.Transports})
	}
	return out
}

// BeginRegistration writes the options for navigator.credentials.create, as
// PublicKeyCredential.parseCreationOptionsFromJSON reads them, and the
// Ceremony to keep. exclude is the credentials the account already has: an
// authenticator that holds one of them refuses to make another.
func (c *Config) BeginRegistration(u User, exclude []Credential) (json.RawMessage, Ceremony, error) {
	if err := c.Usable(); err != nil {
		return nil, Ceremony{}, err
	}
	if len(u.ID) < 1 || len(u.ID) > 64 {
		return nil, Ceremony{}, errors.New("passkey: a User.ID is 1 to 64 bytes")
	}
	if u.Name == "" {
		return nil, Ceremony{}, errors.New("passkey: a User needs a Name")
	}
	if u.DisplayName == "" {
		u.DisplayName = u.Name
	}
	cer := c.newCeremony(kindCreate, u.ID, c.timeout())
	resident := c.ResidentKey
	if resident == "" {
		resident = "preferred"
	}
	type param struct {
		Type string `json:"type"`
		Alg  int    `json:"alg"`
	}
	options, err := json.Marshal(map[string]any{
		"rp":                 map[string]string{"id": c.RPID, "name": c.RPName},
		"user":               map[string]string{"id": b64.EncodeToString(u.ID), "name": u.Name, "displayName": u.DisplayName},
		"challenge":          cer.Challenge,
		"pubKeyCredParams":   []param{{"public-key", AlgES256}, {"public-key", AlgRS256}},
		"timeout":            c.timeout().Milliseconds(),
		"excludeCredentials": descriptors(exclude),
		"authenticatorSelection": map[string]any{
			"residentKey": resident, "requireResidentKey": resident == "required", "userVerification": c.verification(),
		},
		"attestation": "none",
	})
	return options, cer, err
}

// BeginLogin writes the options for navigator.credentials.get, as
// PublicKeyCredential.parseRequestOptionsFromJSON reads them, and the
// Ceremony to keep. allow is the credentials of the account that is signing
// in, when the app knows which; none, and the authenticator offers the
// accounts it holds for this site - a sign-in with no username, which asks
// that the person be verified and is refused by FinishLogin when they were
// not, unless UsernamelessWithoutVerification is set.
func (c *Config) BeginLogin(allow []Credential) (json.RawMessage, Ceremony, error) {
	if err := c.Usable(); err != nil {
		return nil, Ceremony{}, err
	}
	cer := c.newCeremony(kindGet, nil, c.timeout())
	for _, cred := range allow {
		cer.Allowed = append(cer.Allowed, allowedKey(cred.ID))
	}
	options, err := json.Marshal(map[string]any{
		"challenge":        cer.Challenge,
		"rpId":             c.RPID,
		"timeout":          c.timeout().Milliseconds(),
		"allowCredentials": descriptors(allow),
		"userVerification": c.loginVerification(len(allow) == 0),
	})
	return options, cer, err
}

// the most a browser's answer may be: an attestation with a chain of
// certificates is a few kilobytes
const maxResponse = 64 << 10

// what PublicKeyCredential.toJSON writes; the fields this package does not
// read are left where they are
type answer struct {
	ID       string `json:"id"`
	RawID    string `json:"rawId"`
	Type     string `json:"type"`
	Response struct {
		ClientDataJSON    string   `json:"clientDataJSON"`
		AttestationObject string   `json:"attestationObject"`
		AuthenticatorData string   `json:"authenticatorData"`
		Signature         string   `json:"signature"`
		UserHandle        *string  `json:"userHandle"`
		Transports        []string `json:"transports"`
	} `json:"response"`
}

// readAnswer is the envelope: the credential's id and the client data, whose
// bytes are kept as they came, because they are what was signed
func readAnswer(response []byte) (a answer, id, clientData []byte, err error) {
	if len(response) > maxResponse {
		return a, nil, nil, refuse("an answer of %d bytes: %d at most", len(response), maxResponse)
	}
	if err := json.Unmarshal(response, &a); err != nil {
		return a, nil, nil, refuse("the answer is not the JSON of a credential")
	}
	if a.Type != "public-key" {
		return a, nil, nil, refuse("a credential of type %q", a.Type)
	}
	// rawId is the id; a browser that sends only one of them sends id
	if a.RawID == "" {
		a.RawID = a.ID
	}
	if a.ID != "" && a.ID != a.RawID {
		return a, nil, nil, refuse("id and rawId differ")
	}
	if id, err = b64.DecodeString(a.RawID); err != nil || len(id) < 1 || len(id) > 1023 {
		return a, nil, nil, refuse("a credential id that is not 1 to 1023 bytes of base64url, unpadded")
	}
	if clientData, err = b64.DecodeString(a.Response.ClientDataJSON); err != nil || len(clientData) == 0 {
		return a, nil, nil, refuse("clientDataJSON is not base64url, unpadded")
	}
	return a, id, clientData, nil
}

// checkClient is what the browser vouches for: which ceremony, which
// challenge, on which origin
func (c *Config) checkClient(cer Ceremony, kind string, clientData []byte) error {
	if cer.Challenge == "" || cer.Kind != kind {
		return stale("no ceremony of this kind was begun")
	}
	if cer.Tenant != c.of || cer.RPID != c.RPID {
		return stale("the ceremony was begun for another tenant, or under another name")
	}
	if time.Now().After(cer.Expires) {
		return stale("the ceremony is over")
	}
	var cd struct {
		Type        string `json:"type"`
		Challenge   string `json:"challenge"`
		Origin      string `json:"origin"`
		CrossOrigin bool   `json:"crossOrigin"`
	}
	if err := json.Unmarshal(clientData, &cd); err != nil {
		return refuse("clientDataJSON is not JSON")
	}
	if cd.Type != "webauthn."+kind {
		return refuse("the client data is of type %q", cd.Type)
	}
	if subtle.ConstantTimeCompare([]byte(cd.Challenge), []byte(cer.Challenge)) != 1 {
		return stale("the challenge is not the ceremony's")
	}
	known := false
	for _, o := range c.Origins {
		known = known || o == cd.Origin
	}
	if !known {
		return refuse("the origin %q is not one of the app's", cd.Origin)
	}
	if cd.CrossOrigin && !c.CrossOrigin {
		return refuse("answered in a frame of another site's")
	}
	return nil
}

const (
	flagUP = 0x01
	flagUV = 0x04
	flagBE = 0x08
	flagBS = 0x10
	flagAT = 0x40
	flagED = 0x80
)

// authData is the authenticator data of WebAuthn §6.1
type authData struct {
	rpIDHash  []byte
	flags     byte
	signCount uint32
	// with flagAT
	aaguid []byte
	credID []byte
	key    crypto.PublicKey
	alg    int
}

func parseAuthData(b []byte) (authData, error) {
	var d authData
	if len(b) < 37 {
		return d, refuse("authenticator data of %d bytes", len(b))
	}
	d.rpIDHash, d.flags, d.signCount = b[:32], b[32], binary.BigEndian.Uint32(b[33:37])
	rest := b[37:]
	if d.flags&flagAT != 0 {
		if len(rest) < 18 {
			return d, refuse("the attested credential is cut short")
		}
		d.aaguid = rest[:16]
		n := int(binary.BigEndian.Uint16(rest[16:18]))
		rest = rest[18:]
		if n < 1 || n > 1023 || n > len(rest) {
			return d, refuse("a credential id of %d bytes", n)
		}
		d.credID, rest = rest[:n], rest[n:]
		key, after, err := decodeCBOR(rest)
		if err != nil {
			return d, refuse("the credential's key: %v", err)
		}
		if d.key, d.alg, err = coseKey(key); err != nil {
			return d, err
		}
		rest = after
	}
	if d.flags&flagED != 0 {
		ext, after, err := decodeCBOR(rest)
		if err != nil || ext.kind != cborMap {
			return d, refuse("the extensions are not a map")
		}
		rest = after
	}
	if len(rest) != 0 {
		return d, refuse("%d bytes after the authenticator data", len(rest))
	}
	return d, nil
}

// parseAttestation reads an attestation object down to its authenticator
// data. The statement is looked at only to hold "none" to its word; of any
// other format it is neither checked nor believed
func parseAttestation(b []byte) (authData, error) {
	v, rest, err := decodeCBOR(b)
	if err != nil {
		return authData{}, refuse("the attestation object: %v", err)
	}
	if len(rest) != 0 {
		return authData{}, refuse("%d bytes after the attestation object", len(rest))
	}
	format, ok1 := v.field("fmt")
	stmt, ok2 := v.field("attStmt")
	data, ok3 := v.field("authData")
	if !ok1 || !ok2 || !ok3 || format.kind != cborText || stmt.kind != cborMap || data.kind != cborBytes {
		return authData{}, refuse("the attestation object lacks fmt, attStmt or authData")
	}
	if string(format.b) == "none" && len(stmt.entries) != 0 {
		return authData{}, refuse(`an attestation "none" with a statement`)
	}
	d, err := parseAuthData(data.b)
	if err != nil {
		return d, err
	}
	if d.flags&flagAT == 0 {
		return d, refuse("the authenticator data holds no credential")
	}
	return d, nil
}

// checkAuth is what the authenticator vouches for, in both ceremonies:
// verification is what this ceremony asked for
func (c *Config) checkAuth(d authData, verification string) error {
	want := sha256.Sum256([]byte(c.RPID))
	if subtle.ConstantTimeCompare(d.rpIDHash, want[:]) != 1 {
		return refuse("answered for another relying party")
	}
	if d.flags&flagUP == 0 {
		return refuse("nobody was present")
	}
	if verification == VerificationRequired && d.flags&flagUV == 0 {
		return refuse("the person was not verified")
	}
	if d.flags&flagBS != 0 && d.flags&flagBE == 0 {
		return refuse("backed up, and not eligible for it")
	}
	return nil
}

// FinishRegistration checks the JSON of the credential the browser made -
// PublicKeyCredential.toJSON's - against the Ceremony BeginRegistration
// returned, and returns the Credential to store for the account. The
// attestation statement is not checked, whatever its format: nothing says
// which make of authenticator this is.
func (c *Config) FinishRegistration(cer Ceremony, response []byte) (Credential, error) {
	if err := c.Usable(); err != nil {
		return Credential{}, err
	}
	a, id, clientData, err := readAnswer(response)
	if err != nil {
		return Credential{}, err
	}
	if err := c.checkClient(cer, kindCreate, clientData); err != nil {
		return Credential{}, err
	}
	att, err := b64.DecodeString(a.Response.AttestationObject)
	if err != nil || len(att) == 0 {
		return Credential{}, refuse("attestationObject is not base64url, unpadded")
	}
	d, err := parseAttestation(att)
	if err != nil {
		return Credential{}, err
	}
	if err := c.checkAuth(d, c.verification()); err != nil {
		return Credential{}, err
	}
	if subtle.ConstantTimeCompare(d.credID, id) != 1 {
		return Credential{}, refuse("the credential made is not the one named")
	}
	der, err := x509.MarshalPKIXPublicKey(d.key)
	if err != nil {
		return Credential{}, refuse("the credential's key: %v", err)
	}
	return Credential{
		ID: id, PublicKey: der, Alg: d.alg, SignCount: d.signCount, Transports: transports(a.Response.Transports),
		BackupEligible: d.flags&flagBE != 0, BackedUp: d.flags&flagBS != 0, UserVerified: d.flags&flagUV != 0,
		AAGUID: append([]byte(nil), d.aaguid...),
	}, nil
}

// transports keeps what looks like the hints a browser gives, and not
// whatever else was put in their place: they are stored and sent back
func transports(in []string) []string {
	var out []string
	for _, t := range in {
		ok := t != "" && len(t) <= 32 && len(out) < 8
		for _, r := range t {
			ok = ok && (r >= 'a' && r <= 'z' || r == '-')
		}
		if ok {
			out = append(out, t)
		}
	}
	return out
}

// ParseLogin reads a sign-in's answer just far enough to say which
// credential it names, and the User.ID the authenticator kept for it - nil
// from one that kept none. Nothing is checked yet: they are for finding the
// stored Credential that FinishLogin checks the answer against.
func ParseLogin(response []byte) (credentialID, userHandle []byte, err error) {
	a, id, _, err := readAnswer(response)
	if err != nil {
		return nil, nil, err
	}
	handle, err := handleOf(a)
	return id, handle, err
}

func handleOf(a answer) ([]byte, error) {
	if a.Response.UserHandle == nil || *a.Response.UserHandle == "" {
		return nil, nil
	}
	handle, err := b64.DecodeString(*a.Response.UserHandle)
	if err != nil || len(handle) > 64 {
		return nil, refuse("a userHandle that is not at most 64 bytes of base64url, unpadded")
	}
	return handle, nil
}

// Login is a sign-in that was believed.
type Login struct {
	CredentialID []byte
	// the User.ID the authenticator kept; nil when it kept none
	UserHandle []byte
	// to write to the stored Credential, both
	SignCount uint32
	BackedUp  bool
	// the person was verified this time
	UserVerified bool
}

// FinishLogin checks the JSON of the assertion the browser got against the
// Ceremony BeginLogin returned and the stored Credential the answer names,
// found with ParseLogin. A sign-in begun for some credentials takes one of
// those and no other; whose credential it is, in a sign-in with no username,
// is the app's to read from the row it found: this function knows no
// accounts.
//
// With ErrCloned the Login is filled as for a nil error, and every other
// check passed; with any other error it is empty.
func (c *Config) FinishLogin(cer Ceremony, stored Credential, response []byte) (Login, error) {
	if err := c.Usable(); err != nil {
		return Login{}, err
	}
	a, id, clientData, err := readAnswer(response)
	if err != nil {
		return Login{}, err
	}
	if subtle.ConstantTimeCompare(id, stored.ID) != 1 {
		return Login{}, refuse("the answer names another credential than the stored one")
	}
	handle, err := handleOf(a)
	if err != nil {
		return Login{}, err
	}
	if err := c.checkClient(cer, kindGet, clientData); err != nil {
		return Login{}, err
	}
	// a sign-in begun for some credentials takes one of them: the list in
	// the options is the browser's to honour, and this is the server's
	if len(cer.Allowed) > 0 {
		named, listed := allowedKey(id), 0
		for _, allowed := range cer.Allowed {
			listed |= subtle.ConstantTimeCompare([]byte(allowed), []byte(named))
		}
		if listed != 1 {
			return Login{}, refuse("the answer names a credential the sign-in was not begun for")
		}
	}
	raw, err := b64.DecodeString(a.Response.AuthenticatorData)
	if err != nil {
		return Login{}, refuse("authenticatorData is not base64url, unpadded")
	}
	sig, err := b64.DecodeString(a.Response.Signature)
	if err != nil || len(sig) == 0 {
		return Login{}, refuse("signature is not base64url, unpadded")
	}
	d, err := parseAuthData(raw)
	if err != nil {
		return Login{}, err
	}
	if d.flags&flagAT != 0 {
		return Login{}, refuse("an assertion that carries a credential")
	}
	// a ceremony with no list of credentials is a sign-in with no username
	if err := c.checkAuth(d, c.loginVerification(len(cer.Allowed) == 0)); err != nil {
		return Login{}, err
	}
	if (d.flags&flagBE != 0) != stored.BackupEligible {
		return Login{}, refuse("the credential's eligibility for backup changed")
	}
	key, err := storedKey(stored.PublicKey, stored.Alg)
	if err != nil {
		return Login{}, err
	}
	// what was signed: the authenticator data, then the hash of the client data
	cdHash := sha256.Sum256(clientData)
	digest := sha256.Sum256(append(append(make([]byte, 0, len(raw)+32), raw...), cdHash[:]...))
	good := false
	switch k := key.(type) {
	case *ecdsa.PublicKey:
		good = ecdsa.VerifyASN1(k, digest[:], sig)
	case *rsa.PublicKey:
		good = rsa.VerifyPKCS1v15(k, crypto.SHA256, digest[:], sig) == nil
	}
	if !good {
		return Login{}, refuse("the signature is not the credential's")
	}
	login := Login{
		CredentialID: id, UserHandle: handle, SignCount: d.signCount,
		BackedUp: d.flags&flagBS != 0, UserVerified: d.flags&flagUV != 0,
	}
	if (d.signCount != 0 || stored.SignCount != 0) && d.signCount <= stored.SignCount {
		return login, fmt.Errorf("%w: %w: %d after %d", ErrInvalid, ErrCloned, d.signCount, stored.SignCount)
	}
	return login, nil
}
