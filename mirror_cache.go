package borgo

import (
	"bufio"
	"bytes"
	"container/list"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The mirror's store: what the origin said a shared cache may keep, held in
// memory and, with a directory, on disk across restarts. Bounded both ways,
// least recently used out first. Which answers go in is decided by the
// origin's own headers (mirrorStorable); nothing here reads the request
// beyond the key the mirror built from its configuration and the path.

// mirrorLife is how long a kept answer serves: fresh, then stale while a new
// one is fetched, then stale only while the origin cannot be reached.
type mirrorLife struct {
	fresh time.Duration
	// stale-while-revalidate
	swr time.Duration
	// stale-if-error, or the mirror's own bound when the origin said none
	sie time.Duration
}

// a year: the longest anything is said to be fresh for
const mirrorLifeMax = 365 * 24 * time.Hour

// mirrorStorable decides whether an answer of the origin may be kept and for
// how long. Kept only when the origin said so in the words a shared cache
// reads - public, and s-maxage or max-age - which is what BORGO_CDN writes on
// a page it shares and what /assets says of a build's file; never an answer
// that sets a cookie, varies on anything but its encoding, is partial, or
// says private, no-store or no-cache in any form. A Cache-Control the mirror
// cannot read whole (a quote left open) is read as a refusal.
func mirrorStorable(status int, h http.Header, defaultStaleIfError time.Duration) (mirrorLife, bool) {
	if status != http.StatusOK || hasField(h, "Set-Cookie") || hasField(h, "Content-Range") {
		return mirrorLife{}, false
	}
	for _, k := range fieldKeys(h, "Vary") {
		for _, v := range h[k] {
			for _, field := range strings.Split(v, ",") {
				if f := strings.TrimSpace(field); f != "" && !strings.EqualFold(f, "Accept-Encoding") {
					return mirrorLife{}, false
				}
			}
		}
	}
	if _, ok := mirrorEncoding(h); !ok {
		return mirrorLife{}, false
	}
	var lines []string
	for _, k := range fieldKeys(h, "Cache-Control") {
		lines = append(lines, h[k]...)
	}
	value := strings.Join(lines, ",")
	if unbalancedQuoteAt(value) != len(value) {
		return mirrorLife{}, false
	}
	public := false
	sMaxAge, maxAge := -1, -1
	swr, sie := -1, -1
	mustRevalidate := false
	for _, f := range splitDirectives(value) {
		name := strings.ToLower(directiveName(f))
		_, arg, _ := strings.Cut(f, "=")
		arg = strings.Trim(strings.TrimSpace(arg), `"`)
		switch name {
		case "public":
			public = true
		case "private", "no-store", "no-cache":
			return mirrorLife{}, false
		case "must-revalidate", "proxy-revalidate":
			mustRevalidate = true
		case "s-maxage":
			sMaxAge = smallerSeconds(sMaxAge, arg)
		case "max-age":
			maxAge = smallerSeconds(maxAge, arg)
		case "stale-while-revalidate":
			swr = smallerSeconds(swr, arg)
		case "stale-if-error":
			sie = smallerSeconds(sie, arg)
		}
	}
	lifetime := sMaxAge
	if lifetime < 0 {
		lifetime = maxAge
	}
	if !public || lifetime <= 0 {
		return mirrorLife{}, false
	}
	life := mirrorLife{fresh: time.Duration(lifetime) * time.Second}
	// what the copy has already lived elsewhere comes off what is left of it
	if age, err := strconv.Atoi(strings.TrimSpace(h.Get("Age"))); err == nil && age > 0 {
		life.fresh -= time.Duration(age) * time.Second
	}
	if life.fresh <= 0 {
		return mirrorLife{}, false
	}
	life.fresh = min(life.fresh, mirrorLifeMax)
	if mustRevalidate {
		return life, true
	}
	if swr > 0 {
		life.swr = min(time.Duration(swr)*time.Second, mirrorLifeMax)
	}
	life.sie = defaultStaleIfError
	if sie >= 0 {
		life.sie = min(time.Duration(sie)*time.Second, mirrorLifeMax)
	}
	return life, true
}

// smallerSeconds keeps the smaller of two statements of one directive: two
// values are a conflict, and the shorter life is the side to be wrong on. A
// value that is not a whole number of seconds reads as 0.
func smallerSeconds(prev int, arg string) int {
	n, err := strconv.Atoi(arg)
	if err != nil || n < 0 || strings.Trim(arg, "0123456789") != "" {
		n = 0
	}
	if prev >= 0 && prev < n {
		return prev
	}
	return n
}

// mirrorEncoding is the one content coding of an answer, "" for none, and
// false for anything the mirror does not keep: a coding it cannot match to
// an Accept-Encoding, or several.
func mirrorEncoding(h http.Header) (string, bool) {
	values := h.Values("Content-Encoding")
	if len(values) > 1 {
		return "", false
	}
	if len(values) == 0 {
		return "", true
	}
	switch v := strings.ToLower(strings.TrimSpace(values[0])); v {
	case "", "identity":
		return "", true
	case "gzip", "br":
		return v, true
	}
	return "", false
}

// mirrorAccepts reports whether a client takes an answer in this coding.
// Identity always: a refusal of it is too rare to cost a miss for.
func mirrorAccepts(acceptEncoding, coding string) bool {
	switch coding {
	case "":
		return true
	case "gzip":
		return acceptsGzip(acceptEncoding)
	}
	for part := range strings.SplitSeq(acceptEncoding, ",") {
		name, params, parameterised := strings.Cut(part, ";")
		if strings.EqualFold(strings.TrimSpace(name), coding) {
			return !(parameterised && refusesCoding(params))
		}
	}
	return false
}

// mirrorTags is the tags an answer was stored under, in the spelling the
// origin wrote them (edgeTag): what a purge by tag compares with.
func mirrorTags(h http.Header) []string {
	var tags []string
	seen := map[string]bool{}
	add := func(t string) {
		if t = strings.TrimSpace(t); t != "" && !seen[t] {
			seen[t] = true
			tags = append(tags, t)
		}
	}
	for _, v := range h.Values(surrogateKeyHeader) {
		for _, t := range strings.Fields(v) {
			add(t)
		}
	}
	for _, name := range []string{cacheTagHeader, cdnTagHeader} {
		for _, v := range h.Values(name) {
			for _, t := range strings.Split(v, ",") {
				add(t)
			}
		}
	}
	return tags
}

// mirrorDropped is what is not stored with a copy: the tags (the mirror's
// own business, and not the visitor's), what belongs to the one exchange
// that fetched it, and the length, which the replay writes itself.
var mirrorDropped = []string{
	surrogateKeyHeader, cacheTagHeader, cdnTagHeader,
	"Age", "Date", "Content-Length", requestIDHeader, mirrorStateHeader,
	"Connection", "Keep-Alive", "Proxy-Connection", "Transfer-Encoding", "Trailer", "Upgrade",
}

func mirrorStoredHeader(h http.Header) http.Header {
	out := h.Clone()
	for _, k := range mirrorDropped {
		for key := range out {
			if sameField(key, k) {
				delete(out, key)
			}
		}
	}
	return out
}

// --- the store ---------------------------------------------------------------

type mirrorEntry struct {
	// the key and the coding: one copy per coding of one address
	id string
	// the method, the path and the query, as mirrorKey wrote them
	key string
	// the path and the query, for a purge: pathMatchesKey reads it
	target   string
	encoding string
	header   http.Header
	tags     []string
	stored   time.Time
	life     mirrorLife
	size     int64
	// nil: on disk only, at offset in file
	body   []byte
	file   string
	offset int64
	elem   *list.Element
}

// the moment the copy stops serving even while the origin is down
func (e *mirrorEntry) end() time.Time {
	return e.stored.Add(e.life.fresh + max(e.life.swr, e.life.sie))
}

// open is the body of a copy: from memory, or the file it was written to.
// A file gone under it (evicted, purged) is a miss, not an error. What it
// reads of the copy is read under the store's lock, which is where the
// memory of a copy is taken away.
func (c *mirrorCache) open(e *mirrorEntry) (io.ReadCloser, error) {
	c.mu.Lock()
	body, file, offset, size := e.body, e.file, e.offset, e.size
	c.mu.Unlock()
	if body != nil {
		return io.NopCloser(bytes.NewReader(body)), nil
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		f.Close()
		return nil, err
	}
	return struct {
		io.Reader
		io.Closer
	}{io.LimitReader(f, size), f}, nil
}

type mirrorCache struct {
	mu      sync.Mutex
	entries map[string]*mirrorEntry
	// front: the most recently used
	lru *list.List
	// bytes of bodies held in memory, and the budget for them
	memBytes, memMax int64
	// bytes of bodies on disk, and the budget; dir "" keeps nothing on disk
	diskBytes, diskMax int64
	dir                string
	// the largest body kept in memory when it is on disk too
	memEntryMax int64
	now         func() time.Time
	logf        func(format string, args ...any)
}

const (
	mirrorFileSuffix = ".entry"
	mirrorFileMagic  = "borgo-mirror 1\n"
	// a metadata line longer than this is not one the mirror wrote
	mirrorMetaMax = 256 << 10
)

func newMirrorCache(dir string, memMax, diskMax int64, logf func(string, ...any)) (*mirrorCache, error) {
	c := &mirrorCache{
		entries:     map[string]*mirrorEntry{},
		lru:         list.New(),
		memMax:      memMax,
		diskMax:     diskMax,
		dir:         dir,
		memEntryMax: 1 << 20,
		now:         time.Now,
		logf:        logf,
	}
	if dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		c.load()
	}
	return c, nil
}

func mirrorID(key, encoding string) string { return key + "\x00" + encoding }

// lookup is the copy of key a client taking acceptEncoding can be given:
// brotli, then gzip, then none. Marked as used.
func (c *mirrorCache) lookup(key, acceptEncoding string) *mirrorEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, enc := range []string{"br", "gzip", ""} {
		e := c.entries[mirrorID(key, enc)]
		if e == nil || !mirrorAccepts(acceptEncoding, enc) {
			continue
		}
		if !c.now().Before(e.end()) {
			c.removeLocked(e)
			continue
		}
		c.lru.MoveToFront(e.elem)
		return e
	}
	return nil
}

// put keeps a copy, replacing the one of the same key and coding.
func (c *mirrorCache) put(e *mirrorEntry, body []byte) {
	e.id = mirrorID(e.key, e.encoding)
	e.size = int64(len(body))
	if c.dir != "" {
		if e.size > c.diskMax {
			return
		}
		file, offset, err := c.write(e, body)
		if err != nil {
			c.logf("borgo: mirror could not write a copy to %s: %v", c.dir, err)
			return
		}
		e.file, e.offset = file, offset
		if e.size <= c.memEntryMax {
			e.body = body
		}
	} else {
		if e.size > c.memMax {
			return
		}
		e.body = body
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if old := c.entries[e.id]; old != nil {
		c.removeLocked(old)
	}
	c.entries[e.id] = e
	e.elem = c.lru.PushFront(e)
	if e.body != nil {
		c.memBytes += e.size
	}
	if e.file != "" {
		c.diskBytes += e.size
	}
	c.trimLocked()
}

// trimLocked brings both budgets back under their bound, least recently
// used first: a copy on disk loses its memory first, a copy in memory alone
// goes whole.
func (c *mirrorCache) trimLocked() {
	for el := c.lru.Back(); el != nil && (c.memBytes > c.memMax || c.diskBytes > c.diskMax); {
		prev := el.Prev()
		e := el.Value.(*mirrorEntry)
		switch {
		case c.diskBytes > c.diskMax && e.file != "":
			c.removeLocked(e)
		case c.memBytes > c.memMax && e.body != nil && e.file != "":
			c.memBytes -= e.size
			e.body = nil
		case c.memBytes > c.memMax && e.body != nil:
			c.removeLocked(e)
		}
		el = prev
	}
}

func (c *mirrorCache) removeLocked(e *mirrorEntry) {
	if c.entries[e.id] != e {
		return
	}
	delete(c.entries, e.id)
	c.lru.Remove(e.elem)
	if e.body != nil {
		c.memBytes -= e.size
	}
	if e.file != "" {
		c.diskBytes -= e.size
		// a reader that has it open keeps reading on unix; on windows the
		// remove fails and the file is swept at the next boot
		os.Remove(e.file)
	}
}

// remove drops a copy, if it is still the one kept
func (c *mirrorCache) remove(e *mirrorEntry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.removeLocked(e)
}

// purge drops what one invalidation of the origin names, by the origin's own
// rule: a path with its query variants (pathMatchesKey, as the origin's page
// cache reads Revalidate), a prefix with its base path, a tag in the spelling
// the origin wrote on the copy. "all" empties the store.
func (c *mirrorCache) purge(kind, value string) int {
	var match func(e *mirrorEntry) bool
	switch kind {
	case purgeKindPath:
		p := revalidatePath(value)
		match = func(e *mirrorEntry) bool { return pathMatchesKey(p, e.target) }
	case purgeKindPrefix:
		// the value is the prefix as Revalidate spelled it, without its star:
		// "/blog/" of "/blog/*", which names /blog itself too
		p := value + "*"
		match = func(e *mirrorEntry) bool { return pathMatchesKey(p, e.target) }
	case purgeKindTag:
		tag := edgeTag(normalizeTag(value))
		match = func(e *mirrorEntry) bool {
			for _, t := range e.tags {
				if t == tag {
					return true
				}
			}
			return false
		}
	case "all":
		match = func(*mirrorEntry) bool { return true }
	default:
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, e := range c.entries {
		if match(e) {
			c.removeLocked(e)
			n++
		}
	}
	return n
}

// stats is what /healthz and /metrics say of the store
func (c *mirrorCache) stats() (entries int, memBytes, diskBytes int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.entries), c.memBytes, c.diskBytes
}

// --- on disk -------------------------------------------------------------------

type mirrorMeta struct {
	Key      string      `json:"key"`
	Target   string      `json:"target"`
	Encoding string      `json:"encoding"`
	Header   http.Header `json:"header"`
	Tags     []string    `json:"tags,omitempty"`
	Stored   int64       `json:"stored"`
	Fresh    int64       `json:"fresh"`
	SWR      int64       `json:"swr"`
	SIE      int64       `json:"sie"`
	Size     int64       `json:"size"`
}

// write puts a copy in a file of its own, under a new name each time so a
// reader of the previous copy is never handed half of this one: written
// aside, then renamed into place.
func (c *mirrorCache) write(e *mirrorEntry, body []byte) (string, int64, error) {
	meta, err := json.Marshal(mirrorMeta{
		Key: e.key, Target: e.target, Encoding: e.encoding, Header: e.header, Tags: e.tags,
		Stored: e.stored.UnixNano(), Fresh: int64(e.life.fresh), SWR: int64(e.life.swr), SIE: int64(e.life.sie),
		Size: int64(len(body)),
	})
	if err != nil {
		return "", 0, err
	}
	if len(meta) > mirrorMetaMax {
		return "", 0, errors.New("the headers are too large to keep")
	}
	sum := sha256.Sum256([]byte(mirrorID(e.key, e.encoding)))
	var nonce [6]byte
	rand.Read(nonce[:])
	name := filepath.Join(c.dir, hex.EncodeToString(sum[:12])+"-"+hex.EncodeToString(nonce[:])+mirrorFileSuffix)
	tmp, err := os.CreateTemp(c.dir, ".write-*")
	if err != nil {
		return "", 0, err
	}
	w := bufio.NewWriter(tmp)
	w.WriteString(mirrorFileMagic)
	w.Write(meta)
	w.WriteByte('\n')
	w.Write(body)
	if err := w.Flush(); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return "", 0, err
	}
	if err := os.Rename(tmp.Name(), name); err != nil {
		os.Remove(tmp.Name())
		return "", 0, err
	}
	return name, int64(len(mirrorFileMagic) + len(meta) + 1), nil
}

// load reads back what an earlier run kept: every file whose shape is the
// mirror's own and whose copy has not ended. Anything else in the directory
// that the mirror wrote - a file half written, a copy ended, an older copy
// of the same address - is removed; a file of another shape is left alone.
func (c *mirrorCache) load() {
	names, err := os.ReadDir(c.dir)
	if err != nil {
		c.logf("borgo: mirror could not read %s: %v", c.dir, err)
		return
	}
	now := c.now()
	kept := 0
	for _, d := range names {
		name := filepath.Join(c.dir, d.Name())
		if strings.HasPrefix(d.Name(), ".write-") {
			os.Remove(name)
			continue
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), mirrorFileSuffix) {
			continue
		}
		e, ok := readMirrorFile(name)
		if !ok || !now.Before(e.end()) {
			os.Remove(name)
			continue
		}
		if old := c.entries[e.id]; old != nil {
			if !old.stored.Before(e.stored) {
				os.Remove(name)
				continue
			}
			c.removeLocked(old)
		}
		c.entries[e.id] = e
		e.elem = c.lru.PushBack(e)
		c.diskBytes += e.size
		kept++
	}
	c.trimLocked()
	if kept > 0 {
		c.logf("borgo: mirror kept %d %s from %s", kept, plural(kept, "copy", "copies"), c.dir)
	}
}

func readMirrorFile(name string) (*mirrorEntry, bool) {
	f, err := os.Open(name)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false
	}
	r := bufio.NewReaderSize(io.LimitReader(f, int64(len(mirrorFileMagic))+mirrorMetaMax+1), 64<<10)
	magic := make([]byte, len(mirrorFileMagic))
	if _, err := io.ReadFull(r, magic); err != nil || string(magic) != mirrorFileMagic {
		return nil, false
	}
	line, err := r.ReadBytes('\n')
	if err != nil {
		return nil, false
	}
	var m mirrorMeta
	if err := json.Unmarshal(line, &m); err != nil || m.Key == "" {
		return nil, false
	}
	offset := int64(len(mirrorFileMagic) + len(line))
	if m.Size < 0 || info.Size() != offset+m.Size {
		return nil, false
	}
	if _, ok := mirrorEncoding(http.Header{"Content-Encoding": {m.Encoding}}); !ok && m.Encoding != "" {
		return nil, false
	}
	e := &mirrorEntry{
		id: mirrorID(m.Key, m.Encoding), key: m.Key, target: m.Target, encoding: m.Encoding,
		header: m.Header, tags: m.Tags, stored: time.Unix(0, m.Stored),
		life: mirrorLife{fresh: time.Duration(m.Fresh), swr: time.Duration(m.SWR), sie: time.Duration(m.SIE)},
		size: m.Size, file: name, offset: offset,
	}
	if e.header == nil {
		e.header = http.Header{}
	}
	return e, true
}
