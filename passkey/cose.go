package passkey

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/x509"
	"fmt"
	"math/big"
)

// The signature algorithms a credential may use, by their COSE numbers.
const (
	// ECDSA on P-256 with SHA-256: what nearly every passkey is
	AlgES256 = -7
	// RSASSA-PKCS1-v1_5 with SHA-256: Windows Hello's on older hardware
	AlgRS256 = -257
)

// coseKey reads a COSE_Key (RFC 9052 §7) into a key of the standard library
// and the algorithm it is for. Only the two kinds this package offers an
// authenticator are read: a P-256 point that is on the curve, for ES256, and
// an RSA key of 2048 to 8192 bits, for RS256.
func coseKey(v cborValue) (crypto.PublicKey, int, error) {
	if v.kind != cborMap {
		return nil, 0, refuse("the credential's key is not a map")
	}
	num := func(label int64) (int64, bool) {
		f, ok := v.label(label)
		if !ok {
			return 0, false
		}
		return f.int()
	}
	raw := func(label int64) ([]byte, bool) {
		f, ok := v.label(label)
		return f.b, ok && f.kind == cborBytes
	}
	kty, ok1 := num(1)
	alg, ok2 := num(3)
	if !ok1 || !ok2 {
		return nil, 0, refuse("the credential's key names no type or no algorithm")
	}
	switch {
	case kty == 2 && alg == AlgES256:
		crv, ok := num(-1)
		x, okx := raw(-2)
		y, oky := raw(-3)
		if !ok || !okx || !oky {
			return nil, 0, refuse("an EC2 key with no curve or no point")
		}
		if crv != 1 {
			return nil, 0, unsupported("curve %d: only P-256 is read", crv)
		}
		if len(x) != 32 || len(y) != 32 {
			return nil, 0, refuse("a P-256 coordinate that is not 32 bytes")
		}
		point := append(append([]byte{4}, x...), y...)
		// refuses a point that is not on the curve, and the one at infinity
		pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), point)
		if err != nil {
			return nil, 0, refuse("the point is not on P-256")
		}
		return pub, AlgES256, nil
	case kty == 3 && alg == AlgRS256:
		n, okn := raw(-1)
		e, oke := raw(-2)
		if !okn || !oke || len(n) == 0 || len(e) == 0 || len(e) > 4 || n[0] == 0 || e[0] == 0 {
			return nil, 0, refuse("an RSA key with no modulus or no exponent, or one padded")
		}
		pub := &rsa.PublicKey{N: new(big.Int).SetBytes(n)}
		for _, b := range e {
			pub.E = pub.E<<8 | int(b)
		}
		if err := soundRSA(pub); err != nil {
			return nil, 0, err
		}
		return pub, AlgRS256, nil
	case kty == 2 || kty == 3 || kty == 1:
		return nil, 0, unsupported("key type %d with algorithm %d: only ES256 and RS256 are read", kty, alg)
	}
	return nil, 0, unsupported("key type %d", kty)
}

func soundRSA(pub *rsa.PublicKey) error {
	if bits := pub.N.BitLen(); bits < 2048 || bits > 8192 {
		return unsupported("an RSA key of %d bits: 2048 to 8192 are taken", bits)
	}
	if pub.E < 3 || pub.E&1 == 0 || pub.E > 1<<31-1 || pub.N.Bit(0) == 0 {
		return refuse("an RSA key no signature can be checked with")
	}
	return nil
}

// storedKey reads back what Credential.PublicKey holds, and refuses a key
// that is not of the kind alg names: what is in the app's table is checked
// like anything else that is read
func storedKey(der []byte, alg int) (crypto.PublicKey, error) {
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, fmt.Errorf("passkey: the stored public key cannot be read: %w", err)
	}
	switch k := pub.(type) {
	case *ecdsa.PublicKey:
		if alg == AlgES256 && k.Curve == elliptic.P256() {
			return k, nil
		}
	case *rsa.PublicKey:
		if alg == AlgRS256 && soundRSA(k) == nil {
			return k, nil
		}
	}
	return nil, fmt.Errorf("passkey: the stored public key is not one of algorithm %d", alg)
}
