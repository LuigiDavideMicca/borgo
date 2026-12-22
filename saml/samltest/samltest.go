// Package samltest is an identity provider for an app's own tests: it signs,
// and encrypts, the answers a real one would send, and the ones an attacker
// would make of them.
//
//	idp, err := samltest.New("https://idp.test/metadata", "https://idp.test/sso")
//	os.WriteFile(file, idp.Metadata(), 0o600) // saml.Config.MetadataFile
//	// GET /api/saml/start, then:
//	request, err := samltest.RequestID(answer.Header().Get("Location"))
//	form, err := idp.Post(samltest.Answer{
//		Audience: "https://app.test/api/saml/metadata", Recipient: "https://app.test/api/saml/acs",
//		InResponseTo: request, NameID: "ada", SignAssertion: true,
//	})
//	// POST /api/saml/acs with SAMLResponse=form, then the GET it redirects to
//
// It signs whatever it is asked to: for tests only.
package samltest

import (
	"bytes"
	"compress/flate"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"math/big"
	"net/url"
	"strings"
	"time"

	"github.com/beevik/etree"
	dsig "github.com/russellhaering/goxmldsig"
)

// IdP is a test identity provider with a key of its own.
type IdP struct {
	EntityID string
	SSOURL   string
	Key      *rsa.PrivateKey
	Cert     *x509.Certificate
}

// New makes a provider with a fresh key and a certificate for it.
func New(entityID, ssoURL string) (*IdP, error) {
	key, cert, err := keyPair("samltest idp")
	if err != nil {
		return nil, err
	}
	return &IdP{EntityID: entityID, SSOURL: ssoURL, Key: key, Cert: cert}, nil
}

// keyPair is a 2048-bit RSA key and a self-signed certificate for it, good for a year
func keyPair(name string) (*rsa.PrivateKey, *x509.Certificate, error) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, nil, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: name},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	cert, err := x509.ParseCertificate(der)
	return key, cert, err
}

// Metadata is the provider's metadata, as a real one publishes it.
func (p *IdP) Metadata() []byte {
	cert := base64.StdEncoding.EncodeToString(p.Cert.Raw)
	return []byte(`<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="` + esc(p.EntityID) + `">
  <md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>` + cert + `</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="` + esc(p.SSOURL) + `"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="` + esc(p.SSOURL) + `"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`)
}

// Answer is what one answer says, and how it is made.
type Answer struct {
	// the SP's entity ID, and its address for answers
	Audience  string
	Recipient string
	// the request answered, "" for a sign-in the provider began
	InResponseTo string
	NameID       string
	// name to values
	Attributes map[string][]string
	// the assertion's validity; zero is from a minute ago to five minutes on
	NotBefore, NotOnOrAfter time.Time
	// "" is a fresh one
	AssertionID string
	// "" is the provider's own
	Issuer string
	// what is signed: neither is an answer nobody signed
	SignResponse, SignAssertion bool
	// sign by SHA-1 instead of SHA-256
	SHA1 bool
	// encrypt the assertion to this certificate
	EncryptTo *x509.Certificate
	// sign with this key instead of the provider's: an attacker's
	SignWith *rsa.PrivateKey
	SignCert *x509.Certificate
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return "_" + hex.EncodeToString(b)
}

func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

func esc(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
	return r.Replace(s)
}

// AssertionXML is the assertion an answer carries, unsigned.
func (p *IdP) AssertionXML(a Answer) (*etree.Element, error) {
	now := time.Now()
	if a.NotBefore.IsZero() {
		a.NotBefore = now.Add(-time.Minute)
	}
	if a.NotOnOrAfter.IsZero() {
		a.NotOnOrAfter = now.Add(5 * time.Minute)
	}
	if a.AssertionID == "" {
		a.AssertionID = newID()
	}
	if a.Issuer == "" {
		a.Issuer = p.EntityID
	}
	inResponse := ""
	if a.InResponseTo != "" {
		inResponse = ` InResponseTo="` + esc(a.InResponseTo) + `"`
	}
	var attrs strings.Builder
	for name, values := range a.Attributes {
		attrs.WriteString(`<saml:Attribute Name="` + esc(name) + `" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">`)
		for _, v := range values {
			attrs.WriteString(`<saml:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">` + esc(v) + `</saml:AttributeValue>`)
		}
		attrs.WriteString(`</saml:Attribute>`)
	}
	x := `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="` + a.AssertionID + `" Version="2.0" IssueInstant="` + stamp(now) + `">` +
		`<saml:Issuer>` + esc(a.Issuer) + `</saml:Issuer>` +
		`<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">` + esc(a.NameID) + `</saml:NameID>` +
		`<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="` + stamp(a.NotOnOrAfter) + `" Recipient="` + esc(a.Recipient) + `"` + inResponse + `/></saml:SubjectConfirmation></saml:Subject>` +
		`<saml:Conditions NotBefore="` + stamp(a.NotBefore) + `" NotOnOrAfter="` + stamp(a.NotOnOrAfter) + `"><saml:AudienceRestriction><saml:Audience>` + esc(a.Audience) + `</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
		`<saml:AuthnStatement AuthnInstant="` + stamp(now) + `" SessionIndex="` + newID() + `"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
		`<saml:AttributeStatement>` + attrs.String() + `</saml:AttributeStatement>` +
		`</saml:Assertion>`
	doc := etree.NewDocument()
	if err := doc.ReadFromString(x); err != nil {
		return nil, err
	}
	return doc.Root(), nil
}

// sign signs an element in place of itself, the Signature put after its
// Issuer as the schema wants it
func (p *IdP) sign(el *etree.Element, a Answer) (*etree.Element, error) {
	key, cert := p.Key, p.Cert
	if a.SignWith != nil {
		key, cert = a.SignWith, a.SignCert
	}
	ctx := dsig.NewDefaultSigningContext(dsig.TLSCertKeyStore(tls.Certificate{Certificate: [][]byte{cert.Raw}, PrivateKey: key}))
	// exclusive canonicalization, as every provider signs: the assertion
	// reads the same inside the Response and taken out of it
	ctx.Canonicalizer = dsig.MakeC14N10ExclusiveCanonicalizerWithPrefixList("")
	method := dsig.RSASHA256SignatureMethod
	if a.SHA1 {
		method = dsig.RSASHA1SignatureMethod
	}
	if err := ctx.SetSignatureMethod(method); err != nil {
		return nil, err
	}
	sig, err := ctx.ConstructSignature(el, true)
	if err != nil {
		return nil, err
	}
	// after the Issuer, where the schema wants it
	signed := el.Copy()
	children := []etree.Token{signed.Child[0], sig}
	signed.Child = append(children, signed.Child[1:]...)
	return signed, nil
}

// Response is an answer, built and signed (and encrypted) as a says, as the
// XML of the Response element.
func (p *IdP) Response(a Answer) (*etree.Document, error) {
	assertion, err := p.AssertionXML(a)
	if err != nil {
		return nil, err
	}
	if a.SignAssertion {
		if assertion, err = p.sign(assertion, a); err != nil {
			return nil, err
		}
	}
	inner := assertion
	if a.EncryptTo != nil {
		if inner, err = encrypt(assertion, a.EncryptTo); err != nil {
			return nil, err
		}
	}
	issuer := a.Issuer
	if issuer == "" {
		issuer = p.EntityID
	}
	inResponse := ""
	if a.InResponseTo != "" {
		inResponse = ` InResponseTo="` + esc(a.InResponseTo) + `"`
	}
	doc := etree.NewDocument()
	if err := doc.ReadFromString(`<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="` + newID() +
		`" Version="2.0" IssueInstant="` + stamp(time.Now()) + `" Destination="` + esc(a.Recipient) + `"` + inResponse + `>` +
		`<saml:Issuer>` + esc(issuer) + `</saml:Issuer>` +
		`<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status></samlp:Response>`); err != nil {
		return nil, err
	}
	doc.Root().AddChild(inner)
	if a.SignResponse {
		signed, err := p.sign(doc.Root(), a)
		if err != nil {
			return nil, err
		}
		doc.SetRoot(signed)
	}
	return doc, nil
}

// RequestID is the ID of the request a sign-in sent the browser off with,
// read from the address Flow.Start redirected to: what Answer.InResponseTo
// must name.
func RequestID(location string) (string, error) {
	u, err := url.Parse(location)
	if err != nil {
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(u.Query().Get("SAMLRequest"))
	if err != nil || len(raw) == 0 {
		return "", fmt.Errorf("samltest: no SAMLRequest in %q", location)
	}
	text, err := io.ReadAll(io.LimitReader(flate.NewReader(bytes.NewReader(raw)), 1<<20))
	if err != nil {
		return "", fmt.Errorf("samltest: the SAMLRequest: %w", err)
	}
	doc := etree.NewDocument()
	if err := doc.ReadFromBytes(text); err != nil || doc.Root() == nil {
		return "", fmt.Errorf("samltest: the SAMLRequest is not XML")
	}
	return doc.Root().SelectAttrValue("ID", ""), nil
}

// Encoded is a document as the browser posts it: base64.
func Encoded(doc *etree.Document) string {
	s, _ := doc.WriteToString()
	return base64.StdEncoding.EncodeToString([]byte(s))
}

// Post is an answer, base64, as the browser posts it.
func (p *IdP) Post(a Answer) (string, error) {
	doc, err := p.Response(a)
	if err != nil {
		return "", err
	}
	return Encoded(doc), nil
}

// encrypt wraps an assertion in an EncryptedAssertion for cert: AES-256-GCM,
// its key by RSA-OAEP, as Entra and Okta do.
func encrypt(assertion *etree.Element, cert *x509.Certificate) (*etree.Element, error) {
	pub, ok := cert.PublicKey.(*rsa.PublicKey)
	if !ok {
		return nil, fmt.Errorf("samltest: not an RSA certificate")
	}
	doc := etree.NewDocument()
	doc.SetRoot(assertion.Copy())
	plain, err := doc.WriteToBytes()
	if err != nil {
		return nil, err
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	sealed := gcm.Seal(nonce, nonce, plain, nil)
	wrapped, err := rsa.EncryptOAEP(sha1.New(), rand.Reader, pub, key, nil)
	if err != nil {
		return nil, err
	}
	out := etree.NewDocument()
	if err := out.ReadFromString(`<saml:EncryptedAssertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">` +
		`<xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#" Type="http://www.w3.org/2001/04/xmlenc#Element">` +
		`<xenc:EncryptionMethod Algorithm="http://www.w3.org/2009/xmlenc11#aes256-gcm"/>` +
		`<ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><xenc:EncryptedKey>` +
		`<xenc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"/>` +
		`<xenc:CipherData><xenc:CipherValue>` + base64.StdEncoding.EncodeToString(wrapped) + `</xenc:CipherValue></xenc:CipherData>` +
		`</xenc:EncryptedKey></ds:KeyInfo>` +
		`<xenc:CipherData><xenc:CipherValue>` + base64.StdEncoding.EncodeToString(sealed) + `</xenc:CipherValue></xenc:CipherData>` +
		`</xenc:EncryptedData></saml:EncryptedAssertion>`); err != nil {
		return nil, err
	}
	return out.Root(), nil
}
