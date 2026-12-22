package ldap

import (
	"context"
	"errors"
	"os"
	"slices"
	"testing"
)

// Against a real OpenLDAP on 127.0.0.1, 6389 and 6636, its certificate signed
// by the CA BORGO_TEST_LDAP_CA names; skipped without it. It holds
// dc=example,dc=test with cn=admin (admin-secret-1); under ou=people, as
// inetOrgPerson, ada (ada-secret-1, "Ada Lovelace", ada@example.test) and bo
// (bo-secret-1); under ou=groups, as groupOfUniqueNames, admins and staff
// with ada in both.
func TestAgainstOpenLDAP(t *testing.T) {
	ca := os.Getenv("BORGO_TEST_LDAP_CA")
	if ca == "" {
		t.Skip("BORGO_TEST_LDAP_CA is unset")
	}
	for _, way := range []struct {
		url      string
		starttls bool
	}{{"ldaps://127.0.0.1:6636", false}, {"ldap://127.0.0.1:6389", true}} {
		d, err := New(Config{
			URL: way.url, StartTLS: way.starttls, CAFile: ca,
			BindDN: "cn=admin,dc=example,dc=test", BindPassword: "admin-secret-1",
			UserBase: "ou=people,dc=example,dc=test", UserFilter: "(&(objectClass=inetOrgPerson)(uid={username}))",
			GroupAttr: "memberOf", GroupBase: "ou=groups,dc=example,dc=test", GroupFilter: "(uniqueMember={dn})",
			MaxConns: 2,
		})
		if err != nil {
			t.Fatal(err)
		}
		ctx := context.Background()
		p, err := d.Authenticate(ctx, "ada", "ada-secret-1")
		if err != nil {
			t.Fatalf("%s: ada: %v", way.url, err)
		}
		slices.Sort(p.Groups)
		if p.Email != "ada@example.test" || p.Name != "Ada Lovelace" || p.Username != "ada" || !p.GroupsKnown ||
			!slices.Equal(p.Groups, []string{"admins", "staff"}) || p.ID == "" || p.ID[:10] != "entryuuid:" {
			t.Fatalf("%s: ada read as %+v", way.url, p)
		}
		// many times over two connections: they are kept, and given back
		for i := 0; i < 6; i++ {
			if _, err := d.Authenticate(ctx, "bo", "bo-secret-1"); err != nil {
				t.Fatalf("bo, %d: %v", i, err)
			}
		}
		for _, c := range [][2]string{
			{"ada", "wrong"}, {"ada", ""}, {"*", "ada-secret-1"}, {"ad*", "ada-secret-1"},
			{"ada)(uid=*", "ada-secret-1"}, {"*)(|(uid=*", "ada-secret-1"}, {"nobody", "x"},
		} {
			if _, err := d.Authenticate(ctx, c[0], c[1]); !errors.Is(err, ErrInvalid) {
				t.Errorf("%s: %q/%q: %v", way.url, c[0], c[1], err)
			}
		}
		d.Close()
	}
	// the certificate is checked: without the CA that signed it, nobody is asked anything
	d, err := New(Config{URL: "ldaps://127.0.0.1:6636", UserBase: "ou=people,dc=example,dc=test"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Authenticate(context.Background(), "ada", "ada-secret-1"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("a certificate nobody trusts: %v", err)
	}
}
