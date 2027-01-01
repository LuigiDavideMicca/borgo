module github.com/LuigiDavideMicca/borgo/saml/v2

go 1.27.5

// SAML 2.0 sign-in onto borgo's session, a module of its own so that what it
// depends on - the XML signatures and the SAML types - is required by the
// apps that import it and by nobody else. Versions pinned exactly; a bump is
// a reviewed change of its own
require (
	github.com/LuigiDavideMicca/borgo/v2 v2.0.0 // x-release-please-version
	github.com/beevik/etree v1.8.1
	github.com/russellhaering/gosaml2 v0.12.0
	github.com/russellhaering/goxmldsig v1.6.1
)

require (
	github.com/jonboulle/clockwork v0.5.0 // indirect
	github.com/mattermost/xml-roundtrip-validator v0.1.0 // indirect
	golang.org/x/image v0.49.0 // indirect
)

// developed beside the borgo it registers with; ignored where the module is
// required from elsewhere, which resolves borgo at the version above
replace github.com/LuigiDavideMicca/borgo/v2 => ../
