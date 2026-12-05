package borgo

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const (
	keyA = "key-a-key-a-key-a-key-a-key-a-key-a"
	keyB = "key-b-key-b-key-b-key-b-key-b-key-b"
	keyC = "key-c-key-c-key-c-key-c-key-c-key-c"
)

// a cookie signed while SESSION_SECRET was secret
func cookieUnder(t *testing.T, secret string) *http.Cookie {
	t.Helper()
	t.Setenv("SESSION_SECRET", secret)
	w := httptest.NewRecorder()
	if err := SetSession(w, testSession{User: "luigi"}, time.Hour); err != nil {
		t.Fatal(err)
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == sessionCookie {
			return c
		}
	}
	t.Fatal("no session cookie was set")
	return nil
}

func readsAs(t *testing.T, c *http.Cookie) (string, bool) {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.AddCookie(c)
	s, ok := GetSession[testSession](r)
	return s.User, ok
}

// Rotating the key signed everybody out: one key, and a cookie it did not
// sign was nobody's. A key that signed before is still read, and never
// signs again.
func TestAPreviousSessionKeyStillReadsWhatItSigned(t *testing.T) {
	old := cookieUnder(t, keyA)

	// the rotation: A moves to PREVIOUS, B signs
	t.Setenv("SESSION_SECRET", keyB)
	t.Setenv("SESSION_SECRET_PREVIOUS", "")
	if _, ok := readsAs(t, old); ok {
		t.Fatal("without PREVIOUS, a cookie the old key signed must be nobody's")
	}
	t.Setenv("SESSION_SECRET_PREVIOUS", keyA)
	if user, ok := readsAs(t, old); !ok || user != "luigi" {
		t.Fatalf("with the old key in PREVIOUS its cookie is read: %q %v", user, ok)
	}
	// what is issued now is under the current key, not the old one
	fresh := cookieUnder(t, keyB)
	t.Setenv("SESSION_SECRET_PREVIOUS", "")
	if _, ok := readsAs(t, fresh); !ok {
		t.Fatal("a cookie issued after the rotation must not depend on PREVIOUS")
	}
	t.Setenv("SESSION_SECRET", keyA)
	if _, ok := readsAs(t, fresh); ok {
		t.Fatal("the new cookie verifies under the old key: the old key signed it")
	}

	// several, with the spaces and the empty entries a .env file grows
	t.Setenv("SESSION_SECRET", keyC)
	t.Setenv("SESSION_SECRET_PREVIOUS", " "+keyB+" , ,"+keyA+",")
	if _, ok := readsAs(t, old); !ok {
		t.Error("the second of two previous keys is not read")
	}
	if _, ok := readsAs(t, fresh); !ok {
		t.Error("the first of two previous keys is not read")
	}
	// a key that was never one of them reads nothing
	t.Setenv("SESSION_SECRET_PREVIOUS", keyB)
	if _, ok := readsAs(t, old); ok {
		t.Error("a cookie signed by a key in neither variable was read")
	}
	// and PREVIOUS alone is not a key to sign or to read with
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("SESSION_SECRET_PREVIOUS", keyA)
	if _, ok := readsAs(t, old); ok {
		t.Error("with no SESSION_SECRET nothing is read, whatever PREVIOUS holds")
	}
}

func TestAPreviousKeyTooShortToBeAKeyIsRefusedAtBoot(t *testing.T) {
	t.Setenv("SESSION_SECRET", keyB)
	t.Setenv("SESSION_SECRET_PREVIOUS", keyA+",short")
	err := CheckEnv()
	if err == nil || !strings.Contains(err.Error(), "SESSION_SECRET_PREVIOUS") || !strings.Contains(err.Error(), "key 2") {
		t.Fatalf("CheckEnv let a short previous key through: %v", err)
	}
	// and it is not used meanwhile: an empty string is a key anyone holds
	if got := previousSecrets(); len(got) != 1 || got[0] != keyA {
		t.Errorf("a short key is skipped, the others kept: %q", got)
	}
	t.Setenv("SESSION_SECRET_PREVIOUS", keyA+", ,"+keyC)
	if err := CheckEnv(); err != nil {
		t.Errorf("two good keys and an empty entry: %v", err)
	}
}
