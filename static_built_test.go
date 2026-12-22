package borgo

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// the build's own copy of a file of the root is served in place of the one
// in public/, which is the app's source and is never written (piazza's F33)
func TestBuiltPublicIsServedInFrontOfPublic(t *testing.T) {
	for _, dev := range []bool{false, true} {
		root := t.TempDir()
		public, built := filepath.Join(root, "public"), filepath.Join(root, ".borgo", "public")
		write := func(dir, name, body string) {
			t.Helper()
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		write(public, "sw.js", `const BUILD = "unbuilt";`)
		write(public, "logo.svg", "<svg/>")
		write(built, "sw.js", `const BUILD = "1774";`)
		write(built, ".secret", "no")

		boot := func() *assetIndex {
			ix := newAssetIndex(public, buildOutputs{}, dev)
			ix.useBuilt(newAssetIndex(built, buildOutputs{}, dev))
			return ix
		}
		get := func(ix *assetIndex, path, tag string) *httptest.ResponseRecorder {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			if tag != "" {
				r.Header.Set("If-None-Match", tag)
			}
			w := httptest.NewRecorder()
			if !ix.tryServe(w, r) {
				w.Code = 0
			}
			return w
		}
		ix := boot()
		first := get(ix, "/sw.js", "")
		if first.Code != 200 || !strings.Contains(first.Body.String(), `"1774"`) {
			t.Fatalf("dev=%v: /sw.js is %d %q, not the build's copy", dev, first.Code, first.Body)
		}
		if cc := first.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Errorf("dev=%v: a worker is kept for %q", dev, cc)
		}
		if got := get(ix, "/logo.svg", ""); got.Code != 200 {
			t.Errorf("dev=%v: a file of public/ alone answers %d", dev, got.Code)
		}
		if got := get(ix, "/.secret", ""); got.Code != 0 {
			t.Errorf("dev=%v: a hidden file of the build answers %d", dev, got.Code)
		}
		if !ix.has("/sw.js") {
			t.Errorf("dev=%v: a catch-all page would take /sw.js", dev)
		}

		// the next deploy, asked for as a browser asks: with the tag it has
		write(built, "sw.js", `const BUILD = "2885";`)
		later := time.Now().Add(2 * time.Second)
		if err := os.Chtimes(filepath.Join(built, "sw.js"), later, later); err != nil {
			t.Fatal(err)
		}
		next := get(boot(), "/sw.js", first.Header().Get("ETag"))
		if next.Code != 200 || !strings.Contains(next.Body.String(), `"2885"`) {
			t.Errorf("dev=%v: after a deploy /sw.js is %d %q", dev, next.Code, next.Body)
		}
	}
}

// an app whose build wrote nothing for the root pays nothing for the rule
func TestNoBuiltPublicIsNoIndex(t *testing.T) {
	ix := newAssetIndex(t.TempDir(), buildOutputs{}, false)
	ix.useBuilt(newAssetIndex(filepath.Join(t.TempDir(), "absent"), buildOutputs{}, false))
	if ix.built != nil {
		t.Error("an absent directory is asked on every request")
	}
}
