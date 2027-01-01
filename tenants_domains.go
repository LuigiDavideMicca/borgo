package borgo

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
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

const siteClearedCookie = "borgo_cleared"

// ClearSiteData asks a browser to throw away what the customer who had this
// name before left in it: localStorage, IndexedDB, the service worker and its
// caches (Clear-Site-Data: "storage"). It asks each browser once for each
// tenant a name has had, with a cookie to remember it by, and reports whether
// it asked now. Requests that leave together before the first answer is back
// are each told so, and what the new customer's page wrote meanwhile goes too.
// Cookies are left: a session of the customer before is nobody's.
//
// Call it from api/middleware.go for the names that moved, for as long as a
// visitor of before may come back. Not for the others: the storage of a
// tenant that did not move is its own pages', and would be lost once.
//
// It does nothing over plain http, where no browser listens to the header, and
// in an app without tenants. A service worker that answers from its cache
// keeps the header from the browser until something it lets through comes
// back: its own script, which a browser asks for again within a day of use, so
// the middleware must cover that path too. Not every browser honours it.
func ClearSiteData(w http.ResponseWriter, r *http.Request) bool {
	t := tenant.From(r.Context())
	if t == nil || requestScheme(r) != "https" && !strings.HasPrefix(t.Origin, "https://") {
		return false
	}
	name := "__Host-" + siteClearedCookie
	if c, err := r.Cookie(name); err == nil && c.Value == t.ID {
		return false
	}
	http.SetCookie(w, &http.Cookie{Name: name, Value: t.ID, Path: "/", MaxAge: 400 * 24 * 3600, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
	w.Header().Set("Clear-Site-Data", `"storage"`)
	// one browser's answer, and nobody else's
	w.Header().Set("Cache-Control", "private, no-store")
	return true
}
