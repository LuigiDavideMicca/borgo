package borgo

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

// docs/middleware-and-authorization.md: api/middleware.go runs "for the paths
// its Matcher covers: before the /api/* handlers, the public files ...". A file
// of public/ under a guarded prefix is refused as itself - and must be refused
// resized: /_image names it in the query, where no Matcher looks
func TestImageOfAPublicFileBehindTheMatcher(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	public := filepath.Join(root, "public")
	os.MkdirAll(filepath.Join(public, "admin"), 0o755)
	os.WriteFile(filepath.Join(public, "admin", "chart.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	assets := newAssetIndex(public, buildOutputs{}, false)
	ri.isPublic = assets.has

	guard := &appMiddleware{matcher: []string{"/api/admin/*", "/admin/*"}, wrap: func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "forbidden", http.StatusForbidden) })
	}}
	front := cdnFront(t, frontOptions{ownCSP: true, app: guard, assets: assets, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})

	if rec := cdnGet(front, "/admin/chart.jpg"); rec.Code != http.StatusForbidden {
		t.Fatalf("the file as itself: %d, want the middleware's 403", rec.Code)
	}
	rec := cdnGet(front, "/_image?src=%2Fadmin%2Fchart.jpg&w=128")
	if rec.Code == http.StatusOK {
		t.Errorf("the guarded file, resized, answered %d %s (%d bytes, Cache-Control %q): the middleware never saw it",
			rec.Code, rec.Header().Get("Content-Type"), rec.Body.Len(), rec.Header().Get("Cache-Control"))
	}
}

// docs/images.md: src is "a file of public/, by its address, that the front
// serves as itself". The front serves a file put in public/ after boot; /_image
// answers 404 for it
func TestImageOfAPublicFileAddedAfterBoot(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	public := filepath.Join(root, "public")
	os.WriteFile(filepath.Join(public, "boot.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	assets := newAssetIndex(public, buildOutputs{}, false)
	ri.isPublic = assets.serves
	front := cdnFront(t, frontOptions{ownCSP: true, assets: assets, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})

	os.MkdirAll(filepath.Join(public, "uploads"), 0o755)
	os.WriteFile(filepath.Join(public, "uploads", "new.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	if rec := cdnGet(front, "/uploads/new.jpg"); rec.Code != 200 {
		t.Skipf("the front does not serve a file added after boot: %d", rec.Code)
	}
	if rec := cdnGet(front, "/_image?src=%2Fboot.jpg&w=128"); rec.Code != 200 {
		t.Fatalf("a file there at boot: %d", rec.Code)
	}
	if rec := cdnGet(front, "/_image?src=%2Fuploads%2Fnew.jpg&w=128"); rec.Code != 200 {
		t.Errorf("a file the front serves as itself, resized: %d %s", rec.Code, strings.TrimSpace(rec.Body.String()))
	}
}

// docs/images.md: "Only that shape ... so a cache in front never keeps one
// picture under two addresses", and "has one spelling"
func TestImageHasOneAddress(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	front := cdnFront(t, frontOptions{ownCSP: true, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})
	if rec := cdnGet(front, "/_image?src=%2Fa.jpg&w=128"); rec.Code != 200 {
		t.Fatalf("the address <Image> writes: %d", rec.Code)
	}
	for _, other := range []string{
		"/_image/?src=%2Fa.jpg&w=128",
		"//_image?src=%2Fa.jpg&w=128",
		"/x/../_image?src=%2Fa.jpg&w=128",
		"/_image?w=128&src=%2Fa.jpg",
		"/_image?src=/a.jpg&w=128",
		"/_image?src=%2Fa%2Ejpg&w=128",
		"/_image?src=%2Fa.jpg&w=128&",
		"/_image?src=%2Fa.jpg;w=128&w=128",
	} {
		req := httptest.NewRequest("GET", "http://app.example/", nil)
		req.URL.Path, req.URL.RawQuery = strings.SplitN(other, "?", 2)[0], strings.SplitN(other, "?", 2)[1]
		req.RequestURI = other
		w := httptest.NewRecorder()
		front.ServeHTTP(w, req)
		if w.Code == 200 {
			t.Errorf("%s answered 200 too, %q: a second address of the same picture for a cache in front", other, w.Header().Get("Cache-Control"))
		}
	}
}

// a picture of public/ or images/ replaced by a deploy: nothing tells a CDN
// that holds every size of it, so the edge keeps it for maxAge like a browser
// - never the year a picture of the store is kept, where RevalidateImage says
// when it changed
func TestImageCdnKeepsAFileOfTheAppNoLongerThanABrowser(t *testing.T) {
	store := storage.Disk{Dir: t.TempDir()}
	store.Put(context.Background(), "avatars/ada", bytes.NewReader(jpegOf(t, photo(300, 300, 255))), -1, storage.PutOptions{})
	access := ImageAccess{Allow: func(*http.Request, string) bool { return true }, Shared: func(string) bool { return true }}
	ri, root := newTestImages(t, testImageSettings(), store, access)
	ri.cdn = true
	ri.tagsPurged = func() bool { return true }
	os.WriteFile(filepath.Join(root, "images", "ada.jpg"), jpegOf(t, photo(400, 300, 255)), 0o644)
	os.WriteFile(filepath.Join(root, "public", "a.jpg"), jpegOf(t, photo(400, 300, 255)), 0o644)
	for _, file := range []string{"images/ada.jpg", "/a.jpg"} {
		if cc := getImage(ri, src(file)+"&w=128").Header().Get("Cache-Control"); !strings.HasSuffix(cc, "s-maxage=3600") {
			t.Errorf("%s: the CDN was told %q, and no purge is sent when a deploy replaces the file", file, cc)
		}
	}
	if cc := getImage(ri, src("store:avatars/ada")+"&w=128").Header().Get("Cache-Control"); !strings.HasSuffix(cc, "s-maxage=31536000") {
		t.Errorf("a picture of the store, which RevalidateImage purges: %q", cc)
	}
}

// the address is compared with the one images.ts writes, so the escaping
// here is JavaScript's encodeURIComponent, character for character
func TestImageQueryIsEscapedAsTheBrowserEscapesIt(t *testing.T) {
	if got, want := encodeURIComponent("store:a b/ü!'()*~+&=%#?é-_."), "store%3Aa%20b%2F%C3%BC!'()*~%2B%26%3D%25%23%3F%C3%A9-_."; got != want {
		t.Errorf("got %s, encodeURIComponent writes %s", got, want)
	}
}

// what the middleware lets through is that visitor's: never public, never
// tagged for a cache in front to keep
func TestImageTheMiddlewareLetThroughIsPrivate(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	public := filepath.Join(root, "public")
	os.MkdirAll(filepath.Join(public, "admin"), 0o755)
	os.WriteFile(filepath.Join(public, "admin", "chart.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	os.WriteFile(filepath.Join(public, "open.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	assets := newAssetIndex(public, buildOutputs{}, false)
	ri.isPublic = assets.serves
	var asked []string
	guard := &appMiddleware{matcher: []string{"/admin/*"}, wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.URL.Path)
			next.ServeHTTP(w, r)
		})
	}}
	front := cdnFront(t, frontOptions{ownCSP: true, app: guard, assets: assets, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})
	rec := cdnGet(front, "/_image?src=%2Fadmin%2Fchart.jpg&w=128")
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "private") || rec.Header().Get(surrogateKeyHeader) != "" {
		t.Errorf("%d %q tag %q", rec.Code, rec.Header().Get("Cache-Control"), rec.Header().Get(surrogateKeyHeader))
	}
	if len(asked) != 1 || asked[0] != "/admin/chart.jpg" {
		t.Errorf("the middleware was asked about %q", asked)
	}
	if rec := cdnGet(front, "/_image?src=%2Fopen.jpg&w=128"); rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "public") || len(asked) != 1 {
		t.Errorf("a file no matcher covers: %d %q, middleware asked %q", rec.Code, rec.Header().Get("Cache-Control"), asked)
	}
}

// a Matcher that names /_image too: the middleware then ran on the path
// /_image, and one that decides by path - /private/ is the admins' - let a
// file of /private/ through resized. It judges the file's own address, once,
// with the request's own cookies
func TestImageUnderAMatcherThatAlsoCoversImageIsJudgedByItsSource(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	public := filepath.Join(root, "public")
	os.MkdirAll(filepath.Join(public, "private"), 0o755)
	os.WriteFile(filepath.Join(public, "private", "chart.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	os.WriteFile(filepath.Join(public, "open.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	os.WriteFile(filepath.Join(root, "images", "ada.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	assets := newAssetIndex(public, buildOutputs{}, false)
	ri.isPublic = assets.serves
	var asked []string
	guard := &appMiddleware{matcher: []string{"/private/*", "/_image"}, wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.Method+" "+r.URL.Path+" "+r.Header.Get("Cookie"))
			if strings.HasPrefix(r.URL.Path, "/private/") && r.Header.Get("Cookie") != "who=admin" {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}}
	front := cdnFront(t, frontOptions{ownCSP: true, app: guard, assets: assets, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})
	get := func(target, cookie string) *httptest.ResponseRecorder {
		asked = nil
		req := httptest.NewRequest("GET", "http://app.example"+target, nil)
		if cookie != "" {
			req.Header.Set("Cookie", cookie)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, req)
		return w
	}
	if rec := get("/_image?src=%2Fprivate%2Fchart.jpg&w=128", ""); rec.Code != http.StatusForbidden {
		t.Errorf("a file of /private/, resized, to nobody: %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if len(asked) != 1 || asked[0] != "GET /private/chart.jpg " {
		t.Errorf("the middleware was asked %q, want once about the file's own address", asked)
	}
	rec := get("/_image?src=%2Fprivate%2Fchart.jpg&w=128", "who=admin")
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "private") || rec.Header().Get(surrogateKeyHeader) != "" {
		t.Errorf("to the admin: %d %q tag %q", rec.Code, rec.Header().Get("Cache-Control"), rec.Header().Get(surrogateKeyHeader))
	}
	if len(asked) != 1 || asked[0] != "GET /private/chart.jpg who=admin" {
		t.Errorf("the middleware was asked %q", asked)
	}
	// a file no entry names but /_image's: the middleware still stands in
	// front of it, asked about the file
	if rec := get("/_image?src=%2Fopen.jpg&w=128", ""); rec.Code != 200 || len(asked) != 1 || asked[0] != "GET /open.jpg " {
		t.Errorf("an open file: %d, asked %q", rec.Code, asked)
	}
	// a picture of images/ has no address of its own: asked as /_image
	if rec := get("/_image?src=images%2Fada.jpg&w=128", ""); rec.Code != 200 || len(asked) != 1 || asked[0] != "GET /_image " {
		t.Errorf("a picture of images/: %d, asked %q", rec.Code, asked)
	}
}

// a Matcher of /_image alone: every picture is behind the middleware, which
// is asked once, and what it lets through is that visitor's
func TestImageUnderAMatcherOfImageAlone(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	public := filepath.Join(root, "public")
	os.WriteFile(filepath.Join(public, "open.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	assets := newAssetIndex(public, buildOutputs{}, false)
	ri.isPublic = assets.serves
	var asked []string
	guard := &appMiddleware{matcher: []string{"/_image"}, wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.URL.Path)
			if r.Header.Get("Cookie") == "" {
				http.Error(w, "sign in", http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r)
		})
	}}
	front := cdnFront(t, frontOptions{ownCSP: true, app: guard, assets: assets, images: ri,
		security: &securityConfig{enabled: true, csp: cspDefault, ownCSP: true}})
	if rec := cdnGet(front, "/_image?src=%2Fopen.jpg&w=128"); rec.Code != http.StatusUnauthorized || len(asked) != 1 {
		t.Errorf("to nobody: %d, asked %q", rec.Code, asked)
	}
	asked = nil
	req := httptest.NewRequest("GET", "http://app.example/_image?src=%2Fopen.jpg&w=128", nil)
	req.Header.Set("Cookie", "who=ada")
	w := httptest.NewRecorder()
	front.ServeHTTP(w, req)
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Cache-Control"), "private") || len(asked) != 1 {
		t.Errorf("signed in: %d %q, asked %q", w.Code, w.Header().Get("Cache-Control"), asked)
	}
	// the file as itself is nobody's business of this Matcher
	asked = nil
	if rec := cdnGet(front, "/open.jpg"); rec.Code != 200 || len(asked) != 0 {
		t.Errorf("the file as itself: %d, asked %q", rec.Code, asked)
	}
}

// a disk that folds case answers images/harbour.jpg with Harbour.JPG: a
// second address, and a second made copy, of one picture. /_image shows a
// picture under the name it has on disk, on every system
func TestImageIsShownUnderTheNameItHasOnDisk(t *testing.T) {
	ri, root := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	os.MkdirAll(filepath.Join(root, "images", "Team"), 0o755)
	os.MkdirAll(filepath.Join(root, "public", "Photos"), 0o755)
	os.WriteFile(filepath.Join(root, "images", "Team", "Harbour.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	os.WriteFile(filepath.Join(root, "public", "Photos", "Pier.jpg"), jpegOf(t, photo(300, 200, 255)), 0o644)
	for _, exact := range []string{"images/Team/Harbour.jpg", "/Photos/Pier.jpg"} {
		if rec := getImage(ri, src(exact)+"&w=128"); rec.Code != 200 {
			t.Errorf("%s: %d", exact, rec.Code)
		}
	}
	for _, other := range []string{"images/Team/harbour.jpg", "images/team/Harbour.jpg", "images/Team/Harbour.JPG", "/photos/Pier.jpg", "/Photos/pier.jpg", "/PHOTOS/PIER.JPG"} {
		if rec := getImage(ri, src(other)+"&w=128"); rec.Code != http.StatusNotFound {
			t.Errorf("%s answered %d: a second address of the picture", other, rec.Code)
		}
	}
}
