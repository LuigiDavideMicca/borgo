package passkey

import (
	"bytes"
	"encoding/hex"
	"errors"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/passkey/passkeytest"
)

func unhex(t testing.TB, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// RFC 8949, appendix A: the examples of the kinds an authenticator writes
func TestCBORReadsTheRFCsExamples(t *testing.T) {
	ints := map[string]int64{
		"00": 0, "01": 1, "0a": 10, "17": 23, "1818": 24, "1819": 25, "1864": 100, "1903e8": 1000,
		"1a000f4240": 1000000, "1b000000e8d4a51000": 1000000000000,
		"20": -1, "29": -10, "3863": -100, "3903e7": -1000,
	}
	for in, want := range ints {
		v, rest, err := decodeCBOR(unhex(t, in))
		got, ok := v.int()
		if err != nil || len(rest) != 0 || !ok || got != want {
			t.Errorf("%s: %d %v %v, want %d", in, got, ok, err, want)
		}
	}
	// 18446744073709551615 and -18446744073709551616 are read, and fit no int64
	for _, in := range []string{"1bffffffffffffffff", "3bffffffffffffffff"} {
		v, _, err := decodeCBOR(unhex(t, in))
		if _, ok := v.int(); err != nil || ok || v.n != 1<<64-1 {
			t.Errorf("%s: %+v %v", in, v, err)
		}
	}
	strs := map[string]string{"40": "", "4401020304": "\x01\x02\x03\x04", "60": "", "6161": "a", "6449455446": "IETF", "62c3bc": "ü", "63e6b0b4": "水", "64f0908591": "𐅑"}
	for in, want := range strs {
		v, _, err := decodeCBOR(unhex(t, in))
		if err != nil || string(v.b) != want || (v.kind != cborBytes && v.kind != cborText) {
			t.Errorf("%s: %q %v", in, v.b, err)
		}
	}
	for in, want := range map[string]cborValue{"f4": {kind: cborBool}, "f5": {kind: cborBool, t: true}, "f6": {kind: cborNull}} {
		v, _, err := decodeCBOR(unhex(t, in))
		if err != nil || v.kind != want.kind || v.t != want.t {
			t.Errorf("%s: %+v %v", in, v, err)
		}
	}
	// [], [1, 2, 3], [1, [2, 3], [4, 5]], and the 25 numbers
	for in, n := range map[string]int{"80": 0, "83010203": 3, "8301820203820405": 3, "98190102030405060708090a0b0c0d0e0f101112131415161718181819": 25} {
		v, rest, err := decodeCBOR(unhex(t, in))
		if err != nil || v.kind != cborArray || len(v.items) != n || len(rest) != 0 {
			t.Errorf("%s: %+v %v", in, v, err)
		}
	}
	// {}, {1: 2, 3: 4}, {"a": 1, "b": [2, 3]}, {"a": "A", ... "e": "E"}
	v, _, err := decodeCBOR(unhex(t, "a201020304"))
	two, _ := v.label(1)
	four, _ := v.label(3)
	if err != nil || two.n != 2 || four.n != 4 {
		t.Errorf("{1: 2, 3: 4}: %+v %v", v, err)
	}
	v, _, err = decodeCBOR(unhex(t, "a26161016162820203"))
	a, _ := v.field("a")
	b, okb := v.field("b")
	if _, none := v.field("c"); err != nil || a.n != 1 || !okb || len(b.items) != 2 || none {
		t.Errorf(`{"a": 1, "b": [2, 3]}: %+v %v`, v, err)
	}
	if v, _, err := decodeCBOR(unhex(t, "a56161614161626142616361436164614461656145")); err != nil || len(v.entries) != 5 {
		t.Errorf("five pairs: %+v %v", v, err)
	}
	if v, _, err := decodeCBOR(unhex(t, "a0")); err != nil || v.kind != cborMap || len(v.entries) != 0 {
		t.Errorf("{}: %+v %v", v, err)
	}
}

func TestCBORSaysWhatFollowsTheItem(t *testing.T) {
	v, rest, err := decodeCBOR(unhex(t, "83010203a0ff"))
	if err != nil || len(v.items) != 3 || !bytes.Equal(rest, []byte{0xa0, 0xff}) {
		t.Fatalf("%+v %x %v", v, rest, err)
	}
}

func TestCBORRefusesWhatNoAuthenticatorWrites(t *testing.T) {
	deep := strings.Repeat("81", cborMaxDepth+1) + "00"
	wide := "9904" + "01" + strings.Repeat("00", 1025) // 1025 items
	for what, in := range map[string]string{
		"nothing":                        "",
		"a head cut short":               "19ff",
		"a string longer than the input": "5a7fffffff00",
		"a string of 2^64-1 bytes":       "5bffffffffffffffff",
		"an array longer than the input": "9b7fffffffffffffff",
		"a map longer than the input":    "bb7fffffffffffffff0000",
		"a map of 2 pairs in 3 bytes":    "a2000000",
		"an indefinite byte string":      "5f42010243030405ff",
		"an indefinite array":            "9f0102ff",
		"an indefinite map":              "bf61610161629f0203ffff",
		"a break alone":                  "ff",
		"a tag":                          "c074323031332d30332d32315432303a30343a30305a",
		"a half float":                   "f93c00",
		"a float":                        "fa47c35000",
		"a double":                       "fb3ff199999999999a",
		"undefined":                      "f7",
		"simple(16)":                     "f0",
		"simple(255)":                    "f8ff",
		"a reserved head":                "1c",
		"24 in two bytes":                "1817",
		"255 in three bytes":             "1900ff",
		"65535 in five bytes":            "1a0000ffff",
		"2^32-1 in nine bytes":           "1b00000000ffffffff",
		"a length written long":          "580101",
		"a text that is not UTF-8":       "62c328",
		"a key twice":                    "a2010201 03",
		"a text key twice":               "a2616101616102",
		"a key that is a byte string":    "a1410101",
		"a key that is an array":         "a1800001",
		"a map whose value is missing":   "a101",
		"nesting past the ceiling":       deep,
		"more items than the ceiling":    wide,
		"an array whose item is refused": "81f7",
		"a map whose value is refused":   "a101c000",
		"a map whose key is refused":     "a1f93c0000",
		"an array that ends early":       "820100"[:4],
		"a negative written long":        "3800",
	} {
		in = strings.ReplaceAll(in, " ", "")
		v, _, err := decodeCBOR(unhex(t, in))
		if err == nil || !errors.Is(err, errCBOR) {
			t.Errorf("%s (%s) was read: %+v", what, in, v)
		}
	}
	// at the ceiling, not past it
	if _, _, err := decodeCBOR(unhex(t, strings.Repeat("81", cborMaxDepth)+"00")); err != nil {
		t.Errorf("nesting at the ceiling: %v", err)
	}
}

// the reader and the test authenticator's writer agree
func TestCBORReadsWhatTheTestAuthenticatorWrites(t *testing.T) {
	in := passkeytest.Map(
		passkeytest.Text("fmt"), passkeytest.Text("none"),
		passkeytest.Int(-257), passkeytest.Bytes(bytes.Repeat([]byte{7}, 300)),
		passkeytest.Int(70000), passkeytest.Array(passkeytest.Int(-1), passkeytest.Int(1<<40)),
	)
	v, rest, err := decodeCBOR(in)
	if err != nil || len(rest) != 0 {
		t.Fatal(err)
	}
	f, _ := v.field("fmt")
	b, _ := v.label(-257)
	arr, _ := v.label(70000)
	if string(f.b) != "none" || len(b.b) != 300 || len(arr.items) != 2 || arr.items[1].n != 1<<40 {
		t.Fatalf("%+v", v)
	}
}
