package totp

import (
	"encoding/base32"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// whatever a secret is spelled as, ParseSecret answers bytes it can spell
// back, or ErrSecret, and nothing else
func FuzzParseSecret(f *testing.F) {
	for _, s := range []string{"", "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "gezd gnbv gy3t qojq", "GEZDGNBVGY3TQOJQ====", "=", "A", "0189", "GEZD\x00GNBV", strings.Repeat("A", 500)} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, in string) {
		key, err := ParseSecret(in)
		if err != nil {
			if !errors.Is(err, ErrSecret) || key != nil {
				t.Fatalf("%q: %v %v", in, key, err)
			}
			return
		}
		if len(key) < minSecret || len(key) > maxSecret {
			t.Fatalf("%q: %d bytes", in, len(key))
		}
		again, err := ParseSecret(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(key))
		if err != nil || string(again) != string(key) {
			t.Fatalf("%q does not spell back: %v", in, err)
		}
	})
}

// a code is taken only if, spaces apart, it is exactly the digits of a code
// in the window
func FuzzMatch(f *testing.F) {
	secret := "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
	now := time.Unix(59, 0)
	for _, s := range []string{"287082", "287 082", "", "28708", "2870820", "٢٨٧٠٨٢", "287082\n", "-87082", "755224", "359152", strings.Repeat("9", 100)} {
		f.Add(s, 6)
	}
	f.Fuzz(func(t *testing.T, in string, digits int) {
		o := Options{Digits: digits}
		step, err := Match(secret, in, now, o)
		if err != nil {
			if !errors.Is(err, ErrInvalid) && !errors.Is(err, ErrOptions) {
				t.Fatalf("%q: %v", in, err)
			}
			return
		}
		plain := strings.ReplaceAll(in, " ", "")
		want, err := Code(secret, time.Unix(step*30, 0), o)
		if err != nil || plain != want || step < 0 || step > 2 {
			t.Fatalf("%q was taken for step %d, whose code is %q (%v)", in, step, want, err)
		}
	})
}

// an address URI gives is read back by net/url as what was put in, and one
// it refuses is refused with a sentinel
func FuzzURI(f *testing.F) {
	for _, c := range [][2]string{{"Borgo", "ada"}, {"Borgo & Co", "ada@example.org"}, {"a:b", "c"}, {"", ""}, {"é/?#%", "x y+z"}, {"a\nb", "c"}, {"a", "\xff"}} {
		f.Add(c[0], c[1])
	}
	f.Fuzz(func(t *testing.T, issuer, account string) {
		secret := "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
		got, err := URI(issuer, account, secret, Options{})
		if err != nil {
			if !errors.Is(err, ErrLabel) {
				t.Fatalf("%q %q: %v", issuer, account, err)
			}
			return
		}
		if !utf8.ValidString(issuer) || !utf8.ValidString(account) || strings.ContainsAny(issuer+account, ":") {
			t.Fatalf("%q %q was taken", issuer, account)
		}
		u, err := url.Parse(got)
		if err != nil {
			t.Fatalf("%q does not parse: %v", got, err)
		}
		q, err := url.ParseQuery(u.RawQuery)
		if err != nil {
			t.Fatalf("%q: %v", got, err)
		}
		if u.Scheme != "otpauth" || u.Host != "totp" || u.Path != "/"+issuer+":"+account || u.Fragment != "" ||
			q.Get("issuer") != issuer || q.Get("secret") != secret || q.Get("digits") != "6" || q.Get("period") != "30" || q.Get("algorithm") != "SHA1" || len(q) != 5 {
			t.Fatalf("%q %q became %q", issuer, account, got)
		}
	})
}

// whatever is typed as a recovery code matches a hash only if it is that code
func FuzzUseRecoveryCode(f *testing.F) {
	const code = "abcd-efgh-ijkl-mnop"
	for _, s := range []string{code, "ABCD EFGH IJKL MNOP", "", "abcd-efgh-ijkl-mnoq", "----", "abcdefghijklmnop\x00"} {
		f.Add(s)
	}
	hashes := []string{"", "not a hash", HashRecoveryCode("zzzz-zzzz-zzzz-zzzz"), HashRecoveryCode(code)}
	f.Fuzz(func(t *testing.T, in string) {
		i, ok := UseRecoveryCode(in, hashes)
		if !ok {
			if i != -1 {
				t.Fatalf("%q: %d", in, i)
			}
			return
		}
		norm, good := normalRecovery(in)
		if !good || (i == 3 && norm != "ABCDEFGHIJKLMNOP") || (i == 2 && norm != "ZZZZZZZZZZZZZZZZ") || i < 2 {
			t.Fatalf("%q matched hash %d", in, i)
		}
	})
}
