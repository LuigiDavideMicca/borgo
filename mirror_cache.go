package borgo

import (
	"bufio"
	"bytes"
	"container/list"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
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
	"Age", "Date", "Content-Length", requestIDHeader, mirrorStateHeader, "Server-Timing",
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
	// the method, the path and the query, as the mirror wrote them
	key string
	// the path and the query, for a purge: pathMatchesKey reads it
	target string
	// the path alone, which the variants of one address are counted under
	path     string
	encoding string
	header   http.Header
	tags     []string
	stored   time.Time
	life     mirrorLife
	size     int64
	// what the copy costs besides its body: its metadata and the bookkeeping
	// around it, charged to memory always and to the disk with its file
	overhead int64
	// the bytes its file takes, magic, metadata and seal included
	fileSize int64
	// nil: on disk only, at offset in file
	body   []byte
	file   string
	offset int64
	elem   *list.Element
	// when a visitor was last answered with it, for the variants of a path
	used time.Time
	// the kinds of client the origin answers with this coding, a bit for
	// each set of codings a client takes (askerBit)
	askers uint8
}

// the moment the copy stops serving even while the origin is down
func (e *mirrorEntry) end() time.Time {
	return e.stored.Add(e.life.fresh + max(e.life.swr, e.life.sie))
}

func (e *mirrorEntry) memCost() int64 {
	if e.body != nil {
		return e.overhead + e.size
	}
	return e.overhead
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
	// a copy read back at boot has no body in memory, nor one that made room
	// for others: asked for, it is held again where there is room
	if size <= c.memEntryMax && c.hasRoom(size) {
		body := make([]byte, size)
		_, err := io.ReadFull(f, body)
		f.Close()
		if err != nil {
			return nil, err
		}
		c.hold(e, body)
		return io.NopCloser(bytes.NewReader(body)), nil
	}
	return struct {
		io.Reader
		io.Closer
	}{io.LimitReader(f, size), f}, nil
}

// hasRoom is whether size more bytes fit in the memory budget as it stands
func (c *mirrorCache) hasRoom(size int64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.memBytes+size <= c.memMax
}

// hold keeps in memory the body of a copy that was on disk alone, unless the
// copy went meanwhile, another request did it first or the room is gone
func (c *mirrorCache) hold(e *mirrorEntry, body []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries[e.id] == e && e.body == nil && c.memBytes+e.size <= c.memMax {
		e.body = body
		c.memBytes += e.size
	}
}

// a purge, remembered for a while: a fetch that began before it must not
// put back what it dropped
type mirrorPurgeMark struct {
	gen   uint64
	match func(target string, tags []string) bool
}

type mirrorCache struct {
	mu      sync.Mutex
	entries map[string]*mirrorEntry
	// front: the most recently used
	lru *list.List
	// the copies of each path, its query variants and codings
	paths map[string]map[*mirrorEntry]bool
	// bytes held in memory, bodies and overhead, and the budget for them
	memBytes, memMax int64
	// bytes of files on disk, and the budget; dir "" keeps nothing on disk
	diskBytes, diskMax int64
	dir                string
	// the largest body kept in memory when it is on disk too
	memEntryMax int64
	// the seal of a file: an hmac under a key derived from the mirror's
	seal []byte
	// counts the purges; a fetch notes it when it begins
	gen    uint64
	purges []mirrorPurgeMark
	// files to remove once the lock is let go
	doomed []string
	// copies held at most: mirrorEntriesMax
	entriesMax int
	// the names of the query each page reads, as the origin said on an
	// answer of it (cacheQuery): path -> names. A page that is not here
	// declared nothing, and its query as sent is the key
	queryNames map[string][]string
	now        func() time.Time
	logf       func(format string, args ...any)
}

const (
	mirrorFileSuffix = ".entry"
	mirrorFileMagic  = "borgo-mirror 2\n"
	// a metadata line longer than this is not one the mirror wrote
	mirrorMetaMax = 256 << 10
	// what each copy is charged besides its metadata
	mirrorEntryOverhead = 1 << 10
	// copies held at most, whatever their size
	mirrorEntriesMax = 1 << 16
	// copies of one path at most, its query variants and codings together:
	// a flood of ?x=1, ?x=2... pushes out the path's own variants and no
	// other path's copies
	mirrorVariantsMax = 64
	// purges remembered for the fetches in flight
	mirrorPurgeMarksMax = 1024
	mirrorSealSize      = sha256.Size
)

// mirrorFileName is the shape of the files the mirror writes, and the only
// files it removes
var mirrorFileName = regexp.MustCompile(`^[0-9a-f]{24}-[0-9a-f]{12}\.entry$`)

// mirrorSealKey derives the key the files are sealed with from the mirror's
// own, so the file seal and the origin's key are never the same secret
func mirrorSealKey(key string) []byte {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("borgo mirror cache seal v1"))
	return mac.Sum(nil)
}

func newMirrorCache(dir string, memMax, diskMax int64, key string, logf func(string, ...any)) (*mirrorCache, error) {
	c := &mirrorCache{
		entries:     map[string]*mirrorEntry{},
		lru:         list.New(),
		paths:       map[string]map[*mirrorEntry]bool{},
		queryNames:  map[string][]string{},
		memMax:      memMax,
		diskMax:     diskMax,
		dir:         dir,
		memEntryMax: 1 << 20,
		entriesMax:  mirrorEntriesMax,
		seal:        mirrorSealKey(key),
		now:         time.Now,
		logf:        logf,
	}
	if dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		if err := tightenMirrorDir(dir, logf); err != nil {
			return nil, err
		}
		c.mu.Lock()
		c.load()
		c.unlock()
	}
	return c, nil
}

// tightenMirrorDir makes the directory the owner's alone where the mode
// says who may read it: the copies are public pages, and their seal is what
// a planted file would need. Windows keeps its own ACLs, which docs/mirror.md
// says to set.
func tightenMirrorDir(dir string, logf func(string, ...any)) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	if runtime.GOOS == "windows" || info.Mode().Perm()&0o077 == 0 {
		return nil
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return fmt.Errorf("%s is open to others (%v) and could not be made the owner's alone: %w", dir, info.Mode().Perm(), err)
	}
	logf("borgo: mirror: %s was open to others (%v), now 0700", dir, info.Mode().Perm())
	return nil
}

// unlock lets the lock go and removes the files of the copies dropped under it
func (c *mirrorCache) unlock() {
	files := c.doomed
	c.doomed = nil
	c.mu.Unlock()
	for _, f := range files {
		// a reader that has it open keeps reading on unix; on windows the
		// remove fails and the file is swept at the next boot
		os.Remove(f)
	}
}

func mirrorID(key, encoding string) string { return key + "\x00" + encoding }

// generation is the count of purges so far: a fetch notes it when it begins
// and hands it to put
func (c *mirrorCache) generation() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.gen
}

// lookup is the copy of key a client taking acceptEncoding can be given:
// brotli, then gzip, then none. Marked as used.
func (c *mirrorCache) lookup(key, acceptEncoding string) *mirrorEntry {
	c.mu.Lock()
	defer c.unlock()
	for _, enc := range [...]string{"br", "gzip", ""} {
		if !mirrorAccepts(acceptEncoding, enc) {
			continue
		}
		e := c.entries[mirrorID(key, enc)]
		if e == nil {
			continue
		}
		if !c.now().Before(e.end()) {
			c.removeLocked(e)
			continue
		}
		c.lru.MoveToFront(e.elem)
		e.used = c.now()
		return e
	}
	return nil
}

// isFor is whether a copy is the one the origin gives a client that takes
// acceptEncoding, and not only one the client can read: a copy with no coding
// is readable by all, and was kept because one client asked for it so.
func (c *mirrorCache) isFor(e *mirrorEntry, acceptEncoding string) bool {
	// nothing better to ask for, or nothing else to be given
	if e.encoding == "br" || !hasField(e.header, "Vary") {
		return true
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return e.askers&askerBit(acceptEncoding) != 0
}

// put keeps a copy, replacing the one of the same key and coding. since is
// the generation its fetch began at: a purge since then that names the copy
// means the copy may be what the purge meant to drop, and it is not kept.
func (c *mirrorCache) put(e *mirrorEntry, body []byte, since uint64) {
	if !validTarget(e.target) || e.key != http.MethodGet+" "+e.target {
		return
	}
	e.id = mirrorID(e.key, e.encoding)
	e.path, _, _ = strings.Cut(e.target, "?")
	e.size = int64(len(body))
	e.used = c.now()
	// whom the origin gave the last copy of this coding it gives this one
	c.mu.Lock()
	if old := c.entries[e.id]; old != nil {
		e.askers |= old.askers
	}
	c.mu.Unlock()
	meta, err := json.Marshal(e.meta())
	if err != nil || len(meta) > mirrorMetaMax {
		return
	}
	e.overhead = int64(len(meta)) + mirrorEntryOverhead
	if e.overhead+e.size > c.memMax && c.dir == "" {
		return
	}
	if c.dir != "" {
		if int64(len(mirrorFileMagic)+len(meta)+1+mirrorSealSize)+e.size > c.diskMax {
			return
		}
		if !c.stillValid(e, since) {
			return
		}
		file, offset, err := c.write(meta, body)
		if err != nil {
			c.logf("borgo: mirror could not write a copy to %s: %v", c.dir, err)
			return
		}
		e.file, e.offset = file, offset
		e.fileSize = offset + e.size + mirrorSealSize
		if e.size <= c.memEntryMax {
			e.body = body
		}
	} else {
		e.body = body
	}
	c.mu.Lock()
	defer c.unlock()
	if !c.stillValidLocked(e, since) {
		if e.file != "" {
			c.doomed = append(c.doomed, e.file)
		}
		return
	}
	if old := c.entries[e.id]; old != nil {
		c.removeLocked(old)
	}
	c.makeRoomForVariantLocked(e.path, e)
	c.entries[e.id] = e
	e.elem = c.lru.PushFront(e)
	if c.paths[e.path] == nil {
		c.paths[e.path] = map[*mirrorEntry]bool{}
	}
	c.paths[e.path][e] = true
	c.memBytes += e.memCost()
	c.diskBytes += e.fileSize
	c.trimLocked()
}

// validTarget is a path and a query the mirror may ask its origin for: a
// target that does not start with one slash would make origin+target name
// another host - "@evil.example/x" - and the key would go there
func validTarget(target string) bool {
	return strings.HasPrefix(target, "/") && !strings.HasPrefix(target, "//") && !strings.ContainsAny(target, "\\\r\n\x00#")
}

func (c *mirrorCache) stillValid(e *mirrorEntry, since uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stillValidLocked(e, since)
}

func (c *mirrorCache) stillValidLocked(e *mirrorEntry, since uint64) bool {
	if c.gen == since {
		return true
	}
	if len(c.purges) == 0 || c.purges[0].gen > since+1 {
		// purges since then were forgotten: none can be ruled out
		return false
	}
	for _, p := range c.purges {
		if p.gen > since && p.match(e.target, e.tags) {
			return false
		}
	}
	return true
}

// mirrorQueryPagesMax is how many pages' declared queries a mirror remembers
const mirrorQueryPagesMax = 4096

// queryOf is the query a copy of the page is keyed on and asked for with: as
// sent, for a page the origin said nothing of; the pairs of the names it
// declared, for one it did (keyQuery, as on the front)
func (c *mirrorCache) queryOf(path, raw string) string {
	c.mu.Lock()
	names, declared := c.queryNames[path]
	c.mu.Unlock()
	if !declared {
		return raw
	}
	return keyQuery(raw, &isrPolicy{queryDeclared: true, query: names})
}

// learnQuery keeps what the origin said of a page's query on an answer of
// it: names separated by commas, "-" for a page that reads none; not said,
// the page declares nothing (any more). Names are names - what could end a
// pair or a header is not believed - and the memory of them is bounded.
func (c *mirrorCache) learnQuery(path, said string, present bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !present {
		delete(c.queryNames, path)
		return
	}
	var names []string
	if said != "-" {
		names = strings.Split(said, ",")
		if len(names) > 32 {
			delete(c.queryNames, path)
			return
		}
		for _, name := range names {
			if name == "" || len(name) > 64 || strings.ContainsAny(name, "&=?#;, \t\r\n") {
				delete(c.queryNames, path)
				return
			}
		}
	}
	if _, known := c.queryNames[path]; !known && len(c.queryNames) >= mirrorQueryPagesMax {
		// full: forgotten whole, and learned again from the next answers
		c.queryNames = map[string][]string{}
	}
	c.queryNames[path] = names
}

// a copy of a query its page never declared: one of the few a page keeps
func (c *mirrorCache) undeclaredQueryLocked(e *mirrorEntry) bool {
	if !strings.Contains(e.target, "?") {
		return false
	}
	_, declared := c.queryNames[e.path]
	return !declared
}

// makeRoomForVariantLocked takes out the least recently used copy of a path
// that already holds as many as it may: a copy of a query before the page's
// own, and for a new copy of an undeclared query, the oldest of those once
// the page holds as many as the front's cache would (maxQueryCopies)
func (c *mirrorCache) makeRoomForVariantLocked(path string, incoming *mirrorEntry) {
	set := c.paths[path]
	oldestOf := func(only func(*mirrorEntry) bool) *mirrorEntry {
		var oldest *mirrorEntry
		for e := range set {
			if only(e) && (oldest == nil || e.used.Before(oldest.used)) {
				oldest = e
			}
		}
		return oldest
	}
	if incoming != nil && c.undeclaredQueryLocked(incoming) {
		for {
			queries := map[string]bool{}
			for e := range set {
				if c.undeclaredQueryLocked(e) {
					queries[e.target] = true
				}
			}
			if len(queries) < maxQueryCopies || queries[incoming.target] {
				break
			}
			oldest := oldestOf(c.undeclaredQueryLocked)
			if oldest == nil {
				break
			}
			// every coding of that query goes with it
			for e := range set {
				if e.target == oldest.target {
					c.removeLocked(e)
				}
			}
		}
	}
	if len(set) < mirrorVariantsMax {
		return
	}
	oldest := oldestOf(func(e *mirrorEntry) bool { return strings.Contains(e.target, "?") })
	if oldest == nil {
		oldest = oldestOf(func(*mirrorEntry) bool { return true })
	}
	c.removeLocked(oldest)
}

// trimLocked brings the budgets and the count back under their bound, least
// recently used first: a copy on disk loses its body in memory first, any
// other goes whole.
func (c *mirrorCache) trimLocked() {
	for el := c.lru.Back(); el != nil && (c.memBytes > c.memMax || c.diskBytes > c.diskMax || len(c.entries) > c.entriesMax); {
		prev := el.Prev()
		e := el.Value.(*mirrorEntry)
		switch {
		case c.diskBytes > c.diskMax || len(c.entries) > c.entriesMax:
			c.removeLocked(e)
		case e.body != nil && e.file != "":
			c.memBytes -= e.size
			e.body = nil
		default:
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
	if set := c.paths[e.path]; set != nil {
		delete(set, e)
		if len(set) == 0 {
			delete(c.paths, e.path)
		}
	}
	c.memBytes -= e.memCost()
	c.diskBytes -= e.fileSize
	if e.file != "" {
		c.doomed = append(c.doomed, e.file)
	}
}

// remove drops a copy, if it is still the one kept
func (c *mirrorCache) remove(e *mirrorEntry) {
	c.mu.Lock()
	defer c.unlock()
	c.removeLocked(e)
}

// mirrorPurgeMatch is what one invalidation of the origin names, by the
// origin's own rule: a path with its query variants (pathMatchesKey, as the
// origin's page cache reads Revalidate), a prefix with its base path, a tag
// in the spelling the origin wrote on the copy. "all" is everything.
func mirrorPurgeMatch(kind, value string) func(target string, tags []string) bool {
	switch kind {
	case purgeKindPath:
		matches := pathMatcher(revalidatePath(value))
		return func(target string, _ []string) bool { return matches(purgeTarget(target)) }
	case purgeKindPrefix:
		// the value is the prefix as Revalidate spelled it, without its star:
		// "/blog/" of "/blog/*", which names /blog itself too
		matches := pathMatcher(value + "*")
		return func(target string, _ []string) bool { return matches(purgeTarget(target)) }
	case purgeKindTag:
		tag := edgeTag(normalizeTag(value))
		return func(_ string, tags []string) bool {
			for _, t := range tags {
				if t == tag {
					return true
				}
			}
			return false
		}
	case "all":
		return func(string, []string) bool { return true }
	}
	return nil
}

// purgeTarget is a copy's target as the origin's own cache keys it: /about/
// of a site with a trailing slash is /about there, and Revalidate("/about")
// names it
func purgeTarget(target string) string {
	path, query, hasQuery := strings.Cut(target, "?")
	if len(path) < 2 || path[len(path)-1] != '/' {
		return target
	}
	path = path[:len(path)-1]
	if hasQuery {
		return path + "?" + query
	}
	return path
}

// purge drops what one invalidation names, and remembers it for the fetches
// that began before it. The files go after the lock does.
func (c *mirrorCache) purge(kind, value string) int {
	match := mirrorPurgeMatch(kind, value)
	if match == nil {
		return 0
	}
	c.mu.Lock()
	defer c.unlock()
	c.gen++
	c.purges = append(c.purges, mirrorPurgeMark{gen: c.gen, match: match})
	if len(c.purges) > mirrorPurgeMarksMax {
		c.purges = c.purges[len(c.purges)-mirrorPurgeMarksMax:]
	}
	n := 0
	for _, e := range c.entries {
		if match(e.target, e.tags) {
			c.removeLocked(e)
			n++
		}
	}
	// and what the page said of its query, until it says it again: it may have
	// a guard now, which reads all that its visitor wrote
	for path := range c.queryNames {
		if match(path, nil) {
			delete(c.queryNames, path)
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
	Askers   uint8       `json:"askers,omitempty"`
}

func (e *mirrorEntry) meta() mirrorMeta {
	return mirrorMeta{
		Key: e.key, Target: e.target, Encoding: e.encoding, Header: e.header, Tags: e.tags,
		Stored: e.stored.UnixNano(), Fresh: int64(e.life.fresh), SWR: int64(e.life.swr), SIE: int64(e.life.sie),
		Size: e.size, Askers: e.askers,
	}
}

// write puts a copy in a file of its own, under a new name each time so a
// reader of the previous copy is never handed half of this one: written
// aside, synced, then renamed into place. The file ends with an hmac of the
// metadata and the body, which load checks before it believes either.
func (c *mirrorCache) write(meta, body []byte) (string, int64, error) {
	var m mirrorMeta
	json.Unmarshal(meta, &m)
	sum := sha256.Sum256([]byte(mirrorID(m.Key, m.Encoding)))
	var nonce [6]byte
	rand.Read(nonce[:])
	name := filepath.Join(c.dir, hex.EncodeToString(sum[:12])+"-"+hex.EncodeToString(nonce[:])+mirrorFileSuffix)
	tmp, err := os.CreateTemp(c.dir, ".write-*")
	if err != nil {
		return "", 0, err
	}
	mac := hmac.New(sha256.New, c.seal)
	mac.Write(meta)
	mac.Write([]byte{'\n'})
	mac.Write(body)
	w := bufio.NewWriter(tmp)
	w.WriteString(mirrorFileMagic)
	w.Write(meta)
	w.WriteByte('\n')
	w.Write(body)
	w.Write(mac.Sum(nil))
	fail := func(err error) (string, int64, error) {
		tmp.Close()
		os.Remove(tmp.Name())
		return "", 0, err
	}
	if err := w.Flush(); err != nil {
		return fail(err)
	}
	if err := tmp.Sync(); err != nil {
		return fail(err)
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

// mirrorTempName is the shape of a file os.CreateTemp left half written
var mirrorTempName = regexp.MustCompile(`^\.write-[0-9]+$`)

// load reads back what an earlier run kept, under the lock: every file of
// the mirror's own name whose seal holds, whose answer the store would still
// keep and whose copy has not ended. A file of the mirror's name that fails
// any of that, a file half written, an older copy of the same address, are
// removed; a file of any other name is left alone.
func (c *mirrorCache) load() {
	names, err := os.ReadDir(c.dir)
	if err != nil {
		c.logf("borgo: mirror could not read %s: %v", c.dir, err)
		return
	}
	now := c.now()
	var found []*mirrorEntry
	for _, d := range names {
		name := filepath.Join(c.dir, d.Name())
		if d.IsDir() {
			continue
		}
		if mirrorTempName.MatchString(d.Name()) {
			os.Remove(name)
			continue
		}
		if !mirrorFileName.MatchString(d.Name()) {
			continue
		}
		e, ok := c.readFile(name)
		if !ok || !now.Before(e.end()) {
			os.Remove(name)
			continue
		}
		found = append(found, e)
	}
	// newest first, each behind the last: the names of the files are hashes,
	// and in their order a restart evicted copies at random
	slices.SortStableFunc(found, func(a, b *mirrorEntry) int { return b.stored.Compare(a.stored) })
	kept := 0
	for _, e := range found {
		if c.entries[e.id] != nil {
			os.Remove(e.file)
			continue
		}
		c.entries[e.id] = e
		e.elem = c.lru.PushBack(e)
		if c.paths[e.path] == nil {
			c.paths[e.path] = map[*mirrorEntry]bool{}
		}
		c.paths[e.path][e] = true
		c.memBytes += e.memCost()
		c.diskBytes += e.fileSize
		kept++
	}
	// a path over its variants, read back from a run with another bound
	for path, set := range c.paths {
		for len(set) > mirrorVariantsMax {
			c.makeRoomForVariantLocked(path, nil)
		}
	}
	c.trimLocked()
	if kept > 0 {
		c.logf("borgo: mirror kept %d %s from %s", kept, plural(kept, "copy", "copies"), c.dir)
	}
}

// readFile is one file read back, or false: its seal checked over the whole
// of it, its target a path of the origin, its headers ones the store keeps
func (c *mirrorCache) readFile(name string) (*mirrorEntry, bool) {
	f, err := os.Open(name)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false
	}
	r := bufio.NewReaderSize(f, 64<<10)
	magic := make([]byte, len(mirrorFileMagic))
	if _, err := io.ReadFull(r, magic); err != nil || string(magic) != mirrorFileMagic {
		return nil, false
	}
	line, err := readLineMax(r, mirrorMetaMax+1)
	if err != nil {
		return nil, false
	}
	var m mirrorMeta
	if err := json.Unmarshal(line, &m); err != nil || m.Key == "" {
		return nil, false
	}
	offset := int64(len(mirrorFileMagic) + len(line))
	if m.Size < 0 || info.Size() != offset+m.Size+mirrorSealSize {
		return nil, false
	}
	mac := hmac.New(sha256.New, c.seal)
	mac.Write(line)
	if _, err := io.CopyN(mac, r, m.Size); err != nil {
		return nil, false
	}
	seal := make([]byte, mirrorSealSize)
	if _, err := io.ReadFull(r, seal); err != nil || !hmac.Equal(seal, mac.Sum(nil)) {
		return nil, false
	}
	if !validTarget(m.Target) || m.Key != http.MethodGet+" "+m.Target {
		return nil, false
	}
	header := m.Header
	if header == nil {
		header = http.Header{}
	}
	if enc, ok := mirrorEncoding(header); !ok || enc != m.Encoding {
		return nil, false
	}
	// what the store would not keep from the origin it does not keep from a file
	if _, ok := mirrorStorable(http.StatusOK, header, time.Duration(m.SIE)); !ok {
		return nil, false
	}
	path, _, _ := strings.Cut(m.Target, "?")
	e := &mirrorEntry{
		id: mirrorID(m.Key, m.Encoding), key: m.Key, target: m.Target, path: path, encoding: m.Encoding,
		header: header, tags: m.Tags, stored: time.Unix(0, m.Stored),
		life: mirrorLife{fresh: time.Duration(m.Fresh), swr: time.Duration(m.SWR), sie: time.Duration(m.SIE)},
		size: m.Size, file: name, offset: offset, overhead: int64(len(line)) + mirrorEntryOverhead,
		fileSize: info.Size(), used: time.Unix(0, m.Stored), askers: m.Askers,
	}
	return e, true
}

// readLineMax reads up to and with a newline, refusing a line longer than max
func readLineMax(r *bufio.Reader, max int) ([]byte, error) {
	var line []byte
	for {
		chunk, err := r.ReadSlice('\n')
		line = append(line, chunk...)
		if len(line) > max {
			return nil, errors.New("line too long")
		}
		if err == nil {
			return line, nil
		}
		if err != bufio.ErrBufferFull {
			return nil, err
		}
	}
}
