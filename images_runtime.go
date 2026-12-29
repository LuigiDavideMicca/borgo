package borgo

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

// /_image: a picture of public/, of images/ or of the app's Store, at one of
// the widths and in one of the formats images.ts allows, made when it is first
// asked for and kept on disk. What a request may name is closed: a width of
// the list, a format of the list, a file of the app's own - never an address
// elsewhere, so the endpoint is no proxy and reaches nothing the app did not
// put there.

const (
	imagePath = "/_image"
	// written by the build from images.ts's runtime settings; absent when
	// the app turns runtime images off, which is the default
	imagesFile = ".borgo/images.json"
	// the biggest file a source may be: what the build accepts too
	maxImageSourceBytes = 50 << 20
	// the longest side decoded, whatever the pixel count says: a 1 x 50
	// million strip is 50 million pixels and no picture
	maxImageSide = 1 << 14
	// requests waiting for a worker past this are answered 503 rather than
	// queued: a burst of new sizes must not hold connections without bound
	maxImageQueue = 64
)

// ImageAccess says which files of the Store /_image may show, and to whom.
type ImageAccess struct {
	// Allow says whether this request may see the picture under key. It is
	// asked on every request, before the cache, and a refusal is answered
	// 404, as a key that does not exist is. Required.
	Allow func(r *http.Request, key string) bool
	// Shared says that the answer to Allow for key is the same for every
	// visitor - an avatar, a product photo - so a CDN and the browser's
	// shared caches may keep the picture. Nil, or false, keeps every picture
	// of the store private to the browser that asked for it.
	Shared func(key string) bool
}

var (
	imageStoreMu sync.Mutex
	imageStore   storage.Store
	imageAccess  ImageAccess
)

// ServeImagesFrom lets /_image show pictures of store, named in a src of
// "store:<key>", to the requests access allows. Called before Serve. The
// widths and formats are images.ts's, which must turn runtime images on.
//
//	borgo.ServeImagesFrom(store, borgo.ImageAccess{
//		Allow:  func(r *http.Request, key string) bool { return strings.HasPrefix(key, "avatars/") },
//		Shared: func(key string) bool { return strings.HasPrefix(key, "avatars/") },
//	})
func ServeImagesFrom(store storage.Store, access ImageAccess) {
	if store == nil {
		panic("borgo.ServeImagesFrom: nil store")
	}
	if access.Allow == nil {
		panic("borgo.ServeImagesFrom: ImageAccess.Allow is required - say which keys may be shown, and to whom")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.ServeImagesFrom: called after borgo.Serve: call it before")
	}
	imageStoreMu.Lock()
	imageStore, imageAccess = store, access
	imageStoreMu.Unlock()
	// the store /_image reads and who may be shown what: the app's to say (owners.go)
	recordOwner("image store", "ServeImagesFrom", "")
}

// imageEncoding is one format's settings
type imageEncoding struct {
	Quality int `json:"quality"`
	Effort  int `json:"effort"`
}

// imageSettings is what the build wrote of images.ts's runtime settings
type imageSettings struct {
	Widths  []int    `json:"widths"`
	Formats []string `json:"formats"`
	// encoder settings by format: avif, webp, jpeg, png
	Encoding  map[string]imageEncoding `json:"encoding"`
	MaxPixels int64                    `json:"maxPixels"`
	CacheSize int64                    `json:"cacheSize"`
	MaxAge    int                      `json:"maxAge"`
	// where pictures of other sites may be fetched from; nil for nowhere
	Remote *imageRemoteSettings `json:"remote,omitempty"`
}

// readImageSettings is the build's file, or nil when runtime images are off
func readImageSettings(file string) (*imageSettings, error) {
	raw, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var s imageSettings
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, fmt.Errorf("borgo: %s: %w - run borgo build again", file, err)
	}
	if len(s.Widths) == 0 || len(s.Widths) > 16 || s.MaxPixels <= 0 || s.CacheSize <= 0 || s.MaxAge < 0 {
		return nil, fmt.Errorf("borgo: %s is not one the build writes - run borgo build again", file)
	}
	for _, w := range s.Widths {
		if w < 16 || w > 4096 {
			return nil, fmt.Errorf("borgo: %s: width %d is outside 16 to 4096 - run borgo build again", file, w)
		}
	}
	for _, f := range s.Formats {
		if f != "avif" && f != "webp" {
			return nil, fmt.Errorf("borgo: %s: format %q is not avif or webp - run borgo build again", file, f)
		}
	}
	for _, f := range []string{"avif", "webp", "jpeg", "png"} {
		e := s.Encoding[f]
		if e.Quality < 1 || e.Quality > 100 || e.Effort < 0 || e.Effort > 9 {
			return nil, fmt.Errorf("borgo: %s: the %s settings are out of range - run borgo build again", file, f)
		}
	}
	if s.Remote != nil {
		if err := s.Remote.check(file); err != nil {
			return nil, err
		}
	}
	return &s, nil
}

// runtimeImages answers /_image
type runtimeImages struct {
	settings imageSettings
	widths   map[int]bool
	formats  map[string]bool
	// the app's own folders, and whether a public path is one the front serves
	publicDir, imagesDir string
	isPublic             func(string) bool
	store                storage.Store
	access               ImageAccess
	cache                *imageCache
	// the pictures of other sites, where images.ts lists any (images_remote.go)
	remote *remoteImages
	// BORGO_CDN, and whether a purge by tag reaches it
	cdn        bool
	tagsPurged func() bool
	// whether a purge by tag reaches the mirrors, and the cdn in front of them
	mirrorsPurged func(cdn bool) bool
	// a worker per slot; waiting counts who stands in front of the slots
	slots   chan struct{}
	waiting atomic.Int32
	// one making per key: the second request for a new size waits for the
	// first rather than decoding the same picture again
	makingMu sync.Mutex
	making   map[string]*imageMaking
	// the settings, as a part of every key: a changed quality is new files
	fingerprint string
}

type imageMaking struct {
	done chan struct{}
	// what was made, for those who waited: the cache may not have kept it - a
	// disk that is full, a picture larger than the whole of it
	body []byte
	ext  string
	err  error
}

// the front's image handler, for RevalidateImage to reach
var liveImages atomic.Pointer[runtimeImages]

// newRuntimeImages is /_image as the build and the app configured it: nil
// when neither turned it on; an error, refusing the boot, when the app named
// a store or a format that cannot be served
func newRuntimeImages(file string, isPublic func(string) bool, cdn bool, cacheDir string) (*runtimeImages, error) {
	return runtimeImagesAfter(nil, file, isPublic, cdn, cacheDir)
}

// runtimeImagesAfter is newRuntimeImages for a build that follows another in
// one process: with the same settings it is the last one's, and with others it
// shares its cache, so that RevalidateImage forgets what either has made
func runtimeImagesAfter(last *runtimeImages, file string, isPublic func(string) bool, cdn bool, cacheDir string) (*runtimeImages, error) {
	settings, err := readImageSettings(file)
	if err != nil {
		return nil, err
	}
	if last != nil && settings != nil && reflect.DeepEqual(last.settings, *settings) {
		return last, nil
	}
	imageStoreMu.Lock()
	store, access := imageStore, imageAccess
	imageStoreMu.Unlock()
	if settings == nil {
		if store != nil {
			return nil, errors.New("borgo: ServeImagesFrom names a store, and images.ts turns no runtime images on: add runtime: {} to defineImages, and build")
		}
		return nil, nil
	}
	for _, f := range settings.Formats {
		if imageEncoder(f) == nil {
			return nil, fmt.Errorf(`borgo: images.ts serves %s at runtime, and this binary has no %s encoder: import _ "github.com/LuigiDavideMicca/borgo/imagecodec/v2" in main.go, or leave %s out of runtime.formats`, f, f, f)
		}
	}
	if cacheDir == "" {
		cacheDir = filepath.Join(".borgo", "cache", "served-images")
	}
	var cache *imageCache
	if last != nil {
		cache = last.cache
	} else if cache, err = openImageCache(cacheDir, settings.CacheSize); err != nil {
		return nil, err
	}
	workers := runtime.NumCPU() / 2
	workers = min(max(workers, 1), 4)
	ri := &runtimeImages{
		settings:      *settings,
		widths:        map[int]bool{},
		formats:       map[string]bool{},
		publicDir:     publicDir,
		imagesDir:     "images",
		isPublic:      isPublic,
		store:         store,
		access:        access,
		cache:         cache,
		cdn:           cdn,
		tagsPurged:    func() bool { k := purgeCovered.Load(); return k != nil && k.tag },
		mirrorsPurged: func(cdn bool) bool { return mirrorPurgeReaches(cdn, true) },
		slots:         make(chan struct{}, workers),
		making:        map[string]*imageMaking{},
	}
	for _, w := range settings.Widths {
		ri.widths[w] = true
	}
	for _, f := range settings.Formats {
		ri.formats[f] = true
	}
	if settings.Remote != nil {
		ri.remote = newRemoteImages(*settings.Remote, settings.MaxPixels, cache)
	}
	sum := sha256.Sum256(must(json.Marshal(settings.Encoding)))
	ri.fingerprint = hex.EncodeToString(sum[:8])
	return ri, nil
}

func must(b []byte, err error) []byte {
	if err != nil {
		panic(err)
	}
	return b
}

// imageCacheDirFromEnv reads BORGO_IMAGE_CACHE: where /_image keeps what it
// made; "" is .borgo/cache/served-images
func imageCacheDirFromEnv() string {
	return strings.TrimSpace(os.Getenv("BORGO_IMAGE_CACHE"))
}

// imageRequest is one request, read and checked
type imageRequest struct {
	src    string
	kind   string // public, images, store, remote
	name   string // the path in its folder, or the key
	remote remoteURL
	width  int
	format string // avif, webp, or "" for the fallback
}

var errImageRequest = errors.New("bad image request")

// guardedImageKey marks a request for a picture of public/ that the app's
// middleware guards under its own address and has let through: its value is
// the request as it was made
type guardedImageKey struct{}

// publicSource is the address of the file of public/ a query of /_image
// names, or "" when it names none
func (ri *runtimeImages) publicSource(rawQuery string) string {
	req, err := ri.parseImageRequest(rawQuery)
	if err != nil || req.kind != "public" {
		return ""
	}
	return req.src
}

// parseImageRequest reads the query, and only a query of the shape
// <Image> writes: src, w, and f when it names one, each once and nothing
// else. Every other spelling is refused, so a cache in front never keeps two
// copies of one picture under two addresses
func (ri *runtimeImages) parseImageRequest(raw string) (imageRequest, error) {
	req, err := ri.parseImageQuery(raw)
	if err != nil {
		return req, err
	}
	// and spelled as <Image> spells it: the parameters in its order, src
	// escaped as encodeURIComponent escapes it. "w=64&src=..." and
	// "src=/a.jpg" name the same picture, and were a second and a third
	// copy of it at a cdn
	if raw != imageQuery(req.src, req.width, req.format) {
		return imageRequest{}, fmt.Errorf("%w: the address is not spelled as <Image> writes it: src, w and f in that order, src percent-encoded", errImageRequest)
	}
	return req, nil
}

// imageQuery is the query of a picture's one address, as images.ts writes it
func imageQuery(src string, width int, format string) string {
	q := "src=" + encodeURIComponent(src) + "&w=" + strconv.Itoa(width)
	if format != "" {
		q += "&f=" + format
	}
	return q
}

// encodeURIComponent is JavaScript's: everything percent-encoded as utf-8
// but letters, digits and -_.!~*'()
func encodeURIComponent(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', strings.IndexByte("-_.!~*'()", c) >= 0:
			b.WriteByte(c)
		default:
			b.WriteByte('%')
			b.WriteByte(hex[c>>4])
			b.WriteByte(hex[c&15])
		}
	}
	return b.String()
}

func (ri *runtimeImages) parseImageQuery(raw string) (imageRequest, error) {
	q, err := url.ParseQuery(raw)
	if err != nil {
		return imageRequest{}, fmt.Errorf("%w: the query does not parse", errImageRequest)
	}
	for k, v := range q {
		if k != "src" && k != "w" && k != "f" {
			return imageRequest{}, fmt.Errorf("%w: %q is not a parameter of /_image: src, w and f", errImageRequest, k)
		}
		if len(v) != 1 {
			return imageRequest{}, fmt.Errorf("%w: %s is given %d times", errImageRequest, k, len(v))
		}
	}
	req := imageRequest{src: q.Get("src")}
	w, err := strconv.Atoi(q.Get("w"))
	if err != nil || strconv.Itoa(w) != q.Get("w") || !ri.widths[w] {
		return imageRequest{}, fmt.Errorf("%w: w is one of the widths images.ts allows: %v", errImageRequest, ri.settings.Widths)
	}
	req.width = w
	if f, ok := q["f"]; ok {
		if !ri.formats[f[0]] {
			return imageRequest{}, fmt.Errorf("%w: f is one of %v, or left out for the fallback", errImageRequest, ri.settings.Formats)
		}
		req.format = f[0]
	}
	if len(req.src) > 1100 {
		return imageRequest{}, fmt.Errorf("%w: src is too long", errImageRequest)
	}
	switch {
	case strings.HasPrefix(req.src, "/"):
		req.kind, req.name = "public", req.src[1:]
	case strings.HasPrefix(req.src, "images/"):
		req.kind, req.name = "images", req.src[len("images/"):]
	case strings.HasPrefix(req.src, "store:"):
		req.kind, req.name = "store", req.src[len("store:"):]
		if !storage.ValidKey(req.name) {
			return imageRequest{}, fmt.Errorf("%w: src names no key a store reads", errImageRequest)
		}
		return req, nil
	case ri.remote != nil && (strings.HasPrefix(req.src, "https://") || strings.HasPrefix(req.src, "http://")):
		// a picture of another site: an address images.ts lists, in its one
		// spelling, or no request at all - this is not a proxy
		u, err := parseRemoteSrc(req.src)
		if err != nil || !ri.remote.allowed(u) {
			return imageRequest{}, fmt.Errorf("%w: src is not an address runtime.remote of images.ts lists, written as a URL is: lower-case scheme and host, no user, no fragment, no default port", errImageRequest)
		}
		req.kind, req.name, req.remote = "remote", u.forLog(), u
		return req, nil
	default:
		return imageRequest{}, fmt.Errorf(`%w: src is a path of public/ ("/photos/a.jpg"), of images/ ("images/team/a.jpg") or a key of the store ("store:avatars/0f3a")`, errImageRequest)
	}
	if !safeImagePath(req.name) {
		return imageRequest{}, fmt.Errorf("%w: src is not a path of a picture: segments without a leading dot, ending in .jpg, .jpeg, .png, .gif, .webp or .avif", errImageRequest)
	}
	return req, nil
}

// safeImagePath is a relative path of a picture of the app's own folders:
// no empty segment, none hidden or climbing, nothing Windows reads as
// another file, and a picture's extension
func safeImagePath(p string) bool {
	if p == "" || len(p) > 1024 || strings.ContainsAny(p, "\\\x00:*?\"<>|%") {
		return false
	}
	for _, s := range strings.Split(p, "/") {
		if s == "" || s[0] == '.' || strings.HasSuffix(s, ".") || strings.HasSuffix(s, " ") {
			return false
		}
		for _, r := range s {
			if r < 0x20 || r == 0x7f {
				return false
			}
		}
	}
	switch strings.ToLower(path.Ext(p)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif":
		return true
	}
	return false
}

// imageTag is the cdn tag of every size of one picture, and the folder of
// the disk cache its sizes are kept in
func imageTag(src string) string {
	sum := sha256.Sum256([]byte(src))
	return hex.EncodeToString(sum[:8])
}

func (ri *runtimeImages) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	setKind(r, kindAsset)
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		imageRefusal(w, http.StatusMethodNotAllowed, "GET or HEAD")
		return
	}
	// one address: /_image/, //_image and /x/../_image clean to this path
	// and are other addresses to a cache in front
	if r.URL.EscapedPath() != imagePath {
		imageRefusal(w, http.StatusBadRequest, "a picture is asked at "+imagePath)
		return
	}
	req, err := ri.parseImageRequest(r.URL.RawQuery)
	if err != nil {
		imageRefusal(w, http.StatusBadRequest, strings.TrimPrefix(err.Error(), errImageRequest.Error()+": "))
		return
	}
	shared := true
	// a file the middleware guards was shown to one visitor it let through
	if r.Context().Value(guardedImageKey{}) != nil {
		shared = false
	}
	if req.kind == "store" {
		if ri.store == nil || !ri.access.Allow(r, req.name) {
			imageRefusal(w, http.StatusNotFound, "no such picture")
			return
		}
		shared = ri.access.Shared != nil && ri.access.Shared(req.name)
	}
	ctx := r.Context()
	if req.kind == "remote" {
		// a fetch is made on the word of whoever asks
		ctx = context.WithValue(ctx, imageClientKey{}, ClientIP(r))
	}
	src, err := ri.openSource(ctx, req)
	if err != nil {
		refuseUnread(w, req, err)
		return
	}
	key := ri.cacheKey(req, src.version)
	tag := imageTag(req.src)
	etag := `"` + key[:32] + `"`
	var (
		body []byte
		ext  string
		hit  bool
	)
	// a visitor who has the picture is told so without its being read
	if asked := strings.TrimPrefix(r.Header.Get("If-None-Match"), "W/"); asked == etag && r.Header.Get("If-Match") == "" && r.Header.Get("If-Unmodified-Since") == "" {
		ext, hit = ri.cache.touch(tag, key)
	}
	if !hit {
		body, ext, hit, err = ri.cached(r.Context(), key, tag, req, src)
	}
	if err != nil {
		var unread *imageUnread
		switch {
		case errors.Is(err, errImageBusy):
			w.Header().Set("Retry-After", "2")
			imageRefusal(w, http.StatusServiceUnavailable, "too many new pictures are being made: try again")
		case errors.Is(err, errPictureTooBig):
			imageRefusal(w, http.StatusRequestEntityTooLarge, "the picture has more pixels than this server decodes")
		case errors.Is(err, errNotPicture):
			imageRefusal(w, http.StatusUnsupportedMediaType, "not a picture this server reads")
		case errors.As(err, &unread):
			refuseUnread(w, req, unread.err)
		case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
			imageRefusal(w, 499, "the client went away")
		default:
			log.Printf("borgo: /_image: making %s at %d: %v", req.logName(), req.width, err)
			imageRefusal(w, http.StatusInternalServerError, "the picture could not be made")
		}
		return
	}
	h := w.Header()
	h.Set("Content-Type", imageTypes[ext])
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("ETag", etag)
	if hit {
		h.Set(cacheStateHeader, "HIT")
	} else {
		h.Set(cacheStateHeader, "MISS")
	}
	maxAge := strconv.Itoa(ri.settings.MaxAge)
	if shared {
		value := "public, max-age=" + maxAge + ", stale-while-revalidate=" + maxAge
		// a cdn, or a mirror (mirror.go) - a cache further out told by the
		// same decision a page is - keeps a picture of the store a year
		// where RevalidateImage reaches it, and as long as a browser does
		// where nothing would tell it. A file of public/ or images/ is kept
		// that long too, and no longer: a deploy replaces one without a
		// word, and the edge that holds every size never asks again
		if mirrored := fromMirror(r) != nil; ri.cdn || mirrored {
			reaches := ri.tagsPurged()
			if mirrored {
				reaches = ri.mirrorsPurged(ri.cdn)
			}
			edge := maxAge
			if reaches && req.kind == "store" {
				edge = "31536000"
			}
			value += ", s-maxage=" + edge
		}
		h.Set("Cache-Control", value)
		for _, name := range []string{surrogateKeyHeader, cacheTagHeader, cdnTagHeader} {
			h.Set(name, "borgo-image:"+tag)
		}
	} else {
		h.Set("Cache-Control", "private, max-age="+maxAge)
	}
	http.ServeContent(w, r, "", src.modTime, bytes.NewReader(body))
}

// logName is the picture as a log line names it: a remote address without
// its query, which may be a signature
func (req imageRequest) logName() string {
	if req.kind == "remote" {
		return req.remote.forLog()
	}
	return req.src
}

// imageUnread is a source that was found and could not be read
type imageUnread struct{ err error }

func (e *imageUnread) Error() string { return e.err.Error() }
func (e *imageUnread) Unwrap() error { return e.err }

// refuseUnread answers a picture whose source was not read: 404 is one that
// is not there, and a store that did not answer is not that - 503, as
// Uploads.Serve says it, for the browser and a cache to ask again
func refuseUnread(w http.ResponseWriter, req imageRequest, err error) {
	var remote *remoteError
	switch {
	case errors.As(err, &remote):
		// the reason was logged when the fetch failed; the visitor is told
		// the kind of failure and nothing of the other site's answer
		if remote.retry > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(remote.retry))
		}
		imageRefusal(w, remote.status, remote.msg)
	case errors.Is(err, storage.ErrNotFound), errors.Is(err, fs.ErrNotExist):
		imageRefusal(w, http.StatusNotFound, "no such picture")
	case errors.Is(err, errImageSourceTooBig):
		imageRefusal(w, http.StatusRequestEntityTooLarge, "the picture is larger than 50 MiB")
	case errors.Is(err, context.Canceled):
		imageRefusal(w, 499, "the client went away")
	default:
		log.Printf("borgo: /_image: reading %s: %v", req.logName(), err)
		w.Header().Set("Retry-After", "2")
		imageRefusal(w, http.StatusServiceUnavailable, "the picture could not be read: try again")
	}
}

var imageTypes = map[string]string{"avif": "image/avif", "webp": "image/webp", "jpeg": "image/jpeg", "png": "image/png"}

func imageRefusal(w http.ResponseWriter, status int, msg string) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	io.WriteString(w, msg+"\n")
}

// imageSource is the bytes of a picture, read whole: they are decoded
// anyway, and a bucket is asked once
type imageSource struct {
	open    func(ctx context.Context) ([]byte, error)
	version string
	modTime time.Time
}

var errImageSourceTooBig = errors.New("source larger than the limit")

// openSource finds the picture a request names, without reading it: its
// version is what the cache key is made with, so a changed file is a new key
func (ri *runtimeImages) openSource(ctx context.Context, req imageRequest) (imageSource, error) {
	if req.kind == "remote" {
		return ri.remote.source(ctx, req.src, req.remote)
	}
	if req.kind == "store" {
		info, err := ri.store.Stat(ctx, req.name)
		if err != nil {
			return imageSource{}, err
		}
		if info.Size > maxImageSourceBytes {
			return imageSource{}, errImageSourceTooBig
		}
		return imageSource{
			version: info.ETag,
			modTime: info.ModTime,
			open: func(ctx context.Context) ([]byte, error) {
				obj, err := ri.store.Open(ctx, req.name)
				if err != nil {
					return nil, err
				}
				defer obj.Close()
				return readBounded(obj, maxImageSourceBytes)
			},
		}, nil
	}
	dir := ri.publicDir
	if req.kind == "images" {
		dir = ri.imagesDir
	} else if ri.isPublic != nil && !ri.isPublic(req.src) {
		// a file the front would not serve as itself is not shown resized
		return imageSource{}, storage.ErrNotFound
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return imageSource{}, storage.ErrNotFound
	}
	defer root.Close()
	// a link is not one of the app's pictures, wherever it points
	info, err := root.Lstat(req.name)
	if err != nil || !info.Mode().IsRegular() {
		return imageSource{}, storage.ErrNotFound
	}
	// under the name it has on disk and no other: a disk that folds case
	// answers harbour.jpg with Harbour.JPG, a second address of the picture
	if !spelledOnDisk(root, req.name) {
		return imageSource{}, storage.ErrNotFound
	}
	if info.Size() > maxImageSourceBytes {
		return imageSource{}, errImageSourceTooBig
	}
	name := req.name
	return imageSource{
		version: strconv.FormatInt(info.Size(), 16) + "-" + strconv.FormatInt(info.ModTime().UnixNano(), 16),
		modTime: info.ModTime(),
		open: func(context.Context) ([]byte, error) {
			root, err := os.OpenRoot(dir)
			if err != nil {
				return nil, err
			}
			defer root.Close()
			file, err := root.Open(name)
			if err != nil {
				return nil, err
			}
			defer file.Close()
			return readBounded(file, maxImageSourceBytes)
		},
	}, nil
}

func readBounded(r io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errImageSourceTooBig
	}
	return data, nil
}

func (ri *runtimeImages) cacheKey(req imageRequest, version string) string {
	sum := sha256.Sum256([]byte(req.src + "\x00" + version + "\x00" + strconv.Itoa(req.width) + "\x00" + req.format + "\x00" + ri.fingerprint))
	return hex.EncodeToString(sum[:])
}

var errImageBusy = errors.New("too many pictures are being made")

// cached is the picture from the disk, or made now - once, however many ask
func (ri *runtimeImages) cached(ctx context.Context, key, tag string, req imageRequest, src imageSource) ([]byte, string, bool, error) {
	if body, ext, ok := ri.cache.get(tag, key); ok {
		return body, ext, true, nil
	}
	ri.makingMu.Lock()
	if m := ri.making[key]; m != nil {
		ri.makingMu.Unlock()
		select {
		case <-m.done:
		case <-ctx.Done():
			return nil, "", false, ctx.Err()
		}
		if m.err != nil {
			return nil, "", false, m.err
		}
		return m.body, m.ext, true, nil
	}
	// a making that panics says so to whoever waits for it
	m := &imageMaking{done: make(chan struct{}), err: errors.New("the making did not finish")}
	ri.making[key] = m
	ri.makingMu.Unlock()
	defer func() {
		ri.makingMu.Lock()
		delete(ri.making, key)
		ri.makingMu.Unlock()
		close(m.done)
	}()
	// kept by a making that ended between the look above and this one
	if body, ext, ok := ri.cache.get(tag, key); ok {
		m.body, m.ext, m.err = body, ext, nil
		return body, ext, true, nil
	}
	// the making is everybody's who waits for it, not only the first
	// request's: a client that leaves does not fail the others, and a
	// picture half made is finished for the next. Bounded all the same
	making, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	body, ext, err := ri.make(making, req, src)
	m.body, m.ext, m.err = body, ext, err
	if err != nil {
		return nil, "", false, err
	}
	if err := ri.cache.put(tag, key, ext, body); err != nil {
		log.Printf("borgo: /_image: keeping %s: %v", req.logName(), err)
	}
	return body, ext, false, nil
}

// make decodes, resizes and encodes, in one of the slots
func (ri *runtimeImages) make(ctx context.Context, req imageRequest, src imageSource) ([]byte, string, error) {
	if ri.waiting.Add(1) > maxImageQueue {
		ri.waiting.Add(-1)
		return nil, "", errImageBusy
	}
	select {
	case ri.slots <- struct{}{}:
		ri.waiting.Add(-1)
	case <-ctx.Done():
		ri.waiting.Add(-1)
		return nil, "", ctx.Err()
	}
	defer func() { <-ri.slots }()
	data, err := src.open(ctx)
	if err != nil {
		return nil, "", &imageUnread{err}
	}
	return ri.render(data, req.width, req.format)
}

// render is the picture data holds, width wide, as format ("" for the
// fallback: a jpeg, or a png where something can be seen through)
func (ri *runtimeImages) render(data []byte, width int, format string) ([]byte, string, error) {
	info, dec, err := inspectPicture(data, ri.settings.MaxPixels, maxImageSide)
	if err != nil {
		return nil, "", err
	}
	img, err := safeDecode(dec, data)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", errNotPicture, err)
	}
	out := resizePicture(img, info, width)
	if format == "" {
		format = "jpeg"
		if !opaquePicture(out) {
			format = "png"
		}
	}
	enc := ri.settings.Encoding[format]
	var buf bytes.Buffer
	if err := encodePicture(&buf, out, format, enc.Quality, enc.Effort); err != nil {
		return nil, "", err
	}
	return buf.Bytes(), format, nil
}

// RevalidateImage forgets every size made of the picture src names - the
// same src an <Image> was given: "/photos/a.jpg", "images/team/a.jpg",
// "store:avatars/0f3a" - and asks a CDN that keeps them to drop them, by the
// tag each answer carried. Call it after replacing the file under a key: a
// CDN told of the purge keeps a picture of the store for a year. A file of
// public/ or images/ that changes is a new picture on the next request
// anyway, and a cache in front keeps the old one for maxAge at most, which
// this hurries. A no-op where runtime images are off.
func RevalidateImage(src string) error {
	if strings.TrimSpace(src) == "" {
		return errors.New("borgo.RevalidateImage: an empty src names no picture")
	}
	remote := strings.HasPrefix(src, "https://") || strings.HasPrefix(src, "http://")
	if remote {
		if _, err := parseRemoteSrc(src); err != nil {
			return fmt.Errorf("borgo.RevalidateImage: %q is not the address of a picture as <Image> was given it", src)
		}
	} else if !strings.HasPrefix(src, "/") && !strings.HasPrefix(src, "images/") && !strings.HasPrefix(src, "store:") {
		return fmt.Errorf(`borgo.RevalidateImage: %q is not a src: a path of public/, of images/, "store:" and a key, or the address of a picture of another site`, src)
	}
	tag := imageTag(src)
	if ri := liveImages.Load(); ri != nil {
		ri.cache.forget(tag)
		if remote && ri.remote != nil {
			ri.remote.forget(src)
		}
	}
	emitPurge(purgeKindTag, "borgo-image:"+tag)
	return nil
}

// imageCache is what /_image made, on disk, bounded by bytes: past the bound
// the least recently used go first. One folder per picture, named by its
// tag, so RevalidateImage removes every size of it at once
type imageCache struct {
	dir   string
	limit int64
	mu    sync.Mutex
	total int64
	// tag/key.ext -> its size and when it was last served
	entries map[string]*imageCacheEntry
}

type imageCacheEntry struct {
	size int64
	used time.Time
}

func openImageCache(dir string, limit int64) (*imageCache, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("borgo: the cache of /_image cannot be made at %s: %w (BORGO_IMAGE_CACHE names another directory)", dir, err)
	}
	c := &imageCache{dir: dir, limit: limit, entries: map[string]*imageCacheEntry{}}
	// what a run before this one made: kept, by the time it was written
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if strings.Contains(path.Base(rel), ".part-") {
			os.Remove(p)
			return nil
		}
		if info, err := d.Info(); err == nil && d.Type().IsRegular() {
			c.entries[rel] = &imageCacheEntry{size: info.Size(), used: info.ModTime()}
			c.total += info.Size()
		}
		return nil
	})
	c.mu.Lock()
	c.evict()
	c.mu.Unlock()
	return c, nil
}

func (c *imageCache) resize(limit int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.limit = limit
	c.evict()
}

// touch is get without the picture: the format it is kept in, and whether it is
func (c *imageCache) touch(tag, key string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ext := range imageExtensions {
		if e := c.entries[tag+"/"+key+"."+ext]; e != nil {
			e.used = time.Now()
			return ext, true
		}
	}
	return "", false
}

var imageExtensions = []string{"avif", "webp", "jpeg", "png"}

func (c *imageCache) get(tag, key string) ([]byte, string, bool) {
	for _, ext := range imageExtensions {
		rel := tag + "/" + key + "." + ext
		c.mu.Lock()
		e := c.entries[rel]
		if e != nil {
			e.used = time.Now()
		}
		c.mu.Unlock()
		if e == nil {
			continue
		}
		body, err := os.ReadFile(filepath.Join(c.dir, filepath.FromSlash(rel)))
		if err != nil {
			c.mu.Lock()
			if c.entries[rel] == e {
				delete(c.entries, rel)
				c.total -= e.size
			}
			c.mu.Unlock()
			return nil, "", false
		}
		return body, ext, true
	}
	return nil, "", false
}

// read is one file of a picture's folder that is not a size of it: the
// bytes a picture of another site was fetched as
func (c *imageCache) read(tag, name, ext string) ([]byte, bool) {
	rel := tag + "/" + name + "." + ext
	c.mu.Lock()
	e := c.entries[rel]
	if e != nil {
		e.used = time.Now()
	}
	c.mu.Unlock()
	if e == nil {
		return nil, false
	}
	body, err := os.ReadFile(filepath.Join(c.dir, filepath.FromSlash(rel)))
	return body, err == nil
}

func (c *imageCache) put(tag, key, ext string, body []byte) error {
	if int64(len(body)) > c.limit {
		return nil
	}
	dir := filepath.Join(c.dir, tag)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	rel := tag + "/" + key + "." + ext
	part := filepath.Join(dir, key+".part-"+newUploadKey()[:8])
	if err := os.WriteFile(part, body, 0o600); err != nil {
		os.Remove(part)
		return err
	}
	if err := os.Rename(part, filepath.Join(c.dir, filepath.FromSlash(rel))); err != nil {
		os.Remove(part)
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if old := c.entries[rel]; old != nil {
		c.total -= old.size
	}
	c.entries[rel] = &imageCacheEntry{size: int64(len(body)), used: time.Now()}
	c.total += int64(len(body))
	c.evict()
	return nil
}

// evict removes the least recently used until the cache is a tenth under its
// bound, so a cache at its bound does not remove a file for every one it adds.
// Called with mu held
func (c *imageCache) evict() {
	if c.total <= c.limit {
		return
	}
	target := c.limit - c.limit/10
	type item struct {
		rel string
		e   *imageCacheEntry
	}
	items := make([]item, 0, len(c.entries))
	for rel, e := range c.entries {
		items = append(items, item{rel, e})
	}
	slices.SortFunc(items, func(a, b item) int { return a.e.used.Compare(b.e.used) })
	for _, it := range items {
		if c.total <= target {
			break
		}
		os.Remove(filepath.Join(c.dir, filepath.FromSlash(it.rel)))
		delete(c.entries, it.rel)
		c.total -= it.e.size
	}
}

// forget removes every size of one picture
func (c *imageCache) forget(tag string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for rel, e := range c.entries {
		if strings.HasPrefix(rel, tag+"/") {
			delete(c.entries, rel)
			c.total -= e.size
		}
	}
	os.RemoveAll(filepath.Join(c.dir, tag))
}

// spelledOnDisk is whether the file root holds at name is spelled as name
// is. Always, on a disk that keeps case apart; on one that folds it the
// names of each folder on the way are read and compared. Measured on the
// name itself: the same name in the other case is the same file, or is not.
func spelledOnDisk(root *os.Root, name string) bool {
	swapped := []byte(name)
	for i, c := range swapped {
		switch {
		case 'a' <= c && c <= 'z':
			swapped[i] = c - 'a' + 'A'
		case 'A' <= c && c <= 'Z':
			swapped[i] = c - 'A' + 'a'
		}
	}
	if string(swapped) == name {
		return true
	}
	at, err := root.Lstat(name)
	if err != nil {
		return true
	}
	other, err := root.Lstat(string(swapped))
	if err != nil || !os.SameFile(at, other) {
		return true
	}
	parent := "."
	for _, segment := range strings.Split(name, "/") {
		dir, err := root.Open(parent)
		if err != nil {
			return false
		}
		names, err := dir.Readdirnames(-1)
		dir.Close()
		if err != nil || !slices.Contains(names, segment) {
			return false
		}
		parent = path.Join(parent, segment)
	}
	return true
}
