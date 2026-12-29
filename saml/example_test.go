package saml_test

import (
	"context"
	"log"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/saml/v2"
	"github.com/LuigiDavideMicca/borgo/v2"
)

type Me struct{ ID int }

func byIdentity(ctx context.Context, issuer, name, email string) (Me, error) { return Me{}, nil }

func Example() {
	provider, err := saml.New(saml.Config{
		EntityID:    "https://app.example.com/api/saml/metadata",
		ACSURL:      "https://app.example.com/api/saml/acs",
		MetadataURL: "https://idp.example.com/metadata",
	})
	if err != nil {
		log.Fatal(err)
	}
	sso := &saml.Flow[Me]{
		Provider: provider,
		FailURL:  "/login",
		SignIn: func(ctx context.Context, r *http.Request, a saml.Assertion) (Me, error) {
			return byIdentity(ctx, a.Issuer, a.NameID, a.First("email", "mail"))
		},
	}
	borgo.Handle("GET /api/saml/metadata", sso.Metadata)
	borgo.Handle("GET /api/saml/start", sso.Start)
	borgo.HandleCrossSite("POST /api/saml/acs", sso.ACS)
	borgo.Handle("GET /api/saml/callback", sso.Callback)
}
