package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"
	"time"
)

const (
	testMirrorKey  = "mirror-key-0123456789abcdef0123456789"
	otherMirrorKey = "other-key-0123456789abcdef0123456789x"
)

// two mirrors an origin knows, each by its own key
var testMirrors = []mirrorTarget{
	{name: "mad", url: "https://mad.example.com", key: testMirrorKey},
	{name: "fra", url: "https://fra.example.com", key: otherMirrorKey},
}

func TestMirrorKeepsOnlyWhatTheOriginShares(t *testing.T) {
	h := func(kv ...string) http.Header {
		out := http.Header{}
		for i := 0; i+1 < len(kv); i += 2 {
			out.Add(kv[i], kv[i+1])
		}
		return out
	}
	cases := []struct {
		name   string
		status int
		header http.Header
		keep   bool
		fresh  time.Duration
	}{
		{"a page BORGO_CDN shares", 200, h("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=60"), true, 60 * time.Second},
		{"a file of the build", 200, h("Cache-Control", "public, max-age=31536000, immutable"), true, 31536000 * time.Second},
		{"a page the origin keeps to itself", 200, h("Cache-Control", "private, no-store"), false, 0},
		{"no-store", 200, h("Cache-Control", "public, no-store, s-maxage=60"), false, 0},
		{"no-cache, even qualified", 200, h("Cache-Control", `public, s-maxage=60, no-cache="Set-Cookie"`), false, 0},
		{"private, even qualified", 200, h("Cache-Control", `public, s-maxage=60, private="X"`), false, 0},
		{"no Cache-Control at all", 200, h(), false, 0},
		{"public without a lifetime", 200, h("Cache-Control", "public"), false, 0},
		{"a lifetime without public", 200, h("Cache-Control", "s-maxage=60"), false, 0},
		{"a lifetime of nothing", 200, h("Cache-Control", "public, s-maxage=0"), false, 0},
		{"a cookie set on the way", 200, h("Cache-Control", "public, s-maxage=60", "Set-Cookie", "a=b"), false, 0},
		{"a cookie under another spelling", 200, http.Header{"Cache-Control": {"public, s-maxage=60"}, "set-cookie": {"a=b"}}, false, 0},
		{"a page in several languages", 200, h("Cache-Control", "public, s-maxage=60", "Vary", "Accept-Encoding, Accept-Language"), false, 0},
		{"Vary: *", 200, h("Cache-Control", "public, s-maxage=60", "Vary", "*"), false, 0},
		{"varying on the encoding alone", 200, h("Cache-Control", "public, s-maxage=60", "Vary", "Accept-Encoding"), true, 60 * time.Second},
		{"a 404", 404, h("Cache-Control", "public, s-maxage=60"), false, 0},
		{"a redirect", 308, h("Cache-Control", "public, s-maxage=60"), false, 0},
		{"a partial answer", 200, h("Cache-Control", "public, s-maxage=60", "Content-Range", "bytes 0-1/2"), false, 0},
		{"a coding the mirror cannot match", 200, h("Cache-Control", "public, s-maxage=60", "Content-Encoding", "deflate"), false, 0},
		{"two codings", 200, h("Cache-Control", "public, s-maxage=60", "Content-Encoding", "gzip", "Content-Encoding", "br"), false, 0},
		{"a quote left open", 200, h("Cache-Control", `public, s-maxage=60, x="`), false, 0},
		{"s-maxage over max-age", 200, h("Cache-Control", "public, max-age=600, s-maxage=30"), true, 30 * time.Second},
		{"two s-maxage, the shorter", 200, h("Cache-Control", "public, s-maxage=600", "Cache-Control", "s-maxage=10"), true, 10 * time.Second},
		{"Age comes off", 200, h("Cache-Control", "public, s-maxage=60", "Age", "50"), true, 10 * time.Second},
		{"older than its life", 200, h("Cache-Control", "public, s-maxage=60", "Age", "60"), false, 0},
		{"not a number", 200, h("Cache-Control", "public, s-maxage=1e9"), false, 0},
	}
	for _, c := range cases {
		life, ok := mirrorStorable(c.status, c.header, time.Hour)
		if ok != c.keep {
			t.Errorf("%s: kept %v, want %v", c.name, ok, c.keep)
			continue
		}
		if ok && life.fresh != c.fresh {
			t.Errorf("%s: fresh for %s, want %s", c.name, life.fresh, c.fresh)
		}
	}
}

func TestMirrorStaleWindows(t *testing.T) {
	life, _ := mirrorStorable(200, http.Header{"Cache-Control": {"public, s-maxage=60, stale-while-revalidate=30"}}, time.Hour)
	if life.swr != 30*time.Second || life.sie != time.Hour {
		t.Errorf("swr %s sie %s", life.swr, life.sie)
	}
	life, _ = mirrorStorable(200, http.Header{"Cache-Control": {"public, s-maxage=60, stale-if-error=5"}}, time.Hour)
	if life.sie != 5*time.Second {
		t.Errorf("the origin's stale-if-error is not the one used: %s", life.sie)
	}
	life, _ = mirrorStorable(200, http.Header{"Cache-Control": {"public, s-maxage=60, stale-while-revalidate=30, must-revalidate"}}, time.Hour)
	if life.swr != 0 || life.sie != 0 {
		t.Errorf("must-revalidate still serves stale: swr %s sie %s", life.swr, life.sie)
	}
}

func TestMirrorAcceptsCodings(t *testing.T) {
	cases := []struct {
		header, coding string
		ok             bool
	}{
		{"gzip, br", "br", true},
		{"gzip", "br", false},
		{"br;q=0, gzip", "br", false},
		{"BR", "br", true},
		{"", "gzip", false},
		{"", "", true},
		{"gzip;q=0", "", true},
	}
	for _, c := range cases {
		if got := mirrorAccepts(c.header, c.coding); got != c.ok {
			t.Errorf("%q takes %q: %v, want %v", c.header, c.coding, got, c.ok)
		}
	}
}

func testMirrorCache(t *testing.T, dir string, memMax, diskMax int64) (*mirrorCache, *time.Time) {
	t.Helper()
	c, err := newMirrorCache(dir, memMax, diskMax, testMirrorKey, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return clock }
	return c, &clock
}

func copyOf(c *mirrorCache, target, encoding string, tags ...string) *mirrorEntry {
	header := http.Header{"Content-Type": {"text/html"}, "Cache-Control": {"public, max-age=0, s-maxage=60"}}
	if encoding != "" {
		header.Set("Content-Encoding", encoding)
	}
	return &mirrorEntry{
		key: "GET " + target, target: target, encoding: encoding, header: header, tags: tags,
		stored: c.now(), life: mirrorLife{fresh: time.Minute, swr: time.Minute, sie: time.Hour},
	}
}

func putCopy(c *mirrorCache, target, encoding string, body string, tags ...string) *mirrorEntry {
	e := copyOf(c, target, encoding, tags...)
	c.put(e, []byte(body), c.generation())
	return e
}

// costOf is what one copy of this body is charged in memory
func costOf(t *testing.T, body string) int64 {
	t.Helper()
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	putCopy(c, "/probe", "", body)
	_, mem, _ := c.stats()
	return mem
}

func TestMirrorCacheChoosesACodingTheClientTakes(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	putCopy(c, "/news", "", "plain")
	putCopy(c, "/news", "gzip", "zipped")
	if e := c.lookup("GET /news", "gzip, br"); e == nil || e.encoding != "gzip" {
		t.Errorf("a gzip client: %+v", e)
	}
	if e := c.lookup("GET /news", ""); e == nil || e.encoding != "" {
		t.Errorf("a client that takes no coding: %+v", e)
	}
	if e := c.lookup("GET /news?page=2", "gzip"); e != nil {
		t.Error("another query is another address")
	}
}

func TestMirrorCacheEndsACopyPastItsLastWindow(t *testing.T) {
	c, clock := testMirrorCache(t, "", 1<<20, 0)
	putCopy(c, "/news", "", "x")
	*clock = clock.Add(time.Minute + time.Hour - time.Second)
	if c.lookup("GET /news", "") == nil {
		t.Fatal("gone inside stale-if-error")
	}
	*clock = clock.Add(time.Second)
	if c.lookup("GET /news", "") != nil {
		t.Fatal("kept past its last window")
	}
	if n, _, _ := c.stats(); n != 0 {
		t.Errorf("%d copies left", n)
	}
}

func TestMirrorCacheStaysInsideItsMemory(t *testing.T) {
	body := strings.Repeat("a", 1500)
	cost := costOf(t, body)
	if cost < 1500+mirrorEntryOverhead {
		t.Fatalf("a copy is charged %d, less than its body and its overhead", cost)
	}
	budget := cost*2 + cost/2
	c, clock := testMirrorCache(t, "", budget, 0)
	putCopy(c, "/a", "", body)
	putCopy(c, "/b", "", body)
	*clock = clock.Add(time.Second)
	c.lookup("GET /a", "") // /a is the more recent now
	putCopy(c, "/c", "", body)
	if c.lookup("GET /b", "") != nil {
		t.Error("the least recently used copy is still kept")
	}
	if c.lookup("GET /a", "") == nil || c.lookup("GET /c", "") == nil {
		t.Error("a recent copy was dropped")
	}
	putCopy(c, "/big", "", strings.Repeat("x", int(budget)))
	if c.lookup("GET /big", "") != nil {
		t.Error("a copy larger than the whole budget is kept")
	}
	if _, mem, _ := c.stats(); mem > budget {
		t.Errorf("%d bytes in memory, the budget is %d", mem, budget)
	}
}

func TestMirrorCacheChargesEveryCopyItsOverheadAndCountsThem(t *testing.T) {
	c, _ := testMirrorCache(t, "", 64<<10, 0)
	for i := range 200 {
		putCopy(c, "/p"+strconv.Itoa(i), "", "")
	}
	n, mem, _ := c.stats()
	if mem > 64<<10 || int64(n) > (64<<10)/mirrorEntryOverhead {
		t.Errorf("%d empty copies in %d bytes: the overhead is not charged", n, mem)
	}
	c, _ = testMirrorCache(t, "", 1<<30, 0)
	c.entriesMax = 10
	for i := range 30 {
		putCopy(c, "/p"+strconv.Itoa(i), "", "x")
	}
	if n, _, _ := c.stats(); n != 10 {
		t.Errorf("%d copies past a cap of 10", n)
	}
}

func TestQueryVariantsOfOnePathPushOutOnlyThatPath(t *testing.T) {
	c, clock := testMirrorCache(t, "", 1<<30, 0)
	putCopy(c, "/other", "", "kept")
	for i := range mirrorVariantsMax + 10 {
		*clock = clock.Add(time.Millisecond)
		putCopy(c, "/x?wash="+strconv.Itoa(i), "", "v")
	}
	if c.lookup("GET /other", "") == nil {
		t.Error("a flood of one path's variants pushed out another path")
	}
	// since 1.4.1 the queries a page never declared are kept as the origin's
	// cache keeps them: maxQueryCopies of them, under the bound of the path
	if len(c.paths["/x"]) != maxQueryCopies {
		t.Errorf("%d variants of /x kept, the cap is %d", len(c.paths["/x"]), maxQueryCopies)
	}
	if c.lookup("GET /x?wash="+strconv.Itoa(mirrorVariantsMax+9), "") == nil || c.lookup("GET /x?wash=0", "") != nil {
		t.Error("not the least recently used variant that went")
	}
}

func TestAFetchThatBeganBeforeAPurgeDoesNotPutBackWhatItNamed(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	before := c.generation()
	c.purge(purgeKindTag, "posts")
	c.put(copyOf(c, "/news", "", "posts"), []byte("old"), before)
	if c.lookup("GET /news", "") != nil {
		t.Error("a copy fetched before its tag was purged was kept")
	}
	c.put(copyOf(c, "/about", ""), []byte("other"), before)
	if c.lookup("GET /about", "") == nil {
		t.Error("a purge of another tag kept out a copy it does not name")
	}
	c.put(copyOf(c, "/news", "", "posts"), []byte("new"), c.generation())
	if c.lookup("GET /news", "") == nil {
		t.Error("a copy fetched after the purge was not kept")
	}
	c.purges = c.purges[:0] // forgotten: nothing can be ruled out
	c.gen++
	c.put(copyOf(c, "/about2", ""), []byte("x"), before)
	if c.lookup("GET /about2", "") != nil {
		t.Error("a copy older than every purge remembered was kept")
	}
}

func TestMirrorCacheSurvivesARestartOnDisk(t *testing.T) {
	dir := t.TempDir()
	c, clock := testMirrorCache(t, dir, 1<<20, 1<<20)
	putCopy(c, "/news", "gzip", "zipped body", "posts")
	os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("the operator's"), 0o600)
	os.WriteFile(filepath.Join(dir, "deadbeef.entry"), []byte("another tool's"), 0o600)
	os.WriteFile(filepath.Join(dir, "0123456789abcdef01234567-0123456789ab.entry"), []byte("not a copy"), 0o600)

	*clock = clock.Add(30 * time.Second)
	again, err := newMirrorCache(dir, 1<<20, 1<<20, testMirrorKey, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	again.now = c.now
	e := again.lookup("GET /news", "gzip")
	if e == nil || e.encoding != "gzip" || len(e.tags) != 1 || e.tags[0] != "posts" {
		t.Fatalf("not read back: %+v", e)
	}
	body, err := again.open(e)
	if err != nil {
		t.Fatal(err)
	}
	got := new(strings.Builder)
	if _, err := io.Copy(got, body); err != nil || got.String() != "zipped body" {
		t.Errorf("body %q %v", got, err)
	}
	body.Close()
	for _, name := range []string{"notes.txt", "deadbeef.entry"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s, not of the mirror's name, was removed", name)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "0123456789abcdef01234567-0123456789ab.entry")); err == nil {
		t.Error("a broken file of the mirror's name is still on disk")
	}
}

func TestAFileWhoseSealDoesNotHoldIsNotBelieved(t *testing.T) {
	sealed := func(t *testing.T) (string, string) {
		dir := t.TempDir()
		c, _ := testMirrorCache(t, dir, 1<<20, 1<<20)
		e := putCopy(c, "/news", "", "the page")
		return dir, e.file
	}
	reload := func(t *testing.T, dir, key string) *mirrorCache {
		c, err := newMirrorCache(dir, 1<<20, 1<<20, key, t.Logf)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	t.Run("a byte of the body changed", func(t *testing.T) {
		dir, file := sealed(t)
		raw, _ := os.ReadFile(file)
		i := strings.Index(string(raw), "the page")
		raw[i] = 'T'
		os.WriteFile(file, raw, 0o600)
		if n, _, _ := reload(t, dir, testMirrorKey).stats(); n != 0 {
			t.Error("a changed body was read back")
		}
		if _, err := os.Stat(file); err == nil {
			t.Error("the file was left on disk")
		}
	})
	t.Run("sealed under another key", func(t *testing.T) {
		dir, _ := sealed(t)
		if n, _, _ := reload(t, dir, otherMirrorKey).stats(); n != 0 {
			t.Error("a file of another key was read back")
		}
	})
	t.Run("a target that names another host, sealed with the right key", func(t *testing.T) {
		dir := t.TempDir()
		c, _ := testMirrorCache(t, dir, 1<<20, 1<<20)
		for _, target := range []string{"@evil.example/x", "//evil.example/x", "evil"} {
			e := copyOf(c, target, "")
			e.size = 1
			meta, _ := json.Marshal(e.meta())
			if _, _, err := c.write(meta, []byte("x")); err != nil {
				t.Fatal(err)
			}
		}
		if n, _, _ := reload(t, dir, testMirrorKey).stats(); n != 0 {
			t.Errorf("%d copies with a target that is not a path were read back", n)
		}
		c.put(copyOf(c, "@evil.example/x", ""), []byte("x"), c.generation())
		if n, _, _ := c.stats(); n != 0 {
			t.Error("put kept a target that is not a path")
		}
	})
	t.Run("headers the store would not keep", func(t *testing.T) {
		dir := t.TempDir()
		c, _ := testMirrorCache(t, dir, 1<<20, 1<<20)
		e := copyOf(c, "/news", "")
		e.header.Set("Cache-Control", "private")
		e.size = 1
		meta, _ := json.Marshal(e.meta())
		c.write(meta, []byte("x"))
		if n, _, _ := reload(t, dir, testMirrorKey).stats(); n != 0 {
			t.Error("a private answer was read back")
		}
	})
}

func TestTheCacheDirectoryIsTheOwnersAlone(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("windows keeps ACLs, which docs/mirror.md says to set")
	}
	dir := filepath.Join(t.TempDir(), "cache")
	os.MkdirAll(dir, 0o755)
	os.Chmod(dir, 0o755)
	if _, err := newMirrorCache(dir, 1<<20, 1<<20, testMirrorKey, t.Logf); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(dir)
	if info.Mode().Perm() != 0o700 {
		t.Errorf("mode %v", info.Mode().Perm())
	}
}

func TestMirrorCacheStaysInsideItsDisk(t *testing.T) {
	dir := t.TempDir()
	c, _ := testMirrorCache(t, dir, 1<<20, 1<<20)
	putCopy(c, "/probe", "", strings.Repeat("a", 600))
	_, _, one := c.stats()
	c, _ = testMirrorCache(t, t.TempDir(), 1<<20, one+one/2)
	putCopy(c, "/a", "", strings.Repeat("a", 600))
	putCopy(c, "/b", "", strings.Repeat("b", 600))
	if c.lookup("GET /a", "") != nil {
		t.Error("the disk budget was not kept")
	}
	if _, _, disk := c.stats(); disk > one+one/2 {
		t.Errorf("%d bytes on disk", disk)
	}
}

func TestMirrorPurgesByTheOriginsRules(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	fill := func() {
		for _, target := range []string{"/news", "/news?page=2", "/newsletter", "/blog", "/blog/a", "/blog/a/b", "/blogroll", "/about"} {
			putCopy(c, target, "", target, map[bool]string{true: "posts", false: "other"}[strings.HasPrefix(target, "/news")])
		}
	}
	cases := []struct {
		kind, value string
		gone        []string
	}{
		{purgeKindPath, "/news", []string{"/news", "/news?page=2"}},
		{purgeKindPrefix, "/blog/", []string{"/blog", "/blog/a", "/blog/a/b"}},
		{purgeKindTag, "posts", []string{"/news", "/news?page=2", "/newsletter"}},
		{purgeKindTag, "nobody", nil},
		{purgeKindPrefix, "/", []string{"/news", "/news?page=2", "/newsletter", "/blog", "/blog/a", "/blog/a/b", "/blogroll", "/about"}},
	}
	for _, tc := range cases {
		c.purge("all", "")
		fill()
		if n := c.purge(tc.kind, tc.value); n != len(tc.gone) {
			t.Errorf("%s %s dropped %d, want %d", tc.kind, tc.value, n, len(tc.gone))
		}
		for _, target := range tc.gone {
			if c.lookup("GET "+target, "") != nil {
				t.Errorf("%s %s left %s", tc.kind, tc.value, target)
			}
		}
	}
	c.purge("all", "")
	putCopy(c, "/x", "", "x", "front%20page")
	if c.purge(purgeKindTag, "front page") != 1 {
		t.Error("a tag is compared in the spelling the origin wrote it")
	}
}

func TestMirrorRefusesItsSettings(t *testing.T) {
	base := map[string]string{
		mirrorOfEnv: "https://origin.example.com", mirrorKeyEnv: testMirrorKey, mirrorSiteEnv: "https://www.example.com",
	}
	cases := []struct {
		name string
		set  map[string]string
		want string
	}{
		{"an origin over http to another machine", map[string]string{mirrorOfEnv: "http://origin.example.com"}, "https"},
		{"an origin with a path", map[string]string{mirrorOfEnv: "https://origin.example.com/app"}, "not an origin"},
		{"no key", map[string]string{mirrorKeyEnv: ""}, mirrorKeyEnv},
		{"a short key", map[string]string{mirrorKeyEnv: "short"}, mirrorKeyEnv},
		{"no site", map[string]string{mirrorSiteEnv: ""}, mirrorSiteEnv},
		{"a memory too small", map[string]string{mirrorMemoryEnv: "10"}, mirrorMemoryEnv},
		{"a purge listener by name", map[string]string{mirrorPurgeAddrEnv: "localhost:8081"}, mirrorPurgeAddrEnv},
		{"a stale-if-error that is no duration", map[string]string{mirrorStaleIfErrorEnv: "soon"}, mirrorStaleIfErrorEnv},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for k, v := range base {
				t.Setenv(k, v)
			}
			for k, v := range c.set {
				t.Setenv(k, v)
			}
			_, err := mirrorConfigFromEnv()
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err %v, want one naming %s", err, c.want)
			}
			if strings.Contains(err.Error(), testMirrorKey) {
				t.Error("the key is in the refusal")
			}
		})
	}
	t.Run("a mirror's setting without a mirror", func(t *testing.T) {
		t.Setenv(mirrorOfEnv, "")
		t.Setenv(mirrorCacheDirEnv, "/var/cache/borgo")
		if _, err := mirrorConfigFromEnv(); err == nil {
			t.Fatal("accepted")
		}
	})
	t.Run("loopback over http, for a test or a tunnel", func(t *testing.T) {
		for k, v := range base {
			t.Setenv(k, v)
		}
		t.Setenv(mirrorOfEnv, "http://127.0.0.1:9000")
		cfg, err := mirrorConfigFromEnv()
		if err != nil || cfg.siteHost != "www.example.com" || cfg.siteScheme != "https" {
			t.Fatalf("%+v %v", cfg, err)
		}
	})
}

func TestOriginBelievesAMirrorByItsKeyAlone(t *testing.T) {
	var seen *http.Request
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = r })
	send := func(mirrors []mirrorTarget, header ...string) (*httptest.ResponseRecorder, *http.Request) {
		seen = nil
		req := httptest.NewRequest("GET", "/news", nil)
		req.RemoteAddr = "10.0.0.9:5555"
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		acceptMirrors(mirrors, next).ServeHTTP(w, req)
		return w, seen
	}

	t.Run("the right key: the visitor's address and scheme, nothing else believed", func(t *testing.T) {
		_, r := send(testMirrors, mirrorKeyHeader, testMirrorKey, mirrorClientHeader, "203.0.113.7", mirrorProtoHeader, "https",
			"X-Forwarded-For", "6.6.6.6", "X-Forwarded-Proto", "http", requestIDHeader, "chosen-by-client")
		if r == nil {
			t.Fatal("refused")
		}
		if ClientIP(r) != "203.0.113.7" || schemeOf(r, true) != "https" || requestScheme(r) != "https" {
			t.Errorf("client %s scheme %s", ClientIP(r), schemeOf(r, true))
		}
		for _, h := range []string{mirrorKeyHeader, mirrorClientHeader, mirrorProtoHeader, "X-Forwarded-For", "X-Forwarded-Proto", requestIDHeader} {
			if r.Header.Get(h) != "" {
				t.Errorf("%s reached the app", h)
			}
		}
		if fromMirror(r) == nil || fromMirror(r).name != "mad" {
			t.Errorf("not marked as mad's: %+v", fromMirror(r))
		}
		if mayReadMetrics(r, trustAll) {
			t.Error("a mirror's request may read /metrics")
		}
	})

	t.Run("a wrong key is refused, and said without the key", func(t *testing.T) {
		w, r := send(testMirrors, mirrorKeyHeader, "guess", mirrorClientHeader, "1.2.3.4")
		if r != nil || w.Code != http.StatusForbidden {
			t.Fatalf("%d", w.Code)
		}
		w, r = send(testMirrors, mirrorClientHeader, "1.2.3.4")
		if r != nil || w.Code != http.StatusForbidden {
			t.Fatalf("a stated client with no key: %d", w.Code)
		}
	})

	t.Run("each mirror is known by its own key, and one taken out is refused", func(t *testing.T) {
		_, r := send(testMirrors, mirrorKeyHeader, otherMirrorKey)
		if r == nil || fromMirror(r).name != "fra" {
			t.Fatalf("fra: %+v", r)
		}
		w, r := send(testMirrors[:1], mirrorKeyHeader, otherMirrorKey)
		if r != nil || w.Code != http.StatusForbidden {
			t.Fatalf("a revoked mirror: %d", w.Code)
		}
	})

	t.Run("no mirror configured: the names are deleted and nothing else changes", func(t *testing.T) {
		_, r := send(nil, mirrorKeyHeader, testMirrorKey, mirrorClientHeader, "1.2.3.4", mirrorProtoHeader, "https")
		if r == nil || r.RemoteAddr != "10.0.0.9:5555" || fromMirror(r) != nil || r.Header.Get(mirrorClientHeader) != "" {
			t.Fatalf("%+v", r)
		}
	})

	t.Run("a statement that is not one", func(t *testing.T) {
		if w, r := send(testMirrors, mirrorKeyHeader, testMirrorKey, mirrorClientHeader, "not-an-ip"); r != nil || w.Code != 400 {
			t.Errorf("client: %d", w.Code)
		}
		if w, r := send(testMirrors, mirrorKeyHeader, testMirrorKey, mirrorProtoHeader, "gopher"); r != nil || w.Code != 400 {
			t.Errorf("proto: %d", w.Code)
		}
	})

	t.Run("a probe with no visitor keeps the peer", func(t *testing.T) {
		_, r := send(testMirrors, mirrorKeyHeader, testMirrorKey)
		if r == nil || r.RemoteAddr != "10.0.0.9:5555" || fromMirror(r) == nil {
			t.Fatalf("%+v", r)
		}
	})
}

func TestEachMirrorOfAnOriginHasAKeyOfItsOwn(t *testing.T) {
	set := func(vars map[string]string) {
		for _, name := range []string{mirrorTargetsEnv, mirrorKeyEnv, mirrorOfEnv, "BORGO_MIRROR_KEY_MAD", "BORGO_MIRROR_KEY_FRA"} {
			t.Setenv(name, vars[name])
		}
	}
	refusals := []struct {
		name string
		vars map[string]string
		want string
	}{
		{"a mirror without its key", map[string]string{mirrorTargetsEnv: "mad=https://mad.example.com"}, "BORGO_MIRROR_KEY_MAD"},
		{"a key too short", map[string]string{mirrorTargetsEnv: "mad=https://mad.example.com", "BORGO_MIRROR_KEY_MAD": "short"}, "BORGO_MIRROR_KEY_MAD"},
		{"a mirror with no name", map[string]string{mirrorTargetsEnv: "https://mad.example.com", "BORGO_MIRROR_KEY_MAD": testMirrorKey}, "name=origin"},
		{"a name that is no variable's", map[string]string{mirrorTargetsEnv: "Ma-d=https://mad.example.com"}, "name=origin"},
		{"one name twice", map[string]string{mirrorTargetsEnv: "mad=https://mad.example.com,mad=https://fra.example.com", "BORGO_MIRROR_KEY_MAD": testMirrorKey}, "twice"},
		{"one key for two", map[string]string{mirrorTargetsEnv: "mad=https://mad.example.com,fra=https://fra.example.com", "BORGO_MIRROR_KEY_MAD": testMirrorKey, "BORGO_MIRROR_KEY_FRA": testMirrorKey}, "same key"},
		{"http to another machine", map[string]string{mirrorTargetsEnv: "mad=http://mad.example.com", "BORGO_MIRROR_KEY_MAD": testMirrorKey}, "https"},
		{"a mirror's own key on an origin", map[string]string{mirrorKeyEnv: testMirrorKey}, "BORGO_MIRROR_KEY_MAD"},
	}
	for _, c := range refusals {
		t.Run(c.name, func(t *testing.T) {
			set(c.vars)
			_, err := purgeConfigFromEnv()
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err %v, want one naming %s", err, c.want)
			}
			if strings.Contains(err.Error(), testMirrorKey) {
				t.Error("a key is in the refusal")
			}
		})
	}
	set(map[string]string{
		mirrorTargetsEnv:       " mad=https://mad.example.com, fra=http://127.0.0.1:8081 ",
		"BORGO_MIRROR_KEY_MAD": testMirrorKey, "BORGO_MIRROR_KEY_FRA": otherMirrorKey,
	})
	cfg, err := purgeConfigFromEnv()
	if err != nil || cfg == nil || len(cfg.mirrors) != 2 {
		t.Fatalf("%+v %v", cfg, err)
	}
	if m := cfg.mirrors[1]; m.name != "fra" || m.url != "http://127.0.0.1:8081" || m.key != otherMirrorKey {
		t.Errorf("%+v", m)
	}
}

func TestAPurgeReachesTheMirrorsWithTheirKeyAndNotTheCdns(t *testing.T) {
	var got []*http.Request
	var bodies []string
	mirrorSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := new(strings.Builder)
		io.Copy(b, r.Body)
		got = append(got, r)
		bodies = append(bodies, b.String())
		w.WriteHeader(200)
	}))
	defer mirrorSrv.Close()
	cdn := (&fakeCdn{}).server(t)
	t.Setenv(mirrorTargetsEnv, "mad="+mirrorSrv.URL+",fra="+mirrorSrv.URL)
	t.Setenv("BORGO_MIRROR_KEY_MAD", testMirrorKey)
	t.Setenv("BORGO_MIRROR_KEY_FRA", otherMirrorKey)
	cfg := purgeEnv(t, map[string]string{
		purgeTagEnv: "POST " + cdn.URL + "/purge?tag={tag}", purgeHeaderEnv: "AccessKey: " + purgeTestSecret,
	})
	if err := cfg.send(t.Context(), Purge{ID: "1", Kind: purgeKindTag, Value: "posts"}); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("%d requests to the mirrors", len(got))
	}
	for i, want := range []string{testMirrorKey, otherMirrorKey} {
		r := got[i]
		if r.Method != "POST" || r.URL.Path != mirrorPurgePath || r.Header.Get(mirrorKeyHeader) != want {
			t.Errorf("mirror %d: %s %s, not its own key", i, r.Method, r.URL.Path)
		}
		if r.Header.Get("AccessKey") != "" {
			t.Error("the cdn's secret went to a mirror")
		}
	}
	if !strings.Contains(bodies[0], `"kind":"tag"`) || !strings.Contains(bodies[0], `"value":"posts"`) {
		t.Errorf("body %s", bodies[0])
	}
}

func TestAMirrorTakesAPurgeOnlyWithItsKey(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	m := newMirror(&mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "https", timeout: time.Second, staleIfError: time.Hour}, c, nil, nil)
	m.cfg.origin, _ = url.Parse("http://127.0.0.1:1")
	post := func(key, method, body string) *httptest.ResponseRecorder {
		putCopy(c, "/news", "", "x", "posts")
		req := httptest.NewRequest(method, mirrorPurgePath, strings.NewReader(body))
		if key != "" {
			req.Header.Set(mirrorKeyHeader, key)
		}
		w := httptest.NewRecorder()
		m.ServeHTTP(w, req)
		return w
	}
	if w := post("", "POST", `{"kind":"tag","value":"posts"}`); w.Code != 404 || c.lookup("GET /news", "") == nil {
		t.Errorf("no key: %d", w.Code)
	}
	if w := post("wrong", "POST", `{"kind":"tag","value":"posts"}`); w.Code != 404 || c.lookup("GET /news", "") == nil {
		t.Errorf("wrong key: %d", w.Code)
	}
	if w := post(testMirrorKey, "GET", ""); w.Code != 405 {
		t.Errorf("GET: %d", w.Code)
	}
	for _, body := range []string{`{"kind":"everything","value":"/"}`, `{"kind":"path","value":"news"}`, `{"kind":"tag","value":""}`, `{"kind":"path","value":"/","extra":1}`, strings.Repeat("x", 5000)} {
		if w := post(testMirrorKey, "POST", body); w.Code != 400 {
			t.Errorf("%.40s: %d", body, w.Code)
		}
	}
	if w := post(testMirrorKey, "POST", `{"id":"abc","kind":"tag","value":"posts"}`); w.Code != 200 || c.lookup("GET /news", "") != nil {
		t.Errorf("the right key: %d %s", w.Code, w.Body)
	}

	t.Run("on a listener of its own, the public port does not answer it", func(t *testing.T) {
		m.purgeOnPublic = false
		defer func() { m.purgeOnPublic = true }()
		req := httptest.NewRequest("POST", mirrorPurgePath, strings.NewReader(`{"kind":"tag","value":"posts"}`))
		req.Header.Set(mirrorKeyHeader, testMirrorKey)
		w := httptest.NewRecorder()
		m.ServeHTTP(w, req)
		if w.Code != 404 {
			t.Errorf("the public port: %d", w.Code)
		}
		req = httptest.NewRequest("POST", mirrorPurgePath, strings.NewReader(`{"kind":"tag","value":"posts"}`))
		req.Header.Set(mirrorKeyHeader, testMirrorKey)
		w = httptest.NewRecorder()
		m.purgeHandler().ServeHTTP(w, req)
		if w.Code != 200 {
			t.Errorf("its own listener: %d", w.Code)
		}
	})
}

func TestEtagMatches(t *testing.T) {
	for _, c := range []struct {
		header, etag string
		ok           bool
	}{
		{`"a"`, `"a"`, true}, {`W/"a"`, `"a"`, true}, {`"b", "a"`, `"a"`, true}, {`*`, `"a"`, true}, {`"b"`, `"a"`, false}, {``, `"a"`, false},
	} {
		if etagMatches(c.header, c.etag) != c.ok {
			t.Errorf("%q %q", c.header, c.etag)
		}
	}
}

func TestAManualPageIsGivenToAMirrorWherePurgesReachIt(t *testing.T) {
	manual := &isrPolicy{manual: true, tags: []string{"posts"}}
	forMirror := func(cdn bool) func(bool) bool {
		return func(tagged bool) bool { return mirrorPurgeReaches(cdn, tagged) }
	}
	if edgeFor(manual, false, false, "", true, forMirror(false)) != nil {
		t.Error("given to a mirror no purge reaches")
	}
	t.Setenv(mirrorTargetsEnv, "mad=https://mad.example.com")
	t.Setenv("BORGO_MIRROR_KEY_MAD", testMirrorKey)
	cfg, err := purgeConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	defer startPurges(t.Context(), cfg)()
	if e := edgeFor(manual, false, false, "", true, forMirror(false)); e == nil || e.seconds != manualEdgeSeconds {
		t.Errorf("not given to a mirror its purges reach: %+v", e)
	}
	if edgeFor(manual, false, false, "", true, forMirror(true)) != nil {
		t.Error("with BORGO_CDN on and no template, given to a mirror a cdn may sit in front of")
	}
	if edgeFor(manual, false, false, "", true, purgeReaches) != nil {
		t.Error("the cdn is told it is covered by the mirrors' purges")
	}
}

func TestAMirrorThatAsksItselfStops(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	cfg := &mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "https", timeout: time.Second, staleIfError: time.Hour}
	m := newMirror(cfg, c, nil, nil)
	srv := httptest.NewServer(m)
	defer srv.Close()
	cfg.origin, _ = url.Parse(srv.URL)
	res, err := http.Get(srv.URL + "/news")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusLoopDetected {
		t.Errorf("a mirror of itself answered %d", res.StatusCode)
	}
}

func TestTheAccessLogSaysAMirrorAnsweredFromACopy(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	cfg := &mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "http", timeout: time.Second, staleIfError: time.Hour}
	cfg.origin, _ = url.Parse("http://127.0.0.1:1")
	m := newMirror(cfg, c, nil, nil)
	m.now = c.now
	putCopy(c, "/news", "", "kept")
	label := &routeLabel{}
	req := httptest.NewRequest("GET", "http://www.example.com/news", nil)
	req = req.WithContext(context.WithValue(req.Context(), routeLabelKey{}, label))
	w := httptest.NewRecorder()
	m.ServeHTTP(w, req)
	if w.Body.String() != "kept" || label.kind != kindMirror || label.mirror != mirrorHit {
		t.Errorf("body %q kind %q mirror %q", w.Body, label.kind, label.mirror)
	}
	if m.counts[mirrorHit].Load() != 1 {
		t.Errorf("hits %d", m.counts[mirrorHit].Load())
	}
}

func TestAMirrorIsNeverGivenAPageACookieChooses(t *testing.T) {
	forMirror := func(tagged bool) bool { return true }
	if e := edgeFor(&isrPolicy{seconds: 60}, false, true, "", true, forMirror); e != nil {
		t.Errorf("shared with a mirror: %+v", e)
	}
	for _, theme := range []string{"system", "dark"} {
		if e := edgeFor(&isrPolicy{seconds: 60, theme: theme}, false, false, "", true, forMirror); e != nil {
			t.Errorf("a themed page (%s) shared with a mirror: %+v", theme, e)
		}
	}
	if e := edgeFor(&isrPolicy{seconds: 60}, false, false, "", true, forMirror); e == nil {
		t.Error("a page of one language is not shared with a mirror")
	}
}

func TestTheApiInAnotherSpellingIsNotAKey(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	m := newMirror(&mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "http", timeout: time.Second, memMax: 1 << 20}, c, nil, nil)
	for target, want := range map[string]bool{"/api/x": true, "//api/x": false, "/api//x": false, "/api/./x": false} {
		r := httptest.NewRequest("GET", "http://www.example.com"+target, nil)
		if got := m.mayUseStore(r); got != want {
			t.Errorf("%s: may use the store %v, want %v", target, got, want)
		}
	}
}

func TestATeeGivesBackWhatItHeld(t *testing.T) {
	var budget atomic.Int64
	kept := false
	tee := &mirrorTee{ReadCloser: io.NopCloser(strings.NewReader(strings.Repeat("x", 100))), limit: 1 << 20, budget: &budget, budgetMax: 50, done: func([]byte) { kept = true }}
	io.Copy(io.Discard, tee)
	if kept || budget.Load() != 0 {
		t.Errorf("past the budget: kept %v, %d still charged", kept, budget.Load())
	}
	tee = &mirrorTee{ReadCloser: io.NopCloser(strings.NewReader(strings.Repeat("x", 100))), limit: 1 << 20, budget: &budget, budgetMax: 1000, done: func([]byte) { kept = true }}
	buf := make([]byte, 10)
	tee.Read(buf)
	if budget.Load() != 10 {
		t.Errorf("%d charged while reading", budget.Load())
	}
	tee.Close()
	if kept || budget.Load() != 0 {
		t.Errorf("a body closed half read: kept %v, %d still charged", kept, budget.Load())
	}
}

func TestRefreshesInTheBackgroundAreBounded(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	m := newMirror(&mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "http", timeout: time.Second, memMax: 1 << 20}, c, nil, nil)
	m.cfg.origin, _ = url.Parse("http://127.0.0.1:1")
	for range mirrorRefreshesMax {
		m.refreshes <- struct{}{}
	}
	e := putCopy(c, "/news", "", "x")
	m.refresh(e, httptest.NewRequest("GET", "/news", nil))
	if _, busy := m.refreshing.Load(e.id); busy {
		t.Error("a refresh past the bound was started, or left marked as running")
	}
}

func TestARefusedPurgeIsSaidOnceInAWhile(t *testing.T) {
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)
	c, clock := testMirrorCache(t, "", 1<<20, 0)
	m := newMirror(&mirrorConfig{key: testMirrorKey, siteHost: "www.example.com", siteScheme: "http", timeout: time.Second, memMax: 1 << 20}, c, nil, nil)
	m.now = c.now
	for range 100 {
		m.purgeRefused("203.0.113.9")
	}
	*clock = clock.Add(11 * time.Second)
	m.purgeRefused("203.0.113.9")
	if lines := strings.Count(buf.String(), "refused"); lines != 2 {
		t.Errorf("%d lines for 101 refusals:\n%s", lines, buf.String())
	}
	if !strings.Contains(buf.String(), "refused 100 purges") || strings.Contains(buf.String(), testMirrorKey) {
		t.Errorf("%s", buf.String())
	}
}

func TestAKeyIsAPathInOneSpellingWithOrWithoutItsSlash(t *testing.T) {
	for path, want := range map[string]bool{
		"/about": true, "/about/": true, "/": true, "/api/x": true,
		"/about//": false, "//about": false, "/a/../about": false, "/x%2Fy": false, "/ab%6Fut": false,
	} {
		if got := mirrorKeyablePath(path); got != want {
			t.Errorf("%s: a key %v, want %v", path, got, want)
		}
	}
}

func TestAPurgeOfAPathReachesItsCopyWithATrailingSlash(t *testing.T) {
	c, _ := testMirrorCache(t, "", 1<<20, 0)
	putCopy(c, "/about/", "", "x")
	putCopy(c, "/blog/a/", "", "x")
	if n := c.purge(purgeKindPath, "/about"); n != 1 {
		t.Errorf("Revalidate(/about) dropped %d", n)
	}
	if n := c.purge(purgeKindPrefix, "/blog/"); n != 1 {
		t.Errorf("Revalidate(/blog/*) dropped %d", n)
	}
}

// the visitor whose request filled the store is not kept waiting for the
// disk: the last bytes are theirs before the copy is written
func TestATeeHandsOverTheLastBytesBeforeItKeepsThem(t *testing.T) {
	kept := ""
	tee := &mirrorTee{ReadCloser: io.NopCloser(iotest.DataErrReader(strings.NewReader("whole"))), limit: 100, done: func(b []byte) { kept = string(b) }}
	p := make([]byte, 16)
	n, err := tee.Read(p)
	if string(p[:n]) != "whole" || err != nil || kept != "" {
		t.Errorf("read %q, %v, with %q already kept", p[:n], err, kept)
	}
	if n, err := tee.Read(p); n != 0 || err != io.EOF || kept != "whole" {
		t.Errorf("then %d, %v, kept %q", n, err, kept)
	}
}
