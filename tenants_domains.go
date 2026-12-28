package borgo

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/internal/tenant"
)

// A name a customer brings. Whoever can write a record in its zone is taken
// for its owner; borgo says which record, and looks for it. Which customer has
// which name is the app's table, and //borgo:tenant reads it.

// DomainRecord is where the record of DomainProof goes: a name under the one
// to prove, so it stands beside the CNAME or the A the name itself needs. host
// is what the customer typed: upper case and a last dot are put right, and
// what is no name a customer can bring - a whole address, a bare "com",
// an international one not in its xn-- form - is an error to show them.
func DomainRecord(host string) (string, error) {
	host, err := domainToBring(host)
	if err != nil {
		return "", err
	}
	return "_borgo." + host, nil
}

var lookupTXT = net.DefaultResolver.LookupTXT

// DomainProof is the text of the TXT record that proves a name is this
// tenant's to attach: shown to the customer, for the record DomainRecord
// names. It is of this tenant, this name and this app (it is signed with
// SESSION_SECRET), so a record left behind by another customer, or made for
// another product, proves nothing here.
func DomainProof(tenantID, host string) (string, error) {
	secret := sessionSecret()
	if secret == "" {
		return "", ErrNoSessionSecret
	}
	host, err := domainToProve(tenantID, host)
	if err != nil {
		return "", err
	}
	return domainProof(tenantID, host, secret), nil
}

func domainProof(tenantID, host, secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("borgo tenant domain v1\n" + tenantID + "\n" + host))
	return "borgo-tenant=" + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func domainToProve(tenantID, name string) (string, error) {
	if why := tenant.Refusal(tenantID); why != "" {
		return "", fmt.Errorf("borgo: %s is no tenant's ID: it %s", jsQuote(logText(tenantID, 80)), why)
	}
	return domainToBring(name)
}

func domainToBring(name string) (string, error) {
	host := tenantHost(name)
	if host == "" || net.ParseIP(host) != nil || !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") {
		return "", fmt.Errorf("borgo: %s is not a domain name a customer can bring", jsQuote(logText(name, 80)))
	}
	return host, nil
}

// CheckDomain asks the dns whether the record of DomainProof is there. False
// with no error is "not there": the customer has not written it, or the zone
// has not gone round yet. An error is a dns that did not answer, and says
// nothing of the name.
//
// Ask before the name is attached, and again from time to time: a domain that
// lapses is somebody else's to buy. And give a name to one tenant at a time -
// a unique key on the host in the app's table - or two that both proved it
// are answered by whichever row comes first.
func CheckDomain(ctx context.Context, tenantID, host string) (bool, error) {
	host, err := domainToProve(tenantID, host)
	if err != nil {
		return false, err
	}
	secret := sessionSecret()
	if secret == "" {
		return false, ErrNoSessionSecret
	}
	ctx, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	records, err := lookupTXT(ctx, "_borgo."+host+".")
	var dns *net.DNSError
	if errors.As(err, &dns) && dns.IsNotFound {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, key := range append([]string{secret}, previousSecrets()...) {
		want := domainProof(tenantID, host, key)
		for _, has := range records {
			if hmac.Equal([]byte(strings.TrimSpace(has)), []byte(want)) {
				return true, nil
			}
		}
	}
	return false, nil
}
