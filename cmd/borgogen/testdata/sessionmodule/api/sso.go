package api

import "github.com/LuigiDavideMicca/borgo/oidc"

// a sign-in through a provider sets borgo's session, in the module's code
var sso = &oidc.Flow[string]{}
