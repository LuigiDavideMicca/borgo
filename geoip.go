package borgo

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// A reader of MaxMind DB files (the .mmdb format of GeoLite2 and DB-IP Lite),
// as much of it as a country lookup needs: the search tree, and the path
// country.iso_code through the data section. The format is published at
// https://maxmind.github.io/MaxMind-DB/. The file is read whole into memory at
// boot and read again when it changes; borgo never downloads one.

var mmdbMetadataMarker = []byte("\xAB\xCD\xEFMaxMind.com")

const (
	mmdbMetadataWindow = 128 << 10
	// how deep a value may nest before the file is called malformed: a
	// country record is three levels deep
	mmdbMaxDepth = 32
	// what the metadata may decode to: a pointer may name a value already
	// decoded, so a few hundred bytes can describe millions of values, or
	// one long string thousands of times
	mmdbMetadataValues = 10000
	mmdbMetadataBytes  = 1 << 20
	// the most entries a map or an array of a record may have: a country
	// record's largest is a map of names, a dozen languages
	mmdbMaxEntries = 4096
	// the values one lookup may walk past on its way to the country, nested
	// ones included: a real record is a few hundred
	mmdbLookupSteps = 4096
)

type mmdbBudget struct{ values, bytes int }

const (
	mmdbPointer   = 1
	mmdbString    = 2
	mmdbDouble    = 3
	mmdbBytes     = 4
	mmdbUint16    = 5
	mmdbUint32    = 6
	mmdbMap       = 7
	mmdbInt32     = 8
	mmdbUint64    = 9
	mmdbUint128   = 10
	mmdbArray     = 11
	mmdbContainer = 12
	mmdbEnd       = 13
	mmdbBool      = 14
	mmdbFloat     = 15
)

var errMmdbMalformed = errors.New("malformed MaxMind DB data")

type mmdb struct {
	tree       []byte
	data       []byte
	nodeCount  uint32
	recordSize int
	ipVersion  int
	// the node an IPv4 address starts from in an IPv6 tree: after 96 zero bits
	ipv4Start uint32
	kind      string
}

func parseMmdb(file []byte) (*mmdb, error) {
	from := max(len(file)-mmdbMetadataWindow, 0)
	at := bytes.LastIndex(file[from:], mmdbMetadataMarker)
	if at < 0 {
		return nil, errors.New("not a MaxMind DB file: no metadata marker")
	}
	markerAt := from + at
	meta := file[markerAt+len(mmdbMetadataMarker):]
	value, _, err := mmdbDecode(meta, 0, 0, &mmdbBudget{mmdbMetadataValues, mmdbMetadataBytes})
	if err != nil {
		return nil, fmt.Errorf("metadata: %w", err)
	}
	m, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New("metadata is not a map")
	}
	major, _ := m["binary_format_major_version"].(uint64)
	if major != 2 {
		return nil, fmt.Errorf("binary format %d, want 2", major)
	}
	nodes, _ := m["node_count"].(uint64)
	recordSize, _ := m["record_size"].(uint64)
	ipVersion, _ := m["ip_version"].(uint64)
	kind, _ := m["database_type"].(string)
	if recordSize != 24 && recordSize != 28 && recordSize != 32 {
		return nil, fmt.Errorf("record size %d, want 24, 28 or 32", recordSize)
	}
	if ipVersion != 4 && ipVersion != 6 {
		return nil, fmt.Errorf("ip version %d, want 4 or 6", ipVersion)
	}
	// an ASN or an anonymous-IP file opens like a country one and answers
	// nothing: refused, or a wrong download turns the country off unsaid
	if !countryKind(kind) {
		return nil, fmt.Errorf("database type %q has no country in it (want a Country, City or Enterprise database)", kind)
	}
	if nodes == 0 || nodes >= 1<<32 {
		return nil, fmt.Errorf("node count %d", nodes)
	}
	treeSize := nodes * recordSize * 2 / 8
	if treeSize+16 > uint64(markerAt) {
		return nil, errors.New("the search tree runs past the data section")
	}
	db := &mmdb{
		tree:       file[:treeSize],
		data:       file[treeSize+16 : markerAt],
		nodeCount:  uint32(nodes),
		recordSize: int(recordSize),
		ipVersion:  int(ipVersion),
		kind:       kind,
	}
	if db.ipVersion == 6 {
		node := uint32(0)
		for i := 0; i < 96 && node < db.nodeCount; i++ {
			node = db.record(node, 0)
		}
		db.ipv4Start = node
	}
	return db, nil
}

// countryKind reads the database's own label, a word at a time: GeoLite2-
// Country, DBIP-City-Lite, GeoIP2-Enterprise, DBIP-Location-ISP. A file
// labelled one of them that holds no country still answers ""
func countryKind(kind string) bool {
	for _, word := range strings.FieldsFunc(strings.ToLower(kind), func(r rune) bool { return r == '-' || r == '_' || r == ' ' || r == '.' }) {
		switch word {
		case "country", "city", "enterprise", "location":
			return true
		}
	}
	return false
}

func (db *mmdb) record(node uint32, bit int) uint32 {
	n := int(node)
	switch db.recordSize {
	case 24:
		b := db.tree[n*6+bit*3:]
		return uint32(b[0])<<16 | uint32(b[1])<<8 | uint32(b[2])
	case 28:
		b := db.tree[n*7:]
		if bit == 0 {
			return uint32(b[3]&0xF0)<<20 | uint32(b[0])<<16 | uint32(b[1])<<8 | uint32(b[2])
		}
		return uint32(b[3]&0x0F)<<24 | uint32(b[4])<<16 | uint32(b[5])<<8 | uint32(b[6])
	default:
		return binary.BigEndian.Uint32(db.tree[n*8+bit*4:])
	}
}

// country is the country.iso_code of the network ip is in, as the file
// writes it, or "" when the file has no answer.
func (db *mmdb) country(ip net.IP) string {
	node := uint32(0)
	bits := ip.To16()
	if v4 := ip.To4(); v4 != nil {
		bits = v4
		if db.ipVersion == 6 {
			node = db.ipv4Start
		}
	} else if db.ipVersion == 4 || bits == nil {
		return ""
	}
	for i := 0; i < len(bits)*8 && node < db.nodeCount; i++ {
		node = db.record(node, int(bits[i/8]>>(7-i%8)&1))
	}
	if node <= db.nodeCount {
		return ""
	}
	offset := int(node) - int(db.nodeCount) - 16
	iso, err := db.path(offset, "country", "iso_code")
	if err != nil {
		return ""
	}
	return iso
}

// path follows map keys from the value at offset to a string.
func (db *mmdb) path(offset int, keys ...string) (string, error) {
	steps := mmdbLookupSteps
	for _, key := range keys {
		found := false
		var err error
		offset, err = db.resolve(offset)
		if err != nil {
			return "", err
		}
		typ, size, next, err := mmdbControl(db.data, offset)
		if err != nil || typ != mmdbMap || size > mmdbMaxEntries {
			return "", errMmdbMalformed
		}
		offset = next
		for i := 0; i < size; i++ {
			k, err := db.resolve(offset)
			if err != nil {
				return "", err
			}
			name, _, err := mmdbStringAt(db.data, k)
			if err != nil {
				return "", err
			}
			if offset, err = mmdbSkip(db.data, offset, 0, &steps); err != nil {
				return "", err
			}
			if name == key {
				found = true
				break
			}
			if offset, err = mmdbSkip(db.data, offset, 0, &steps); err != nil {
				return "", err
			}
		}
		if !found {
			return "", nil
		}
	}
	offset, err := db.resolve(offset)
	if err != nil {
		return "", err
	}
	s, _, err := mmdbStringAt(db.data, offset)
	return s, err
}

// resolve follows a pointer at offset, once: the format forbids a pointer
// to a pointer.
func (db *mmdb) resolve(offset int) (int, error) {
	if offset < 0 || offset >= len(db.data) {
		return 0, errMmdbMalformed
	}
	if db.data[offset]>>5 != mmdbPointer {
		return offset, nil
	}
	target, _, err := mmdbPointerAt(db.data, offset)
	if err != nil || target >= len(db.data) || db.data[target]>>5 == mmdbPointer {
		return 0, errMmdbMalformed
	}
	return target, nil
}

func mmdbPointerAt(data []byte, offset int) (target, next int, err error) {
	ctrl := data[offset]
	size := int(ctrl>>3) & 3
	v := int(ctrl & 7)
	need := size + 1
	if offset+1+need > len(data) {
		return 0, 0, errMmdbMalformed
	}
	b := data[offset+1 : offset+1+need]
	switch size {
	case 0:
		target = v<<8 | int(b[0])
	case 1:
		target = (v<<16 | int(b[0])<<8 | int(b[1])) + 2048
	case 2:
		target = (v<<24 | int(b[0])<<16 | int(b[1])<<8 | int(b[2])) + 526336
	default:
		target = int(binary.BigEndian.Uint32(b))
	}
	return target, offset + 1 + need, nil
}

// mmdbControl reads the control byte at offset: the type, the size, and
// where the payload starts. Not for pointers, whose size bits mean something
// else.
func mmdbControl(data []byte, offset int) (typ, size, next int, err error) {
	if offset < 0 || offset >= len(data) {
		return 0, 0, 0, errMmdbMalformed
	}
	ctrl := data[offset]
	next = offset + 1
	typ = int(ctrl >> 5)
	if typ == 0 {
		if next >= len(data) {
			return 0, 0, 0, errMmdbMalformed
		}
		typ = 7 + int(data[next])
		next++
		if typ < 8 {
			return 0, 0, 0, errMmdbMalformed
		}
	}
	size = int(ctrl & 0x1f)
	if size >= 29 {
		extra := size - 28
		if next+extra > len(data) {
			return 0, 0, 0, errMmdbMalformed
		}
		n := 0
		for _, b := range data[next : next+extra] {
			n = n<<8 | int(b)
		}
		next += extra
		size = []int{29, 285, 65821}[extra-1] + n
	}
	return typ, size, next, nil
}

func mmdbStringAt(data []byte, offset int) (string, int, error) {
	typ, size, next, err := mmdbControl(data, offset)
	if err != nil || typ != mmdbString || next+size > len(data) {
		return "", 0, errMmdbMalformed
	}
	return string(data[next : next+size]), next + size, nil
}

// mmdbSkip is where the value at offset ends; a pointer ends after itself.
func mmdbSkip(data []byte, offset, depth int, steps *int) (int, error) {
	if *steps--; *steps < 0 || depth > mmdbMaxDepth || offset < 0 || offset >= len(data) {
		return 0, errMmdbMalformed
	}
	if data[offset]>>5 == mmdbPointer {
		_, next, err := mmdbPointerAt(data, offset)
		return next, err
	}
	typ, size, next, err := mmdbControl(data, offset)
	if err != nil {
		return 0, err
	}
	switch typ {
	case mmdbMap, mmdbArray:
		if size > mmdbMaxEntries {
			return 0, errMmdbMalformed
		}
		count := size
		if typ == mmdbMap {
			count *= 2
		}
		for range count {
			if next, err = mmdbSkip(data, next, depth+1, steps); err != nil {
				return 0, err
			}
		}
		return next, nil
	case mmdbBool:
		return next, nil
	case mmdbContainer, mmdbEnd:
		return 0, errMmdbMalformed
	}
	if next+size > len(data) {
		return 0, errMmdbMalformed
	}
	return next + size, nil
}

// mmdbDecode is the whole value at offset, for the metadata: maps, arrays,
// strings, unsigned integers as uint64 and booleans; anything else is kept
// as its bytes.
func mmdbDecode(data []byte, offset, depth int, budget *mmdbBudget) (any, int, error) {
	if budget.values--; budget.values < 0 {
		return nil, 0, errors.New("metadata decodes to too many values")
	}
	if depth > mmdbMaxDepth || offset < 0 || offset >= len(data) {
		return nil, 0, errMmdbMalformed
	}
	if data[offset]>>5 == mmdbPointer {
		target, next, err := mmdbPointerAt(data, offset)
		if err != nil || target >= len(data) || data[target]>>5 == mmdbPointer {
			return nil, 0, errMmdbMalformed
		}
		value, _, err := mmdbDecode(data, target, depth+1, budget)
		return value, next, err
	}
	typ, size, next, err := mmdbControl(data, offset)
	if err != nil {
		return nil, 0, err
	}
	switch typ {
	case mmdbMap:
		if size > len(data)-next {
			return nil, 0, errMmdbMalformed
		}
		m := make(map[string]any, size)
		for range size {
			key, after, err := mmdbDecode(data, next, depth+1, budget)
			if err != nil {
				return nil, 0, err
			}
			name, ok := key.(string)
			if !ok {
				return nil, 0, errMmdbMalformed
			}
			if m[name], next, err = mmdbDecode(data, after, depth+1, budget); err != nil {
				return nil, 0, err
			}
		}
		return m, next, nil
	case mmdbArray:
		if size > len(data)-next {
			return nil, 0, errMmdbMalformed
		}
		list := make([]any, 0, size)
		for range size {
			var item any
			if item, next, err = mmdbDecode(data, next, depth+1, budget); err != nil {
				return nil, 0, err
			}
			list = append(list, item)
		}
		return list, next, nil
	case mmdbBool:
		return size != 0, next, nil
	case mmdbContainer, mmdbEnd:
		return nil, 0, errMmdbMalformed
	}
	if next+size > len(data) {
		return nil, 0, errMmdbMalformed
	}
	payload := data[next : next+size]
	if budget.bytes -= size; budget.bytes < 0 {
		return nil, 0, errors.New("metadata decodes to too many bytes")
	}
	switch typ {
	case mmdbString:
		return string(payload), next + size, nil
	case mmdbUint16, mmdbUint32, mmdbUint64:
		if size > 8 {
			return nil, 0, errMmdbMalformed
		}
		var n uint64
		for _, b := range payload {
			n = n<<8 | uint64(b)
		}
		return n, next + size, nil
	}
	return append([]byte(nil), payload...), next + size, nil
}

// geoDB is BORGO_GEOIP_DB as it is now: read at boot, and read again when the
// file's size or time changes, checked at most every geoCheckEvery. A file
// that cannot be read the second time leaves the previous one answering.
type geoDB struct {
	path      string
	every     time.Duration
	current   atomic.Pointer[mmdb]
	nextCheck atomic.Int64
	mu        sync.Mutex
	size      int64
	modified  time.Time
	refused   string
}

const geoCheckEvery = 30 * time.Second

func openGeoDB(path string) (*geoDB, error) {
	g := &geoDB{path: path, every: geoCheckEvery}
	if err := g.reload(); err != nil {
		return nil, err
	}
	g.nextCheck.Store(time.Now().Add(g.every).UnixNano())
	return g, nil
}

// reload reads the file again if it changed; an error leaves what was loaded.
func (g *geoDB) reload() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	info, err := os.Stat(g.path)
	if err != nil {
		return err
	}
	if g.current.Load() != nil && info.Size() == g.size && info.ModTime().Equal(g.modified) {
		return nil
	}
	file, err := os.ReadFile(g.path)
	if err != nil {
		return err
	}
	db, err := parseMmdb(file)
	if err != nil {
		return err
	}
	g.current.Store(db)
	g.size, g.modified, g.refused = info.Size(), info.ModTime(), ""
	return nil
}

// check reloads in the background when the interval has passed; said once
// per failure, never with an address or a country.
func (g *geoDB) check(now time.Time) {
	at := g.nextCheck.Load()
	if now.UnixNano() < at || !g.nextCheck.CompareAndSwap(at, now.Add(g.every).UnixNano()) {
		return
	}
	go g.refresh()
}

func (g *geoDB) refresh() {
	err := g.reload()
	if err == nil {
		return
	}
	g.mu.Lock()
	said := g.refused == err.Error()
	g.refused = err.Error()
	g.mu.Unlock()
	if !said {
		log.Printf("borgo: BORGO_GEOIP_DB: %s could not be read again (%v); the database read before stays in use", g.path, err)
	}
}

func (g *geoDB) country(ip net.IP) string {
	g.check(time.Now())
	return g.current.Load().country(ip)
}
