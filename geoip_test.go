package borgo

import (
	"bytes"
	"flag"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

var updateGeoFixture = flag.Bool("update-geoip-fixture", false, "write testdata/geoip/borgo-test-country.mmdb from the test writer")

const geoFixture = "testdata/geoip/borgo-test-country.mmdb"

// the file the e2e run reads is what the writer writes today
func TestTheGeoIPFixtureIsTheWritersOutput(t *testing.T) {
	want := writeTestMmdb(t, 24, 6, 0, fixtureNets())
	if *updateGeoFixture {
		if err := os.MkdirAll(filepath.Dir(geoFixture), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(geoFixture, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(geoFixture)
	if err != nil {
		t.Fatalf("%v (go test -run TestTheGeoIPFixture -update-geoip-fixture writes it)", err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("testdata/geoip/borgo-test-country.mmdb is not what the writer writes: go test -run TestTheGeoIPFixture -update-geoip-fixture")
	}
}

func TestTheReaderFindsTheCountryOfEachNetwork(t *testing.T) {
	cases := map[string]string{
		"127.0.0.1": "SM", "127.255.0.9": "SM", "::1": "SM",
		"203.0.113.9": "IT", "::ffff:203.0.113.9": "IT",
		"198.51.100.200": "US", "192.0.2.1": "EU",
		"2001:db8::5": "DE", "2001:db8:1::5": "FR", "2001:db8:2::5": "DE",
		"10.0.0.1": "", "128.0.0.1": "", "2001:db9::1": "", "::2": "",
	}
	// a value skipped on the way to the country, with a size in each of the
	// three long forms
	nets := append(fixtureNets(), mmdbNet{"100.64.0.0/10", map[string]any{
		"continent": map[string]any{"names": map[string]any{"en": strings.Repeat("e", 300), "it": strings.Repeat("i", 70000), "de": strings.Repeat("d", 40)}},
		"country":   map[string]any{"iso_code": "NL"},
	}})
	cases["100.64.0.1"] = "NL"
	for _, size := range []int{24, 28, 32} {
		// the pads push the later pointers into their two- and three-byte
		// forms, and past 2^24 a 28-bit record's high nibble
		for _, pad := range []int{0, 3000, 600000, 17 << 20} {
			if pad > 1<<20 && size != 28 {
				continue
			}
			db, err := parseMmdb(writeTestMmdb(t, size, 6, pad, nets))
			if err != nil {
				t.Fatalf("record size %d, pad %d: %v", size, pad, err)
			}
			for ip, want := range cases {
				if got := db.country(net.ParseIP(ip)); got != want {
					t.Errorf("record size %d, pad %d: %s is %q, want %q", size, pad, ip, got, want)
				}
			}
		}
	}
	// an IPv4 tree answers IPv4 alone
	db, err := parseMmdb(writeTestMmdb(t, 28, 4, 0, []mmdbNet{{"203.0.113.0/24", countryRecord("IT")}}))
	if err != nil {
		t.Fatal(err)
	}
	if db.country(net.ParseIP("203.0.113.1")) != "IT" || db.country(net.ParseIP("2001:db8::1")) != "" || db.country(net.ParseIP("203.0.114.1")) != "" {
		t.Error("an IPv4 tree answered wrongly")
	}
	// a record without a country, as a network known only by its continent
	db, err = parseMmdb(writeTestMmdb(t, 24, 6, 0, []mmdbNet{{"203.0.113.0/24", map[string]any{"continent": map[string]any{"code": "EU"}}}}))
	if err != nil {
		t.Fatal(err)
	}
	if got := db.country(net.ParseIP("203.0.113.1")); got != "" {
		t.Errorf("a record with no country gave %q", got)
	}
}

func TestTheReaderRefusesWhatIsNotADatabase(t *testing.T) {
	good := writeTestMmdb(t, 24, 6, 0, fixtureNets())
	at := bytes.LastIndex(good, mmdbMetadataMarker)
	swap := func(from, to string) []byte {
		return bytes.Replace(bytes.Clone(good), []byte(from), []byte(to), 1)
	}
	for name, file := range map[string][]byte{
		"empty":                nil,
		"no marker":            good[:at],
		"no metadata":          good[:at+len(mmdbMetadataMarker)],
		"text":                 []byte("country,iso\nItaly,IT\n"),
		"record size 25":       swap("record_size\xa1\x18", "record_size\xa1\x19"),
		"ip version 5":         swap("ip_version\xa1\x06", "ip_version\xa1\x05"),
		"format 3":             swap("binary_format_major_version\xa1\x02", "binary_format_major_version\xa1\x03"),
		"tree past data":       append(bytes.Clone(good[:16]), good[at:]...),
		"metadata scalar":      append([]byte{}, append(append([]byte{}, mmdbMetadataMarker...), 0x41, 'x')...),
		"an ASN database":      swap("Rborgo-test-country", "LGeoLite2-ASN"),
		"no type":              swap("Rborgo-test-country", "@"),
		"a word inside a word": swap("Rborgo-test-country", "Lvelocity-asn"),
	} {
		if _, err := parseMmdb(file); err == nil {
			t.Errorf("%s: read as a database", name)
		}
	}
}

func FuzzMmdb(f *testing.F) {
	f.Add(writeTestMmdb(f, 24, 6, 0, fixtureNets()))
	f.Add(writeTestMmdb(f, 28, 4, 0, []mmdbNet{{"203.0.113.0/24", countryRecord("IT")}}))
	f.Add(writeTestMmdb(f, 32, 6, 300, fixtureNets()))
	f.Fuzz(func(t *testing.T, file []byte) {
		db, err := parseMmdb(file)
		if err != nil {
			return
		}
		for _, ip := range []string{"127.0.0.1", "203.0.113.9", "2001:db8::5", "0.0.0.0", "::", "255.255.255.255"} {
			db.country(net.ParseIP(ip))
		}
	})
}

func writeFixture(t *testing.T, path string, nets []mmdbNet, pad int, at time.Time) {
	t.Helper()
	if err := os.WriteFile(path, writeTestMmdb(t, 24, 6, pad, nets), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// read again when the file changes, in the background of a lookup; a file
// that cannot be read leaves the one before answering
func TestTheDatabaseIsReadAgainWhenTheFileChanges(t *testing.T) {
	buf := captured(t)
	path := filepath.Join(t.TempDir(), "country.mmdb")
	start := time.Now().Add(-time.Hour)
	writeFixture(t, path, []mmdbNet{{"203.0.113.0/24", countryRecord("IT")}}, 0, start)
	g, err := openGeoDB(path)
	if err != nil {
		t.Fatal(err)
	}
	ip := net.ParseIP("203.0.113.9")
	if got := g.country(ip); got != "IT" {
		t.Fatalf("first file: %q", got)
	}

	writeFixture(t, path, []mmdbNet{{"203.0.113.0/24", countryRecord("FR")}}, 0, start.Add(time.Minute))
	if got := g.country(ip); got != "IT" {
		t.Fatalf("read again before the interval passed: %q", got)
	}
	g.nextCheck.Store(0)
	deadline := time.Now().Add(5 * time.Second)
	for g.country(ip) != "FR" {
		if time.Now().After(deadline) {
			t.Fatal("a changed file was never read again")
		}
		time.Sleep(5 * time.Millisecond)
	}

	// a file of another kind is refused like a broken one
	asn := bytes.Replace(writeTestMmdb(t, 24, 6, 0, []mmdbNet{{"203.0.113.0/24", map[string]any{"autonomous_system_number": uint32(64500)}}}), []byte("Rborgo-test-country"), []byte("LGeoLite2-ASN"), 1)
	if err := os.WriteFile(path, asn, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := g.reload(); err == nil || g.country(ip) != "FR" {
		t.Fatalf("an ASN database replaced the country one: %v", err)
	}

	if err := os.WriteFile(path, []byte("half a file"), 0o644); err != nil {
		t.Fatal(err)
	}
	g.refresh()
	g.refresh()
	if err := g.reload(); err == nil {
		t.Fatal("a broken file was read")
	}
	if got := g.country(ip); got != "FR" {
		t.Errorf("a broken file replaced the database: %q", got)
	}
	if n := strings.Count(buf.String(), "could not be read again"); n != 1 {
		t.Errorf("the failure was said %d times, want once: %s", n, buf.String())
	}
	if strings.Contains(buf.String(), "203.0.113") || strings.Contains(buf.String(), "FR") {
		t.Errorf("the log names an address or a country: %s", buf.String())
	}
}

// a chain of maps whose every value points at the next: a few hundred bytes
// that decode to fan^levels values (found by the verifier of this feature)
func metadataBomb(levels, fan int) []byte {
	entry := 4
	mapLen := 1 + fan*entry
	var meta []byte
	for lvl := range levels {
		if lvl == levels-1 {
			meta = append(meta, 0x41, 'z')
			break
		}
		meta = append(meta, byte(mmdbMap<<5|fan))
		next := (lvl + 1) * mapLen
		for k := range fan {
			meta = append(meta, 0x41, byte('a'+k), byte(0x20|(next>>8)&7), byte(next))
		}
	}
	return append(append(make([]byte, 64), mmdbMetadataMarker...), meta...)
}

func TestMetadataThatMultipliesIsRefused(t *testing.T) {
	for _, c := range []struct{ levels, fan int }{{10, 8}, {16, 10}} {
		done := make(chan error, 1)
		go func() { _, err := parseMmdb(metadataBomb(c.levels, c.fan)); done <- err }()
		select {
		case err := <-done:
			if err == nil || !strings.Contains(err.Error(), "too many values") {
				t.Errorf("levels %d fan %d: %v", c.levels, c.fan, err)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("levels %d fan %d: still decoding after 5s", c.levels, c.fan)
		}
	}
}

func TestTheLabelIsReadAWordAtATime(t *testing.T) {
	for kind, want := range map[string]bool{
		"GeoLite2-Country": true, "GEOIP2-COUNTRY": true, "DBIP-Country-Lite": true, "GeoLite2-City": true,
		"DBIP-City-Lite": true, "GeoIP2-Enterprise": true, "DBIP-Location-ISP": true, "borgo-test-country": true,
		"GeoLite2-ASN": false, "GeoIP2-Anonymous-IP": false, "velocity-asn": false, "countryside-asn": false, "": false,
	} {
		if countryKind(kind) != want {
			t.Errorf("%q: %v", kind, !want)
		}
	}
}

// a few hundred kilobytes that a pointer repeats thousands of times, and a
// record of millions of entries: neither is decoded or walked whole
// (found by the verifier of this feature)
func TestLongValuesAreNotMultiplied(t *testing.T) {
	const count, size = 4900, 100000
	at := 4 + count*3
	q := at - 2048
	extra := count - 285
	meta := []byte{30, byte(mmdbArray - 7), byte(extra >> 8), byte(extra)}
	for range count {
		meta = append(meta, 0x28|byte(q>>16)&7, byte(q>>8), byte(q))
	}
	n := size - 65821
	meta = append(meta, 0x5f, byte(n>>16), byte(n>>8), byte(n))
	meta = append(meta, bytes.Repeat([]byte{'s'}, size)...)
	file := append(append(make([]byte, 64), mmdbMetadataMarker...), meta...)
	if _, err := parseMmdb(file); err == nil || !strings.Contains(err.Error(), "too many bytes") {
		t.Errorf("an array of %d pointers at one string of %d bytes: %v", count, size, err)
	}
}

func TestARecordTooLargeToBeACountryIsNotWalked(t *testing.T) {
	names := map[string]any{}
	for i := range mmdbMaxEntries + 1 {
		names[strconv.Itoa(i)] = "x"
	}
	db, err := parseMmdb(writeTestMmdb(t, 24, 6, 0, []mmdbNet{{"203.0.113.0/24", map[string]any{
		"continent": map[string]any{"names": names},
		"country":   map[string]any{"iso_code": "IT"},
	}}}))
	if err != nil {
		t.Fatal(err)
	}
	if got := db.country(net.ParseIP("203.0.113.1")); got != "" {
		t.Errorf("a record with a map of %d entries answered %q", mmdbMaxEntries+1, got)
	}
	// the record itself that large, its country after every other key
	record := map[string]any{"country": map[string]any{"iso_code": "IT"}}
	for i := range mmdbMaxEntries {
		record[strconv.Itoa(i)] = "x"
	}
	if db, err = parseMmdb(writeTestMmdb(t, 24, 6, 0, []mmdbNet{{"203.0.113.0/24", record}})); err != nil {
		t.Fatal(err)
	}
	if got := db.country(net.ParseIP("203.0.113.1")); got != "" {
		t.Errorf("a record of %d entries answered %q", mmdbMaxEntries+1, got)
	}
	// every container under the cap, nested to more values than a lookup
	// walks (found by the verifier's third pass)
	inner := make([]any, 64)
	for i := range inner {
		inner[i] = "x"
	}
	outer := make([]any, 128)
	for i := range outer {
		outer[i] = inner
	}
	nested := map[string]any{"a": outer, "country": map[string]any{"iso_code": "IT"}}
	if db, err = parseMmdb(writeTestMmdb(t, 24, 6, 0, []mmdbNet{{"203.0.113.0/24", nested}})); err != nil {
		t.Fatal(err)
	}
	if got := db.country(net.ParseIP("203.0.113.1")); got != "" {
		t.Errorf("a record of %d nested values answered %q", 128*64, got)
	}
}
