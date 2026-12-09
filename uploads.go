package borgo

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/storage"
)

// Uploads stores the files a form sent and serves them back. Decoding is
// BindMultipart's; what to keep about a file - its owner, what it belongs to
// - is the app's, which needs it to authorize a download anyway. Uploads
// owns the part every app gets wrong the same way: what the bytes are, where
// they live, under which name, and the headers a download goes out with.
type Uploads struct {
	// Dir holds the files, created 0700 on the first Save. In development a
	// directory inside the app must be in .gitignore, or every upload
	// rebuilds it; in a container, a volume mounted at the directory the
	// image owns - not below it.
	Dir string
	// Types lists the media types a file may sniff as ("image/png"; case and
	// parameters are ignored); empty accepts any.
	Types []string
	// Store, when set, holds the files in place of Dir: a bucket of an
	// S3-compatible service (storage.NewS3, storage.FromEnv) or a directory
	// (storage.Disk). The keys, the sniffing, Types and the headers Serve
	// answers with are the same either way. Dir is not read when Store is set.
	Store storage.Store
	// MaxSize is the most bytes one file may have, for Receive; 0 is as many
	// as the body may carry, which BORGO_MAX_BODY bounds.
	MaxSize int64
}

// Stored is what Save learned and Serve needs: keep it beside whatever the
// app knows about the file.
type Stored struct {
	// Key names the file in Dir: 32 hex characters, never the client's name.
	Key string `json:"key"`
	// Name is the client's file name with any path and control characters
	// removed: shown back to people, never used as a path.
	Name string `json:"name"`
	// Type is what the bytes sniff as (http.DetectContentType), not what
	// the client claimed.
	Type string `json:"type"`
	Size int64  `json:"size"`
}

var (
	// ErrNoUpload: the form's file field was left empty.
	ErrNoUpload = errors.New("borgo.File: no file was uploaded for this field")
	// ErrUploadType: the bytes sniff as a type Uploads.Types does not list.
	ErrUploadType = errors.New("borgo.Uploads: this type of file is not accepted")
	// ErrUploadTooLarge: SaveReader read more bytes than it was told to take.
	ErrUploadTooLarge = errors.New("borgo.Uploads: the file is larger than the limit")
)

// the media types a browser may show in the page rather than download: images
// it decodes and never runs. Everything else is an attachment
var inlineTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

// what ServePreview lets a page of this origin show in a frame: a document a
// browser opens in a viewer of its own, which runs apart from the page
// around it. Not html, not svg - those run as the page
var previewTypes = []string{"application/pdf"}

// Save writes the file under a random key. A write that fails leaves nothing
// behind.
func (u *Uploads) Save(f File) (Stored, error) {
	src, err := f.Open()
	if err != nil {
		return Stored{}, err
	}
	defer src.Close()
	return u.save(context.Background(), src, f.Name, f.Size, -1)
}

// SaveReader is Save for bytes that did not arrive in a form: a file the
// server fetched, generated or unpacked. The same sniffing, the same Types,
// the same random key, and nothing left behind when it fails.
//
// max is the most bytes it will take, and it is not optional: a form's file is
// bounded by BindMultipart before Save sees it, and a reader is bounded by
// nothing - a response body can go on for as long as the other side likes.
// One byte more is ErrUploadTooLarge.
func (u *Uploads) SaveReader(name string, r io.Reader, maxBytes int64) (Stored, error) {
	if r == nil {
		return Stored{}, ErrNoUpload
	}
	return u.save(context.Background(), r, name, -1, max(maxBytes, 0))
}

// save stores what src holds: size bytes, or -1 when not known; at most max
// bytes, or any number when max is negative
func (u *Uploads) save(ctx context.Context, src io.Reader, name string, size, max int64) (Stored, error) {
	head := make([]byte, 512)
	n, err := io.ReadFull(src, head)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return Stored{}, err
	}
	kind := http.DetectContentType(head[:n])
	if len(u.Types) > 0 {
		warnUnsniffable(u.Types)
		media, _, _ := mime.ParseMediaType(kind)
		if !slices.ContainsFunc(u.Types, func(t string) bool { return sameMediaType(t, media) }) {
			return Stored{}, fmt.Errorf("%w: %s", ErrUploadType, media)
		}
	}
	if max >= 0 && (size > max || int64(n) > max) {
		return Stored{}, fmt.Errorf("%w: more than %d bytes", ErrUploadTooLarge, max)
	}
	if u.Store != nil {
		return u.saveInStore(ctx, src, head[:n], name, kind, size, max)
	}
	if max >= 0 {
		// one past the limit, so "exactly max" and "more than max" are told apart
		src = io.LimitReader(src, max+1-int64(n))
	}
	stored, err := u.saveOnDisk(head[:n], src, name, kind)
	if err != nil {
		return Stored{}, err
	}
	if max >= 0 && stored.Size > max {
		os.Remove(filepath.Join(u.Dir, stored.Key))
		return Stored{}, fmt.Errorf("%w: more than %d bytes", ErrUploadTooLarge, max)
	}
	return stored, nil
}

// saveInStore puts the bytes in the Store: a file that can be read again from
// its start is handed over as it is, so a bucket hashes it where it lies;
// anything else goes over as the bytes already read and the rest
func (u *Uploads) saveInStore(ctx context.Context, src io.Reader, head []byte, name, kind string, size, max int64) (Stored, error) {
	body := io.MultiReader(bytes.NewReader(head), src)
	if rs, ok := src.(io.ReadSeeker); ok && size >= 0 {
		if _, err := rs.Seek(0, io.SeekStart); err == nil {
			body = rs
		}
	}
	stored := Stored{Key: newUploadKey(), Name: cleanUploadName(name), Type: kind}
	// the store's Max of 0 is no limit; a limit of 0 was refused above for
	// any byte, so only an empty body comes here with it
	limit := max
	if limit < 0 {
		limit = 0
	}
	info, err := u.Store.Put(ctx, stored.Key, body, size, storage.PutOptions{ContentType: kind, Max: limit})
	if errors.Is(err, storage.ErrTooLarge) {
		return Stored{}, fmt.Errorf("%w: more than %d bytes", ErrUploadTooLarge, max)
	}
	if err != nil {
		return Stored{}, err
	}
	stored.Size = info.Size
	return stored, nil
}

func (u *Uploads) saveOnDisk(head []byte, src io.Reader, name, kind string) (Stored, error) {
	if err := os.MkdirAll(u.Dir, 0o700); err != nil {
		return Stored{}, dirError(u.Dir, err)
	}
	stored := Stored{Key: newUploadKey(), Name: cleanUploadName(name), Type: kind}
	path := filepath.Join(u.Dir, stored.Key)
	dst, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return Stored{}, dirError(u.Dir, err)
	}
	written, err := dst.Write(head)
	if err == nil {
		var rest int64
		rest, err = io.Copy(dst, src)
		stored.Size = int64(written) + rest
	}
	// a close that fails is a write that failed: the bytes may not be there
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(path)
		return Stored{}, err
	}
	return stored, nil
}

// Serve answers with the file, once the caller has decided this request may
// have it. The file goes out as what it sniffed as, never sniffed again by
// the browser, sandboxed if it is opened as a page, kept out of shared
// caches, and inline only for the images a browser draws without running.
func (u *Uploads) Serve(w http.ResponseWriter, r *http.Request, s Stored) {
	u.serve(w, r, s, false)
}

// ServePreview is Serve for a file the page wants to show, not hand over: a
// pdf goes out inline and may be framed by a page of this same origin, and
// by nobody else's. Any other type is served exactly as Serve serves it, so
// calling this for every file a room holds widens nothing but the pdf.
//
// The page that frames it needs no change to borgo's default policy:
// default-src 'self' covers a frame of the app's own address. An <object>
// or an <embed> stays refused, as object-src 'none' says.
func (u *Uploads) ServePreview(w http.ResponseWriter, r *http.Request, s Stored) {
	u.serve(w, r, s, true)
}

func (u *Uploads) serve(w http.ResponseWriter, r *http.Request, s Stored, preview bool) {
	if !validUploadKey(s.Key) {
		http.NotFound(w, r)
		return
	}
	var (
		content io.ReadSeeker
		modTime time.Time
	)
	if u.Store != nil {
		obj, err := u.Store.Open(r.Context(), s.Key)
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			log.Printf("borgo.Uploads: reading %s from %s: %v", s.Key, u.Store.Name(), err)
			http.Error(w, "the file store did not answer", http.StatusServiceUnavailable)
			return
		}
		defer obj.Close()
		content, modTime = obj, obj.Info().ModTime
	} else {
		// only a file Save could have written: a link in Dir pointing out of it
		// is not one
		path := filepath.Join(u.Dir, s.Key)
		link, err := os.Lstat(path)
		if err != nil || !link.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		file, err := os.Open(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			http.NotFound(w, r)
			return
		}
		content, modTime = file, info.ModTime()
	}
	media, _, _ := mime.ParseMediaType(s.Type)
	disposition := "attachment"
	if slices.Contains(inlineTypes, media) {
		disposition = "inline"
	}
	h := w.Header()
	contentType := s.Type
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	h.Set("Content-Type", contentType)
	h.Set("X-Content-Type-Options", "nosniff")
	if preview && slices.Contains(previewTypes, media) {
		// no sandbox: a browser's own viewer does not open inside one. What
		// replaces it is who may frame the file, said twice, for the
		// browsers that read one header and the ones that read the other
		disposition = "inline"
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'")
		h.Set("X-Frame-Options", "SAMEORIGIN")
	} else {
		h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	}
	h.Set("Cache-Control", "private, no-cache")
	h.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": cleanUploadName(s.Name)}))
	http.ServeContent(w, r, "", modTime, content)
}

// SignedURL is an address the file can be downloaded from without the app,
// until ttl has passed - for a Store that can sign one, as a bucket can
// (storage.Signer). The address answers with the type the file sniffed as,
// inline for the images Serve shows inline and as an attachment named as
// Serve names it otherwise. It is a bearer token: make it once the request
// has been authorized, as Serve is called. storage.ErrUnsupported for a
// Store that cannot sign, and for Dir.
func (u *Uploads) SignedURL(ctx context.Context, s Stored, ttl time.Duration) (string, error) {
	if !validUploadKey(s.Key) {
		return "", fmt.Errorf("borgo.Uploads: %q is not a key Save made", s.Key)
	}
	signer, ok := u.Store.(storage.Signer)
	if !ok {
		return "", storage.ErrUnsupported
	}
	media, _, _ := mime.ParseMediaType(s.Type)
	disposition := "attachment"
	if slices.Contains(inlineTypes, media) {
		disposition = "inline"
	}
	contentType := s.Type
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	return signer.SignedURL(ctx, s.Key, ttl, storage.SignOptions{
		ContentType: contentType,
		Disposition: mime.FormatMediaType(disposition, map[string]string{"filename": cleanUploadName(s.Name)}),
	})
}

// Remove deletes the file; one already gone is not an error.
func (u *Uploads) Remove(key string) error {
	if !validUploadKey(key) {
		return fmt.Errorf("borgo.Uploads: %q is not a key Save made", key)
	}
	if u.Store != nil {
		return u.Store.Delete(context.Background(), key)
	}
	if err := os.Remove(filepath.Join(u.Dir, key)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// newUploadKey is 128 random bits; a variable so a test can make two
// saves collide and see the second refused rather than overwrite the first
var newUploadKey = func() string {
	key := make([]byte, 16)
	rand.Read(key)
	return hex.EncodeToString(key)
}

// sameMediaType compares an entry of Types, written by hand with any case
// and perhaps a parameter, to a sniffed media type
func sameMediaType(entry, media string) bool {
	want, _, err := mime.ParseMediaType(entry)
	return err == nil && want == media
}

func validUploadKey(key string) bool {
	if len(key) != 32 {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	return true
}

// cleanUploadName keeps the last path element of either separator, drops
// control characters and invalid utf-8, and caps it at 255 bytes.
func cleanUploadName(name string) string {
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	var b strings.Builder
	for _, r := range strings.ToValidUTF8(name, "") {
		// control characters, and the invisible format ones - a right-to-left
		// override shows invoice<U+202E>gnp.exe as invoiceexe.png (found by the
		// verifier of phase 6)
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || unicode.Is(unicode.Cf, r) {
			continue
		}
		if b.Len()+utf8.RuneLen(r) > 255 {
			break
		}
		b.WriteRune(r)
	}
	name = strings.TrimSpace(b.String())
	if name == "" || name == "." || name == ".." {
		return "file"
	}
	return name
}

// dirError names the directory, and on a refused permission the trap a
// container sets: a volume mounted below a directory the image owns is
// created by root, and the app does not run as root
func dirError(dir string, err error) error {
	if errors.Is(err, fs.ErrPermission) {
		return fmt.Errorf("borgo.Uploads: cannot write to %s: %w (in a container, mount the volume at a directory the image creates for the app's user, not below it)", dir, err)
	}
	return fmt.Errorf("borgo.Uploads: cannot write to %s: %w", dir, err)
}

// what http.DetectContentType can answer: an entry of Types outside this
// list never matches, and every genuine file of that type is refused - an
// svg sniffs as text/xml or text/plain, a docx as application/zip, json and
// csv as text/plain (found by hunt 3). Said once per entry, at the first
// upload, rather than refused: the app's config is what is wrong
var sniffable = []string{
	"application/octet-stream", "application/ogg", "application/pdf", "application/postscript",
	"application/vnd.ms-fontobject", "application/wasm", "application/x-gzip", "application/x-rar-compressed",
	"application/zip", "audio/aiff", "audio/midi", "audio/mpeg", "audio/wave",
	"font/collection", "font/otf", "font/ttf", "font/woff", "font/woff2", "image/bmp", "image/gif",
	"image/jpeg", "image/png", "image/webp", "image/x-icon", "text/html", "text/plain", "text/xml",
	"video/avi", "video/mp4", "video/webm",
}

var unsniffableWarned sync.Map

func warnUnsniffable(types []string) {
	for _, t := range types {
		if slices.ContainsFunc(sniffable, func(s string) bool { return sameMediaType(t, s) }) {
			continue
		}
		if _, seen := unsniffableWarned.LoadOrStore(strings.ToLower(t), true); !seen {
			log.Printf("borgo.Uploads: Types lists %q, which content sniffing never reports - no file is ever accepted as it; list what such a file sniffs as (text/xml, text/plain, application/zip...)", t)
		}
	}
}
