package totp

import (
	"context"
	"encoding/base32"
	"errors"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func enc(s string) string {
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString([]byte(s))
}

// RFC 4226, appendix D
func TestHOTPMatchesTheRFC(t *testing.T) {
	want := []string{"755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"}
	for i, w := range want {
		if got := hotp([]byte("12345678901234567890"), uint64(i), 6, SHA1); got != w {
			t.Errorf("counter %d: %s, want %s", i, got, w)
		}
	}
}

// RFC 6238, appendix B: eight digits, a seed per algorithm
func TestCodeMatchesTheRFC(t *testing.T) {
	seeds := map[Algorithm]string{
		SHA1:   "12345678901234567890",
		SHA256: "12345678901234567890123456789012",
		SHA512: "1234567890123456789012345678901234567890123456789012345678901234",
	}
	times := []int64{59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000}
	want := map[Algorithm][]string{
		SHA1:   {"94287082", "07081804", "14050471", "89005924", "69279037", "65353130"},
		SHA256: {"46119246", "68084774", "67062674", "91819424", "90698825", "77737706"},
		SHA512: {"90693936", "25091201", "99943326", "93441116", "38618901", "47863826"},
	}
	for alg, seed := range seeds {
		for i, at := range times {
			got, err := Code(enc(seed), time.Unix(at, 0), Options{Algorithm: alg, Digits: 8})
			if err != nil || got != want[alg][i] {
				t.Errorf("%s at %d: %q %v, want %s", alg, at, got, err, want[alg][i])
			}
		}
	}
}

func TestTheDefaultsAreSHA1SixDigitsThirtySeconds(t *testing.T) {
	secret := enc("12345678901234567890")
	got, err := Code(secret, time.Unix(59, 0), Options{})
	if err != nil || got != "287082" {
		t.Fatalf("%q %v", got, err)
	}
	// the step holds for its thirty seconds and not a second more
	if a, _ := Code(secret, time.Unix(30, 0), Options{}); a != got {
		t.Errorf("second 30 is another step: %s", a)
	}
	if a, _ := Code(secret, time.Unix(60, 0), Options{}); a == got {
		t.Errorf("second 60 is the same step")
	}
}

func TestOptionsThatCannotBeAreRefused(t *testing.T) {
	secret := enc("12345678901234567890")
	for name, o := range map[string]Options{
		"five digits":       {Digits: 5},
		"nine digits":       {Digits: 9},
		"md5":               {Algorithm: "MD5"},
		"lower case":        {Algorithm: "sha1"},
		"half a second":     {Period: 500 * time.Millisecond},
		"a second and half": {Period: 1500 * time.Millisecond},
		"negative period":   {Period: -time.Second},
		"a wide window":     {Skew: MaxSkew + 1},
		"skew below none":   {Skew: -2},
	} {
		if _, err := Code(secret, time.Unix(59, 0), o); !errors.Is(err, ErrOptions) {
			t.Errorf("%s: Code: %v", name, err)
		}
		if _, err := Match(secret, "287082", time.Unix(59, 0), o); !errors.Is(err, ErrOptions) {
			t.Errorf("%s: Match: %v", name, err)
		}
		if _, err := URI("Borgo", "ada", secret, o); !errors.Is(err, ErrOptions) {
			t.Errorf("%s: URI: %v", name, err)
		}
	}
	if _, err := Code(secret, time.Unix(-1, 0), Options{}); !errors.Is(err, ErrOptions) {
		t.Errorf("a time before 1970: %v", err)
	}
}

func TestNewSecretIsTwentyRandomBytes(t *testing.T) {
	a, err := NewSecret()
	if err != nil {
		t.Fatal(err)
	}
	b, _ := NewSecret()
	if a == b {
		t.Fatal("two secrets are one")
	}
	if len(a) != 32 || strings.ContainsAny(a, "= ") || a != strings.ToUpper(a) {
		t.Errorf("not 32 base32 characters without padding: %q", a)
	}
	key, err := ParseSecret(a)
	if err != nil || len(key) != 20 {
		t.Errorf("%d bytes, %v", len(key), err)
	}
}

func TestParseSecretReadsWhatPeopleAndAppsWrite(t *testing.T) {
	want := "12345678901234567890"
	canon := enc(want)
	spaced := strings.ToLower(canon[:4] + " " + canon[4:8] + "\t" + canon[8:16] + "-" + canon[16:])
	for _, in := range []string{canon, spaced, canon + "======", " " + canon + "\n", enc("1234567890") + "="} {
		got, err := ParseSecret(in)
		if err != nil {
			t.Errorf("%q: %v", in, err)
			continue
		}
		if in != enc("1234567890")+"=" && string(got) != want {
			t.Errorf("%q: %q", in, got)
		}
	}
	for name, in := range map[string]string{
		"nothing":                          "",
		"only spaces":                      "   ",
		"not base32":                       "0189" + canon,
		"too short":                        enc("123456789"),
		"padding inside":                   canon[:8] + "==" + canon[8:],
		"a letter past z":                  canon[:31] + "é",
		"a length base32 has no bytes for": canon + "A",
		"too long":                         enc(strings.Repeat("x", maxSecret+1)),
	} {
		if _, err := ParseSecret(in); !errors.Is(err, ErrSecret) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := Code("not a secret", time.Unix(59, 0), Options{}); !errors.Is(err, ErrSecret) {
		t.Errorf("Code with a bad secret: %v", err)
	}
}

func TestMatchTakesTheStepBeforeAndAfterAndNoOther(t *testing.T) {
	secret := enc("12345678901234567890")
	now := time.Unix(30*100+7, 0) // step 100
	for delta, ok := range map[int64]bool{-3: false, -2: false, -1: true, 0: true, 1: true, 2: false, 3: false} {
		code, _ := Code(secret, time.Unix(30*(100+delta), 0), Options{})
		step, err := Match(secret, code, now, Options{})
		if ok && (err != nil || step != 100+delta) {
			t.Errorf("step %+d: %d %v", delta, step, err)
		}
		if !ok && !errors.Is(err, ErrInvalid) {
			t.Errorf("step %+d was taken: %d %v", delta, step, err)
		}
	}
	// Skew -1 is this step alone; 2 is two either side
	for delta, ok := range map[int64]bool{-1: false, 0: true, 1: false} {
		code, _ := Code(secret, time.Unix(30*(100+delta), 0), Options{})
		if _, err := Match(secret, code, now, Options{Skew: -1}); (err == nil) != ok {
			t.Errorf("no skew, step %+d: %v", delta, err)
		}
	}
	for delta, ok := range map[int64]bool{-3: false, -2: true, 2: true, 3: false} {
		code, _ := Code(secret, time.Unix(30*(100+delta), 0), Options{})
		if _, err := Match(secret, code, now, Options{Skew: 2}); (err == nil) != ok {
			t.Errorf("skew 2, step %+d: %v", delta, err)
		}
	}
	// the first steps of all: the window does not reach before 1970
	code, _ := Code(secret, time.Unix(0, 0), Options{})
	if step, err := Match(secret, code, time.Unix(3, 0), Options{}); err != nil || step != 0 {
		t.Errorf("step 0: %d %v", step, err)
	}
}

func TestMatchRefusesWhatIsNotACode(t *testing.T) {
	secret := enc("12345678901234567890")
	now := time.Unix(59, 0)
	right, _ := Code(secret, now, Options{})
	if _, err := Match(secret, right[:3]+" "+right[3:], now, Options{}); err != nil {
		t.Errorf("a code typed with a space: %v", err)
	}
	wrong := []byte(right)
	wrong[5] = '0' + (wrong[5]-'0'+1)%10
	for name, in := range map[string]string{
		"a wrong code":        string(wrong),
		"nothing":             "",
		"five digits":         right[:5],
		"seven digits":        right + "0",
		"a letter":            right[:5] + "a",
		"a sign":              "+" + right[1:],
		"arabic digits":       "٢٨٧٠٨٢",
		"full width digits":   "２８７０８２",
		"a NUL":               right[:5] + "\x00",
		"a line":              right + "\n1",
		"very long":           strings.Repeat("1", 10000),
		"very long of spaces": strings.Repeat(" ", 10000) + right,
	} {
		if _, err := Match(secret, in, now, Options{}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// eight digits asked for: the six-digit code of the same moment is not one
	if _, err := Match(secret, right, now, Options{Digits: 8}); !errors.Is(err, ErrInvalid) {
		t.Errorf("six digits for eight: %v", err)
	}
	// another secret's code
	other, _ := Code(enc("abcdefghijklmnopqrst"), now, Options{})
	if _, err := Match(secret, other, now, Options{}); !errors.Is(err, ErrInvalid) && other != right {
		t.Errorf("another secret's code: %v", err)
	}
}

func TestVerifyTakesACodeOnce(t *testing.T) {
	ctx := context.Background()
	secret := enc("12345678901234567890")
	v := &Verifier{Store: NewMemoryStore()}
	at := func(step int64) time.Time { return time.Unix(30*step+5, 0) }
	code := func(step int64) string { c, _ := Code(secret, at(step), Options{}); return c }

	if err := v.Verify(ctx, "ada", secret, code(100), at(100)); err != nil {
		t.Fatalf("the first use: %v", err)
	}
	if err := v.Verify(ctx, "ada", secret, code(100), at(100)); !errors.Is(err, ErrReplayed) {
		t.Fatalf("the same code again: %v", err)
	}
	// still inside the window a step later, and still refused
	if err := v.Verify(ctx, "ada", secret, code(100), at(101)); !errors.Is(err, ErrReplayed) {
		t.Fatalf("the same code a step later: %v", err)
	}
	// somebody else's book is their own
	if err := v.Verify(ctx, "grace", secret, code(100), at(100)); err != nil {
		t.Fatalf("another user: %v", err)
	}
	// a later step passes, and then an earlier one that was never used does not
	if err := v.Verify(ctx, "ada", secret, code(102), at(101)); err != nil {
		t.Fatalf("the next step's code: %v", err)
	}
	if err := v.Verify(ctx, "ada", secret, code(101), at(101)); !errors.Is(err, ErrReplayed) {
		t.Fatalf("an older step after a newer one: %v", err)
	}
	// a wrong code is invalid, not replayed, and moves nothing
	if err := v.Verify(ctx, "ada", secret, "000000", at(103)); !errors.Is(err, ErrInvalid) && code(103) != "000000" {
		t.Fatalf("a wrong code: %v", err)
	}
	if err := v.Verify(ctx, "ada", secret, code(103), at(103)); err != nil {
		t.Fatalf("a wrong code moved the step: %v", err)
	}
	// out of the window either way
	if err := v.Verify(ctx, "ada", secret, code(110), at(108)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("two steps ahead: %v", err)
	}
	if err := v.Verify(ctx, "ada", secret, code(106), at(108)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("two steps behind: %v", err)
	}
}

type brokenStore struct{ calls int }

func (b *brokenStore) Advance(context.Context, string, int64) (bool, error) {
	b.calls++
	return true, errors.New("connection refused")
}

func TestVerifyFailsClosed(t *testing.T) {
	ctx := context.Background()
	secret := enc("12345678901234567890")
	now := time.Unix(59, 0)
	code, _ := Code(secret, now, Options{})

	if err := (&Verifier{}).Verify(ctx, "ada", secret, code, now); !errors.Is(err, ErrUnavailable) {
		t.Errorf("no store: %v", err)
	}
	broken := &brokenStore{}
	err := (&Verifier{Store: broken}).Verify(ctx, "ada", secret, code, now)
	if !errors.Is(err, ErrUnavailable) || errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "connection refused") {
		t.Errorf("a store that fails, even saying yes: %v", err)
	}
	// a wrong code never reaches the store
	if err := (&Verifier{Store: broken}).Verify(ctx, "ada", secret, "12", now); !errors.Is(err, ErrInvalid) || broken.calls != 1 {
		t.Errorf("a wrong code: %v, %d calls", err, broken.calls)
	}
	if err := (&Verifier{Store: NewMemoryStore()}).Verify(ctx, "", secret, code, now); err == nil || errors.Is(err, ErrInvalid) {
		t.Errorf("no user: %v", err)
	}
	if err := (&Verifier{Store: NewMemoryStore()}).Verify(ctx, "ada", "nope", code, now); !errors.Is(err, ErrSecret) {
		t.Errorf("a bad secret: %v", err)
	}
	if err := (&Verifier{Store: NewMemoryStore(), Options: Options{Digits: 4}}).Verify(ctx, "ada", secret, code, now); !errors.Is(err, ErrOptions) {
		t.Errorf("bad options: %v", err)
	}
}

func TestOneCodeAtOnceFromManyPassesOnce(t *testing.T) {
	ctx := context.Background()
	secret := enc("12345678901234567890")
	now := time.Unix(59, 0)
	code, _ := Code(secret, now, Options{})
	v := &Verifier{Store: NewMemoryStore()}
	var wg sync.WaitGroup
	var mu sync.Mutex
	passed, replayed := 0, 0
	for range 50 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := v.Verify(ctx, "ada", secret, code, now)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				passed++
			case errors.Is(err, ErrReplayed):
				replayed++
			}
		}()
	}
	wg.Wait()
	if passed != 1 || replayed != 49 {
		t.Fatalf("%d passed, %d replayed", passed, replayed)
	}
}

func TestMemoryStoreOnlyMovesForward(t *testing.T) {
	ctx := context.Background()
	s := NewMemoryStore()
	for _, c := range []struct {
		step int64
		want bool
	}{{0, true}, {0, false}, {5, true}, {5, false}, {4, false}, {6, true}} {
		if got, err := s.Advance(ctx, "ada", c.step); err != nil || got != c.want {
			t.Errorf("step %d: %v %v", c.step, got, err)
		}
	}
	s.Forget("ada")
	if got, _ := s.Advance(ctx, "ada", 1); !got {
		t.Error("forgotten, and still remembered")
	}
}

func TestRecoveryCodes(t *testing.T) {
	codes, hashes, err := NewRecoveryCodes(0)
	if err != nil || len(codes) != 10 || len(hashes) != 10 {
		t.Fatalf("%d codes, %d hashes, %v", len(codes), len(hashes), err)
	}
	seen := map[string]bool{}
	for i, c := range codes {
		if len(c) != 19 || strings.Count(c, "-") != 3 || c != strings.ToLower(c) || seen[c] {
			t.Errorf("code %d: %q", i, c)
		}
		seen[c] = true
		if len(hashes[i]) != 64 || strings.Contains(hashes[i], strings.ReplaceAll(c, "-", "")) || hashes[i] != HashRecoveryCode(c) {
			t.Errorf("hash %d: %q", i, hashes[i])
		}
	}
	// as typed by a person
	typed := " " + strings.ToUpper(strings.ReplaceAll(codes[3], "-", " ")) + "\n"
	if i, ok := UseRecoveryCode(typed, hashes); !ok || i != 3 {
		t.Errorf("typed in capitals and spaces: %d %v", i, ok)
	}
	if i, ok := UseRecoveryCode(codes[9], hashes); !ok || i != 9 {
		t.Errorf("the last: %d %v", i, ok)
	}
	// one character changed
	tampered := []byte(codes[3])
	if tampered[0] == 'a' {
		tampered[0] = 'b'
	} else {
		tampered[0] = 'a'
	}
	for name, in := range map[string]string{
		"tampered":      string(tampered),
		"nothing":       "",
		"hyphens":       "---",
		"cut short":     codes[3][:18],
		"with one more": codes[3] + "a",
		"a hash itself": hashes[3],
		"not base32":    "0000-0000-0000-0000",
		"very long":     strings.Repeat("a", 100000),
	} {
		if i, ok := UseRecoveryCode(in, hashes); ok || i != -1 {
			t.Errorf("%s: %d %v", name, i, ok)
		}
	}
	// used: the app deletes the hash, and the code is nobody's
	left := append(append([]string{}, hashes[:3]...), hashes[4:]...)
	if _, ok := UseRecoveryCode(codes[3], left); ok {
		t.Error("a used code was taken again")
	}
	if _, ok := UseRecoveryCode(codes[3], nil); ok {
		t.Error("a code against no hashes")
	}
	// a stored value that is no hash matches nothing, the empty code least of all
	if _, ok := UseRecoveryCode("", []string{"", HashRecoveryCode("")}); ok {
		t.Error("the empty code matched")
	}
	if c, h, err := NewRecoveryCodes(3); err != nil || len(c) != 3 || len(h) != 3 {
		t.Errorf("three: %d %d %v", len(c), len(h), err)
	}
	if _, _, err := NewRecoveryCodes(MaxRecoveryCodes + 1); !errors.Is(err, ErrOptions) {
		t.Errorf("too many: %v", err)
	}
	if _, _, err := NewRecoveryCodes(-1); !errors.Is(err, ErrOptions) {
		t.Errorf("a negative count: %v", err)
	}
}

func TestURIIsTheKeyURIFormat(t *testing.T) {
	secret := enc("12345678901234567890")
	got, err := URI("Borgo & Co", "ada lovelace@example.org", strings.ToLower(secret)+"==", Options{})
	if err != nil {
		t.Fatal(err)
	}
	want := "otpauth://totp/Borgo%20&%20Co:ada%20lovelace@example.org?secret=" + secret + "&issuer=Borgo%20%26%20Co&algorithm=SHA1&digits=6&period=30"
	if got != want {
		t.Errorf("\n got %s\nwant %s", got, want)
	}
	u, err := url.Parse(got)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if u.Scheme != "otpauth" || u.Host != "totp" || u.Path != "/Borgo & Co:ada lovelace@example.org" || q.Get("issuer") != "Borgo & Co" || q.Get("secret") != secret {
		t.Errorf("read back: %+v %v", u, q)
	}
	got, err = URI("Borgo", "ada", secret, Options{Algorithm: SHA512, Digits: 8, Period: time.Minute})
	if err != nil || !strings.HasSuffix(got, "&algorithm=SHA512&digits=8&period=60") {
		t.Errorf("%s %v", got, err)
	}
	for name, c := range map[string][2]string{
		"no issuer":              {"", "ada"},
		"no account":             {"Borgo", ""},
		"a colon in the issuer":  {"Borgo:Co", "ada"},
		"a colon in the account": {"Borgo", "ada:admin"},
		"a line in the issuer":   {"Borgo\nCo", "ada"},
		"a NUL in the account":   {"Borgo", "ada\x00"},
		"an account of spaces":   {"Borgo", "  "},
		"invalid UTF-8":          {"Borgo", "ada\xff"},
	} {
		if _, err := URI(c[0], c[1], secret, Options{}); !errors.Is(err, ErrLabel) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := URI("Borgo", "ada", "short", Options{}); !errors.Is(err, ErrSecret) {
		t.Errorf("a bad secret: %v", err)
	}
}
