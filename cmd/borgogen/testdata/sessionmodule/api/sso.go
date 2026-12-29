package api

import "github.com/LuigiDavideMicca/borgo/v2/oidc"

// a sign-in through a provider sets borgo's session, in the module's code
var sso = &oidc.Flow[string]{}
