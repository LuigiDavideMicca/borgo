module github.com/LuigiDavideMicca/borgo/ldap/v2

go 1.27.5

// sign-in against an LDAP directory, a module of its own so that the LDAP
// client is required by the apps that import it and by nobody else. Versions
// pinned exactly; a bump is a reviewed change of its own
require (
	github.com/go-asn1-ber/asn1-ber v1.5.8
	github.com/go-ldap/ldap/v3 v3.4.15
)

require (
	github.com/Azure/go-ntlmssp v0.1.1 // indirect
	github.com/google/uuid v1.6.0 // indirect
	golang.org/x/crypto v0.62.0 // indirect
)
