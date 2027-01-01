package ldap

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	ber "github.com/go-asn1-ber/asn1-ber"
	goldap "github.com/go-ldap/ldap/v3"
)

type entry struct {
	dn    string
	attrs map[string][]string
}

// fake is a directory that says what a test has it say, over TLS or not
type fake struct {
	t       *testing.T
	ln      net.Listener
	url, ca string
	tls     *tls.Config

	mu    sync.Mutex
	binds []string // "dn|password", in order
	conns int
	open  int
	most  int

	entries   map[string][]entry // by filter
	code      int                // what a search ends with
	referral  string             // a search also refers here
	bindCode  int
	passwords map[string]string
	// answers nothing: "tls" to the handshake, "bind", "search", "starttls"
	silent    string
	noTLS     bool // StartTLS is refused
	plainText bool // StartTLS is answered yes, and no TLS follows
}

func newFake(t *testing.T, scheme string) *fake {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "fake directory"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)}, IsCA: true, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	f := &fake{
		t: t, ca: filepath.Join(t.TempDir(), "ca.pem"),
		tls:       &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}},
		passwords: map[string]string{"cn=svc": "svc-secret", "uid=ada,ou=people": "ada-secret"},
		entries: map[string][]entry{
			"(uid=ada)": {{"uid=ada,ou=people", map[string][]string{"uid": {"ada"}, "mail": {"Ada@Example.test"}, "cn": {"Ada"}, "entryUUID": {"u-1"}, "memberOf": {"cn=staff,ou=groups"}}}},
		},
	}
	if err := os.WriteFile(f.ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if f.ln, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
		t.Fatal(err)
	}
	f.url = scheme + "://" + f.ln.Addr().String()
	t.Cleanup(func() { f.ln.Close() })
	go func() {
		for {
			c, err := f.ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c, scheme == "ldaps")
		}
	}()
	return f
}

// quiet makes the directory answer nothing at a step
func (f *fake) quiet(step string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.silent = step
}

// connected is how many connections were opened so far
func (f *fake) connected() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.conns
}

func (f *fake) serve(c net.Conn, secure bool) {
	f.mu.Lock()
	f.conns++
	f.open++
	f.most = max(f.most, f.open)
	silent := f.silent
	f.mu.Unlock()
	defer func() {
		c.Close()
		f.mu.Lock()
		f.open--
		f.mu.Unlock()
	}()
	if silent == "tls" {
		io.Copy(io.Discard, c)
		return
	}
	if secure {
		c = tls.Server(c, f.tls)
	}
	for {
		p, err := ber.ReadPacket(c)
		if err != nil || len(p.Children) < 2 {
			return
		}
		id, _ := p.Children[0].Value.(int64)
		op := p.Children[1]
		f.mu.Lock()
		silent := f.silent
		f.mu.Unlock()
		answer := func(tag ber.Tag, code int, extra ...*ber.Packet) {
			r := ber.Encode(ber.ClassApplication, ber.TypeConstructed, tag, nil, "")
			r.AppendChild(ber.NewInteger(ber.ClassUniversal, ber.TypePrimitive, ber.TagEnumerated, code, ""))
			r.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, "", ""))
			r.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, "", ""))
			c.Write(envelope(id, r))
		}
		switch op.Tag {
		case goldap.ApplicationBindRequest:
			if silent == "bind" {
				continue
			}
			dn, password := op.Children[1].Data.String(), op.Children[2].Data.String()
			f.mu.Lock()
			f.binds = append(f.binds, dn+"|"+password)
			code := f.bindCode
			if code == 0 && dn != "" && (password == "" || f.passwords[dn] != password) {
				code = goldap.LDAPResultInvalidCredentials
			}
			f.mu.Unlock()
			answer(goldap.ApplicationBindResponse, code)
		case goldap.ApplicationSearchRequest:
			if silent == "search" {
				continue
			}
			filter, err := goldap.DecompileFilter(op.Children[6])
			if err != nil {
				return
			}
			f.mu.Lock()
			found, code, referral := f.entries[filter], f.code, f.referral
			f.mu.Unlock()
			for _, e := range found {
				c.Write(envelope(id, entryPacket(e)))
			}
			if referral != "" {
				r := ber.Encode(ber.ClassApplication, ber.TypeConstructed, goldap.ApplicationSearchResultReference, nil, "")
				r.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, referral, ""))
				c.Write(envelope(id, r))
			}
			answer(goldap.ApplicationSearchResultDone, code)
		case goldap.ApplicationExtendedRequest:
			if silent == "starttls" {
				answer(goldap.ApplicationExtendedResponse, 0)
				io.Copy(io.Discard, c) // yes, and then nothing
				return
			}
			if f.noTLS {
				answer(goldap.ApplicationExtendedResponse, goldap.LDAPResultProtocolError)
				continue
			}
			answer(goldap.ApplicationExtendedResponse, 0)
			if !f.plainText {
				c = tls.Server(c, f.tls)
			}
		default:
			return
		}
	}
}

func envelope(id int64, op *ber.Packet) []byte {
	p := ber.Encode(ber.ClassUniversal, ber.TypeConstructed, ber.TagSequence, nil, "")
	p.AppendChild(ber.NewInteger(ber.ClassUniversal, ber.TypePrimitive, ber.TagInteger, id, ""))
	p.AppendChild(op)
	return p.Bytes()
}

func entryPacket(e entry) *ber.Packet {
	r := ber.Encode(ber.ClassApplication, ber.TypeConstructed, goldap.ApplicationSearchResultEntry, nil, "")
	r.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, e.dn, ""))
	attrs := ber.Encode(ber.ClassUniversal, ber.TypeConstructed, ber.TagSequence, nil, "")
	for name, values := range e.attrs {
		a := ber.Encode(ber.ClassUniversal, ber.TypeConstructed, ber.TagSequence, nil, "")
		a.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, name, ""))
		set := ber.Encode(ber.ClassUniversal, ber.TypeConstructed, ber.TagSet, nil, "")
		for _, v := range values {
			set.AppendChild(ber.NewString(ber.ClassUniversal, ber.TypePrimitive, ber.TagOctetString, v, ""))
		}
		a.AppendChild(set)
		attrs.AppendChild(a)
	}
	r.AppendChild(attrs)
	return r
}

func (f *fake) directory(change func(*Config)) *Directory {
	f.t.Helper()
	cfg := Config{URL: f.url, StartTLS: strings.HasPrefix(f.url, "ldap:"), CAFile: f.ca, BindDN: "cn=svc", BindPassword: "svc-secret",
		UserBase: "ou=people", GroupAttr: "memberOf", Timeout: 10 * time.Second}
	f.mu.Lock()
	if f.silent != "" { // one that answers is given the time a slow machine takes
		cfg.Timeout = 500 * time.Millisecond
	}
	f.mu.Unlock()
	if change != nil {
		change(&cfg)
	}
	d, err := New(cfg)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(d.Close)
	return d
}

func (f *fake) bound() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.binds)
}

func signIn(t *testing.T, d *Directory, name, password string, want error) Person {
	t.Helper()
	started := time.Now()
	p, err := d.Authenticate(context.Background(), name, password)
	if !errors.Is(err, want) || (want == nil && err != nil) {
		t.Fatalf("%q: %v, want %v", name, err, want)
	}
	if took := time.Since(started); took > 10*time.Second {
		t.Fatalf("%q took %s", name, took)
	}
	return p
}

func TestASignIn(t *testing.T) {
	for _, scheme := range []string{"ldaps", "ldap"} {
		f := newFake(t, scheme)
		d := f.directory(nil)
		p := signIn(t, d, " ada ", "ada-secret", nil)
		if p.DN != "uid=ada,ou=people" || p.ID != "entryuuid:u-1" || p.Email != "ada@example.test" || !slices.Equal(p.Groups, []string{"staff"}) {
			t.Fatalf("%s: read as %+v", scheme, p)
		}
		signIn(t, d, "ada", "wrong", ErrInvalid)
		signIn(t, d, "bob", "ada-secret", ErrInvalid)
		// the service connection is kept: one, and one for each password
		if f.connected() != 4 {
			t.Errorf("%s: %d connections", scheme, f.connected())
		}
		before := len(f.bound())
		signIn(t, d, "ada", "", ErrInvalid)
		if len(f.bound()) != before {
			t.Error("an empty password was asked about")
		}
	}
}

// One name, two people: whichever the directory gives first must not be the
// one that is signed in. A directory that caps its answers lower than two
// says "there are more" beside one entry.
func TestANameThatFindsTwoSignsInNeither(t *testing.T) {
	f := newFake(t, "ldaps")
	d := f.directory(nil)
	ada := f.entries["(uid=ada)"][0]
	f.entries["(uid=ada)"] = []entry{ada, {"uid=ada,ou=other", ada.attrs}}
	signIn(t, d, "ada", "ada-secret", ErrInvalid)
	f.entries["(uid=ada)"], f.code = []entry{ada}, goldap.LDAPResultSizeLimitExceeded
	signIn(t, d, "ada", "ada-secret", ErrInvalid)
}

// A bind with an empty name is anonymous, and says yes to any password.
func TestAnEntryWithoutANameSignsInNobody(t *testing.T) {
	f := newFake(t, "ldaps")
	f.entries["(uid=ada)"] = []entry{{"", map[string][]string{"uid": {"ada"}}}}
	signIn(t, f.directory(nil), "ada", "anything", ErrInvalid)
}

func TestADisabledAccountSignsInNobody(t *testing.T) {
	f := newFake(t, "ldaps")
	f.entries["(uid=ada)"][0].attrs["userAccountControl"] = []string{"514"}
	signIn(t, f.directory(nil), "ada", "ada-secret", ErrInvalid)
}

// A name nobody has costs what a wrong password costs - a connection, a bind -
// so that how long the answer takes does not say which names exist.
func TestANameNobodyHasCostsWhatAWrongPasswordCosts(t *testing.T) {
	f := newFake(t, "ldaps")
	d := f.directory(nil)
	signIn(t, d, "ada", "ada-secret", nil)
	cost := func(name string) int {
		before := f.connected() + len(f.bound())
		signIn(t, d, name, "wrong", ErrInvalid)
		return f.connected() + len(f.bound()) - before
	}
	if known, unknown := cost("ada"), cost("nobody"); known != unknown {
		t.Errorf("a name that exists: %d, one that does not: %d", known, unknown)
	}
	for _, b := range f.bound() {
		if strings.HasSuffix(b, "|wrong") && !strings.HasPrefix(b, "uid=ada,") {
			t.Errorf("the password typed was sent for %q", b)
		}
	}
}

// Whoever sits between can answer in the directory's place: that StartTLS is
// not known here, that it is and then speak plain, or with a certificate of
// their own. The passwords - the service account's first - are not sent.
func TestStartTLSIsNotTalkedOutOf(t *testing.T) {
	for what, spoil := range map[string]func(*fake, *Config){
		"refused":                   func(f *fake, _ *Config) { f.noTLS = true },
		"accepted and not followed": func(f *fake, _ *Config) { f.plainText = true },
		"another certificate":       func(_ *fake, c *Config) { c.CAFile = "" },
	} {
		f := newFake(t, "ldap")
		d := f.directory(func(c *Config) { spoil(f, c) })
		signIn(t, d, "ada", "ada-secret", ErrUnavailable)
		if got := f.bound(); len(got) != 0 {
			t.Errorf("%s: sent %q", what, got)
		}
	}
	f := newFake(t, "ldaps")
	signIn(t, f.directory(func(c *Config) { c.CAFile = "" }), "ada", "ada-secret", ErrUnavailable)
	// a certificate of the right authority for another name
	signIn(t, f.directory(func(c *Config) { c.URL = strings.Replace(c.URL, "127.0.0.1", "localhost", 1) }), "ada", "ada-secret", ErrUnavailable)
}

// A referral names another server: it is not asked, and is sent no password.
func TestAReferralIsNotFollowed(t *testing.T) {
	elsewhere := newFake(t, "ldap")
	f := newFake(t, "ldaps")
	f.referral = elsewhere.url + "/ou=people"
	d := f.directory(nil)
	signIn(t, d, "ada", "ada-secret", nil)
	signIn(t, d, "bob", "secret", ErrInvalid)
	f.mu.Lock()
	f.code = goldap.LDAPResultReferral
	f.mu.Unlock()
	signIn(t, d, "ada", "ada-secret", ErrUnavailable)
	if elsewhere.conns != 0 {
		t.Error("the referral was followed")
	}
}

// A directory that stops answering, at any step, holds a sign-in for its
// time and no longer.
func TestADirectoryThatGoesQuiet(t *testing.T) {
	for _, step := range []string{"tls", "bind", "search"} {
		f := newFake(t, "ldaps")
		f.quiet(step)
		signIn(t, f.directory(nil), "ada", "ada-secret", ErrUnavailable)
	}
	for _, step := range []string{"tls", "starttls"} {
		f := newFake(t, "ldap")
		f.quiet(step)
		signIn(t, f.directory(nil), "ada", "ada-secret", ErrUnavailable)
	}
	// and no longer than the request it is for
	f := newFake(t, "ldaps")
	f.quiet("search")
	d := f.directory(func(c *Config) { c.Timeout = 30 * time.Second })
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	started := time.Now()
	if _, err := d.Authenticate(ctx, "ada", "ada-secret"); !errors.Is(err, ErrUnavailable) || time.Since(started) > 10*time.Second {
		t.Fatalf("%v after %s", err, time.Since(started))
	}
}

func TestAKeptConnectionServesTheNextSignIn(t *testing.T) {
	f := newFake(t, "ldaps")
	d := f.directory(func(c *Config) { c.Timeout = 1500 * time.Millisecond })
	signIn(t, d, "ada", "ada-secret", nil)
	// longer than one sign-in may take: the time it had is not still running
	time.Sleep(1700 * time.Millisecond)
	conns := f.connected()
	signIn(t, d, "ada", "ada-secret", nil)
	if f.connected() != conns+1 {
		t.Errorf("%d new connections, for one password", f.connected()-conns)
	}
	// one idle for long is not trusted: a firewall may have forgotten it
	c := <-d.idle
	c.used = time.Now().Add(-2 * maxIdle)
	d.idle <- c
	conns = f.connected()
	signIn(t, d, "ada", "ada-secret", nil)
	if f.connected() != conns+2 {
		t.Errorf("%d new connections, for a service account's and a password", f.connected()-conns)
	}
}

func TestSignInsWaitForAPlace(t *testing.T) {
	f := newFake(t, "ldaps")
	d := f.directory(func(c *Config) { c.MaxConns = 2; c.Timeout = 5 * time.Second })
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			if _, err := d.Authenticate(context.Background(), "ada", "ada-secret"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if f.most > 4+1 { // the fake counts one closed a moment after it is
		t.Errorf("%d connections at once, for two sign-ins at once", f.most)
	}
}
