package borgo

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/storage"
)

// a mirror passes /_image to the origin and keeps the answer like any other
// public file, and RevalidateImage's tag purge drops it there too
func TestAMirrorKeepsAPictureOfImageAndDropsItByItsTag(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	ri.isPublic = func(string) bool { return true }
	liveImages.Store(ri)
	defer liveImages.Store(nil)

	front := cdnFront(t, frontOptions{ownCSP: true, mirrors: testMirrors, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})
	asked := 0
	origin := httptest.NewServer(acceptMirrors(testMirrors, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == imagePath {
			asked++
		}
		front.ServeHTTP(w, r)
	})))
	defer origin.Close()

	originURL, _ := url.Parse(origin.URL)
	cfg := &mirrorConfig{origin: originURL, siteHost: "www.example.com", siteScheme: "https", key: testMirrorKey,
		memMax: 1 << 20, diskMax: 1 << 20, staleIfError: time.Hour, timeout: 5 * time.Second}
	cache, err := newMirrorCache(t.TempDir(), cfg.memMax, cfg.diskMax, cfg.key, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	_, loopback, _ := net.ParseCIDR("127.0.0.0/8")
	m := newMirror(cfg, cache, []*net.IPNet{loopback}, newMetrics(time.Now()))
	mirror := httptest.NewServer(observeRequests(nil, false, observation{}, m))
	defer mirror.Close()

	get := func(target string) (*http.Response, []byte) {
		t.Helper()
		req, _ := http.NewRequest("GET", mirror.URL+target, nil)
		req.Host = "www.example.com"
		req.Header.Set("X-Forwarded-Proto", "https")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res, body
	}

	t.Setenv(mirrorTargetsEnv, "mad="+mirror.URL)
	t.Setenv("BORGO_MIRROR_KEY_MAD", testMirrorKey)
	purges, err := purgeConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer startPurges(ctx, purges)()

	const target = "/_image?src=%2Fa.jpg&w=128"
	miss, body := get(target)
	if miss.StatusCode != 200 || state(miss) != mirrorMiss || miss.Header.Get("Content-Type") != "image/jpeg" || len(body) == 0 {
		t.Fatalf("first: %d %s %s", miss.StatusCode, state(miss), miss.Header.Get("Content-Type"))
	}
	// the mirror was given the edge decision: a file of public/ is kept as
	// long as a browser keeps it, whatever purge reaches the mirror
	if cc := miss.Header.Get("Cache-Control"); !strings.Contains(cc, "s-maxage=3600") {
		t.Errorf("Cache-Control to the mirror: %q", cc)
	}
	// tags are the purge's business: never handed to the visitor
	if miss.Header.Get(surrogateKeyHeader) != "" {
		t.Error("the tags reached the visitor")
	}
	hit, again := get(target)
	if state(hit) != mirrorHit || string(again) != string(body) || asked != 1 {
		t.Fatalf("second: %s, origin asked %d times", state(hit), asked)
	}
	if err := RevalidateImage("/a.jpg"); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the image's tag purge", func() bool { return m.purges.Load() >= 1 })
	if res, _ := get(target); state(res) != mirrorMiss || asked != 2 {
		t.Errorf("after RevalidateImage: %s, origin asked %d times", state(res), asked)
	}
	// a picture private to whom Allow says is forwarded, and never kept
	store := storage.Disk{Dir: t.TempDir()}
	store.Put(context.Background(), "private/x", strings.NewReader(string(jpegOf(t, photo(100, 100, 255)))), -1, storage.PutOptions{})
	ri.store = store
	ri.access = ImageAccess{Allow: func(*http.Request, string) bool { return true }}
	for i := 0; i < 2; i++ {
		res, _ := get("/_image?src=store%3Aprivate%2Fx&w=64")
		if res.StatusCode != 200 || state(res) != mirrorMiss {
			t.Errorf("a private picture: %d %s", res.StatusCode, state(res))
		}
	}
}
