package borgo

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestCachedImageAskedAgainIsNotReadFromTheDisk(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(400, 300, 255)), 0o644)
	first := getImage(ri, src("/a.jpg")+"&w=128")
	etag := first.Header().Get("ETag")
	for _, given := range []string{etag, "W/" + etag} {
		again := getImage(ri, src("/a.jpg")+"&w=128", "If-None-Match", given)
		if again.Code != http.StatusNotModified || again.Header().Get("ETag") != etag || again.Header().Get("Cache-Control") != first.Header().Get("Cache-Control") {
			t.Errorf("%s: %d %v", given, again.Code, again.Header())
		}
	}
}

func BenchmarkImageRevalidated(b *testing.B) {
	ri, root := newTestImages(b, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(b, photo(1600, 1200, 255)), 0o644)
	etag := getImage(ri, src("/a.jpg")+"&w=640").Header().Get("ETag")
	b.ReportAllocs()
	for b.Loop() {
		if again := getImage(ri, src("/a.jpg")+"&w=640", "If-None-Match", etag); again.Code != http.StatusNotModified {
			b.Fatal(again.Code)
		}
	}
}
