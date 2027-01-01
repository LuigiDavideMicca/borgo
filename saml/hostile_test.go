package saml

import (
	"bytes"
	"compress/flate"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/beevik/etree"
	dsig "github.com/russellhaering/goxmldsig"

	"github.com/LuigiDavideMicca/borgo/saml/v2/samltest"
)

func deflated(encoded string) string {
	raw, _ := base64.StdEncoding.DecodeString(encoded)
	var b bytes.Buffer
	w, _ := flate.NewWriter(&b, flate.BestCompression)
	w.Write(raw)
	w.Close()
	return base64.StdEncoding.EncodeToString(b.Bytes())
}

func parsed(t *testing.T, encoded string) *etree.Document {
	t.Helper()
	raw, _ := base64.StdEncoding.DecodeString(encoded)
	doc := etree.NewDocument()
	if err := doc.ReadFromBytes(raw); err != nil {
		t.Fatal(err)
	}
	return doc
}

func rewritten(encoded, from, to string) string {
	raw, _ := base64.StdEncoding.DecodeString(encoded)
	return base64.StdEncoding.EncodeToString([]byte(strings.ReplaceAll(string(raw), from, to)))
}

// signed is el under a signature whose digest is by the hash asked for,
// whatever the signature itself is by: samltest signs both by one
func signed(t *testing.T, idp *samltest.IdP, el *etree.Element, digest crypto.Hash) *etree.Element {
	t.Helper()
	ctx := dsig.NewDefaultSigningContext(dsig.TLSCertKeyStore(tls.Certificate{Certificate: [][]byte{idp.Cert.Raw}, PrivateKey: idp.Key}))
	ctx.Canonicalizer = dsig.MakeC14N10ExclusiveCanonicalizerWithPrefixList("")
	sig, err := ctx.ConstructSignature(el, true)
	if err != nil {
		t.Fatal(err)
	}
	if digest == crypto.SHA1 {
		text, err := ctx.Canonicalizer.Canonicalize(el.Copy())
		if err != nil {
			t.Fatal(err)
		}
		sum := sha1.Sum(text)
		info := sig.FindElement("./SignedInfo")
		info.FindElement(".//DigestMethod").CreateAttr("Algorithm", "http://www.w3.org/2000/09/xmldsig#sha1")
		info.FindElement(".//DigestValue").SetText(base64.StdEncoding.EncodeToString(sum[:]))
		alone := info.Copy()
		alone.CreateAttr("xmlns:ds", dsig.Namespace)
		text, err = ctx.Canonicalizer.Canonicalize(alone)
		if err != nil {
			t.Fatal(err)
		}
		whole := sha256.Sum256(text)
		value, err := rsa.SignPKCS1v15(rand.Reader, idp.Key, crypto.SHA256, whole[:])
		if err != nil {
			t.Fatal(err)
		}
		sig.FindElement("./SignatureValue").SetText(base64.StdEncoding.EncodeToString(value))
	}
	out := el.Copy()
	out.InsertChildAt(1, sig)
	return out
}

// response is an answer around an assertion a test wrote
func (r *rig) response(assertion *etree.Element) string {
	doc, err := r.idp.Response(r.answer(func(a *samltest.Answer) { a.SignAssertion = false }))
	if err != nil {
		r.t.Fatal(err)
	}
	doc.Root().RemoveChild(doc.Root().SelectElement("Assertion"))
	doc.Root().AddChild(assertion)
	return samltest.Encoded(doc)
}

// An algorithm is looked for in what the document says once it is read, and
// not in its bytes: the library also takes a deflated document, a name may
// be written with character references, and an assertion may come encrypted.
func TestAWeakAlgorithmIsFoundHoweverItIsWritten(t *testing.T) {
	r := newRig(t, true)
	sha1Signed := func(a *samltest.Answer) { a.SHA1 = true }
	r.refuses("SHA-1", r.post(r.answer(sha1Signed)))
	r.refuses("SHA-1, deflated", deflated(r.post(r.answer(sha1Signed))))
	r.refuses("anything deflated", deflated(r.post(r.answer(nil))))
	r.refuses("SHA-1 inside an encrypted assertion", r.post(r.answer(func(a *samltest.Answer) { a.SHA1, a.EncryptTo = true, spCert(r) })))

	plain, err := r.idp.AssertionXML(r.answer(nil))
	if err != nil {
		t.Fatal(err)
	}
	r.accepts("signed by hand", r.response(signed(t, r.idp, plain, crypto.SHA256)))
	r.refuses("a digest by SHA-1 under a signature by SHA-256", r.response(signed(t, r.idp, plain, crypto.SHA1)))

	// the key transport whose errors give the key away, on an assertion that
	// decrypts: the only reason to refuse it is its name
	doc := parsed(t, r.post(r.answer(func(a *samltest.Answer) { a.EncryptTo = spCert(r) })))
	ek := doc.FindElement("//EncryptedKey")
	sealed, _ := base64.StdEncoding.DecodeString(ek.FindElement(".//CipherValue").Text())
	secret, err := rsa.DecryptOAEP(sha1.New(), rand.Reader, r.sp.key, sealed, nil)
	if err != nil {
		t.Fatal(err)
	}
	//lint:ignore SA1019 the weak transport is what this test sends
	old, err := rsa.EncryptPKCS1v15(rand.Reader, &r.sp.key.PublicKey, secret)
	if err != nil {
		t.Fatal(err)
	}
	ek.FindElement(".//CipherValue").SetText(base64.StdEncoding.EncodeToString(old))
	ek.FindElement("./EncryptionMethod").CreateAttr("Algorithm", "http://www.w3.org/2001/04/xmlenc#rsa-1_5")
	v15 := samltest.Encoded(doc)
	r.refuses("RSA v1.5", v15)
	r.refuses("RSA v1.5, its name in character references", rewritten(v15, "rsa-1_5", "rsa-1&#95;5"))
	r.refuses("RSA v1.5, deflated", deflated(v15))
	r.refuses("RSA v1.5, in an attribute of another namespace", rewritten(v15, `Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-1_5"`, `xmlns:x="urn:x" x:Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-1_5"`))
}

func TestADocumentOutOfProportionIsRefusedAtOnce(t *testing.T) {
	r := newRig(t, true)
	b64 := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	good, _ := base64.StdEncoding.DecodeString(r.post(r.answer(nil)))
	inside := func(s string) string {
		return b64(strings.Replace(string(good), "</samlp:Response>", s+"</samlp:Response>", 1))
	}
	const most = 370 << 10
	var spaces strings.Builder
	for i := 0; spaces.Len() < most/2; i++ {
		fmt.Fprintf(&spaces, ` xmlns:a%d="a"`, i)
	}
	sig := parsed(t, r.post(r.answer(nil))).FindElement("//Signature")
	sigDoc := etree.NewDocument()
	sigDoc.SetRoot(sig.Copy())
	oneSig, _ := sigDoc.WriteToString()
	enc := parsed(t, r.post(r.answer(func(a *samltest.Answer) { a.EncryptTo = spCert(r) }))).FindElement("//EncryptedAssertion")
	encDoc := etree.NewDocument()
	encDoc.SetRoot(enc.Copy())
	oneEnc, _ := encDoc.WriteToString()
	for what, posted := range map[string]string{
		"an entity bomb":                      b64(`<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;">]>` + strings.Replace(string(good), "ada@example.test", "&b;", 1)),
		"an external entity":                  b64(`<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>` + strings.Replace(string(good), "ada@example.test", "&a;", 1)),
		"a document type and nothing else":    b64(`<!DOCTYPE x>` + string(good)),
		"nested without end":                  inside(strings.Repeat("<a>", 16000) + strings.Repeat("</a>", 16000)),
		"signatures without end":              inside(strings.Repeat(oneSig, most/len(oneSig))),
		"encrypted assertions without end":    inside(strings.Repeat(oneEnc, most/len(oneEnc))),
		"namespaces without end":              inside(`<x` + spaces.String() + `>` + strings.Repeat("<a/>", 15000) + `</x>`),
		"namespaces and depth, near the most": inside("<!-- -->" + strings.Repeat(`<a xmlns:a="a" xmlns:b="a" xmlns:c="a" xmlns:d="a">`, 60) + strings.Repeat("<a/>", 800) + strings.Repeat("</a>", 60)),
		"elements without end":                inside(strings.Repeat("<a/>", most/4)),
	} {
		started := time.Now()
		if strings.Contains(what, "near the most") {
			r.accepts(what, posted) // beside the signed assertion, and in proportion
		} else {
			r.refuses(what, posted)
		}
		if took := time.Since(started); took > time.Second {
			t.Errorf("%s: %s", what, took)
		}
	}
	// what is big and in proportion: an assertion of a person in 450 groups
	groups := make([]string, 450)
	for i := range groups {
		groups[i] = fmt.Sprintf("CN=Group %d,OU=Groups,DC=example,DC=test", i)
	}
	started := time.Now()
	got := r.accepts("450 groups", r.post(r.answer(func(a *samltest.Answer) { a.Attributes["groups"] = groups })))
	if len(got.Attributes["groups"]) != 450 || time.Since(started) > 2*time.Second {
		t.Errorf("%d groups in %s", len(got.Attributes["groups"]), time.Since(started))
	}
}

func TestAnAssertionThatDoesNotSayEnoughIsRefused(t *testing.T) {
	r := newRig(t, false)
	for what, change := range map[string]func(el *etree.Element){
		"no conditions":      func(el *etree.Element) { el.RemoveChild(el.SelectElement("Conditions")) },
		"no audience":        func(el *etree.Element) { c := el.SelectElement("Conditions"); c.RemoveChild(c.ChildElements()[0]) },
		"no end to its time": func(el *etree.Element) { el.SelectElement("Conditions").RemoveAttr("NotOnOrAfter") },
		"no ID":              func(el *etree.Element) { el.RemoveAttr("ID") },
		"no subject":         func(el *etree.Element) { el.RemoveChild(el.SelectElement("Subject")) },
		"an empty subject":   func(el *etree.Element) { el.FindElement(".//NameID").SetText(" ") },
		"no confirmation": func(el *etree.Element) {
			s := el.SelectElement("Subject")
			s.RemoveChild(s.SelectElement("SubjectConfirmation"))
		},
		"a holder of a key": func(el *etree.Element) {
			el.FindElement(".//SubjectConfirmation").CreateAttr("Method", "urn:oasis:names:tc:SAML:2.0:cm:holder-of-key")
		},
		"a second audience's too": func(el *etree.Element) {
			other := el.FindElement(".//AudienceRestriction").Copy()
			other.ChildElements()[0].SetText("https://elsewhere.test")
			el.SelectElement("Conditions").AddChild(other)
		},
	} {
		el, err := r.idp.AssertionXML(r.answer(nil))
		if err != nil {
			t.Fatal(err)
		}
		change(el)
		r.refuses(what, r.response(signed(t, r.idp, el, crypto.SHA256)))
	}
	// two assertions, each signed by the provider: which of the two is meant
	// is not a guess to make
	one, two := parsed(t, r.post(r.answer(nil))), parsed(t, r.post(r.answer(func(a *samltest.Answer) { a.NameID = "eve@example.test" })))
	one.Root().AddChild(two.FindElement("//Assertion").Copy())
	r.refuses("two signed assertions", samltest.Encoded(one))
	// an unsigned Response's own words are anybody's: they must not disagree
	// with the assertion's, nor say it went wrong
	r.refuses("the Response's InResponseTo changed", rewritten(r.post(r.answer(nil)), `Destination="`+acs+`" InResponseTo="_req1"`, `Destination="`+acs+`" InResponseTo="_req2"`))
	r.refuses("another destination", rewritten(r.post(r.answer(nil)), `Destination="`+acs, `Destination="https://elsewhere.test/acs`))
	r.refuses("a status that is not success", rewritten(r.post(r.answer(nil)), "status:Success", "status:Responder"))
}

func TestARefusalWritesAShortLine(t *testing.T) {
	r := newRig(t, false)
	_, err := r.verify(rewritten(r.post(r.answer(nil)), `Destination="`+acs, `Destination="https://elsewhere.test/`+strings.Repeat("a", 100<<10)))
	if err == nil || len(err.Error()) > 400 {
		t.Fatalf("%d bytes for the log", len(err.Error()))
	}
}

// urlRig is a provider whose metadata is read from an address, by a clock
// the test moves
func urlRig(t *testing.T, serve http.HandlerFunc) (*rig, *atomic.Int64) {
	t.Helper()
	srv := httptest.NewServer(serve)
	t.Cleanup(srv.Close)
	r := &rig{t: t, idp: newIdP(t)}
	var err error
	if r.sp, err = New(Config{EntityID: spID, ACSURL: acs, MetadataURL: srv.URL, InsecureMetadata: true}); err != nil {
		t.Fatal(err)
	}
	var ahead atomic.Int64
	r.sp.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	return r, &ahead
}

// a provider that turned its key is followed, without a restart and without
// a day of refused sign-ins, and whoever posts junk cannot have the server
// ask the provider each time
func TestAProviderThatTurnedItsKeyIsFollowed(t *testing.T) {
	var asked atomic.Int64
	var now atomic.Pointer[samltest.IdP]
	r, ahead := urlRig(t, func(w http.ResponseWriter, _ *http.Request) { asked.Add(1); w.Write(now.Load().Metadata()) })
	now.Store(r.idp)
	r.accepts("the first key", r.post(r.answer(nil)))
	turned := newIdP(t)
	now.Store(turned)
	r.idp = turned
	r.refuses("the new key, a moment later", r.post(r.answer(nil)))
	ahead.Store(int64(6 * time.Minute))
	later := func(a *samltest.Answer) {
		a.NotBefore, a.NotOnOrAfter = r.sp.now().Add(-time.Minute), r.sp.now().Add(5*time.Minute)
	}
	r.accepts("the new key, once the copy is no longer fresh", r.post(r.answer(later)))
	before := asked.Load()
	attacker := newIdP(t)
	for range 20 {
		r.refuses("a stranger's key", r.post(r.answer(func(a *samltest.Answer) { later(a); a.SignWith, a.SignCert = attacker.Key, attacker.Cert })))
	}
	if n := asked.Load() - before; n > 0 {
		t.Errorf("twenty answers of a stranger's asked the provider %d times", n)
	}
}

func TestTheMetadataIsReadOverHTTPSAllTheWay(t *testing.T) {
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(newIdP(t).Metadata()) }))
	defer plain.Close()
	secure := httptest.NewTLSServer(http.RedirectHandler(plain.URL, http.StatusFound))
	defer secure.Close()
	p, err := New(Config{EntityID: spID, ACSURL: acs, MetadataURL: secure.URL})
	if err != nil {
		t.Fatal(err)
	}
	p.client.Transport = secure.Client().Transport
	if _, err := p.provider(context.Background()); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "not https") {
		t.Fatalf("followed to http: %v", err)
	}
}

// whoever begins a sign-in and leaves must not leave the next ones without
func TestAVisitorWhoLeavesDoesNotCancelTheMetadata(t *testing.T) {
	var r *rig
	r, _ = urlRig(t, func(w http.ResponseWriter, _ *http.Request) { w.Write(r.idp.Metadata()) })
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	r.sp.authURL(gone)
	if _, _, err := r.sp.authURL(context.Background()); err != nil {
		t.Fatalf("the next visitor: %v", err)
	}
}

func TestAStaleCopyServesWhileANewOneIsFetched(t *testing.T) {
	var r *rig
	var slow atomic.Bool
	over := make(chan struct{})
	defer close(over)
	r, ahead := urlRig(t, func(w http.ResponseWriter, req *http.Request) {
		if slow.Load() {
			select {
			case <-req.Context().Done():
			case <-over:
			}
			return
		}
		w.Write(r.idp.Metadata())
	})
	if _, _, err := r.sp.authURL(context.Background()); err != nil {
		t.Fatal(err)
	}
	slow.Store(true)
	r.sp.client.Timeout = 20 * time.Second
	ahead.Store(int64(25 * time.Hour))
	started := time.Now()
	if _, _, err := r.sp.authURL(context.Background()); err != nil || time.Since(started) > 10*time.Second {
		t.Fatalf("a day later, the provider slow: %v in %s", err, time.Since(started))
	}
}

func TestAConfigurationThatCannotWorkIsRefused(t *testing.T) {
	good := Config{EntityID: spID, ACSURL: acs, MetadataURL: "https://idp.test/md"}
	if _, err := New(good); err != nil {
		t.Fatal(err)
	}
	for want, change := range map[string]func(*Config){
		"EntityID":    func(c *Config) { c.EntityID = "" },
		"ACSURL":      func(c *Config) { c.ACSURL = "/api/saml/acs" },
		"one of":      func(c *Config) { c.MetadataFile = "x" },
		"one of the":  func(c *Config) { c.MetadataURL = "" },
		"https":       func(c *Config) { c.MetadataURL = "http://idp.test/md" },
		"go together": func(c *Config) { c.KeyFile = "x" },
		"KeyFile":     func(c *Config) { c.KeyFile, c.CertFile = "nowhere", "nowhere" },
	} {
		c := good
		change(&c)
		if _, err := New(c); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want an error with %q, got %v", want, err)
		}
	}
}
