package saml

import (
	"context"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/beevik/etree"

	"github.com/LuigiDavideMicca/borgo/saml/v2/samltest"
)

const (
	spID  = "https://app.test/api/saml/metadata"
	acs   = "https://app.test/api/saml/acs"
	idpID = "https://idp.test/metadata"
)

// downStore answers nothing
type downStore struct{}

var errDown = errors.New("down")

func (downStore) Seen(context.Context, string, time.Time) (bool, error) { return false, errDown }
func (downStore) Put(context.Context, string, []byte, time.Time) error  { return errDown }
func (downStore) Take(context.Context, string) ([]byte, error)          { return nil, errDown }

type rig struct {
	t   *testing.T
	idp *samltest.IdP
	sp  *Provider
}

func newIdP(t *testing.T) *samltest.IdP {
	t.Helper()
	idp, err := samltest.New(idpID, "https://idp.test/sso")
	if err != nil {
		t.Fatal(err)
	}
	return idp
}

// pemFiles is a key and its certificate as an operator has them, in files
func pemFiles(t *testing.T, who *samltest.IdP) (keyFile, certFile string) {
	t.Helper()
	dir := t.TempDir()
	keyFile, certFile = filepath.Join(dir, "sp.key"), filepath.Join(dir, "sp.crt")
	der, err := x509.MarshalPKCS8PrivateKey(who.Key)
	if err != nil {
		t.Fatal(err)
	}
	for file, block := range map[string]*pem.Block{keyFile: {Type: "PRIVATE KEY", Bytes: der}, certFile: {Type: "CERTIFICATE", Bytes: who.Cert.Raw}} {
		if err := os.WriteFile(file, pem.EncodeToMemory(block), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return keyFile, certFile
}

func newRig(t *testing.T, withKey bool) *rig {
	t.Helper()
	r := &rig{t: t, idp: newIdP(t)}
	file := filepath.Join(t.TempDir(), "idp.xml")
	if err := os.WriteFile(file, r.idp.Metadata(), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Config{EntityID: spID, ACSURL: acs, MetadataFile: file}
	if withKey {
		cfg.KeyFile, cfg.CertFile = pemFiles(t, newIdP(t))
	}
	var err error
	if r.sp, err = New(cfg); err != nil {
		t.Fatal(err)
	}
	return r
}

// verify is the provider's, with the request answered beside the assertion
type verified struct {
	Assertion
	InResponseTo string
}

func (r *rig) verify(encoded string) (verified, error) {
	a, request, err := r.sp.verify(context.Background(), encoded)
	return verified{a, request}, err
}

func (r *rig) answer(mod func(*samltest.Answer)) samltest.Answer {
	a := samltest.Answer{
		Audience: spID, Recipient: acs, InResponseTo: "_req1", NameID: "ada@example.test",
		Attributes:    map[string][]string{"email": {"ada@example.test"}, "groups": {"staff", "admins"}},
		SignAssertion: true,
	}
	if mod != nil {
		mod(&a)
	}
	return a
}

func (r *rig) post(a samltest.Answer) string {
	r.t.Helper()
	s, err := r.idp.Post(a)
	if err != nil {
		r.t.Fatal(err)
	}
	return s
}

func (r *rig) accepts(what, encoded string) verified {
	r.t.Helper()
	got, err := r.verify(encoded)
	if err != nil {
		r.t.Fatalf("%s: refused: %v", what, err)
	}
	return got
}

func (r *rig) refuses(what, encoded string) {
	r.t.Helper()
	got, err := r.verify(encoded)
	if err == nil {
		r.t.Fatalf("%s: accepted, as %q", what, got.NameID)
	}
	r.t.Logf("%s: %v", what, err)
	if !errors.Is(err, ErrInvalid) {
		r.t.Fatalf("%s: refused, but not as invalid: %v", what, err)
	}
}

func TestWhatAProviderSignsIsRead(t *testing.T) {
	r := newRig(t, true)
	got := r.accepts("a signed assertion", r.post(r.answer(nil)))
	if got.NameID != "ada@example.test" || got.InResponseTo != "_req1" || got.Issuer != idpID ||
		got.First("email") != "ada@example.test" || strings.Join(got.Attributes["groups"], ",") != "staff,admins" {
		t.Fatalf("read wrong: %+v", got)
	}
	r.accepts("a signed response around an unsigned assertion", r.post(r.answer(func(a *samltest.Answer) { a.SignAssertion, a.SignResponse = false, true })))
	r.accepts("both signed", r.post(r.answer(func(a *samltest.Answer) { a.SignResponse = true })))
	enc := r.accepts("an encrypted assertion", r.post(r.answer(func(a *samltest.Answer) { a.EncryptTo = spCert(r) })))
	if enc.NameID != "ada@example.test" {
		t.Fatalf("the encrypted one read wrong: %+v", enc)
	}
	r.accepts("encrypted inside a signed response", r.post(r.answer(func(a *samltest.Answer) {
		a.EncryptTo, a.SignAssertion, a.SignResponse = spCert(r), false, true
	})))
	r.accepts("a sign-in the provider began", r.post(r.answer(func(a *samltest.Answer) { a.InResponseTo = "" })))
	r.accepts("a clock a little ahead", r.post(r.answer(func(a *samltest.Answer) { a.NotBefore = time.Now().Add(60 * time.Second) })))
}

// the SP's certificate, read back from its metadata as a provider would
func spCert(r *rig) *x509.Certificate {
	md := r.sp.metadata()
	doc := etree.NewDocument()
	if err := doc.ReadFromBytes(md); err != nil {
		r.t.Fatal(err)
	}
	el := doc.FindElement("//X509Certificate")
	if el == nil {
		r.t.Fatal("no certificate in the SP's metadata")
	}
	der, _ := base64.StdEncoding.DecodeString(el.Text())
	c, err := x509.ParseCertificate(der)
	if err != nil {
		r.t.Fatal(err)
	}
	return c
}

func TestWhatNobodySignedIsRefused(t *testing.T) {
	r := newRig(t, false)
	r.refuses("an assertion nobody signed", r.post(r.answer(func(a *samltest.Answer) { a.SignAssertion = false })))
	other := newIdP(t)
	r.refuses("an assertion signed by another key", r.post(r.answer(func(a *samltest.Answer) { a.SignWith, a.SignCert = other.Key, other.Cert })))
	r.refuses("a response signed by another key", r.post(r.answer(func(a *samltest.Answer) {
		a.SignAssertion, a.SignResponse, a.SignWith, a.SignCert = false, true, other.Key, other.Cert
	})))
	r.refuses("signed by SHA-1", r.post(r.answer(func(a *samltest.Answer) { a.SHA1 = true })))
	r.refuses("another audience", r.post(r.answer(func(a *samltest.Answer) { a.Audience = "https://elsewhere.test" })))
	r.refuses("another recipient", r.post(r.answer(func(a *samltest.Answer) { a.Recipient = "https://elsewhere.test/acs" })))
	r.refuses("another issuer", r.post(r.answer(func(a *samltest.Answer) { a.Issuer = "https://evil.test" })))
	r.refuses("past its time", r.post(r.answer(func(a *samltest.Answer) {
		a.NotBefore, a.NotOnOrAfter = time.Now().Add(-time.Hour), time.Now().Add(-10*time.Minute)
	})))
	r.refuses("before its time", r.post(r.answer(func(a *samltest.Answer) { a.NotBefore = time.Now().Add(10 * time.Minute) })))
	r.refuses("not base64", "<<<")
	r.refuses("too long", strings.Repeat("A", maxResponse+4))
	encrypted := r.post(r.answer(func(a *samltest.Answer) { a.EncryptTo = other.Cert }))
	if _, err := r.verify(encrypted); err == nil {
		t.Fatal("an assertion encrypted to a side without a key was read")
	}
}

// 90 seconds for clocks that differ, at both ends and no more
func TestClocksMayDifferByNinetySeconds(t *testing.T) {
	r := newRig(t, false)
	at := func(from, to time.Duration) string {
		return r.post(r.answer(func(a *samltest.Answer) {
			a.NotBefore, a.NotOnOrAfter = time.Now().Add(from), time.Now().Add(to)
		}))
	}
	r.accepts("60 seconds before its time", at(time.Minute, 5*time.Minute))
	r.refuses("two minutes before its time", at(2*time.Minute, 5*time.Minute))
	late := at(-5*time.Minute, -60*time.Second)
	r.accepts("60 seconds past its time", late)
	r.refuses("60 seconds past its time, a second time", late)
	r.refuses("two minutes past its time", at(-5*time.Minute, -2*time.Minute))
	r.refuses("past its time, for somebody else", r.post(r.answer(func(a *samltest.Answer) {
		a.NotOnOrAfter, a.Recipient = time.Now().Add(-60*time.Second), "https://elsewhere.test/acs"
	})))
}

func TestAnAssertionIsUsedOnce(t *testing.T) {
	r := newRig(t, false)
	once := r.post(r.answer(nil))
	r.accepts("the first time", once)
	r.refuses("the second time", once)
	r.sp.cfg.Store = downStore{}
	if _, err := r.verify(r.post(r.answer(nil))); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("a store that does not answer: %v", err)
	}
}

// The attacks on XML signatures: what was signed is moved, copied or wrapped
// so that a reader finds the attacker's assertion where it looks, while the
// signature still checks out over the original.
func TestSignatureWrappingIsRefused(t *testing.T) {
	r := newRig(t, false)
	evil := func(id string) *etree.Element {
		el, err := r.idp.AssertionXML(r.answer(func(a *samltest.Answer) { a.NameID, a.AssertionID = "root@example.test", id }))
		if err != nil {
			t.Fatal(err)
		}
		return el
	}
	signedDoc := func(mod func(*samltest.Answer)) *etree.Document {
		doc, err := r.idp.Response(r.answer(mod))
		if err != nil {
			t.Fatal(err)
		}
		return doc
	}
	assertionOf := func(doc *etree.Document) *etree.Element {
		for _, c := range doc.Root().ChildElements() {
			if c.Tag == "Assertion" {
				return c
			}
		}
		t.Fatal("no assertion")
		return nil
	}

	// 1. the signed assertion's subject changed after signing
	doc := signedDoc(nil)
	assertionOf(doc).FindElement(".//NameID").SetText("root@example.test")
	r.refuses("a signed assertion changed after signing", samltest.Encoded(doc))

	// 2. a second, unsigned assertion put before the signed one
	doc = signedDoc(nil)
	doc.Root().InsertChildAt(2, evil("_evil1"))
	r.refuses("an unsigned assertion beside a signed one", samltest.Encoded(doc))

	// 3. a second assertion after it, in a signed response
	doc = signedDoc(func(a *samltest.Answer) { a.SignAssertion, a.SignResponse = false, true })
	doc.Root().AddChild(evil("_evil2"))
	r.refuses("an assertion added to a signed response", samltest.Encoded(doc))

	// 4. the signed assertion hidden inside the evil one, which takes its ID
	//    and its signature: the reference now points at the evil one
	doc = signedDoc(nil)
	good := assertionOf(doc)
	id := good.SelectAttrValue("ID", "")
	bad := evil(id)
	sig := good.FindElement("./Signature")
	bad.InsertChildAt(1, sig.Copy())
	bad.AddChild(good.Copy())
	doc.Root().RemoveChild(good)
	doc.Root().AddChild(bad)
	r.refuses("the evil assertion wearing the good one's ID and signature", samltest.Encoded(doc))

	// 5. the good signed assertion moved into the Response's Extensions, an
	//    evil one in its place
	doc = signedDoc(nil)
	good = assertionOf(doc)
	doc.Root().RemoveChild(good)
	ext := doc.Root().CreateElement("samlp:Extensions")
	ext.AddChild(good)
	doc.Root().AddChild(evil("_evil5"))
	r.refuses("the signed assertion moved into Extensions, an unsigned one in its place", samltest.Encoded(doc))

	// 6. a signed response whose assertion was swapped for the attacker's,
	//    with the response's signature kept
	doc = signedDoc(func(a *samltest.Answer) { a.SignAssertion, a.SignResponse = false, true })
	good = assertionOf(doc)
	doc.Root().RemoveChild(good)
	doc.Root().AddChild(evil(good.SelectAttrValue("ID", "")))
	r.refuses("a signed response whose assertion was swapped", samltest.Encoded(doc))

	// 7. the whole signed response wrapped in a new one the attacker made
	doc = signedDoc(func(a *samltest.Answer) { a.SignAssertion, a.SignResponse = false, true })
	outer := etree.NewDocument()
	if err := outer.ReadFromString(`<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_outer" Version="2.0" IssueInstant="` +
		time.Now().UTC().Format("2006-01-02T15:04:05Z") + `" Destination="` + acs + `"><saml:Issuer>` + idpID + `</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status></samlp:Response>`); err != nil {
		t.Fatal(err)
	}
	outer.Root().AddChild(evil("_evil7"))
	outer.Root().AddChild(doc.Root().Copy())
	r.refuses("a signed response wrapped in the attacker's", samltest.Encoded(outer))

	// 8. a comment in the subject: whatever the reader makes of it, it is
	//    the text the provider signed, not a part of it
	doc = signedDoc(func(a *samltest.Answer) { a.NameID = "ada@example.test.evil.test" })
	name := assertionOf(doc).FindElement(".//NameID")
	name.SetText("")
	name.CreateText("ada@example.test")
	name.CreateComment("x")
	name.CreateText(".evil.test")
	if got, err := r.verify(samltest.Encoded(doc)); err == nil && got.NameID != "ada@example.test.evil.test" {
		t.Fatalf("a comment in the subject cut it short: %q", got.NameID)
	}
}

func TestTheRequestGoesToTheProvider(t *testing.T) {
	r := newRig(t, true)
	to, id, err := r.sp.authURL(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(to)
	if err != nil || u.Host != "idp.test" || u.Query().Get("SAMLRequest") == "" || id == "" {
		t.Fatalf("the request: %s (%s)", to, id)
	}
	if u.Query().Get("Signature") == "" || u.Query().Get("SigAlg") != "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256" {
		t.Fatalf("a side with a key signs its requests by SHA-256: %s", to)
	}
	md := string(r.sp.metadata())
	for _, want := range []string{`entityID="` + spID + `"`, `Location="` + acs + `"`, `WantAssertionsSigned="true"`, `use="encryption"`} {
		if !strings.Contains(md, want) {
			t.Fatalf("the metadata does not say %s:\n%s", want, md)
		}
	}
}

func TestMetadataIsRead(t *testing.T) {
	idp := newIdP(t)
	got, err := parseMetadata(idp.Metadata())
	if err != nil || got.entityID != idpID || got.ssoURL != "https://idp.test/sso" || len(got.certs) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	wrapped := `<md:EntitiesDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata">` +
		strings.TrimPrefix(string(idp.Metadata()), `<?xml version="1.0"?>`) + `</md:EntitiesDescriptor>`
	if got, err := parseMetadata([]byte(wrapped)); err != nil || got.entityID != idpID {
		t.Fatalf("in an EntitiesDescriptor: %+v %v", got, err)
	}
	for _, bad := range []string{"", "<x/>", strings.ReplaceAll(string(idp.Metadata()), "HTTP-Redirect", "SOAP"),
		strings.ReplaceAll(string(idp.Metadata()), "https://idp.test/sso", "javascript:alert(1)")} {
		if _, err := parseMetadata([]byte(bad)); err == nil {
			t.Fatalf("read: %q", bad)
		}
	}
}
