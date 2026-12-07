package borgo

import (
	"bytes"
	"encoding/binary"
	"net"
	"sort"
	"testing"
)

// A MaxMind DB writer for the tests, written from the published format and
// not from geoip.go: a reader checked against its own writer's mistakes
// would agree with them. Every string written a second time is written as a
// pointer to the first, and pad puts a string of that many bytes at the
// head of the data section so the later pointers need wider encodings.

type mmdbNet struct {
	cidr string
	data map[string]any
}

type mmdbChild struct {
	kind int // 0 empty, 1 node, 2 data
	v    int
}

type mmdbWriter struct {
	nodes   [][2]mmdbChild
	data    bytes.Buffer
	strings map[string]int
}

func writeTestMmdb(t testing.TB, recordSize, ipVersion, pad int, nets []mmdbNet) []byte {
	t.Helper()
	w := &mmdbWriter{nodes: [][2]mmdbChild{{}}, strings: map[string]int{}}
	if pad > 0 {
		w.encode(string(bytes.Repeat([]byte{'p'}, pad)), true)
	}
	for _, n := range nets {
		_, network, err := net.ParseCIDR(n.cidr)
		if err != nil {
			t.Fatal(err)
		}
		ones, _ := network.Mask.Size()
		bits := []byte(network.IP.To16())
		if v4 := network.IP.To4(); v4 != nil {
			if ipVersion == 4 {
				bits = v4
			} else {
				ones += 96
				bits = append(make([]byte, 12), v4...)
			}
		} else if ipVersion == 4 {
			t.Fatalf("%s in an IPv4 tree", n.cidr)
		}
		w.insert(bits, ones, w.encode(n.data, true))
	}
	count := len(w.nodes)
	value := func(c mmdbChild) uint32 {
		switch c.kind {
		case 1:
			return uint32(c.v)
		case 2:
			return uint32(count + 16 + c.v)
		}
		return uint32(count)
	}
	var out bytes.Buffer
	for _, node := range w.nodes {
		l, r := value(node[0]), value(node[1])
		switch recordSize {
		case 24:
			out.Write([]byte{byte(l >> 16), byte(l >> 8), byte(l), byte(r >> 16), byte(r >> 8), byte(r)})
		case 28:
			out.Write([]byte{byte(l >> 16), byte(l >> 8), byte(l), byte(l>>24)<<4 | byte(r>>24)&0x0F, byte(r >> 16), byte(r >> 8), byte(r)})
		case 32:
			binary.Write(&out, binary.BigEndian, [2]uint32{l, r})
		}
	}
	out.Write(make([]byte, 16))
	out.Write(w.data.Bytes())
	out.Write(mmdbMetadataMarker)
	meta := &mmdbWriter{strings: map[string]int{}}
	meta.encode(map[string]any{
		"binary_format_major_version": uint16(2),
		"binary_format_minor_version": uint16(0),
		"build_epoch":                 uint64(1700000000),
		"database_type":               "borgo-test-country",
		"description":                 map[string]any{"en": "test networks only"},
		"ip_version":                  uint16(ipVersion),
		"languages":                   []any{"en"},
		"node_count":                  uint32(count),
		"record_size":                 uint16(recordSize),
	}, false)
	out.Write(meta.data.Bytes())
	return out.Bytes()
}

func (w *mmdbWriter) insert(bits []byte, prefix, offset int) {
	node := 0
	for i := range prefix {
		bit := int(bits[i/8]>>(7-i%8)) & 1
		if i == prefix-1 {
			w.nodes[node][bit] = mmdbChild{kind: 2, v: offset}
			return
		}
		child := w.nodes[node][bit]
		if child.kind != 1 {
			// a wider network already here keeps its answer on both sides
			w.nodes = append(w.nodes, [2]mmdbChild{child, child})
			child = mmdbChild{kind: 1, v: len(w.nodes) - 1}
			w.nodes[node][bit] = child
		}
		node = child.v
	}
}

func (w *mmdbWriter) control(typ, size int) {
	var ctrl byte
	ext := -1
	if typ > 7 {
		ext = typ - 7
	} else {
		ctrl = byte(typ) << 5
	}
	var extra []byte
	switch {
	case size < 29:
		ctrl |= byte(size)
	case size < 285:
		ctrl |= 29
		extra = []byte{byte(size - 29)}
	case size < 65821:
		ctrl |= 30
		n := size - 285
		extra = []byte{byte(n >> 8), byte(n)}
	default:
		ctrl |= 31
		n := size - 65821
		extra = []byte{byte(n >> 16), byte(n >> 8), byte(n)}
	}
	w.data.WriteByte(ctrl)
	if ext >= 0 {
		w.data.WriteByte(byte(ext))
	}
	w.data.Write(extra)
}

func (w *mmdbWriter) pointer(p int) {
	switch {
	case p < 2048:
		w.data.Write([]byte{0x20 | byte(p>>8)&7, byte(p)})
	case p < 2048+1<<19:
		q := p - 2048
		w.data.Write([]byte{0x28 | byte(q>>16)&7, byte(q >> 8), byte(q)})
	case p < 526336+1<<27:
		q := p - 526336
		w.data.Write([]byte{0x30 | byte(q>>24)&7, byte(q >> 16), byte(q >> 8), byte(q)})
	default:
		w.data.WriteByte(0x38)
		binary.Write(&w.data, binary.BigEndian, uint32(p))
	}
}

func (w *mmdbWriter) encode(v any, share bool) int {
	at := w.data.Len()
	switch v := v.(type) {
	case string:
		if p, ok := w.strings[v]; ok && share {
			w.pointer(p)
			return at
		}
		w.strings[v] = at
		w.control(mmdbString, len(v))
		w.data.WriteString(v)
	case uint16, uint32, uint64:
		var n uint64
		typ := mmdbUint16
		switch v := v.(type) {
		case uint16:
			n = uint64(v)
		case uint32:
			n, typ = uint64(v), mmdbUint32
		case uint64:
			n, typ = v, mmdbUint64
		}
		var b []byte
		for ; n > 0; n >>= 8 {
			b = append([]byte{byte(n)}, b...)
		}
		w.control(typ, len(b))
		w.data.Write(b)
	case []any:
		w.control(mmdbArray, len(v))
		for _, item := range v {
			w.encode(item, share)
		}
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		w.control(mmdbMap, len(v))
		for _, k := range keys {
			w.encode(k, share)
			w.encode(v[k], share)
		}
	default:
		panic("the test writer has no encoding for this value")
	}
	return at
}

// a record shaped like GeoLite2-Country's and DB-IP Lite's
func countryRecord(iso string) map[string]any {
	return map[string]any{
		"continent":          map[string]any{"code": "EU", "names": map[string]any{"en": "Europe"}},
		"country":            map[string]any{"iso_code": iso, "names": map[string]any{"en": "Country " + iso}},
		"registered_country": map[string]any{"iso_code": iso},
	}
}

// the database the e2e run and the documentation's example share:
// documentation and loopback ranges only
func fixtureNets() []mmdbNet {
	return []mmdbNet{
		{"127.0.0.0/8", countryRecord("SM")},
		{"::1/128", countryRecord("SM")},
		{"203.0.113.0/24", countryRecord("IT")},
		{"198.51.100.0/24", countryRecord("US")},
		{"192.0.2.0/24", countryRecord("EU")},
		{"2001:db8::/32", countryRecord("DE")},
		{"2001:db8:1::/48", countryRecord("FR")},
	}
}
