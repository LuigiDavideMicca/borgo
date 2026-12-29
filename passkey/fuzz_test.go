package passkey

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	pt "github.com/LuigiDavideMicca/borgo/v2/passkey/passkeytest"
)

// whatever the bytes, the reader returns: a value and the rest of the
// input, or an error of its own - never a panic, never more than its ceilings
func FuzzCBOR(f *testing.F) {
	for _, s := range []string{
		"00", "1818", "3903e7", "4401020304", "6449455446", "83010203", "a26161016162820203", "f4", "f6",
		"5bffffffffffffffff", "9b7fffffffffffffff", "bb7fffffffffffffff", "9f0102ff", "c000", "fb3ff199999999999a",
		"a2010201 03", "a2616101616102", "1817", strings.Repeat("81", 40) + "00", strings.Repeat("a100", 40) + "00",
		"9904" + "01" + strings.Repeat("00", 1025),
	} {
		f.Add(unhex(f, strings.ReplaceAll(s, " ", "")))
	}
	a := &pt.Authenticator{Origin: origin}
	options, _, _ := config().BeginRegistration(ada, nil)
	r, _ := a.CreateResponse(options)
	f.Add(r.AttestationObject)
	f.Fuzz(func(t *testing.T, in []byte) {
		v, rest, err := decodeCBOR(in)
		if err != nil {
			if !errors.Is(err, errCBOR) {
				t.Fatalf("an error of another kind: %v", err)
			}
			return
		}
		if len(rest) >= len(in) || !bytes.Equal(rest, in[len(in)-len(rest):]) {
			t.Fatalf("the rest is not the end of the input: %d of %d", len(rest), len(in))
		}
		if n, depth := measure(v, 0); n > cborMaxItems || depth > cborMaxDepth {
			t.Fatalf("%d items, %d deep", n, depth)
		}
		// what was read is read the same again from its own bytes alone
		again, left, err := decodeCBOR(in[:len(in)-len(rest)])
		if err != nil || len(left) != 0 || again.kind != v.kind {
			t.Fatalf("read once and not twice: %v", err)
		}
	})
}

func measure(v cborValue, depth int) (items, deepest int) {
	items, deepest = 1, depth
	for _, it := range v.items {
		n, d := measure(it, depth+1)
		items, deepest = items+n, max(deepest, d)
	}
	for _, e := range v.entries {
		for _, it := range []cborValue{e.key, e.value} {
			n, d := measure(it, depth+1)
			items, deepest = items+n, max(deepest, d)
		}
	}
	return items, deepest
}

// an attestation object from a stranger: a credential comes out of it only
// with a key of a kind that is read, and an id within its bounds
func FuzzAttestationObject(f *testing.F) {
	c := config()
	for _, alg := range []int{AlgES256, AlgRS256} {
		a := &pt.Authenticator{Origin: origin, Alg: alg, Before: func(p *pt.Parts) {
			p.Flags |= pt.FlagED
			p.Extensions = pt.Map(pt.Text("credProtect"), pt.Int(2))
		}}
		options, _, _ := c.BeginRegistration(ada, nil)
		r, _ := a.CreateResponse(options)
		f.Add(r.AttestationObject)
		f.Add(r.AttestationObject[:len(r.AttestationObject)/2])
	}
	f.Add(pt.AttestationObject("none", pt.Map(), pt.AuthData("example.com", pt.FlagUP, 0, nil, nil)))
	f.Add(pt.AttestationObject("packed", pt.Map(pt.Text("x5c"), pt.Array(pt.Bytes([]byte{1}))), pt.AuthData("example.com", pt.FlagUP|pt.FlagAT, 0, pt.Attested([16]byte{}, []byte{1}, pt.Map()), nil)))
	f.Fuzz(func(t *testing.T, in []byte) {
		d, err := parseAttestation(in)
		if err != nil {
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("an error of another kind: %v", err)
			}
			return
		}
		if d.key == nil || (d.alg != AlgES256 && d.alg != AlgRS256) || len(d.credID) < 1 || len(d.credID) > 1023 || len(d.aaguid) != 16 || d.flags&flagAT == 0 {
			t.Fatalf("believed: %+v", d)
		}
		// the same bytes, with one more, are not an attestation object
		if _, err := parseAttestation(append(append([]byte{}, in...), 0)); err == nil {
			t.Fatal("bytes after the object were not seen")
		}
	})
}

// the JSON a browser posts, from a stranger: nothing is registered without
// the ceremony's challenge and the app's origin in it
func FuzzFinishRegistration(f *testing.F) {
	c := config()
	a := &pt.Authenticator{Origin: origin}
	options, cer, _ := c.BeginRegistration(ada, nil)
	good, _ := a.Create(options)
	f.Add(good)
	f.Add([]byte(`{"id":"AQID","rawId":"AQID","type":"public-key","response":{"clientDataJSON":"e30","attestationObject":"oA"}}`))
	f.Add([]byte(`{"id":"AQID","type":"public-key","response":{"clientDataJSON":"e30","userHandle":null}}`))
	f.Add([]byte(`null`))
	f.Add([]byte(`[]`))
	f.Fuzz(func(t *testing.T, in []byte) {
		cred, err := c.FinishRegistration(cer, in)
		if err != nil {
			if !errors.Is(err, ErrInvalid) || cred.ID != nil {
				t.Fatalf("%v, with %+v", err, cred)
			}
		} else if _, _, cd, err := readAnswer(in); err != nil || !bytes.Contains(cd, []byte(cer.Challenge)) || !bytes.Contains(cd, []byte(origin)) {
			t.Fatalf("registered without the challenge or the origin: %s", in)
		}
		// the same door, for a sign-in
		if _, _, err := ParseLogin(in); err != nil && !errors.Is(err, ErrInvalid) {
			t.Fatalf("an error of another kind: %v", err)
		}
	})
}

// an assertion from a stranger against a stored credential: only the answer
// the authenticator signed signs in
func FuzzFinishLogin(f *testing.F) {
	c := config()
	a := &pt.Authenticator{Origin: origin, UserVerified: true}
	options, cer, _ := c.BeginRegistration(ada, nil)
	created, _ := a.Create(options)
	stored, err := c.FinishRegistration(cer, created)
	if err != nil {
		f.Fatal(err)
	}
	options, cer, _ = c.BeginLogin(nil)
	r, _ := a.GetResponse(options)
	f.Add(r.AuthenticatorData, r.ClientDataJSON, r.Signature)
	f.Add(r.AuthenticatorData[:37], []byte(`{}`), []byte{0x30, 0})
	f.Fuzz(func(t *testing.T, authData, clientData, sig []byte) {
		try := r
		try.AuthenticatorData, try.ClientDataJSON, try.Signature = authData, clientData, sig
		got, err := c.FinishLogin(cer, stored, try.JSON())
		if err != nil {
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("an error of another kind: %v", err)
			}
			return
		}
		// ECDSA has more than one signature for a message; the message is one
		if !bytes.Equal(authData, r.AuthenticatorData) || !bytes.Equal(clientData, r.ClientDataJSON) || !bytes.Equal(got.CredentialID, stored.ID) {
			t.Fatalf("signed in with what was not signed")
		}
	})
}
