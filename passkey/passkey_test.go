package passkey

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	pt "github.com/LuigiDavideMicca/borgo/v2/passkey/passkeytest"
)

const origin = "https://app.example.com"

func config() *Config {
	return &Config{RPID: "example.com", RPName: "Example", Origins: []string{origin, "https://example.com"}}
}

var ada = User{ID: []byte("0123456789abcdef"), Name: "ada@example.com", DisplayName: "Ada"}

// registered is an authenticator that holds one credential of ada's, and the
// credential as the app stored it
func registered(t *testing.T, c *Config, a *pt.Authenticator) Credential {
	t.Helper()
	options, cer, err := c.BeginRegistration(ada, nil)
	if err != nil {
		t.Fatal(err)
	}
	answer, err := a.Create(options)
	if err != nil {
		t.Fatal(err)
	}
	cred, err := c.FinishRegistration(cer, answer)
	if err != nil {
		t.Fatal(err)
	}
	return cred
}

func login(t *testing.T, c *Config, a *pt.Authenticator, stored Credential) (Login, error) {
	t.Helper()
	options, cer, err := c.BeginLogin([]Credential{stored})
	if err != nil {
		t.Fatal(err)
	}
	answer, err := a.Get(options)
	if err != nil {
		t.Fatal(err)
	}
	return c.FinishLogin(cer, stored, answer)
}

func TestAPasskeyIsRegisteredAndSignsIn(t *testing.T) {
	for name, alg := range map[string]int{"ES256": AlgES256, "RS256": AlgRS256} {
		t.Run(name, func(t *testing.T) {
			c := config()
			a := &pt.Authenticator{Origin: origin, Alg: alg, UserVerified: true, BackupEligible: true, BackedUp: true, Counts: true, AAGUID: [16]byte{1, 2, 3}}
			cred := registered(t, c, a)
			if cred.Alg != alg || !bytes.Equal(cred.ID, a.Keys[0].ID) || cred.SignCount != 1 || !cred.BackupEligible || !cred.BackedUp || !cred.UserVerified ||
				cred.AAGUID[2] != 3 || len(cred.AAGUID) != 16 || strings.Join(cred.Transports, ",") != "internal,hybrid" {
				t.Fatalf("stored: %+v", cred)
			}
			if _, err := storedKey(cred.PublicKey, alg); err != nil {
				t.Fatal(err)
			}
			// as the app keeps it: through JSON and back
			raw, _ := json.Marshal(cred)
			var stored Credential
			if err := json.Unmarshal(raw, &stored); err != nil {
				t.Fatal(err)
			}
			got, err := login(t, c, a, stored)
			if err != nil {
				t.Fatal(err)
			}
			if got.SignCount != 2 || !got.BackedUp || !got.UserVerified || !bytes.Equal(got.UserHandle, ada.ID) || !bytes.Equal(got.CredentialID, cred.ID) {
				t.Fatalf("login: %+v", got)
			}
		})
	}
}

func TestTheOptionsAreWhatABrowserReads(t *testing.T) {
	c := config()
	c.UserVerification, c.ResidentKey, c.Timeout = VerificationRequired, "required", time.Minute
	old := Credential{ID: []byte{1, 2, 3}, Transports: []string{"usb"}}
	raw, cer, err := c.BeginRegistration(ada, []Credential{old})
	if err != nil {
		t.Fatal(err)
	}
	var o struct {
		RP               struct{ ID, Name string }
		User             struct{ ID, Name, DisplayName string }
		Challenge        string
		PubKeyCredParams []struct {
			Type string
			Alg  int
		}
		Timeout            int
		ExcludeCredentials []struct {
			Type, ID   string
			Transports []string
		}
		AuthenticatorSelection struct {
			ResidentKey, UserVerification string
			RequireResidentKey            bool
		}
		Attestation string
	}
	if err := json.Unmarshal(raw, &o); err != nil {
		t.Fatal(err)
	}
	challenge, err := b64.DecodeString(o.Challenge)
	if err != nil || len(challenge) != 32 || o.Challenge != cer.Challenge || cer.Kind != "create" || !bytes.Equal(cer.UserID, ada.ID) {
		t.Errorf("challenge %q, ceremony %+v", o.Challenge, cer)
	}
	if left := time.Until(cer.Expires); left < 50*time.Second || left > time.Minute {
		t.Errorf("expires in %v", left)
	}
	if o.RP.ID != "example.com" || o.RP.Name != "Example" || o.User.ID != b64.EncodeToString(ada.ID) || o.User.Name != ada.Name || o.User.DisplayName != "Ada" ||
		len(o.PubKeyCredParams) != 2 || o.PubKeyCredParams[0].Alg != -7 || o.PubKeyCredParams[1].Alg != -257 || o.PubKeyCredParams[0].Type != "public-key" ||
		o.Timeout != 60000 || o.Attestation != "none" || len(o.ExcludeCredentials) != 1 || o.ExcludeCredentials[0].ID != "AQID" || o.ExcludeCredentials[0].Transports[0] != "usb" ||
		o.AuthenticatorSelection.ResidentKey != "required" || !o.AuthenticatorSelection.RequireResidentKey || o.AuthenticatorSelection.UserVerification != "required" {
		t.Errorf("creation options: %s", raw)
	}

	raw, cer2, err := c.BeginLogin(nil)
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Challenge, RpID, UserVerification string
		Timeout                           int
		AllowCredentials                  []struct{ ID string }
	}
	if err := json.Unmarshal(raw, &g); err != nil {
		t.Fatal(err)
	}
	if g.Challenge != cer2.Challenge || g.Challenge == cer.Challenge || cer2.Kind != "get" || g.RpID != "example.com" || g.UserVerification != "required" ||
		g.Timeout != 60000 || g.AllowCredentials == nil || len(g.AllowCredentials) != 0 {
		t.Errorf("request options: %s", raw)
	}
}

func TestBeginRefusesAUserNobodyCouldBe(t *testing.T) {
	c := config()
	for what, u := range map[string]User{
		"no id":     {Name: "a"},
		"a long id": {ID: make([]byte, 65), Name: "a"},
		"no name":   {ID: []byte{1}},
	} {
		if _, _, err := c.BeginRegistration(u, nil); err == nil {
			t.Errorf("%s: begun", what)
		}
	}
}

func TestUsableSaysWhatIsWrong(t *testing.T) {
	if err := config().Usable(); err != nil {
		t.Fatal(err)
	}
	local := &Config{RPID: "localhost", RPName: "x", Origins: []string{"http://localhost:5173"}}
	if err := local.Usable(); err != nil {
		t.Fatal(err)
	}
	for what, change := range map[string]func(c *Config){
		"no RPID":                     func(c *Config) { c.RPID = "" },
		"an RPID with a scheme":       func(c *Config) { c.RPID = "https://example.com" },
		"an RPID with a port":         func(c *Config) { c.RPID = "example.com:443" },
		"an RPID in capitals":         func(c *Config) { c.RPID = "Example.com" },
		"an address as RPID":          func(c *Config) { c.RPID = "127.0.0.1" },
		"no name":                     func(c *Config) { c.RPName = "" },
		"no origin":                   func(c *Config) { c.Origins = nil },
		"http":                        func(c *Config) { c.Origins = []string{"http://app.example.com"} },
		"an origin with a path":       func(c *Config) { c.Origins = []string{"https://app.example.com/"} },
		"an origin in capitals":       func(c *Config) { c.Origins = []string{"https://App.example.com"} },
		"an origin of another site":   func(c *Config) { c.Origins = []string{"https://example.org"} },
		"an origin that only ends so": func(c *Config) { c.Origins = []string{"https://notexample.com"} },
		"a host and no scheme":        func(c *Config) { c.Origins = []string{"app.example.com"} },
		"a verification unknown":      func(c *Config) { c.UserVerification = "always" },
		"a resident key unknown":      func(c *Config) { c.ResidentKey = "yes" },
		"a timeout below zero":        func(c *Config) { c.Timeout = -time.Second },
	} {
		c := config()
		change(c)
		if err := c.Usable(); err == nil {
			t.Errorf("%s: usable", what)
		}
		if _, _, err := c.BeginLogin(nil); err == nil || errors.Is(err, ErrInvalid) {
			t.Errorf("%s: begun, or blamed on the browser: %v", what, err)
		}
		if _, err := c.FinishLogin(Ceremony{}, Credential{}, nil); err == nil || errors.Is(err, ErrInvalid) {
			t.Errorf("%s: finished, or blamed on the browser: %v", what, err)
		}
	}
}

// a registration whose answer the authenticator, or somebody after it, changed
func TestARegistrationIsRefused(t *testing.T) {
	p384, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	small, _ := rsa.GenerateKey(rand.Reader, 1024)
	edPub, _, _ := ed25519.GenerateKey(rand.Reader)
	type knobs struct {
		config func(c *Config)
		auth   func(a *pt.Authenticator)
		cer    func(cer *Ceremony)
		raw    func(answer []byte) []byte
		is     error
	}
	before := func(f func(p *pt.Parts)) func(a *pt.Authenticator) {
		return func(a *pt.Authenticator) { a.Before = f }
	}
	after := func(f func(r *pt.Response)) func(a *pt.Authenticator) {
		return func(a *pt.Authenticator) { a.After = f }
	}
	key := func(f func(pub crypto.PublicKey) []byte) func(a *pt.Authenticator) {
		return func(a *pt.Authenticator) { a.COSEKey = f }
	}
	es := func(pub crypto.PublicKey) (x, y []byte) {
		point, _ := pub.(*ecdsa.PublicKey).Bytes()
		return point[1:33], point[33:]
	}
	for what, k := range map[string]knobs{
		"another challenge":                  {auth: before(func(p *pt.Parts) { p.Challenge = b64.EncodeToString(make([]byte, 32)) }), is: ErrChallenge},
		"an expired ceremony":                {cer: func(cer *Ceremony) { cer.Expires = time.Now().Add(-time.Second) }, is: ErrChallenge},
		"no ceremony":                        {cer: func(cer *Ceremony) { *cer = Ceremony{} }, is: ErrChallenge},
		"a sign-in's ceremony":               {cer: func(cer *Ceremony) { cer.Kind = "get" }, is: ErrChallenge},
		"another origin":                     {auth: before(func(p *pt.Parts) { p.Origin = "https://app.example.com.evil.test" })},
		"an origin with a slash":             {auth: before(func(p *pt.Parts) { p.Origin = origin + "/" })},
		"another relying party":              {auth: before(func(p *pt.Parts) { p.RPID = "example.org" })},
		"the type of a sign-in":              {auth: before(func(p *pt.Parts) { p.Type = "webauthn.get" })},
		"nobody present":                     {auth: before(func(p *pt.Parts) { p.Flags &^= pt.FlagUP })},
		"not verified, when required":        {config: func(c *Config) { c.UserVerification = VerificationRequired }},
		"no credential in the data":          {auth: before(func(p *pt.Parts) { p.Flags &^= pt.FlagAT })},
		"backed up and not eligible":         {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagBS })},
		"from a frame of another site":       {auth: before(func(p *pt.Parts) { p.CrossOrigin = true })},
		"extensions flagged and absent":      {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagED })},
		"extensions that are not a map":      {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagED; p.Extensions = pt.Int(1) })},
		"extensions not flagged":             {auth: before(func(p *pt.Parts) { p.Extensions = pt.Map() })},
		`"none" with a statement`:            {auth: before(func(p *pt.Parts) { p.Statement = pt.Map(pt.Text("x"), pt.Int(1)) })},
		"a statement that is no map":         {auth: before(func(p *pt.Parts) { p.Statement = pt.Int(1) })},
		"bytes after the attestation object": {auth: after(func(r *pt.Response) { r.AttestationObject = append(r.AttestationObject, 0) })},
		"an attestation object cut short":    {auth: after(func(r *pt.Response) { r.AttestationObject = r.AttestationObject[:len(r.AttestationObject)-1] })},
		"no attestation object":              {auth: after(func(r *pt.Response) { r.AttestationObject = []byte{} })},
		"an id that is not the credential's": {auth: after(func(r *pt.Response) { r.ID = []byte("another") })},
		"an empty id":                        {auth: after(func(r *pt.Response) { r.ID = []byte{} })},
		"a type that is no public key":       {auth: after(func(r *pt.Response) { r.Type = "password" })},
		"client data that is not JSON":       {auth: after(func(r *pt.Response) { r.ClientDataJSON = []byte("{") })},
		"an answer too large":                {raw: func(a []byte) []byte { return append(a, bytes.Repeat([]byte(" "), maxResponse)...) }},
		"an answer that is not JSON":         {raw: func(a []byte) []byte { return []byte("<html>") }},
		"padded base64": {raw: func(a []byte) []byte {
			return bytes.Replace(a, []byte(`"clientDataJSON":"`), []byte(`"clientDataJSON":"=`), 1)
		}},
		"id and rawId that differ": {raw: func(a []byte) []byte { return bytes.Replace(a, []byte(`"id":"`), []byte(`"id":"AA`), 1) }},
		"EdDSA": {auth: key(func(crypto.PublicKey) []byte {
			return pt.Map(pt.Int(1), pt.Int(1), pt.Int(3), pt.Int(-8), pt.Int(-1), pt.Int(6), pt.Int(-2), pt.Bytes(edPub))
		}), is: ErrUnsupported},
		"P-384": {auth: key(func(crypto.PublicKey) []byte {
			point, _ := p384.PublicKey.Bytes()
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-35), pt.Int(-1), pt.Int(2), pt.Int(-2), pt.Bytes(point[1:49]), pt.Int(-3), pt.Bytes(point[49:]))
		}), is: ErrUnsupported},
		"P-384 called ES256": {auth: key(func(crypto.PublicKey) []byte {
			point, _ := p384.PublicKey.Bytes()
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-7), pt.Int(-1), pt.Int(2), pt.Int(-2), pt.Bytes(point[1:49]), pt.Int(-3), pt.Bytes(point[49:]))
		}), is: ErrUnsupported},
		"RSA of 1024 bits": {auth: key(func(crypto.PublicKey) []byte { return pt.COSEKey(&small.PublicKey) }), is: ErrUnsupported},
		"RSA with an even exponent": {auth: func(a *pt.Authenticator) {
			a.Alg = AlgRS256
			a.COSEKey = func(pub crypto.PublicKey) []byte {
				return pt.Map(pt.Int(1), pt.Int(3), pt.Int(3), pt.Int(-257), pt.Int(-1), pt.Bytes(pub.(*rsa.PublicKey).N.Bytes()), pt.Int(-2), pt.Bytes([]byte{1, 0, 0}))
			}
		}},
		"an RSA key called ES256": {auth: func(a *pt.Authenticator) {
			a.Alg = AlgRS256
			a.COSEKey = func(pub crypto.PublicKey) []byte {
				return pt.Map(pt.Int(1), pt.Int(3), pt.Int(3), pt.Int(-7), pt.Int(-1), pt.Bytes(pub.(*rsa.PublicKey).N.Bytes()), pt.Int(-2), pt.Bytes([]byte{1, 0, 1}))
			}
		}, is: ErrUnsupported},
		"a point off the curve": {auth: key(func(pub crypto.PublicKey) []byte {
			x, y := es(pub)
			y = append([]byte{}, y...)
			y[31] ^= 1
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-7), pt.Int(-1), pt.Int(1), pt.Int(-2), pt.Bytes(x), pt.Int(-3), pt.Bytes(y))
		})},
		"the point at infinity, as zeros": {auth: key(func(crypto.PublicKey) []byte {
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-7), pt.Int(-1), pt.Int(1), pt.Int(-2), pt.Bytes(make([]byte, 32)), pt.Int(-3), pt.Bytes(make([]byte, 32)))
		})},
		"a coordinate of 31 bytes": {auth: key(func(pub crypto.PublicKey) []byte {
			x, y := es(pub)
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-7), pt.Int(-1), pt.Int(1), pt.Int(-2), pt.Bytes(x[:31]), pt.Int(-3), pt.Bytes(y))
		})},
		"a key with no algorithm": {auth: key(func(pub crypto.PublicKey) []byte {
			x, y := es(pub)
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(-1), pt.Int(1), pt.Int(-2), pt.Bytes(x), pt.Int(-3), pt.Bytes(y))
		})},
		"a key that is no map": {auth: key(func(crypto.PublicKey) []byte { return pt.Int(7) })},
		"a key with a field twice": {auth: key(func(pub crypto.PublicKey) []byte {
			x, y := es(pub)
			return pt.Map(pt.Int(1), pt.Int(2), pt.Int(3), pt.Int(-7), pt.Int(3), pt.Int(-257), pt.Int(-1), pt.Int(1), pt.Int(-2), pt.Bytes(x), pt.Int(-3), pt.Bytes(y))
		})},
	} {
		t.Run(what, func(t *testing.T) {
			c := config()
			if k.config != nil {
				k.config(c)
			}
			a := &pt.Authenticator{Origin: origin}
			if k.auth != nil {
				k.auth(a)
			}
			options, cer, err := c.BeginRegistration(ada, nil)
			if err != nil {
				t.Fatal(err)
			}
			answer, err := a.Create(options)
			if err != nil {
				t.Fatal(err)
			}
			if k.cer != nil {
				k.cer(&cer)
			}
			if k.raw != nil {
				answer = k.raw(answer)
			}
			cred, err := c.FinishRegistration(cer, answer)
			if !errors.Is(err, ErrInvalid) || cred.ID != nil {
				t.Fatalf("registered: %+v, %v", cred, err)
			}
			if k.is != nil && !errors.Is(err, k.is) {
				t.Fatalf("%v is not %v", err, k.is)
			}
			if k.is == nil && (errors.Is(err, ErrChallenge) || errors.Is(err, ErrUnsupported) || errors.Is(err, ErrCloned)) {
				t.Fatalf("refused as something else: %v", err)
			}
		})
	}
}

func TestACredentialIdAtItsLimits(t *testing.T) {
	c := config()
	for n, good := range map[int]bool{1: true, 1023: true, 1024: false} {
		a := &pt.Authenticator{Origin: origin}
		options, cer, _ := c.BeginRegistration(ada, nil)
		r, err := a.CreateResponse(options)
		if err != nil {
			t.Fatal(err)
		}
		// the same credential under an id of n bytes
		id := bytes.Repeat([]byte{9}, n)
		r.ID = id
		r.AttestationObject = pt.AttestationObject("none", pt.Map(),
			pt.AuthData("example.com", pt.FlagUP|pt.FlagAT, 0, pt.Attested([16]byte{}, id, pt.COSEKey(a.Keys[0].Private.Public())), nil))
		cred, err := c.FinishRegistration(cer, r.JSON())
		if good != (err == nil) || good != bytes.Equal(cred.ID, id) {
			t.Errorf("%d bytes: %v", n, err)
		}
	}
}

// an attestation of another format is taken, and its statement believed in nothing
func TestAnAttestationStatementIsNotRead(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: origin, Before: func(p *pt.Parts) {
		p.Format = "packed"
		p.Statement = pt.Map(pt.Text("alg"), pt.Int(-7), pt.Text("sig"), pt.Bytes([]byte("not a signature")))
	}}
	cred := registered(t, c, a)
	a.Before = nil
	if _, err := login(t, c, a, cred); err != nil {
		t.Fatal(err)
	}
}

func TestExtensionsAreSteppedOver(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: origin, Before: func(p *pt.Parts) {
		p.Flags |= pt.FlagED
		p.Extensions = pt.Map(pt.Text("credProtect"), pt.Int(2))
	}}
	cred := registered(t, c, a)
	if _, err := login(t, c, a, cred); err != nil {
		t.Fatal(err)
	}
}

func TestASignInWithNoUsername(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: "https://example.com", UserVerified: true}
	cred := registered(t, c, a)
	options, cer, err := c.BeginLogin(nil)
	if err != nil {
		t.Fatal(err)
	}
	answer, err := a.Get(options)
	if err != nil {
		t.Fatal(err)
	}
	id, handle, err := ParseLogin(answer)
	if err != nil || !bytes.Equal(id, cred.ID) || !bytes.Equal(handle, ada.ID) {
		t.Fatalf("parsed %x %q %v", id, handle, err)
	}
	got, err := c.FinishLogin(cer, cred, answer)
	if err != nil || !bytes.Equal(got.UserHandle, ada.ID) || got.SignCount != 0 || !got.UserVerified {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestParseLoginRefusesWhatNamesNoCredential(t *testing.T) {
	for what, in := range map[string]string{
		"not JSON":          `nope`,
		"null":              `null`,
		"no id":             `{"type":"public-key","response":{"clientDataJSON":"e30"}}`,
		"another type":      `{"id":"AQID","type":"x","response":{"clientDataJSON":"e30"}}`,
		"a padded id":       `{"id":"AQID==","type":"public-key","response":{"clientDataJSON":"e30"}}`,
		"standard base64":   `{"id":"+/+/","type":"public-key","response":{"clientDataJSON":"e30"}}`,
		"loose last bits":   `{"id":"AR","type":"public-key","response":{"clientDataJSON":"e30"}}`,
		"no client data":    `{"id":"AQID","type":"public-key","response":{}}`,
		"a handle too long": `{"id":"AQID","type":"public-key","response":{"clientDataJSON":"e30","userHandle":"` + b64.EncodeToString(make([]byte, 65)) + `"}}`,
		"a handle padded":   `{"id":"AQID","type":"public-key","response":{"clientDataJSON":"e30","userHandle":"AA=="}}`,
	} {
		if id, _, err := ParseLogin([]byte(in)); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %x %v", what, id, err)
		}
	}
	id, handle, err := ParseLogin([]byte(`{"id":"AQID","type":"public-key","unknown":[1],"response":{"clientDataJSON":"e30","userHandle":null}}`))
	if err != nil || !bytes.Equal(id, []byte{1, 2, 3}) || handle != nil {
		t.Errorf("%x %x %v", id, handle, err)
	}
}

func TestASignInIsRefused(t *testing.T) {
	type knobs struct {
		config func(c *Config)
		auth   func(a *pt.Authenticator)
		cer    func(cer *Ceremony)
		stored func(s *Credential)
		raw    func(answer []byte) []byte
		is     error
	}
	before := func(f func(p *pt.Parts)) func(a *pt.Authenticator) {
		return func(a *pt.Authenticator) { a.Before = f }
	}
	after := func(f func(r *pt.Response)) func(a *pt.Authenticator) {
		return func(a *pt.Authenticator) { a.After = f }
	}
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	otherRSA, _ := rsa.GenerateKey(rand.Reader, 2048)
	for what, k := range map[string]knobs{
		"another challenge":                   {auth: before(func(p *pt.Parts) { p.Challenge = b64.EncodeToString(make([]byte, 32)) }), is: ErrChallenge},
		"an expired ceremony":                 {cer: func(cer *Ceremony) { cer.Expires = time.Now().Add(-time.Second) }, is: ErrChallenge},
		"no ceremony":                         {cer: func(cer *Ceremony) { *cer = Ceremony{} }, is: ErrChallenge},
		"a registration's ceremony":           {cer: func(cer *Ceremony) { cer.Kind = "create" }, is: ErrChallenge},
		"another origin":                      {auth: before(func(p *pt.Parts) { p.Origin = "https://evil.test" })},
		"another relying party":               {auth: before(func(p *pt.Parts) { p.RPID = "app.example.com" })},
		"the type of a registration":          {auth: before(func(p *pt.Parts) { p.Type = "webauthn.create" })},
		"nobody present":                      {auth: before(func(p *pt.Parts) { p.Flags &^= pt.FlagUP })},
		"not verified, when required":         {config: func(c *Config) { c.UserVerification = VerificationRequired }, auth: func(a *pt.Authenticator) { a.UserVerified = false }},
		"not verified, and no username":       {auth: func(a *pt.Authenticator) { a.UserVerified = false }},
		"from a frame of another site":        {auth: before(func(p *pt.Parts) { p.CrossOrigin = true })},
		"eligible for backup, and it was not": {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagBE })},
		"not eligible for backup, and it was": {stored: func(s *Credential) { s.BackupEligible = true }},
		"backed up and not eligible":          {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagBS })},
		"a credential in the data":            {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagAT })},
		"extensions flagged and absent":       {auth: before(func(p *pt.Parts) { p.Flags |= pt.FlagED })},
		"a signature changed":                 {auth: after(func(r *pt.Response) { r.Signature[len(r.Signature)-1] ^= 1 })},
		"no signature":                        {auth: after(func(r *pt.Response) { r.Signature = []byte{} })},
		"a signature that is no ASN.1":        {auth: after(func(r *pt.Response) { r.Signature = bytes.Repeat([]byte{1}, 64) })},
		"authenticator data changed":          {auth: after(func(r *pt.Response) { r.AuthenticatorData[36] ^= 1 })},
		// nobody was verified, and the answer is made to say somebody was
		"the flags changed after signing": {auth: func(a *pt.Authenticator) {
			a.UserVerified = false
			a.After = func(r *pt.Response) { r.AuthenticatorData[32] |= pt.FlagUV }
		}},
		"authenticator data cut short":       {auth: after(func(r *pt.Response) { r.AuthenticatorData = r.AuthenticatorData[:36] })},
		"bytes after the authenticator data": {auth: after(func(r *pt.Response) { r.AuthenticatorData = append(r.AuthenticatorData, 0) })},
		"client data changed":                {auth: after(func(r *pt.Response) { r.ClientDataJSON = append(r.ClientDataJSON, ' ') })},
		"signed by another key":              {auth: after(func(r *pt.Response) { r.Signature, _ = pt.Sign(other, r.AuthenticatorData, r.ClientDataJSON) })},
		"signed by an RSA key":               {auth: after(func(r *pt.Response) { r.Signature, _ = pt.Sign(otherRSA, r.AuthenticatorData, r.ClientDataJSON) })},
		"another credential's id":            {auth: after(func(r *pt.Response) { r.ID = []byte("another") })},
		"a stored key of another algorithm":  {stored: func(s *Credential) { s.Alg = AlgRS256 }, is: errNotInvalid},
		"a stored key that is not one":       {stored: func(s *Credential) { s.PublicKey = []byte("junk") }, is: errNotInvalid},
		"an answer too large":                {raw: func(a []byte) []byte { return append(a, bytes.Repeat([]byte(" "), maxResponse)...) }},
		"a padded signature":                 {raw: func(a []byte) []byte { return bytes.Replace(a, []byte(`"signature":"`), []byte(`"signature":"=`), 1) }},
	} {
		t.Run(what, func(t *testing.T) {
			c := config()
			// verified, as a sign-in with no username must be: each case
			// then fails for its own reason and not for that one
			a := &pt.Authenticator{Origin: origin, UserVerified: true}
			stored := registered(t, c, a)
			if k.config != nil {
				k.config(c)
			}
			if k.auth != nil {
				k.auth(a)
			}
			if k.stored != nil {
				k.stored(&stored)
			}
			options, cer, err := c.BeginLogin(nil)
			if err != nil {
				t.Fatal(err)
			}
			answer, err := a.Get(options)
			if err != nil {
				t.Fatal(err)
			}
			if k.cer != nil {
				k.cer(&cer)
			}
			if k.raw != nil {
				answer = k.raw(answer)
			}
			got, err := c.FinishLogin(cer, stored, answer)
			if err == nil || got.CredentialID != nil {
				t.Fatalf("signed in: %+v, %v", got, err)
			}
			if k.is == errNotInvalid {
				// the app's own table is wrong: not the browser's doing
				if errors.Is(err, ErrInvalid) {
					t.Fatalf("blamed on the browser: %v", err)
				}
				return
			}
			if !errors.Is(err, ErrInvalid) || (k.is != nil && !errors.Is(err, k.is)) {
				t.Fatalf("%v", err)
			}
			if k.is == nil && (errors.Is(err, ErrChallenge) || errors.Is(err, ErrUnsupported) || errors.Is(err, ErrCloned)) {
				t.Fatalf("refused as something else: %v", err)
			}
		})
	}
}

var errNotInvalid = errors.New("not the browser's doing")

func TestACounterThatDoesNotMoveOnIsACopy(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: origin, Counts: true}
	stored := registered(t, c, a)
	for _, tc := range []struct {
		stored, sent uint32
		cloned       bool
	}{
		{0, 0, false}, {0, 1, false}, {5, 6, false}, {5, 1 << 31, false},
		{5, 5, true}, {5, 4, true}, {5, 0, true}, {1, 0, true},
	} {
		stored.SignCount = tc.stored
		a.Before = func(p *pt.Parts) { p.SignCount = tc.sent }
		got, err := login(t, c, a, stored)
		if tc.cloned != errors.Is(err, ErrCloned) || (err != nil && !tc.cloned) {
			t.Errorf("%d after %d: %v", tc.sent, tc.stored, err)
		}
		if tc.cloned && (!errors.Is(err, ErrInvalid) || got.SignCount != tc.sent || !bytes.Equal(got.CredentialID, stored.ID)) {
			t.Errorf("%d after %d: the login is not given with the error: %+v %v", tc.sent, tc.stored, got, err)
		}
	}
}

// a ceremony is what the session keeps: it comes back from JSON as it went
func TestACeremonyGoesThroughJSON(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: origin}
	options, cer, _ := c.BeginRegistration(ada, nil)
	raw, _ := json.Marshal(cer)
	var back Ceremony
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	answer, _ := a.Create(options)
	if _, err := c.FinishRegistration(back, answer); err != nil {
		t.Fatal(err)
	}
}

func TestTransportsAreKeptOnlyWhenTheyLookLikeHints(t *testing.T) {
	got := transports([]string{"usb", "", "smart-card", "<script>", "NFC", strings.Repeat("a", 33), "a", "b", "c", "d", "e", "f", "g"})
	if strings.Join(got, ",") != "usb,smart-card,a,b,c,d,e,f" {
		t.Errorf("%v", got)
	}
}

func TestAnAuthenticatorRefusesASecondCredentialOfAnAccount(t *testing.T) {
	c := config()
	a := &pt.Authenticator{Origin: origin}
	cred := registered(t, c, a)
	options, _, _ := c.BeginRegistration(ada, []Credential{cred})
	if _, err := a.Create(options); err == nil {
		t.Error("made")
	}
}
