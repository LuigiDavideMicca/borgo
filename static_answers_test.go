package borgo

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// a 404 for a file that was there at boot says nothing of that file: the
// policy, the coding and the tag set for it were left on, and a cache kept
// "404 page not found", labelled brotli, for a year
func TestStaticA404CarriesNothingOfTheFile(t *testing.T) {
	withStatWindow(t, 0)
	root := t.TempDir()
	os.WriteFile(filepath.Join(filepath.Dir(root), "outside.js"), []byte("the secret"), 0o644)
	assets := filepath.Join(root, "assets")
	os.MkdirAll(assets, 0o755)
	os.WriteFile(filepath.Join(root, "real.br"), []byte("inside"), 0o644)
	os.WriteFile(filepath.Join(assets, "app-1.js"), []byte("the identity"), 0o644)
	link := filepath.Join(assets, "app-1.js.br")
	if err := os.Symlink(filepath.Join(root, "real.br"), link); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	outputs := buildOutputs{dir: filepath.ToSlash(assets), sizes: map[string]int64{"app-1.js": 12, "app-1.js.br": 10}}
	ix := newAssetIndex(root, outputs, false)
	os.Remove(link)
	if err := os.Symlink(filepath.Join(filepath.Dir(root), "outside.js"), link); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/assets/app-1.js", nil)
	r.Header.Set("Accept-Encoding", "br")
	w := httptest.NewRecorder()
	if !ix.tryServe(w, r) || w.Code != 404 {
		t.Fatalf("answered %d %q", w.Code, w.Body.String())
	}
	for _, name := range []string{"Content-Encoding", "ETag", "Cache-Control", "Last-Modified", "Access-Control-Allow-Origin"} {
		if v := w.Header().Get(name); v != "" {
			t.Errorf("%s: %q on a 404", name, v)
		}
	}
}

// a compressed sibling is a file of a known length, and its answer says it,
// to a HEAD as to a GET: net/http leaves the length out of an answer with a
// coding, and every chunk of the build went out chunked
func TestStaticACompressedFileSaysItsLength(t *testing.T) {
	root := t.TempDir()
	os.WriteFile(filepath.Join(root, "app.js"), []byte(strings.Repeat("identity ", 1000)), 0o644)
	os.WriteFile(filepath.Join(root, "app.js.br"), []byte(strings.Repeat("brotli", 1000)), 0o644)
	held := newAssetIndex(root, buildOutputs{}, false)
	disk := newAssetIndex(root, buildOutputs{}, false)
	for _, info := range disk.byURL {
		info.identity.data = nil
		for i := range info.variants {
			info.variants[i].data = nil
		}
	}
	live := newAssetIndex(root, buildOutputs{}, false)
	live.byURL = map[string]*assetInfo{}
	for name, ix := range map[string]*assetIndex{"held": held, "from the disk": disk, "written after the boot": live} {
		ask := func(method string, header ...string) *httptest.ResponseRecorder {
			r := httptest.NewRequest(method, "/app.js", nil)
			r.Header.Set("Accept-Encoding", "br")
			for i := 0; i+1 < len(header); i += 2 {
				r.Header.Set(header[i], header[i+1])
			}
			w := httptest.NewRecorder()
			ix.tryServe(w, r)
			return w
		}
		for _, method := range []string{"GET", "HEAD"} {
			w := ask(method)
			if w.Code != 200 || w.Header().Get("Content-Encoding") != "br" || w.Header().Get("Content-Length") != "6000" {
				t.Errorf("%s, %s: %d, coding %q, length %q", name, method, w.Code, w.Header().Get("Content-Encoding"), w.Header().Get("Content-Length"))
			}
			if method == "GET" && w.Body.Len() != 6000 {
				t.Errorf("%s: %d bytes", name, w.Body.Len())
			}
		}
		tag := ask("GET").Header().Get("ETag")
		if w := ask("GET", "If-None-Match", tag); w.Code != 304 || w.Header().Get("Content-Length") != "" {
			t.Errorf("%s: %d, length %q for a validator that matches", name, w.Code, w.Header().Get("Content-Length"))
		}
		if w := ask("GET", "Range", "bytes=0-9"); w.Code != 206 || w.Header().Get("Content-Length") != strconv.Itoa(10) {
			t.Errorf("%s: %d, length %q for ten bytes", name, w.Code, w.Header().Get("Content-Length"))
		}
	}
}
