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

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
	"github.com/LuigiDavideMicca/borgo/v2/storage"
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
	// Prefix is the folder of the store - or of Dir - the files are kept in:
	// "avatars/" keeps faces apart from attachments in one bucket, each kind
	// of file with an Uploads of its own. Lower-case letters, digits, dots,
	// dashes and underscores, in segments joined by slashes; the slash at
	// its end may be left out. Stored.Key never carries it, so a key stays a
	// key wherever the folder moves. Empty is the top of the store, as it
	// always was.
	Prefix string
}

// Stored is what Save learned and Serve needs: keep it beside whatever the
// app knows about the file.
type Stored struct {
	// Key names the file in Dir, or in Store, below Prefix: 32 hex
	// characters, never the client's name. A copy the app made of a file -
	// a smaller picture, a page of a document - may be kept under the key
	// of the file and a suffix of its own, "<key>.640", by SaveAs; Serve,
	// ServePreview, SignedURL and Remove take those keys too.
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
	return u.SaveContext(context.Background(), f)
}

// SaveContext is Save with the request's context: a client that leaves
// in the middle of an upload ends the write to a bucket with it, and
// nothing is left behind.
func (u *Uploads) SaveContext(ctx context.Context, f File) (Stored, error) {
	src, err := f.Open()
	if err != nil {
		return Stored{}, err
	}
	defer src.Close()
	return u.save(ctx, src, "", f.Name, f.Size, -1)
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
	return u.SaveReaderContext(context.Background(), name, r, maxBytes)
}

// SaveReaderContext is SaveReader with a context, which ends the write to
// a bucket when it ends.
func (u *Uploads) SaveReaderContext(ctx context.Context, name string, r io.Reader, maxBytes int64) (Stored, error) {
	if r == nil {
		return Stored{}, ErrNoUpload
	}
	return u.save(ctx, r, "", name, -1, max(maxBytes, 0))
}

// SaveAs is SaveReaderContext under a key the app chose: a copy of a file
// it already keeps, named by that file's key and a suffix of the app's own
// - "<key>.640" for a smaller picture, "<key>.p1" for a page - so that the
// copy is found from the file, and goes where the file goes. The suffix is
// a dot and 1 to 16 lower-case letters, digits, dashes and underscores; a
// key of 32 hex characters alone is taken too. A key SaveAs wrote before
// is written again, whole or not at all. The same sniffing and Types as
// Save, the same headers from Serve.
func (u *Uploads) SaveAs(ctx context.Context, key, name string, r io.Reader, maxBytes int64) (Stored, error) {
	if !validUploadKey(key) {
		return Stored{}, fmt.Errorf("borgo.Uploads: %q is not a key Save made, with or without a suffix", key)
	}
	if r == nil {
		return Stored{}, ErrNoUpload
	}
	return u.save(ctx, r, key, name, -1, max(maxBytes, 0))
}

// save stores what src holds: size bytes, or -1 when not known; at most max
// bytes, or any number when max is negative. key is the one to keep it
// under, written again if it is there; "" is a new random one, never
// written over
func (u *Uploads) save(ctx context.Context, src io.Reader, key, name string, size, max int64) (Stored, error) {
	ctx, prefix, err := u.place(ctx)
	if err != nil {
		return Stored{}, err
	}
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
		return u.saveInStore(ctx, u.Store, prefix, src, head[:n], key, name, kind, size, max)
	}
	if key != "" {
		// a key of the app's: written again whole, which the directory store
		// does by a part renamed over the old file
		return u.saveInStore(ctx, storage.Disk{Dir: u.dir(prefix)}, "", src, head[:n], key, name, kind, size, max)
	}
	if max >= 0 {
		// one past the limit, so "exactly max" and "more than max" are told apart
		src = io.LimitReader(src, max+1-int64(n))
	}
	stored, err := u.saveOnDisk(u.dir(prefix), head[:n], src, name, kind)
	if err != nil {
		return Stored{}, err
	}
	if max >= 0 && stored.Size > max {
		os.Remove(filepath.Join(u.dir(prefix), stored.Key))
		return Stored{}, fmt.Errorf("%w: more than %d bytes", ErrUploadTooLarge, max)
	}
	return stored, nil
}

// place is prefix with, before it, the folder of the tenant ctx is for: in an
// app with tenants a key of one is no file of another's. The context it
// returns tells the store that the folder is in the key already.
func (u *Uploads) place(ctx context.Context) (context.Context, string, error) {
	folder, err := tenant.Folder(ctx)
	if err != nil {
		return ctx, "", err
	}
	prefix, err := u.prefix()
	return tenant.Placed(ctx), folder + prefix, err
}

// prefix is Prefix as the store's keys begin with it: "" or segments
// ending in a slash
func (u *Uploads) prefix() (string, error) {
	p := strings.TrimSuffix(u.Prefix, "/")
	if p == "" {
		return "", nil
	}
	if len(p) > 200 {
		return "", fmt.Errorf("borgo.Uploads: Prefix %q is longer than 200", u.Prefix)
	}
	for _, seg := range strings.Split(p, "/") {
		ok := seg != "" && seg[0] != '.' && seg[len(seg)-1] != '.'
		for i := 0; ok && i < len(seg); i++ {
			c := seg[i]
			ok = 'a' <= c && c <= 'z' || '0' <= c && c <= '9' || c == '.' || c == '-' || c == '_'
		}
		if !ok {
			return "", fmt.Errorf("borgo.Uploads: Prefix %q is not a folder: lower-case letters, digits, dots, dashes and underscores, in segments joined by slashes", u.Prefix)
		}
	}
	return p + "/", nil
}

// dir is the directory the files are in when there is no Store
func (u *Uploads) dir(prefix string) string {
	if prefix == "" {
		return u.Dir
	}
	return filepath.Join(u.Dir, filepath.FromSlash(prefix))
}

// saveInStore puts the bytes in the Store: a file that can be read again from
// its start is handed over as it is, so a bucket hashes it where it lies;
// anything else goes over as the bytes already read and the rest
func (u *Uploads) saveInStore(ctx context.Context, store storage.Store, prefix string, src io.Reader, head []byte, key, name, kind string, size, max int64) (Stored, error) {
	body := io.MultiReader(bytes.NewReader(head), src)
	if rs, ok := src.(io.ReadSeeker); ok && size >= 0 {
		if _, err := rs.Seek(0, io.SeekStart); err == nil {
			body = rs
		}
	}
	if key == "" {
		key = newUploadKey()
	}
	stored := Stored{Key: key, Name: cleanUploadName(name), Type: kind}
	// the store's Max of 0 is no limit; a limit of 0 was refused above for
	// any byte, so only an empty body comes here with it
	limit := max
	if limit < 0 {
		limit = 0
	}
	info, err := store.Put(ctx, prefix+stored.Key, body, size, storage.PutOptions{ContentType: kind, Max: limit})
	if errors.Is(err, storage.ErrTooLarge) {
		return Stored{}, fmt.Errorf("%w: more than %d bytes", ErrUploadTooLarge, max)
	}
	if err != nil {
		return Stored{}, err
	}
	stored.Size = info.Size
	return stored, nil
}

func (u *Uploads) saveOnDisk(dir string, head []byte, src io.Reader, name, kind string) (Stored, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return Stored{}, dirError(dir, err)
	}
	stored := Stored{Key: newUploadKey(), Name: cleanUploadName(name), Type: kind}
	path := filepath.Join(dir, stored.Key)
	dst, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return Stored{}, dirError(dir, err)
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
	ctx, prefix, err := u.place(r.Context())
	if err != nil {
		log.Print(err)
		http.Error(w, "the file store is not configured", http.StatusInternalServerError)
		return
	}
	var (
		content io.ReadSeeker
		modTime time.Time
	)
	if u.Store != nil {
		obj, err := u.Store.Open(ctx, prefix+s.Key)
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
		root, err := os.OpenRoot(u.dir(prefix))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer root.Close()
		link, err := root.Lstat(s.Key)
		if err != nil || !link.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		// by the root, and not os.Open: on windows that one keeps SaveAs from
		// putting a new copy in the file's place while this one is read
		file, err := root.Open(s.Key)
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
	ctx, prefix, err := u.place(ctx)
	if err != nil {
		return "", err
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
	return signer.SignedURL(ctx, prefix+s.Key, ttl, storage.SignOptions{
		ContentType: contentType,
		Disposition: mime.FormatMediaType(disposition, map[string]string{"filename": cleanUploadName(s.Name)}),
	})
}

// Open reads back a file Save kept, for code that needs its bytes: an
// export, the words in a document. The caller closes it. A key Serve answers
// 404 for is storage.ErrNotFound, as a file that is not there is.
func (u *Uploads) Open(ctx context.Context, key string) (storage.Object, error) {
	if !validUploadKey(key) {
		return nil, storage.ErrNotFound
	}
	ctx, prefix, err := u.place(ctx)
	if err != nil {
		return nil, err
	}
	if u.Store != nil {
		return u.Store.Open(ctx, prefix+key)
	}
	return storage.Disk{Dir: u.dir("")}.Open(ctx, prefix+key)
}

// Remove deletes the file; one already gone is not an error. The copies
// SaveAs kept under the file's key and a suffix are the app's to remove,
// each by its own key.
//
// In an app with tenants it is RemoveContext, which knows whose the file is.
func (u *Uploads) Remove(key string) error {
	return u.RemoveContext(context.Background(), key)
}

// RemoveContext is Remove with the request's context, which ends a delete in a
// bucket when it ends.
func (u *Uploads) RemoveContext(ctx context.Context, key string) error {
	if !validUploadKey(key) {
		return fmt.Errorf("borgo.Uploads: %q is not a key Save made", key)
	}
	ctx, prefix, err := u.place(ctx)
	if err != nil {
		return err
	}
	if u.Store != nil {
		return u.Store.Delete(ctx, prefix+key)
	}
	if err := os.Remove(filepath.Join(u.dir(prefix), key)); err != nil && !errors.Is(err, fs.ErrNotExist) {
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

// validUploadKey is a key Save made - 32 lower-case hex characters - or
// one with a suffix SaveAs takes: a dot and 1 to 16 lower-case letters,
// digits, dashes and underscores. Neither has a path in it, and neither
// is a name Windows keeps for a device
func validUploadKey(key string) bool {
	if len(key) < 32 {
		return false
	}
	for i := 0; i < 32; i++ {
		c := key[i]
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	suffix := key[32:]
	if suffix == "" {
		return true
	}
	if suffix[0] != '.' || len(suffix) < 2 || len(suffix) > 17 {
		return false
	}
	for i := 1; i < len(suffix); i++ {
		c := suffix[i]
		if !('a' <= c && c <= 'z' || '0' <= c && c <= '9' || c == '-' || c == '_') {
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
