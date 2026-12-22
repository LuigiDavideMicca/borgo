package ldap

import (
	"context"
	"errors"
	"testing"

	goldap "github.com/go-ldap/ldap/v3"
)

func TestANameTypedFindsOnlyItself(t *testing.T) {
	for typed, want := range map[string]string{
		"ada":           "(uid=ada)",
		"*":             `(uid=\2a)`,
		"ada)(uid=*":    `(uid=ada\29\28uid=\2a)`,
		`a\b`:           `(uid=a\5cb)`,
		"x\x00":         `(uid=x\00)`,
		"*)(|(uid=*))(": `(uid=\2a\29\28|\28uid=\2a\29\29\28)`,
	} {
		if got := filter("(uid={username})", map[string]string{"username": typed}); got != want {
			t.Errorf("%q: %s, want %s", typed, got, want)
		}
		if _, err := goldap.CompileFilter(filter("(&(objectClass=person)(uid={username}))", map[string]string{"username": typed})); err != nil {
			t.Errorf("%q made a filter that does not parse: %v", typed, err)
		}
	}
	// a value with a place's name in it is not read as that place
	if got := filter("(member={dn})", map[string]string{"dn": "cn={username}", "username": "x"}); got != "(member=cn={username})" {
		t.Errorf("a value read again: %s", got)
	}
}

func TestThePasswordCrossesTheNetworkEncrypted(t *testing.T) {
	base := Config{UserBase: "ou=people,dc=example,dc=test"}
	for _, c := range []struct {
		url      string
		starttls bool
		insecure bool
		ok       bool
	}{
		{"ldaps://dc.example.test", false, false, true},
		{"ldap://dc.example.test", true, false, true},
		{"ldap://dc.example.test", false, false, false},
		{"ldap://dc.example.test", false, true, true},
		{"ldaps://dc.example.test", true, false, false},
		{"http://dc.example.test", false, false, false},
		{"dc.example.test", false, false, false},
	} {
		cfg := base
		cfg.URL, cfg.StartTLS, cfg.Insecure = c.url, c.starttls, c.insecure
		if _, err := New(cfg); (err == nil) != c.ok {
			t.Errorf("%s starttls=%v insecure=%v: %v", c.url, c.starttls, c.insecure, err)
		}
	}
	for _, cfg := range []Config{
		{URL: "ldaps://x", UserBase: ""},
		{URL: "ldaps://x", UserBase: "dc=x", UserFilter: "(uid=ada)"},
		{URL: "ldaps://x", UserBase: "dc=x", UserFilter: "(uid={username}"},
		{URL: "ldaps://x", UserBase: "dc=x", GroupFilter: "(member={dn})"},
		{URL: "ldaps://x", UserBase: "dc=x", GroupBase: "dc=x", GroupFilter: "(objectClass=group)"},
		{URL: "ldaps://x", UserBase: "dc=x", GroupName: "sid"},
		{URL: "ldaps://x", UserBase: "dc=x", BindDN: "cn=svc"},
		{URL: "ldaps://:636", UserBase: "dc=x"},
	} {
		if _, err := New(cfg); err == nil {
			t.Errorf("taken: %+v", cfg)
		}
	}
}

func TestAnEmptyPasswordIsNeverAsked(t *testing.T) {
	// a directory nobody can reach: what is refused is refused before it is asked
	d, err := New(Config{URL: "ldaps://127.0.0.1:1", UserBase: "dc=x"})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range [][2]string{{"ada", ""}, {"", "secret"}, {"a\x01da", "secret"}, {string(make([]byte, 300)), "secret"}} {
		if _, err := d.Authenticate(context.Background(), c[0], c[1]); !errors.Is(err, ErrInvalid) {
			t.Errorf("%q/%q: %v", c[0], c[1], err)
		}
	}
	if _, err := d.Authenticate(context.Background(), "ada", "secret"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("a directory that is down: %v", err)
	}
}

func TestAnIDIsReadAsTheDirectoryWritesIt(t *testing.T) {
	e := &goldap.Entry{Attributes: []*goldap.EntryAttribute{{Name: "objectGUID", ByteValues: [][]byte{{
		0x67, 0x45, 0x23, 0x01, 0xab, 0x89, 0xef, 0xcd, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef}}}}}
	if got := idOf(e, ""); got != "objectguid:01234567-89ab-cdef-0123-456789abcdef" {
		t.Errorf("objectGUID: %s", got)
	}
	e = &goldap.Entry{Attributes: []*goldap.EntryAttribute{{Name: "entryUUID", Values: []string{"5f1c"}, ByteValues: [][]byte{[]byte("5f1c")}}}}
	if got := idOf(e, ""); got != "entryuuid:5f1c" {
		t.Errorf("entryUUID: %s", got)
	}
	d := &Directory{cfg: Config{GroupName: "cn"}}
	g := d.addGroup(nil, "cn=Staff,ou=groups,dc=example,dc=test", "")
	g = d.addGroup(g, "cn=staff,ou=other,dc=example,dc=test", "")
	g = d.addGroup(g, "not a dn", "")
	if len(g) != 1 || g[0] != "Staff" {
		t.Errorf("groups by cn: %v", g)
	}
	d.cfg.GroupName = "dn"
	if g := d.addGroup(nil, "cn=Staff,ou=groups,dc=example,dc=test", "Staff"); len(g) != 1 || g[0] != "cn=Staff,ou=groups,dc=example,dc=test" {
		t.Errorf("groups by dn: %v", g)
	}
}
