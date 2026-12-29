// Package storage is where the bytes of an app's files live: a directory of
// this machine, or a bucket of a service that speaks Amazon S3's protocol.
// One Store, chosen by settings, so where the files are is a deployment's
// decision and not a question every handler asks.
//
// A Store knows keys and bytes and nothing about who may read them. The app
// decides that before it opens anything, and then streams the bytes itself,
// or hands out a URL that expires, where the store can sign one. Nothing here
// makes a file reachable without the app.
//
// borgo.Uploads stores through a Store when its Store field is set, with the
// sniffing, the random keys and the headers it already had; this package is
// what it stores through, and what an app uses directly for a file it names
// itself.
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

var (
	// ErrNotFound: no file under that key.
	ErrNotFound = errors.New("storage: no such file")
	// ErrInvalidKey: the key is not one ValidKey accepts. Nothing is read or
	// written under it.
	ErrInvalidKey = errors.New("storage: not a valid key")
	// ErrKeyConflict: a Disk was asked to Put a key that is the folder of
	// keys it holds, or lies under a key it holds: "a" beside "a/b". A
	// directory cannot keep both, where a bucket can; nor, on a disk that
	// folds case, two keys that differ by case alone. Nothing is written.
	ErrKeyConflict = errors.New("storage: the key is the folder of another key, or lies under one")
	// ErrTooLarge: more bytes came than PutOptions.Max allows, or than the
	// size Put was told. Nothing is kept under the key.
	ErrTooLarge = errors.New("storage: the file is larger than the limit")
	// ErrUnsupported: the store cannot do this, as a directory cannot sign a URL.
	ErrUnsupported = errors.New("storage: this store cannot do that")
)

// Store holds files under keys.
//
// The interface is the promise and will not grow: a capability only some
// stores have, as signing a URL, is an interface of its own (Signer) that a
// caller asks for with a type assertion.
type Store interface {
	// Put writes what r holds under key, replacing what was there, and says
	// what it wrote. size is the number of bytes r holds, or -1 when it is
	// not known: they are counted as they come. A write that fails, or one
	// that is more than opts.Max or than size, leaves nothing readable under
	// the key and nothing half-written beside it.
	Put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error)
	// Open is the file under key, to be read and seeked in, as a download
	// with a range asks. ErrNotFound when there is none.
	Open(ctx context.Context, key string) (Object, error)
	// Stat is what is known of the file under key without reading it.
	// ErrNotFound when there is none.
	Stat(ctx context.Context, key string) (Info, error)
	// Delete removes the file; one already gone is not an error.
	Delete(ctx context.Context, key string) error
	// Name says where the files are, for a log line: never a secret.
	Name() string
}

// PutOptions is how Put writes.
type PutOptions struct {
	// ContentType is kept with the file where the store keeps one (a bucket),
	// and given back by Stat. "" is application/octet-stream. A directory
	// keeps none and sniffs the first bytes instead.
	ContentType string
	// Max is the most bytes Put takes from r; one more is ErrTooLarge, and
	// nothing is kept. 0 is no limit but size.
	Max int64
}

// Info is what a store knows of a file.
type Info struct {
	Key  string
	Size int64
	// when it was last written
	ModTime time.Time
	// what Put was told, for a bucket; what the first bytes sniff as, for a
	// directory
	ContentType string
	// an opaque tag that changes when the bytes do: the bucket's ETag, or the
	// size and the time of a file on disk. Never empty for a stored file
	ETag string
}

// Object is one file being read.
type Object interface {
	io.ReadSeekCloser
	Info() Info
}

// Signer is a store that can hand out an address the file can be read at
// without the app, until a time. A bucket can; a directory cannot.
type Signer interface {
	// SignedURL is an address that answers a GET for the file under key until
	// ttl has passed, and is refused after. It is a bearer token: whoever
	// holds it reads the file, so hand it to the person the app has already
	// decided may.
	SignedURL(ctx context.Context, key string, ttl time.Duration, opts SignOptions) (string, error)
}

// SignOptions is what a signed address answers with.
type SignOptions struct {
	// ContentType is the Content-Type the file is answered with; "" keeps the
	// one it was stored with.
	ContentType string
	// Disposition is the Content-Disposition, as mime.FormatMediaType writes
	// it: `attachment; filename="report.pdf"`. "" keeps the store's, which is
	// none.
	Disposition string
}

// MaxSignedTTL is the longest a signed address lives: seven days, the most
// Amazon S3 accepts.
const MaxSignedTTL = 7 * 24 * time.Hour

// place is where the file of key is kept: under the key itself, and in an
// app with tenants in the folder of the tenant ctx is for, tenants/<id>/. The
// caller neither writes nor reads that folder, so a key a request carries
// names a file of its own tenant and no other's. Work across tenants
// (borgo.AcrossTenants) sees the whole store, the folders by their names.
func place(ctx context.Context, key string) (string, error) {
	if !ValidKey(key) {
		return "", invalid(key)
	}
	folder, err := tenant.Place(ctx)
	if err != nil {
		return "", err
	}
	if folder == "" {
		return key, nil
	}
	if key = folder + key; !ValidKey(key) {
		return "", invalid(key)
	}
	return key, nil
}

func named(info Info, key string) Info {
	if info.Key != "" {
		info.Key = key
	}
	return info
}

// ValidKey says whether key is one a Store reads or writes: 1 to 1024 bytes
// of segments separated by "/", each 1 to 255 of the letters A to Z and a to
// z, the digits, ".", "_" and "-", none beginning with a dot, none ending
// with one, and none a name Windows keeps for a device (con, nul, com1...).
// At most 16 segments. Nothing else is accepted, so no key a request carries
// can climb out of the place the files are kept, on a disk or in a bucket, or
// name a hidden file or a part being written.
func ValidKey(key string) bool {
	if key == "" || len(key) > 1024 {
		return false
	}
	segments := strings.Split(key, "/")
	if len(segments) > 16 {
		return false
	}
	for _, s := range segments {
		if !validSegment(s) {
			return false
		}
	}
	return true
}

func validSegment(s string) bool {
	if s == "" || len(s) > 255 || s[0] == '.' || s[len(s)-1] == '.' {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	base, _, _ := strings.Cut(strings.ToLower(s), ".")
	switch base {
	case "con", "prn", "aux", "nul", "conin$", "conout$":
		return false
	}
	if len(base) == 4 && (strings.HasPrefix(base, "com") || strings.HasPrefix(base, "lpt")) && base[3] >= '0' && base[3] <= '9' {
		return false
	}
	return true
}

func invalid(key string) error {
	if len(key) > 80 {
		key = key[:80] + "…"
	}
	return fmt.Errorf("%w: %q - segments of letters, digits, '.', '_' and '-', separated by '/'", ErrInvalidKey, key)
}
