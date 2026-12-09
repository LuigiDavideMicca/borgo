package borgo

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/storage"
)

func testImageSettings() imageSettings {
	return imageSettings{
		Widths:  []int{64, 128, 256, 640},
		Formats: []string{},
		Encoding: map[string]imageEncoding{
			"avif": {50, 2}, "webp": {75, 4}, "jpeg": {75, 0}, "png": {75, 6},
		},
		MaxPixels: 4_000_000,
		CacheSize: 64 << 20,
		MaxAge:    3600,
	}
}

// newTestImages is /_image over folders of its own, the way serveFront makes it
func newTestImages(t *testing.T, settings imageSettings, store storage.Store, access ImageAccess) (*runtimeImages, string) {
	t.Helper()
	root := t.TempDir()
	for _, d := range []string{"public", "images"} {
		os.MkdirAll(filepath.Join(root, d), 0o755)
	}
	file := filepath.Join(root, "images.json")
	raw, _ := json.Marshal(settings)
	os.WriteFile(file, raw, 0o644)
	imageStoreMu.Lock()
	imageStore, imageAccess = store, access
	imageStoreMu.Unlock()
	t.Cleanup(func() {
		imageStoreMu.Lock()
		imageStore, imageAccess = nil, ImageAccess{}
		imageStoreMu.Unlock()
	})
	ri, err := newRuntimeImages(file, nil, false, filepath.Join(root, "cache"))
	if err != nil {
		t.Fatal(err)
	}
	ri.publicDir = filepath.Join(root, "public")
	ri.imagesDir = filepath.Join(root, "images")
	return ri, root
}

func photo(w, h int, alpha uint8) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.NRGBA{uint8(x * 255 / w), uint8(y * 255 / h), 90, alpha})
		}
	}
	return img
}

func jpegOf(t *testing.T, img image.Image) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngOf(t *testing.T, img image.Image) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func getImage(ri http.Handler, query string, header ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/_image?"+query, nil)
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	ri.ServeHTTP(rec, req)
	return rec
}

func decoded(t *testing.T, rec *httptest.ResponseRecorder) image.Image {
	t.Helper()
	img, _, err := image.Decode(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("the answer is no picture (%d %q): %v", rec.Code, rec.Body.String(), err)
	}
	return img
}

func src(s string) string { return "src=" + url.QueryEscape(s) }

func TestImageServesAPictureOfPublicAtAWidthOfTheList(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.MkdirAll(filepath.Join(root, "public", "photos"), 0o755)
	os.WriteFile(filepath.Join(root, "public", "photos", "harbour.jpg"), jpegOf(t, photo(400, 300, 255)), 0o644)

	rec := getImage(ri, src("/photos/harbour.jpg")+"&w=128")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if b := decoded(t, rec).Bounds(); b.Dx() != 128 || b.Dy() != 96 {
		t.Errorf("drawn %v, want 128 x 96", b)
	}
	h := rec.Header()
	for name, want := range map[string]string{
		"Content-Type":           "image/jpeg",
		"X-Content-Type-Options": "nosniff",
		"Cache-Control":          "public, max-age=3600, stale-while-revalidate=3600",
		"X-Borgo-Cache":          "MISS",
		"Surrogate-Key":          "borgo-image:" + imageTag("/photos/harbour.jpg"),
		"Cache-Tag":              "borgo-image:" + imageTag("/photos/harbour.jpg"),
	} {
		if got := h.Get(name); got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
	if !strings.Contains(h.Get("Content-Security-Policy"), "sandbox") {
		t.Errorf("csp %q", h.Get("Content-Security-Policy"))
	}
	// kept: the second is read from the disk, and answers a conditional 304
	again := getImage(ri, src("/photos/harbour.jpg")+"&w=128")
	if again.Header().Get("X-Borgo-Cache") != "HIT" || !bytes.Equal(again.Body.Bytes(), rec.Body.Bytes()) {
		t.Errorf("second answer %s, %d bytes", again.Header().Get("X-Borgo-Cache"), again.Body.Len())
	}
	if c := getImage(ri, src("/photos/harbour.jpg")+"&w=128", "If-None-Match", h.Get("ETag")); c.Code != http.StatusNotModified {
		t.Errorf("a conditional request answered %d", c.Code)
	}
	// never larger than it is
	if b := decoded(t, getImage(ri, src("/photos/harbour.jpg")+"&w=640")).Bounds(); b.Dx() != 400 {
		t.Errorf("640 of a 400-pixel picture drew %v", b)
	}
	// the same picture under images/
	os.WriteFile(filepath.Join(root, "images", "a.png"), pngOf(t, photo(300, 300, 255)), 0o644)
	if rec := getImage(ri, src("images/a.png")+"&w=64"); rec.Code != 200 || rec.Header().Get("Content-Type") != "image/jpeg" {
		t.Errorf("an opaque png of images/: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	// a changed file is a new picture, without a word from the app
	time.Sleep(20 * time.Millisecond)
	os.WriteFile(filepath.Join(root, "public", "photos", "harbour.jpg"), jpegOf(t, photo(200, 200, 255)), 0o644)
	if b := decoded(t, getImage(ri, src("/photos/harbour.jpg")+"&w=128")).Bounds(); b.Dy() != 128 {
		t.Errorf("after the file changed: %v", b)
	}
}

func TestImageKeepsTransparencyInThePng(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "mark.png"), pngOf(t, photo(100, 100, 128)), 0o644)
	rec := getImage(ri, src("/mark.png")+"&w=64")
	if rec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("a see-through picture went out as %s", rec.Header().Get("Content-Type"))
	}
	if _, _, _, a := decoded(t, rec).At(10, 10).RGBA(); a == 0xffff {
		t.Error("the transparency was lost")
	}
}

// what a request may name is closed: anything else is a 400 before a file is
// looked for, so no spelling makes a second copy or reaches another file
func TestImageRefusesEveryOtherRequest(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	os.WriteFile(filepath.Join(root, "secret.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	for _, q := range []string{
		"",
		src("/a.jpg"),
		src("/a.jpg") + "&w=100",
		src("/a.jpg") + "&w=0128",
		src("/a.jpg") + "&w=128&w=128",
		src("/a.jpg") + "&w=128&q=90",
		src("/a.jpg") + "&w=128&f=avif",
		src("/a.jpg") + "&w=128&f=gif",
		src("/a.jpg") + "&w=128&f=",
		"w=128",
		src("a.jpg") + "&w=128",
		src("http://169.254.169.254/latest/meta-data/x.jpg") + "&w=128",
		src("//evil.example/x.jpg") + "&w=128",
		src("https://example.com/a.jpg") + "&w=128",
		src("/../secret.jpg") + "&w=128",
		src("/./a.jpg") + "&w=128",
		src("images/../secret.jpg") + "&w=128",
		src("images/../../secret.jpg") + "&w=128",
		src(`/..\secret.jpg`) + "&w=128",
		src("/a.jpg%00.png") + "&w=128",
		src("/.hidden/a.jpg") + "&w=128",
		src("/a.jpg::$DATA") + "&w=128",
		src("/a.svg") + "&w=128",
		src("/a.html") + "&w=128",
		src("store:../x") + "&w=128",
		src("store:a/../../x") + "&w=128",
		src("/"+strings.Repeat("a/", 600)+"a.jpg") + "&w=128",
	} {
		if rec := getImage(ri, q); rec.Code != http.StatusBadRequest {
			t.Errorf("%q answered %d", q, rec.Code)
		}
	}
	// a file that is not there, or a store the app did not name
	for _, q := range []string{src("/nope.jpg") + "&w=128", src("store:abc") + "&w=128"} {
		if rec := getImage(ri, q); rec.Code != http.StatusNotFound {
			t.Errorf("%q answered %d", q, rec.Code)
		}
	}
	req := httptest.NewRequest("POST", "/_image?"+src("/a.jpg")+"&w=128", nil)
	rec := httptest.NewRecorder()
	ri.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("a post answered %d", rec.Code)
	}
}

// a file of public/ the front would not serve is not shown resized either
func TestImageShowsOnlyWhatPublicServes(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	ri.isPublic = func(p string) bool { return false }
	if rec := getImage(ri, src("/a.jpg")+"&w=128"); rec.Code != http.StatusNotFound {
		t.Errorf("a file the index does not hold answered %d", rec.Code)
	}
}

func TestImageFollowsNoLink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symbolic links need a privilege on windows")
	}
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	outside := t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	os.Symlink(filepath.Join(outside, "secret.jpg"), filepath.Join(root, "public", "link.jpg"))
	os.Symlink(outside, filepath.Join(root, "images", "out"))
	for _, q := range []string{src("/link.jpg") + "&w=64", src("images/out/secret.jpg") + "&w=64"} {
		if rec := getImage(ri, q); rec.Code != http.StatusNotFound {
			t.Errorf("%q answered %d", q, rec.Code)
		}
	}
}

// a png that says it is 60000 pixels square is a few hundred bytes, and
// gigabytes decoded: refused from its header, at once
func TestImageRefusesABombFromItsHeader(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "bomb.png"), pngHeader(60000, 60000), 0o644)
	os.WriteFile(filepath.Join(root, "public", "strip.png"), pngHeader(1, 20000), 0o644)
	os.WriteFile(filepath.Join(root, "public", "fake.jpg"), []byte("<html><script>alert(1)</script></html>"), 0o644)
	os.WriteFile(filepath.Join(root, "public", "cut.jpg"), jpegOf(t, photo(300, 300, 255))[:600], 0o644)
	os.WriteFile(filepath.Join(root, "public", "big.jpg"), bytes.Repeat([]byte{0xff}, maxImageSourceBytes+1), 0o644)
	start := time.Now()
	for q, want := range map[string]int{
		src("/bomb.png") + "&w=64":  http.StatusRequestEntityTooLarge,
		src("/strip.png") + "&w=64": http.StatusRequestEntityTooLarge,
		src("/fake.jpg") + "&w=64":  http.StatusUnsupportedMediaType,
		src("/cut.jpg") + "&w=64":   http.StatusUnsupportedMediaType,
		src("/big.jpg") + "&w=64":   http.StatusRequestEntityTooLarge,
	} {
		rec := getImage(ri, q)
		if rec.Code != want {
			t.Errorf("%s answered %d %q, want %d", q, rec.Code, rec.Body.String(), want)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: a refusal is kept by caches", q)
		}
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("the refusals took %v", took)
	}
}

// a png's signature and IHDR, saying w x h, and nothing after
func pngHeader(w, h uint32) []byte {
	var b bytes.Buffer
	b.WriteString("\x89PNG\r\n\x1a\n")
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:], w)
	binary.BigEndian.PutUint32(ihdr[4:], h)
	ihdr[8], ihdr[9] = 8, 6
	binary.Write(&b, binary.BigEndian, uint32(13))
	b.WriteString("IHDR")
	b.Write(ihdr)
	binary.Write(&b, binary.BigEndian, crc32.ChecksumIEEE(append([]byte("IHDR"), ihdr...)))
	return b.Bytes()
}

// a photograph stored on its side is drawn as it is held
func TestImageTurnsAPictureUpright(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	// stored 200 wide and 100 tall, held with the camera turned: 100 x 200
	os.WriteFile(filepath.Join(root, "public", "side.jpg"), withOrientation(jpegOf(t, photo(200, 100, 255)), 6), 0o644)
	if b := decoded(t, getImage(ri, src("/side.jpg")+"&w=64")).Bounds(); b.Dx() != 64 || b.Dy() != 128 {
		t.Errorf("drawn %v, want 64 x 128", b)
	}
}

// withOrientation puts an EXIF segment saying o after a jpeg's start
func withOrientation(jpg []byte, o uint16) []byte {
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	binary.Write(&tiff, binary.BigEndian, uint16(42))
	binary.Write(&tiff, binary.BigEndian, uint32(8))
	binary.Write(&tiff, binary.BigEndian, uint16(1))
	binary.Write(&tiff, binary.BigEndian, uint16(0x0112))
	binary.Write(&tiff, binary.BigEndian, uint16(3))
	binary.Write(&tiff, binary.BigEndian, uint32(1))
	binary.Write(&tiff, binary.BigEndian, o)
	binary.Write(&tiff, binary.BigEndian, uint16(0))
	binary.Write(&tiff, binary.BigEndian, uint32(0))
	seg := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	out := append([]byte{}, jpg[:2]...)
	out = append(out, 0xff, 0xe1)
	out = binary.BigEndian.AppendUint16(out, uint16(len(seg)+2))
	out = append(out, seg...)
	return append(out, jpg[2:]...)
}

func TestImageOfTheStoreIsShownToWhomAllowSays(t *testing.T) {
	store := storage.Disk{Dir: t.TempDir()}
	ctx := context.Background()
	store.Put(ctx, "avatars/ada", bytes.NewReader(jpegOf(t, photo(300, 300, 255))), -1, storage.PutOptions{})
	store.Put(ctx, "private/bill", bytes.NewReader(jpegOf(t, photo(300, 300, 255))), -1, storage.PutOptions{})
	access := ImageAccess{
		Allow: func(r *http.Request, key string) bool {
			return strings.HasPrefix(key, "avatars/") || r.Header.Get("Cookie") == "who=owner"
		},
		Shared: func(key string) bool { return strings.HasPrefix(key, "avatars/") },
	}
	ri, _ := newTestImages(t, testImageSettings(), store, access)

	rec := getImage(ri, src("store:avatars/ada")+"&w=64")
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "public") || rec.Header().Get("Surrogate-Key") == "" {
		t.Errorf("a shared picture: %d %v", rec.Code, rec.Header())
	}
	if rec := getImage(ri, src("store:private/bill")+"&w=64"); rec.Code != http.StatusNotFound {
		t.Errorf("a picture Allow refuses answered %d", rec.Code)
	}
	rec = getImage(ri, src("store:private/bill")+"&w=64", "Cookie", "who=owner")
	if rec.Code != 200 || rec.Header().Get("Cache-Control") != "private, max-age=3600" || rec.Header().Get("Surrogate-Key") != "" {
		t.Errorf("a private picture: %d %v", rec.Code, rec.Header())
	}
	// kept on disk, and still refused to whoever Allow refuses
	if rec := getImage(ri, src("store:private/bill")+"&w=64"); rec.Code != http.StatusNotFound {
		t.Errorf("a cached private picture went to a stranger: %d", rec.Code)
	}
	if rec := getImage(ri, src("store:nobody")+"&w=64", "Cookie", "who=owner"); rec.Code != http.StatusNotFound {
		t.Errorf("a key with no file answered %d", rec.Code)
	}
}

func TestImageCacheStaysWithinItsBound(t *testing.T) {
	settings := testImageSettings()
	settings.CacheSize = 6 << 10
	ri, root := newTestImages(t, settings, nil, ImageAccess{})
	for i := 0; i < 12; i++ {
		os.WriteFile(filepath.Join(root, "public", fmt.Sprintf("p%d.png", i)), pngOf(t, photo(200, 200, 100)), 0o644)
		if rec := getImage(ri, src(fmt.Sprintf("/p%d.png", i))+"&w=64"); rec.Code != 200 {
			t.Fatalf("%d", rec.Code)
		}
	}
	var total int64
	filepath.Walk(filepath.Join(root, "cache"), func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			total += info.Size()
		}
		return nil
	})
	if total > settings.CacheSize || ri.cache.total > settings.CacheSize {
		t.Errorf("the cache holds %d bytes on disk (%d counted), past its bound of %d", total, ri.cache.total, settings.CacheSize)
	}
	// and a cache opened again reads what is there, within the bound
	c, err := openImageCache(filepath.Join(root, "cache"), settings.CacheSize)
	if err != nil || c.total != total {
		t.Errorf("reopened: %d bytes, %v", c.total, err)
	}
}

func TestRevalidateImageForgetsEverySize(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	liveImages.Store(ri)
	defer liveImages.Store(nil)
	var purged []Purge
	var mu sync.Mutex
	sink := func(p Purge) { mu.Lock(); purged = append(purged, p); mu.Unlock() }
	purgeSink.Store(&sink)
	defer purgeSink.Store(nil)

	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(300, 300, 255)), 0o644)
	getImage(ri, src("/a.jpg")+"&w=64")
	getImage(ri, src("/a.jpg")+"&w=128")
	if err := RevalidateImage("/a.jpg"); err != nil {
		t.Fatal(err)
	}
	if rec := getImage(ri, src("/a.jpg")+"&w=64"); rec.Header().Get("X-Borgo-Cache") != "MISS" {
		t.Error("a forgotten size was served from the cache")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(purged) != 1 || purged[0].Kind != purgeKindTag || purged[0].Value != "borgo-image:"+imageTag("/a.jpg") {
		t.Errorf("purges %+v", purged)
	}
	for _, bad := range []string{"", "a.jpg", "https://x/a.jpg"} {
		if RevalidateImage(bad) == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

// a new size asked for by many at once is made once
func TestImageIsMadeOnceForManyAtOnce(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(800, 600, 255)), 0o644)
	var wg sync.WaitGroup
	var mu sync.Mutex
	misses := 0
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := getImage(ri, src("/a.jpg")+"&w=640")
			mu.Lock()
			defer mu.Unlock()
			if rec.Code != 200 {
				t.Errorf("%d", rec.Code)
			}
			if rec.Header().Get("X-Borgo-Cache") == "MISS" {
				misses++
			}
		}()
	}
	wg.Wait()
	if misses != 1 {
		t.Errorf("made %d times", misses)
	}
}

func TestImagesBootRefusals(t *testing.T) {
	dir := t.TempDir()
	// no settings: off, unless the app named a store
	ri, err := newRuntimeImages(filepath.Join(dir, "none.json"), nil, false, filepath.Join(dir, "cache"))
	if ri != nil || err != nil {
		t.Errorf("no file: %v %v", ri, err)
	}
	imageStoreMu.Lock()
	imageStore, imageAccess = storage.Disk{Dir: dir}, ImageAccess{Allow: func(*http.Request, string) bool { return true }}
	imageStoreMu.Unlock()
	defer func() {
		imageStoreMu.Lock()
		imageStore, imageAccess = nil, ImageAccess{}
		imageStoreMu.Unlock()
	}()
	if _, err := newRuntimeImages(filepath.Join(dir, "none.json"), nil, false, filepath.Join(dir, "cache")); err == nil || !strings.Contains(err.Error(), "runtime") {
		t.Errorf("a store with runtime images off: %v", err)
	}
	// a format with no encoder in this binary
	s := testImageSettings()
	s.Formats = []string{"avif"}
	raw, _ := json.Marshal(s)
	file := filepath.Join(dir, "images.json")
	os.WriteFile(file, raw, 0o644)
	codecsMu.Lock()
	saved := imageEncoders["avif"]
	delete(imageEncoders, "avif")
	codecsMu.Unlock()
	defer func() {
		if saved != nil {
			codecsMu.Lock()
			imageEncoders["avif"] = saved
			codecsMu.Unlock()
		}
	}()
	if _, err := newRuntimeImages(file, nil, false, filepath.Join(dir, "cache")); err == nil || !strings.Contains(err.Error(), "imagecodec") {
		t.Errorf("avif with no encoder: %v", err)
	}
	// a file the build did not write
	for _, bad := range []string{`{}`, `{"widths":[8]}`, `not json`} {
		os.WriteFile(file, []byte(bad), 0o644)
		if _, err := newRuntimeImages(file, nil, false, filepath.Join(dir, "cache")); err == nil {
			t.Errorf("%s was read", bad)
		}
	}
}

// with an encoder of its own registered, a format of the list is served
func TestImageWritesARegisteredFormat(t *testing.T) {
	codecsMu.Lock()
	saved := imageEncoders["webp"]
	imageEncoders["webp"] = func(w io.Writer, img image.Image, quality, effort int) error {
		_, err := w.Write([]byte("RIFF\x00\x00\x00\x00WEBPVP8 fake"))
		return err
	}
	codecsMu.Unlock()
	defer func() {
		codecsMu.Lock()
		if saved != nil {
			imageEncoders["webp"] = saved
		} else {
			delete(imageEncoders, "webp")
		}
		codecsMu.Unlock()
	}()
	s := testImageSettings()
	s.Formats = []string{"webp"}
	ri, root := newTestImages(t, s, nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	rec := getImage(ri, src("/a.jpg")+"&w=64&f=webp")
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "image/webp" || !strings.HasPrefix(rec.Body.String(), "RIFF") {
		t.Errorf("%d %s %q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
}

func TestImageCdnKeepsAPictureAsLongAsAPurgeReachesIt(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	ri.cdn = true
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(100, 100, 255)), 0o644)
	ri.tagsPurged = func() bool { return false }
	if cc := getImage(ri, src("/a.jpg")+"&w=64").Header().Get("Cache-Control"); !strings.HasSuffix(cc, "s-maxage=3600") {
		t.Errorf("no purge: %q", cc)
	}
	ri.tagsPurged = func() bool { return true }
	if cc := getImage(ri, src("/a.jpg")+"&w=64").Header().Get("Cache-Control"); !strings.HasSuffix(cc, "s-maxage=31536000") {
		t.Errorf("a purge by tag: %q", cc)
	}
}

func FuzzImageRequest(f *testing.F) {
	for _, seed := range []string{"src=%2Fa.jpg&w=64", "src=images%2Fa.png&w=128&f=webp", "src=store%3Aa%2Fb&w=64", "src=%2F..%2Fa.jpg&w=64"} {
		f.Add(seed)
	}
	ri := &runtimeImages{settings: testImageSettings(), widths: map[int]bool{64: true, 128: true}, formats: map[string]bool{"webp": true}}
	f.Fuzz(func(t *testing.T, raw string) {
		req, err := ri.parseImageRequest(raw)
		if err != nil {
			return
		}
		switch req.kind {
		case "public", "images":
			if strings.Contains(req.name, "..") && strings.Contains("/"+req.name+"/", "/../") || strings.HasPrefix(req.name, "/") || strings.Contains(req.name, "\\") {
				t.Fatalf("%q reaches %q", raw, req.name)
			}
		case "store":
			if !storage.ValidKey(req.name) {
				t.Fatalf("%q is a key no store reads: %q", raw, req.name)
			}
		default:
			t.Fatalf("%q: kind %q", raw, req.kind)
		}
	})
}
