package totp

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"strings"
)

// MaxRecoveryCodes is the most NewRecoveryCodes makes at once.
const MaxRecoveryCodes = 100

// ten random bytes: 80 bits, sixteen characters of base32
const recoveryBytes = 10

// NewRecoveryCodes makes n codes for a person to keep somewhere that is not
// the phone, each good once in place of a code: ten of them when n is 0.
// codes is what the person is shown, once, now: sixteen letters and digits
// in four groups, abcd-efgh-ijkl-mnop. hashes is what the app stores, in
// the same order, and all it stores.
//
// A code is 80 random bits, and its hash is one SHA-256 of it. A password
// wants a slow hash because people choose passwords an attacker can guess;
// nobody guesses 80 random bits, at any speed, so a slow hash here would
// cost every check a tenth of a second and buy nothing.
//
// Making new codes replaces the old ones: store the new hashes over them.
func NewRecoveryCodes(n int) (codes, hashes []string, err error) {
	if n == 0 {
		n = 10
	}
	if n < 0 || n > MaxRecoveryCodes {
		return nil, nil, fmt.Errorf("%w: %d recovery codes, and it makes 1 to %d", ErrOptions, n, MaxRecoveryCodes)
	}
	raw := make([]byte, recoveryBytes)
	for range n {
		if _, err := rand.Read(raw); err != nil {
			return nil, nil, err
		}
		plain := b32.EncodeToString(raw)
		hashes = append(hashes, hashRecovery(plain))
		low := strings.ToLower(plain)
		codes = append(codes, low[0:4]+"-"+low[4:8]+"-"+low[8:12]+"-"+low[12:16])
	}
	return codes, hashes, nil
}

// normalRecovery is a recovery code as it is hashed: its sixteen characters
// in capitals, without the hyphens, spaces and new lines a person types or
// pastes. False for anything that is not sixteen characters of base32
func normalRecovery(code string) (string, bool) {
	if len(code) > 64 {
		return "", false
	}
	out := make([]byte, 0, 16)
	for i := 0; i < len(code); i++ {
		c := code[i]
		switch {
		case c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '-':
			continue
		case c >= 'a' && c <= 'z':
			c = c - 'a' + 'A'
		}
		if !(c >= 'A' && c <= 'Z') && !(c >= '2' && c <= '7') {
			return "", false
		}
		out = append(out, c)
	}
	if len(out) != 16 {
		return "", false
	}
	return string(out), true
}

func hashRecovery(normal string) string {
	sum := sha256.Sum256([]byte("borgo totp recovery code\x00" + normal))
	return hex.EncodeToString(sum[:])
}

// HashRecoveryCode is the hash NewRecoveryCodes stores for a code, however
// the code is typed; "" for what is not a recovery code at all.
func HashRecoveryCode(code string) string {
	normal, ok := normalRecovery(code)
	if !ok {
		return ""
	}
	return hashRecovery(normal)
}

// UseRecoveryCode says which of the stored hashes is the typed code's, or
// -1 and false. Every hash is compared, in constant time, whichever one
// matches.
//
// It changes nothing, having nothing to change: the code is good once only
// because the app deletes hashes[index] before it signs the person in, in
// one statement that says whether it deleted - delete … where user and
// hash, and one row gone - so that two requests with one code do not both
// pass.
func UseRecoveryCode(code string, hashes []string) (index int, ok bool) {
	normal, good := normalRecovery(code)
	// hashed all the same, so that what is not a code takes as long to refuse
	typed := []byte(hashRecovery(normal))
	index = -1
	for i, h := range hashes {
		if subtle.ConstantTimeCompare(typed, []byte(h)) == 1 && good && index == -1 {
			index = i
		}
	}
	return index, index != -1
}
