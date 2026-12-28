package storage

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Disk keeps the files in a directory of this machine, a key's segments as
// its folders. The directory and the folders under it are created 0700 and
// the files 0600, on the first Put that needs them.
//
// Every file is reached through an os.Root opened on Dir, so a symbolic link
// inside it can never lead a key outside it; a link where a file should be
// is not a file Put wrote, and is not found.
type Disk struct {
	Dir string
}

// Name is "the directory <Dir>".
func (d Disk) Name() string { return "the directory " + d.Dir }

func (d Disk) root() (*os.Root, error) {
	if d.Dir == "" {
		return nil, errors.New("storage: Disk.Dir is empty")
	}
	return os.OpenRoot(d.Dir)
}

// Put writes beside the key's name and moves the file onto it when it is
// whole: a reader never sees half a file, and a write that fails leaves
// nothing behind.
func (d Disk) Put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error) {
	at, err := place(ctx, key)
	if err != nil {
		return Info{}, err
	}
	info, err := d.put(ctx, at, r, size, opts)
	return named(info, key), err
}

func (d Disk) put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error) {
	if !ValidKey(key) {
		return Info{}, invalid(key)
	}
	if err := tooLarge(size, opts.Max); err != nil {
		return Info{}, err
	}
	if err := os.MkdirAll(d.Dir, 0o700); err != nil {
		return Info{}, dirError(d.Dir, err)
	}
	root, err := d.root()
	if err != nil {
		return Info{}, dirError(d.Dir, err)
	}
	defer root.Close()
	dir := path.Dir(key)
	// a name ValidKey refuses, so no key ever opens a part being written
	part := path.Join(dir, ".part-"+randomHex(8))
	var file *os.File
	// twice: a Delete beside this Put may take the folder away as its last
	// file goes, between the making of it and the opening of the part
	for range 2 {
		if dir != "." {
			if err := root.MkdirAll(dir, 0o700); err != nil {
				if d.keyAbove(root, dir) {
					return Info{}, conflict(key)
				}
				return Info{}, dirError(d.Dir, err)
			}
		}
		// a folder of another spelling answered for this one: the file
		// would be kept under a key nobody asked for
		if dir != "." && !spelledExactly(root, dir) {
			return Info{}, conflict(key)
		}
		file, err = root.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil || !notFound(err) {
			break
		}
	}
	if err != nil {
		return Info{}, dirError(d.Dir, err)
	}
	_, err = copyBounded(ctx, file, r, size, opts.Max)
	// a close that fails is a write that failed: the bytes may not be there
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		// keys live under this one: a directory cannot be both, and Rename
		// says so in each system's own words
		if at, statErr := root.Lstat(key); statErr == nil && (at.IsDir() || !spelledExactly(root, key)) {
			// or a file of another spelling lives here, on a disk that
			// folds case: this Put would replace another key's file
			err = conflict(key)
		} else {
			err = root.Rename(part, key)
		}
	}
	if err != nil {
		root.Remove(part)
		return Info{}, err
	}
	return d.stat(ctx, key)
}

// keyAbove is whether a file stands where a folder of the key would be:
// "a" kept, and "a/b" asked for
func (d Disk) keyAbove(root *os.Root, dir string) bool {
	for at := dir; at != "." && at != "/"; at = path.Dir(at) {
		if info, err := root.Lstat(at); err == nil && !info.IsDir() {
			return true
		}
	}
	return false
}

func conflict(key string) error {
	return fmt.Errorf("%w: %q", ErrKeyConflict, key)
}

func (d Disk) Open(ctx context.Context, key string) (Object, error) {
	at, err := place(ctx, key)
	if err != nil {
		return nil, err
	}
	obj, err := d.open(ctx, at)
	if err != nil {
		return nil, err
	}
	obj.info = named(obj.info, key)
	return obj, nil
}

func (d Disk) open(ctx context.Context, key string) (*diskObject, error) {
	if !ValidKey(key) {
		return nil, invalid(key)
	}
	root, err := d.root()
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	// only a file Put could have written: a link is not one
	link, err := root.Lstat(key)
	if notFound(err) || (err == nil && (!link.Mode().IsRegular() || !spelledExactly(root, key))) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	file, err := root.Open(key)
	if notFound(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		if err == nil {
			err = ErrNotFound
		}
		return nil, err
	}
	kind, err := sniff(file)
	if err != nil {
		file.Close()
		return nil, err
	}
	return &diskObject{File: file, info: diskInfo(key, info, kind)}, nil
}

func (d Disk) Stat(ctx context.Context, key string) (Info, error) {
	at, err := place(ctx, key)
	if err != nil {
		return Info{}, err
	}
	info, err := d.stat(ctx, at)
	return named(info, key), err
}

func (d Disk) stat(ctx context.Context, key string) (Info, error) {
	obj, err := d.open(ctx, key)
	if err != nil {
		return Info{}, err
	}
	defer obj.Close()
	return obj.Info(), nil
}

func (d Disk) Delete(ctx context.Context, key string) error {
	key, err := place(ctx, key)
	if err != nil {
		return err
	}
	root, err := d.root()
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	// a folder of other keys is no file of this key: nothing to delete, as
	// in a bucket, where "a" and "a/b" are two names
	// nor is the file of a key spelled in another case, which a disk that
	// folds case would hand over
	if at, err := root.Lstat(key); err == nil && (at.IsDir() || !spelledExactly(root, key)) {
		return nil
	}
	if err := root.Remove(key); err != nil && !notFound(err) {
		return err
	}
	// the folders the key leaves empty go with it, so that the name of one
	// is a key again; one that still holds a file refuses, which is the test
	for dir := path.Dir(key); dir != "." && dir != "/"; dir = path.Dir(dir) {
		if root.Remove(dir) != nil {
			break
		}
	}
	return nil
}

type diskObject struct {
	*os.File
	info Info
}

func (o *diskObject) Info() Info { return o.info }

func diskInfo(key string, info fs.FileInfo, kind string) Info {
	mod := info.ModTime()
	return Info{
		Key:         key,
		Size:        info.Size(),
		ModTime:     mod,
		ContentType: kind,
		ETag:        `"` + strconv.FormatInt(info.Size(), 16) + "-" + strconv.FormatInt(mod.UnixNano(), 16) + `"`,
	}
}

// sniff is what the first bytes say the file is, and leaves it at its start
func sniff(file io.ReadSeeker) (string, error) {
	head := make([]byte, 512)
	n, err := io.ReadFull(file, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return "", err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	return http.DetectContentType(head[:n]), nil
}

func notFound(err error) bool {
	return errors.Is(err, fs.ErrNotExist)
}

// dirError names the directory, and on a refused permission the trap a
// container sets: a volume mounted below a directory the image owns is
// created by root, and the app does not run as root. A path that leaves the
// root is said as one, without the path it tried
func dirError(dir string, err error) error {
	if errors.Is(err, fs.ErrPermission) {
		return fmt.Errorf("storage: cannot write to %s: %w (in a container, mount the volume at a directory the image creates for the app's user, not below it)", dir, err)
	}
	return fmt.Errorf("storage: cannot write to %s: %w", dir, err)
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// tooLarge refuses before a byte is read what says it is over the limit
func tooLarge(size, max int64) error {
	if max > 0 && size > max {
		return fmt.Errorf("%w: %d bytes, the limit is %d", ErrTooLarge, size, max)
	}
	return nil
}

// copyBounded copies r into w, and refuses what is more than max or, when
// size is known, other than size. ctx is asked between reads
func copyBounded(ctx context.Context, w io.Writer, r io.Reader, size, max int64) (int64, error) {
	limit := int64(-1)
	if size >= 0 {
		limit = size
	}
	if max > 0 && (limit < 0 || max < limit) {
		limit = max
	}
	src := io.Reader(ctxReader{ctx, r})
	if limit >= 0 && limit < math.MaxInt64 {
		// one past it, so "exactly the limit" and "more" are told apart. The
		// largest limit there is has nothing past it, and bounds nothing
		src = io.LimitReader(src, limit+1)
	}
	n, err := io.Copy(w, src)
	if err != nil {
		return n, err
	}
	if limit >= 0 && n > limit {
		if max > 0 && limit == max {
			return n, fmt.Errorf("%w: more than %d bytes", ErrTooLarge, max)
		}
		return n, fmt.Errorf("%w: more than the %d bytes it was said to be", ErrTooLarge, size)
	}
	if size >= 0 && n != size {
		return n, fmt.Errorf("storage: %d bytes were to be written, %d came", size, n)
	}
	return n, nil
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// spelledExactly is whether the file or folder root holds at name is spelled
// as name is. Always, on a disk that keeps case apart. On one that folds it
// - windows, macos, a mount made so - Avatars/Ada answers for avatars/ada,
// where a bucket has two keys; so there the names of each folder on the way
// are read and compared. Measured on the name itself, not guessed from the
// system: the same name in the other case is the same file, or it is not.
func spelledExactly(root *os.Root, name string) bool {
	swapped := swapCase(name)
	if swapped == name {
		return true
	}
	at, err := root.Lstat(name)
	if err != nil {
		return true
	}
	other, err := root.Lstat(swapped)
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

// swapCase is s with every ascii letter in its other case
func swapCase(s string) string {
	b := []byte(s)
	for i, c := range b {
		switch {
		case 'a' <= c && c <= 'z':
			b[i] = c - 'a' + 'A'
		case 'A' <= c && c <= 'Z':
			b[i] = c - 'A' + 'a'
		}
	}
	return string(b)
}
