// Package saml signs people in through a SAML 2.0 identity provider - Entra
// ID, Okta, ADFS, Keycloak, Google Workspace - onto borgo's session. It is
// the service provider's half, as small as that needs: the request goes out
// by the HTTP-Redirect binding, the answer comes back by the HTTP-POST
// binding, and the provider is read from its metadata. Flow is the way in.
//
// What is checked of an answer, before anything in it is believed:
//
//   - a signature by one of the provider's certificates covers the one
//     assertion it carries: the Response's, or the assertion's own. What is
//     read is what the signature covered, never the document around it - the
//     defence against signature wrapping, and gosaml2's and goxmldsig's work
//   - its algorithms: no SHA-1, no RSA v1.5 key transport, no triple DES,
//     looked for in the document as it is parsed and in what was encrypted
//   - the issuer is the provider's, the audience this app's, the recipient
//     this app's address for answers, the status success
//   - NotBefore and NotOnOrAfter, with 90 seconds for clocks that differ
//   - the assertion was never used before
//   - it answers a request this very browser made: Flow says how
//
// The package knows nothing of accounts: it says who the provider vouched
// for, with the attributes it sent, and the app decides what that opens.
package saml

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/beevik/etree"
	saml2 "github.com/russellhaering/gosaml2"
	"github.com/russellhaering/gosaml2/types"
	dsig "github.com/russellhaering/goxmldsig"
	"github.com/russellhaering/goxmldsig/etreeutils"
)

const (
	bindingRedirect = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
	bindingPOST     = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"

	// the longest a SAMLResponse may be, base64 and all, and what a document
	// in one may hold: real ones are a few KiB and a dozen levels deep
	maxResponse = 512 << 10
	// (goxmldsig stops at a thousand steps of its own, which an answer naming
	// some 470 groups takes: Entra ID sends 150 at most)
	maxTokens     = 50000
	maxElements   = 1000
	maxAttributes = 32
	maxDepth      = 64
	maxSignatures = 2
	maxMetadata   = 2 << 20

	// the allowance for clocks, on NotBefore and NotOnOrAfter
	skew = 90 * time.Second
	// how old the provider's metadata may get, how soon a provider that did
	// not answer is asked again, and how soon an answer nobody's key signed
	// is reason to look for new keys
	metadataAge   = 24 * time.Hour
	metadataRetry = 30 * time.Second
	metadataFresh = 5 * time.Minute
)

// ErrInvalid is an answer that vouches for nobody: wrong signature, wrong
// audience, out of time, used before. What exactly is in the wrapped error,
// for the server's log and never for the browser.
var ErrInvalid = errors.New("saml: the answer vouches for nobody")

// ErrUnavailable is a sign-in that could not go on for a reason that is
// nobody's fault in the browser: the provider's metadata could not be read,
// or the Store did not answer.
var ErrUnavailable = errors.New("saml: the identity provider or the store could not be reached")

// Store keeps what a sign-in must remember between two requests. Keys are
// 64 hexadecimal characters. An error refuses the sign-in.
type Store interface {
	// Seen says whether an assertion was used before, and remembers it until
	// until. The check and the write are one step - an insert that does
	// nothing on a conflict - or two requests at once both read "no"
	Seen(ctx context.Context, key string, until time.Time) (bool, error)
	// Put keeps an answer that checked out until the browser comes back for
	// it, moments later, and until until at most
	Put(ctx context.Context, key string, answer []byte, until time.Time) error
	// Take gives an answer back and forgets it, in one step; nil when there
	// is none, or its time is past
	Take(ctx context.Context, key string) ([]byte, error)
}

// Config is what the operator decides.
type Config struct {
	// EntityID is this app's name at the provider - by custom the address of
	// its metadata - and ACSURL the address answers are posted to, where
	// Flow.ACS is mounted: https://app.example.com/api/saml/acs
	EntityID string
	ACSURL   string
	// the provider's metadata: a URL, https, read when first needed and again
	// every day; or a file, read once by New. One of the two
	MetadataURL  string
	MetadataFile string
	// the metadata URL may be plain http: a lab only, since whoever sits on
	// the network then names the certificate that signs everybody in
	InsecureMetadata bool
	// PEM files of this app's RSA key and its certificate: requests are
	// signed with it, and assertions encrypted to it are opened. Optional
	KeyFile, CertFile string
	// a sign-in begun at the provider's portal, which answers no request of
	// this app's, is taken. It is bound to no browser: anybody with an
	// account at the provider can then sign a visitor in as themselves
	IdPInitiated bool
	// nil is this process's memory, which holds for one instance: an app of
	// several gives one on the database they share
	Store Store
}

// what the provider's metadata says of it
type idp struct {
	entityID string
	ssoURL   string
	certs    []*x509.Certificate
}

// Provider is one identity provider and this app as its client. Make it
// with New.
type Provider struct {
	cfg    Config
	key    *rsa.PrivateKey
	cert   *x509.Certificate
	client *http.Client
	now    func() time.Time

	mu        sync.Mutex
	idp       *idp
	fetchedAt time.Time
	tried     time.Time
}

// New checks a configuration, and reads the files it names. A metadata URL
// is read when somebody signs in: the provider may be down at boot.
func New(cfg Config) (*Provider, error) {
	if cfg.EntityID == "" {
		return nil, errors.New("saml: Config.EntityID is needed: this app's name at the provider")
	}
	if u, err := url.Parse(cfg.ACSURL); err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || !strings.HasPrefix(u.Path, "/") {
		return nil, fmt.Errorf("saml: Config.ACSURL is the whole address answers are posted to, https://app.example.com/api/saml/acs; got %q", cfg.ACSURL)
	}
	if (cfg.MetadataURL == "") == (cfg.MetadataFile == "") {
		return nil, errors.New("saml: the provider's metadata is read from Config.MetadataURL or from Config.MetadataFile: one of the two")
	}
	if cfg.MetadataURL != "" {
		if u, err := url.Parse(cfg.MetadataURL); err != nil || u.Host == "" || !metadataScheme(u, cfg.InsecureMetadata) {
			return nil, fmt.Errorf("saml: Config.MetadataURL must be https:// (got %q): it names the certificate that signs everybody in", cfg.MetadataURL)
		}
	}
	if (cfg.KeyFile == "") != (cfg.CertFile == "") {
		return nil, errors.New("saml: Config.KeyFile and Config.CertFile go together")
	}
	if cfg.Store == nil {
		cfg.Store = &memory{}
	}
	p := &Provider{cfg: cfg, now: time.Now, client: &http.Client{
		Timeout: 10 * time.Second,
		// https all the way: a redirect to http would hand the choice of the
		// certificate to the network, as an http address would
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if !metadataScheme(r.URL, cfg.InsecureMetadata) {
				return errors.New("the metadata's address redirects to one that is not https")
			}
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}}
	if cfg.KeyFile != "" {
		var err error
		if p.key, p.cert, err = loadKeyPair(cfg.KeyFile, cfg.CertFile); err != nil {
			return nil, err
		}
	}
	if cfg.MetadataFile != "" {
		raw, err := os.ReadFile(cfg.MetadataFile)
		if err != nil {
			return nil, fmt.Errorf("saml: Config.MetadataFile: %w", err)
		}
		if p.idp, err = parseMetadata(raw); err != nil {
			return nil, err
		}
	}
	return p, nil
}

func metadataScheme(u *url.URL, insecure bool) bool {
	return u.Scheme == "https" || (insecure && u.Scheme == "http")
}

func loadKeyPair(keyFile, certFile string) (*rsa.PrivateKey, *x509.Certificate, error) {
	pair, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, nil, fmt.Errorf("saml: Config.KeyFile and Config.CertFile: %w", err)
	}
	key, ok := pair.PrivateKey.(*rsa.PrivateKey)
	if !ok {
		return nil, nil, errors.New("saml: Config.KeyFile must be an RSA key: what identity providers encrypt to")
	}
	if key.N.BitLen() < 2048 {
		return nil, nil, errors.New("saml: Config.KeyFile must be 2048 bits or more")
	}
	cert, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return nil, nil, fmt.Errorf("saml: Config.CertFile: %w", err)
	}
	return key, cert, nil
}

// provider is the provider as its metadata says it. Never read, it is read
// now, and whoever else comes waits for the same answer; a day old, it is
// used once more while a new one is fetched, so that a provider's slow
// metadata delays nobody and a provider that is down costs nothing.
func (p *Provider) provider(ctx context.Context) (*idp, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	if p.idp != nil {
		if p.cfg.MetadataURL != "" && now.Sub(p.fetchedAt) > metadataAge && now.Sub(p.tried) > metadataRetry {
			p.tried = now
			go p.refresh(context.WithoutCancel(ctx))
		}
		return p.idp, nil
	}
	if !p.tried.IsZero() && now.Sub(p.tried) <= metadataRetry {
		return nil, fmt.Errorf("%w: the metadata could not be read a moment ago", ErrUnavailable)
	}
	p.tried = now
	// not the request's to cancel: somebody who leaves would leave everybody
	// after them half a minute without a way in
	got, err := p.fetch(context.WithoutCancel(ctx))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	p.idp, p.fetchedAt = got, now
	return got, nil
}

func (p *Provider) refresh(ctx context.Context) (*idp, error) {
	got, err := p.fetch(ctx)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.idp, p.fetchedAt = got, p.now()
	return got, nil
}

// newer is the provider read again after an answer that old did not vouch
// for, or nil: a provider that turned its key without announcing it would
// otherwise sign nobody in until the day is over. Not more than once in five
// minutes, whatever is posted here.
func (p *Provider) newer(ctx context.Context, old *idp) *idp {
	p.mu.Lock()
	now := p.now()
	if p.idp != old {
		defer p.mu.Unlock()
		return p.idp
	}
	if p.cfg.MetadataURL == "" || now.Sub(p.fetchedAt) < metadataFresh || now.Sub(p.tried) < metadataFresh {
		p.mu.Unlock()
		return nil
	}
	p.tried = now
	p.mu.Unlock()
	got, err := p.refresh(context.WithoutCancel(ctx))
	if err != nil || (got.entityID == old.entityID && slices.EqualFunc(got.certs, old.certs, (*x509.Certificate).Equal)) {
		return nil
	}
	return got
}

func (p *Provider) fetch(ctx context.Context) (*idp, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.cfg.MetadataURL, nil)
	if err != nil {
		return nil, err
	}
	res, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the metadata: %s", res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxMetadata+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxMetadata {
		return nil, errors.New("the metadata is too long")
	}
	return parseMetadata(raw)
}

// parseMetadata reads an EntityDescriptor, or the first one that is an
// identity provider's in an EntitiesDescriptor
func parseMetadata(raw []byte) (*idp, error) {
	var one types.EntityDescriptor
	if err := xml.Unmarshal(raw, &one); err != nil || one.IDPSSODescriptor == nil {
		var many struct {
			XMLName  xml.Name                 `xml:"urn:oasis:names:tc:SAML:2.0:metadata EntitiesDescriptor"`
			Entities []types.EntityDescriptor `xml:"EntityDescriptor"`
		}
		if xml.Unmarshal(raw, &many) != nil {
			return nil, errors.New("saml: the metadata is not an identity provider's")
		}
		i := slices.IndexFunc(many.Entities, func(e types.EntityDescriptor) bool { return e.IDPSSODescriptor != nil })
		if i < 0 {
			return nil, errors.New("saml: the metadata names no identity provider")
		}
		one = many.Entities[i]
	}
	out := &idp{entityID: strings.TrimSpace(one.EntityID)}
	if out.entityID == "" {
		return nil, errors.New("saml: the metadata names no entityID")
	}
	for _, s := range one.IDPSSODescriptor.SingleSignOnServices {
		if s.Binding == bindingRedirect {
			out.ssoURL = strings.TrimSpace(s.Location)
			break
		}
	}
	if out.ssoURL == "" {
		return nil, errors.New("saml: the identity provider offers no HTTP-Redirect sign-in")
	}
	if u, err := url.Parse(out.ssoURL); err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, fmt.Errorf("saml: the identity provider's sign-in is at %q, which is no address to send a browser to", out.ssoURL)
	}
	for _, k := range one.IDPSSODescriptor.KeyDescriptors {
		if k.Use != "" && k.Use != "signing" {
			continue
		}
		for _, c := range k.KeyInfo.X509Data.X509Certificates {
			der, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(c.Data), ""))
			if err != nil {
				return nil, fmt.Errorf("saml: a certificate in the metadata: %w", err)
			}
			cert, err := x509.ParseCertificate(der)
			if err != nil {
				return nil, fmt.Errorf("saml: a certificate in the metadata: %w", err)
			}
			out.certs = append(out.certs, cert)
		}
	}
	if len(out.certs) == 0 {
		return nil, errors.New("saml: the metadata names no signing certificate")
	}
	return out, nil
}

// the library's view of the provider, built for each use: the certificates
// may have changed since the last
func (p *Provider) sp(from *idp) *saml2.SAMLServiceProvider {
	sp := &saml2.SAMLServiceProvider{
		IdentityProviderSSOURL:      from.ssoURL,
		IdentityProviderSSOBinding:  bindingRedirect,
		IdentityProviderIssuer:      from.entityID,
		AssertionConsumerServiceURL: p.cfg.ACSURL,
		ServiceProviderIssuer:       p.cfg.EntityID,
		AudienceURI:                 p.cfg.EntityID,
		IDPCertificateStore:         &dsig.MemoryX509CertificateStore{Roots: from.certs},
		AllowMissingAttributes:      true,
		Clock:                       dsig.NewFakeClockAt(p.now()),
		MaximumXMLTokens:            maxTokens,
		MaximumDecompressedBodySize: maxResponse,
	}
	if p.key != nil {
		pair := dsig.TLSCertKeyStore(*p.pair())
		sp.SPKeyStore, sp.SPSigningKeyStore = pair, pair
		sp.SignAuthnRequests = true
		sp.SignAuthnRequestsAlgorithm = dsig.RSASHA256SignatureMethod
	}
	return sp
}

func (p *Provider) pair() *tls.Certificate {
	return &tls.Certificate{Certificate: [][]byte{p.cert.Raw}, PrivateKey: p.key}
}

// authURL is where a browser is sent to sign in, and the ID of the request
// it carries, which the answer must name
func (p *Provider) authURL(ctx context.Context) (to, requestID string, err error) {
	from, err := p.provider(ctx)
	if err != nil {
		return "", "", err
	}
	sp := p.sp(from)
	doc, err := sp.BuildAuthRequestDocumentNoSig()
	if err != nil {
		return "", "", err
	}
	requestID = doc.Root().SelectAttrValue("ID", "")
	if requestID == "" {
		return "", "", errors.New("saml: a request without an ID")
	}
	to, err = sp.BuildAuthURLRedirect("", doc)
	return to, requestID, err
}

// Assertion is what the provider vouched for.
type Assertion struct {
	// the provider's entity ID, and the person's name there: the two together
	// are the account's key. A NameID whose format is transient is another at
	// every sign-in and names nobody twice; one that is an address changes
	// hands when the address does
	Issuer       string
	NameID       string
	NameIDFormat string
	// what else it says of them, by name, and by friendly name where the
	// provider gave one
	Attributes map[string][]string
}

// First is the first value of the first attribute named that has one: the
// address is "email" at one provider and a URL ending in emailaddress at
// the next.
func (a Assertion) First(names ...string) string {
	for _, n := range names {
		for _, v := range a.Attributes[n] {
			if v != "" {
				return v
			}
		}
	}
	return ""
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalid}, args...)...)
}

// verify checks a SAMLResponse as it was posted, and says what it vouches
// for and which request it answers, "" for a sign-in the provider began
func (p *Provider) verify(ctx context.Context, encoded string) (Assertion, string, error) {
	if len(encoded) > maxResponse {
		return Assertion{}, "", invalid("too long")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(encoded), ""))
	if err != nil {
		return Assertion{}, "", invalid("not base64")
	}
	if err := p.inspect(raw); err != nil {
		return Assertion{}, "", err
	}
	from, err := p.provider(ctx)
	if err != nil {
		return Assertion{}, "", err
	}
	a, until, err := p.believe(from, raw)
	if err != nil {
		now := p.newer(ctx, from)
		if now == nil {
			return Assertion{}, "", err
		}
		if a, until, err = p.believe(now, raw); err != nil {
			return Assertion{}, "", err
		}
	}
	used, err := p.storeKey(ctx, "assertion", a.Issuer.Value, a.ID)
	if err != nil {
		return Assertion{}, "", err
	}
	seen, err := p.cfg.Store.Seen(ctx, used, until)
	if err != nil {
		return Assertion{}, "", fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if seen {
		return Assertion{}, "", invalid("an assertion used before")
	}
	return read(a), a.Subject.SubjectConfirmation.SubjectConfirmationData.InResponseTo, nil
}

// inspect refuses a document before anything in it is looked up or
// decrypted: one that is no plain XML, that is out of proportion, or that
// names an algorithm nobody should rely on - in it, or in the assertion it
// carries encrypted.
//
// It reads the parsed document and not its bytes: "rsa-1&#95;5" is the name
// of an algorithm too. And the library also takes a document that is
// deflated, which would be another one than was looked at here: XML that
// parses is never inflated.
func (p *Provider) inspect(raw []byte) error {
	root, err := parse(raw)
	if err != nil {
		return err
	}
	err = etreeutils.NSFindIterate(root, "urn:oasis:names:tc:SAML:2.0:assertion", "EncryptedAssertion", func(ns etreeutils.NSContext, el *etree.Element) error {
		if p.key == nil {
			return invalid("encrypted, and this app has no key")
		}
		detached, err := etreeutils.NSDetatch(ns, el)
		if err != nil {
			return invalid("%s", clip(err.Error()))
		}
		doc := etree.NewDocument()
		doc.SetRoot(detached)
		text, err := doc.WriteToBytes()
		if err != nil {
			return invalid("%s", clip(err.Error()))
		}
		var sealed types.EncryptedAssertion
		if err := xml.Unmarshal(text, &sealed); err != nil {
			return invalid("%s", clip(err.Error()))
		}
		inner, err := sealed.DecryptBytes(p.pair())
		if err != nil {
			return invalid("the encrypted assertion: %s", clip(err.Error()))
		}
		_, err = parse(inner)
		return err
	})
	if err != nil && !errors.Is(err, ErrInvalid) {
		return invalid("%s", clip(err.Error()))
	}
	return err
}

// the algorithms taken, by the element that names them. A digest of SHA-1 is
// refused in a signature and fine inside RSA-OAEP, where nothing rests on
// its collisions and which most providers send
var (
	signatureMethods = []string{
		dsig.RSASHA256SignatureMethod, dsig.RSASHA384SignatureMethod, dsig.RSASHA512SignatureMethod,
		dsig.ECDSASHA256SignatureMethod, dsig.ECDSASHA384SignatureMethod, dsig.ECDSASHA512SignatureMethod,
	}
	digestMethods = []string{
		"http://www.w3.org/2001/04/xmlenc#sha256", "http://www.w3.org/2001/04/xmldsig-more#sha384", "http://www.w3.org/2001/04/xmlenc#sha512",
	}
	encryptionMethods = []string{
		types.MethodRSAOAEP, types.MethodRSAOAEP2,
		types.MethodAES128GCM, types.MethodAES192GCM, types.MethodAES256GCM, types.MethodAES128CBC, types.MethodAES256CBC,
	}
)

func parse(raw []byte) (*etree.Element, error) {
	if 3*bytes.Count(raw, []byte("<"))+1 > maxTokens {
		return nil, invalid("too many elements")
	}
	doc := etree.NewDocument()
	if err := doc.ReadFromBytes(raw); err != nil || doc.Root() == nil {
		return nil, invalid("not XML")
	}
	elements, signatures, encrypted := 0, 0, 0
	var walk func(el *etree.Element, depth int) error
	walk = func(el *etree.Element, depth int) error {
		if depth > maxDepth {
			return invalid("nested too deep")
		}
		if elements++; elements > maxElements {
			return invalid("too many elements")
		}
		// each namespace is copied for each element under it
		if len(el.Attr) > maxAttributes {
			return invalid("too many attributes")
		}
		var allowed []string
		switch el.Tag {
		case "EncryptedAssertion":
			// each is an RSA operation, for whoever posts one
			if encrypted++; encrypted > 1 {
				return invalid("more than one encrypted assertion")
			}
		case "Signature":
			if signatures++; signatures > maxSignatures {
				return invalid("too many signatures")
			}
		case "SignatureMethod":
			allowed = signatureMethods
		case "EncryptionMethod":
			allowed = encryptionMethods
		case "DigestMethod":
			if el.Parent() == nil || el.Parent().Tag != "EncryptionMethod" {
				allowed = digestMethods
			}
		}
		if allowed != nil {
			for _, at := range el.Attr {
				if at.Key == "Algorithm" && !slices.Contains(allowed, at.Value) {
					return invalid("a weak or unknown algorithm: %s", clip(at.Value))
				}
			}
		}
		for _, c := range el.Child {
			switch c := c.(type) {
			case *etree.Element:
				if err := walk(c, depth+1); err != nil {
					return err
				}
			case *etree.Directive:
				return invalid("a document type")
			}
		}
		return nil
	}
	if err := walk(&doc.Element, 0); err != nil {
		return nil, err
	}
	return doc.Root(), nil
}

// believe checks an answer against one reading of the provider's metadata.
// It gives back the assertion, and how long it could be used again
func (p *Provider) believe(from *idp, raw []byte) (*types.Assertion, time.Time, error) {
	refuse := func(format string, args ...any) (*types.Assertion, time.Time, error) {
		return nil, time.Time{}, invalid(format, args...)
	}
	encoded := base64.StdEncoding.EncodeToString(raw)
	res, err := p.sp(from).ValidateEncodedResponse(encoded)
	// the library gives the confirmation's NotOnOrAfter no allowance, and a
	// provider writes the same time there as in the conditions below. Only an
	// answer it refuses for that is asked about again, all of it, on a clock
	// that far behind: the certificates have passed on the right one by then
	var refused saml2.ErrInvalidValue
	if errors.As(err, &refused) && refused.Reason == saml2.ReasonExpired && refused.Key == saml2.NotOnOrAfterAttr {
		behind := p.sp(from)
		behind.Clock = dsig.NewFakeClockAt(p.now().Add(-skew))
		res, err = behind.ValidateEncodedResponse(encoded)
	}
	if err != nil {
		return refuse("%s", clip(err.Error()))
	}
	if len(res.Assertions) != 1 {
		return refuse("%d assertions, where one is expected", len(res.Assertions))
	}
	a := &res.Assertions[0]
	// the library refuses an assertion nothing signed; this says it again
	if !res.SignatureValidated && !a.SignatureValidated {
		return refuse("no signature covers the assertion")
	}
	if a.ID == "" {
		return refuse("an assertion without an ID")
	}
	if a.Issuer == nil || a.Issuer.Value != from.entityID {
		return refuse("another issuer")
	}
	now := p.now()
	c := a.Conditions
	if c == nil || c.NotOnOrAfter == "" {
		return refuse("no conditions, or no NotOnOrAfter")
	}
	until, err := time.Parse(time.RFC3339, c.NotOnOrAfter)
	if err != nil {
		return refuse("NotOnOrAfter unreadable")
	}
	until = until.Add(skew)
	if !now.Before(until) {
		return refuse("past NotOnOrAfter")
	}
	if c.NotBefore != "" {
		since, err := time.Parse(time.RFC3339, c.NotBefore)
		if err != nil {
			return refuse("NotBefore unreadable")
		}
		if now.Add(skew).Before(since) {
			return refuse("before NotBefore")
		}
	}
	// every restriction must name this app, and there must be one
	if len(c.AudienceRestrictions) == 0 {
		return refuse("no audience")
	}
	for _, r := range c.AudienceRestrictions {
		if !slices.ContainsFunc(r.Audiences, func(aud types.Audience) bool { return strings.TrimSpace(aud.Value) == p.cfg.EntityID }) {
			return refuse("another audience")
		}
	}
	if a.Subject == nil || a.Subject.NameID == nil || strings.TrimSpace(a.Subject.NameID.Value) == "" {
		return refuse("no subject")
	}
	if a.Subject.SubjectConfirmation == nil || a.Subject.SubjectConfirmation.SubjectConfirmationData == nil {
		return refuse("no subject confirmation")
	}
	// the assertion's InResponseTo is under its signature; the Response's is
	// only where the Response was signed, and must agree
	if res.InResponseTo != "" && res.InResponseTo != a.Subject.SubjectConfirmation.SubjectConfirmationData.InResponseTo {
		return refuse("the response and its assertion answer different requests")
	}
	return a, until, nil
}

func read(a *types.Assertion) Assertion {
	out := Assertion{
		Issuer: a.Issuer.Value, NameID: strings.TrimSpace(a.Subject.NameID.Value), NameIDFormat: a.Subject.NameID.Format,
		Attributes: map[string][]string{},
	}
	if a.AttributeStatement == nil {
		return out
	}
	for _, at := range a.AttributeStatement.Attributes {
		var values []string
		for _, v := range at.Values {
			if v.NameID != nil {
				values = append(values, strings.TrimSpace(v.NameID.Value))
				continue
			}
			values = append(values, strings.TrimSpace(v.Value))
		}
		out.Attributes[at.Name] = append(out.Attributes[at.Name], values...)
		if at.FriendlyName != "" && at.FriendlyName != at.Name {
			out.Attributes[at.FriendlyName] = append(out.Attributes[at.FriendlyName], values...)
		}
	}
	return out
}

// clip bounds what a stranger's document gets to write into the log
func clip(s string) string {
	if len(s) > 200 {
		s = strings.ToValidUTF8(s[:200], "")
	}
	return s
}

// metadata is this app's own, for the provider to read: who it is, where
// answers go, that it wants assertions signed, and its certificate
func (p *Provider) metadata() []byte {
	var b strings.Builder
	esc := func(s string) string {
		var out bytes.Buffer
		_ = xml.EscapeText(&out, []byte(s))
		return out.String()
	}
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="` + esc(p.cfg.EntityID) + `">` + "\n")
	fmt.Fprintf(&b, `  <md:SPSSODescriptor AuthnRequestsSigned="%t" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">`+"\n", p.key != nil)
	if p.cert != nil {
		cert := base64.StdEncoding.EncodeToString(p.cert.Raw)
		for _, use := range []string{"signing", "encryption"} {
			b.WriteString(`    <md:KeyDescriptor use="` + use + `"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>` + cert + `</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`)
			if use == "encryption" {
				for _, m := range []string{types.MethodAES256GCM, types.MethodAES256CBC, types.MethodRSAOAEP} {
					b.WriteString(`<md:EncryptionMethod Algorithm="` + m + `"/>`)
				}
			}
			b.WriteString("</md:KeyDescriptor>\n")
		}
	}
	b.WriteString(`    <md:NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</md:NameIDFormat>` + "\n")
	b.WriteString(`    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>` + "\n")
	b.WriteString(`    <md:AssertionConsumerService Binding="` + bindingPOST + `" Location="` + esc(p.cfg.ACSURL) + `" index="0" isDefault="true"/>` + "\n")
	b.WriteString("  </md:SPSSODescriptor>\n</md:EntityDescriptor>\n")
	return []byte(b.String())
}
