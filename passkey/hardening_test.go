package passkey

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	pt "github.com/LuigiDavideMicca/borgo/v2/passkey/passkeytest"
)

// a sign-in with no username is the passkey and nothing else: what makes it
// two factors is the authenticator verifying the person, and one that did
// not is a thing somebody holds - found on a desk, it would be the account
func TestASignInWithNoUsernameNeedsThePersonVerified(t *testing.T) {
	c := config()
	held := &pt.Authenticator{Origin: "https://example.com"}
	cred := registered(t, c, held)
	options, cer, err := c.BeginLogin(nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(options), `"userVerification":"required"`) {
		t.Fatalf("the options of a sign-in with no username do not require verification: %s", options)
	}
	answer, err := held.Get(options)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := c.FinishLogin(cer, cred, answer); !errors.Is(err, ErrInvalid) || got.CredentialID != nil {
		t.Fatalf("a sign-in with no username and nobody verified: %+v %v", got, err)
	}

	// verified, it is believed
	held.UserVerified = true
	options, cer, _ = c.BeginLogin(nil)
	answer, _ = held.Get(options)
	if got, err := c.FinishLogin(cer, cred, answer); err != nil || !got.UserVerified {
		t.Fatalf("%+v %v", got, err)
	}

	// with the account named first the passkey is the second thing, and the
	// app's setting stands: preferred, by default
	held.UserVerified = false
	options, cer, _ = c.BeginLogin([]Credential{cred})
	if !strings.Contains(string(options), `"userVerification":"preferred"`) {
		t.Fatalf("%s", options)
	}
	answer, _ = held.Get(options)
	if _, err := c.FinishLogin(cer, cred, answer); err != nil {
		t.Fatalf("a sign-in for a named account: %v", err)
	}

	// and an app may say, in so many words, that holding it is enough
	relaxed := config()
	relaxed.UsernamelessWithoutVerification = true
	options, cer, _ = relaxed.BeginLogin(nil)
	if !strings.Contains(string(options), `"userVerification":"preferred"`) {
		t.Fatalf("%s", options)
	}
	answer, _ = held.Get(options)
	if _, err := relaxed.FinishLogin(cer, cred, answer); err != nil {
		t.Fatalf("relaxed: %v", err)
	}
}

// the list of credentials a sign-in was begun for is the browser's to
// honour, and so nobody's: an answer made with another credential - a good
// one, of another account - is not what was asked for
func TestASignInBegunForSomeCredentialsTakesNoOther(t *testing.T) {
	c := config()
	adas := &pt.Authenticator{Origin: "https://example.com", UserVerified: true}
	adaCred := registered(t, c, adas)
	eves := &pt.Authenticator{Origin: "https://example.com", UserVerified: true}
	eveCred := registered(t, c, eves)

	options, cer, err := c.BeginLogin([]Credential{adaCred})
	if err != nil {
		t.Fatal(err)
	}
	// eve's browser does not show her authenticator the list
	var o map[string]any
	json.Unmarshal(options, &o)
	delete(o, "allowCredentials")
	open, _ := json.Marshal(o)
	answer, err := eves.Get(open)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := c.FinishLogin(cer, eveCred, answer); !errors.Is(err, ErrInvalid) || got.CredentialID != nil {
		t.Fatalf("a credential the sign-in was not begun for: %+v %v", got, err)
	}
	// the one it was begun for is taken, and the list goes through JSON with
	// the ceremony
	answer, _ = adas.Get(options)
	raw, _ := json.Marshal(cer)
	var kept Ceremony
	if err := json.Unmarshal(raw, &kept); err != nil {
		t.Fatal(err)
	}
	if _, err := c.FinishLogin(kept, adaCred, answer); err != nil {
		t.Fatalf("the credential it was begun for: %v", err)
	}
	// what is kept of each is a hash of fixed size, not the id
	if len(kept.Allowed) != 1 || len(kept.Allowed[0]) != 43 || strings.Contains(string(raw), b64.EncodeToString(adaCred.ID)) {
		t.Fatalf("%s", raw)
	}
}
