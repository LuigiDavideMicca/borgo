package borgo

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

// One store, several kinds of file: each Uploads keeps its own folder of
// it, the keys it hands out do not carry the folder, and nothing of one
// folder is served or removed through another.
func TestUploadsKeepTheirFilesInTheirPrefix(t *testing.T) {
	stores := uploadStores(t)
	stores["dir"] = nil
	for name, store := range stores {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			faces := &Uploads{Store: store, Dir: dir, Prefix: "avatars", Types: []string{"image/png"}}
			files := &Uploads{Store: store, Dir: dir}
			s, err := faces.SaveReader("me.png", bytes.NewReader(pngUpload), 1<<20)
			if err != nil {
				t.Fatal(err)
			}
			if len(s.Key) != 32 {
				t.Fatalf("the key carries the folder: %q", s.Key)
			}
			if store != nil {
				if _, err := store.Stat(context.Background(), "avatars/"+s.Key); err != nil {
					t.Fatalf("not in the folder: %v", err)
				}
				if _, err := store.Stat(context.Background(), s.Key); !errors.Is(err, storage.ErrNotFound) {
					t.Fatalf("at the top of the store too: %v", err)
				}
			} else if _, err := os.Stat(filepath.Join(dir, "avatars", s.Key)); err != nil {
				t.Fatalf("not in the folder: %v", err)
			}
			if w := serveUpload(faces, s, "GET", nil); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), pngUpload) {
				t.Fatalf("served from its folder: %d", w.Code)
			}
			if w := serveUpload(files, s, "GET", nil); w.Code != 404 {
				t.Errorf("served from another folder: %d", w.Code)
			}
			// the trailing slash is the same folder
			faces.Prefix = "avatars/"
			if w := serveUpload(faces, s, "GET", nil); w.Code != 200 {
				t.Errorf("avatars/ is not avatars: %d", w.Code)
			}
			if err := files.Remove(s.Key); err != nil {
				t.Fatal(err)
			}
			if w := serveUpload(faces, s, "GET", nil); w.Code != 200 {
				t.Errorf("removed through another folder: %d", w.Code)
			}
			if err := faces.Remove(s.Key); err != nil {
				t.Fatal(err)
			}
			if w := serveUpload(faces, s, "GET", nil); w.Code != 404 {
				t.Errorf("still served after Remove: %d", w.Code)
			}
		})
	}
}

func TestUploadsRefuseAPrefixThatIsNotAFolder(t *testing.T) {
	for _, p := range []string{"../up", "a/../b", "/abs", "a//b", ".hidden", "Avatars", "a b", `a\b`, "a/./b", strings.Repeat("a", 201)} {
		u := &Uploads{Dir: t.TempDir(), Prefix: p}
		if _, err := u.SaveReader("a.png", bytes.NewReader(pngUpload), 1<<20); err == nil {
			t.Errorf("Prefix %q was taken", p)
		}
		if w := serveUpload(u, Stored{Key: strings.Repeat("a", 32)}, "GET", nil); w.Code != 500 {
			t.Errorf("Prefix %q served: %d", p, w.Code)
		}
		if err := u.Remove(strings.Repeat("a", 32)); err == nil {
			t.Errorf("Prefix %q removed", p)
		}
	}
	for _, p := range []string{"", "thumbs", "thumbs/", "media/thumbs/", "a.b_c-d"} {
		u := &Uploads{Dir: t.TempDir(), Prefix: p}
		if _, err := u.SaveReader("a.png", bytes.NewReader(pngUpload), 1<<20); err != nil {
			t.Errorf("Prefix %q: %v", p, err)
		}
	}
}

// The smaller copy of a picture is kept under the picture's key and a
// suffix: written by SaveAs, served, signed and removed as the picture is,
// and written again whole when it is made again.
func TestUploadsKeepACopyUnderTheFilesKeyAndASuffix(t *testing.T) {
	stores := uploadStores(t)
	stores["dir"] = nil
	for name, store := range stores {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			pictures := &Uploads{Store: store, Dir: t.TempDir(), Types: []string{"image/png"}}
			thumbs := &Uploads{Store: store, Dir: pictures.Dir, Prefix: "thumbs", Types: []string{"image/png"}}
			s, err := pictures.SaveReaderContext(ctx, "cat.png", bytes.NewReader(pngUpload), 1<<20)
			if err != nil {
				t.Fatal(err)
			}
			small := append(append([]byte(nil), pngUpload[:8]...), bytes.Repeat([]byte{1}, 100)...)
			c, err := thumbs.SaveAs(ctx, s.Key+".640", "cat.png", bytes.NewReader(small), 1<<20)
			if err != nil {
				t.Fatal(err)
			}
			if c.Key != s.Key+".640" || c.Type != "image/png" || c.Size != int64(len(small)) || c.Name != "cat.png" {
				t.Fatalf("the copy: %+v", c)
			}
			if w := serveUpload(thumbs, c, "GET", nil); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), small) ||
				w.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatalf("serving the copy: %d %v", w.Code, w.Header())
			}
			// made again: the new bytes, whole
			smaller := append(append([]byte(nil), pngUpload[:8]...), bytes.Repeat([]byte{2}, 40)...)
			if _, err := thumbs.SaveAs(ctx, s.Key+".640", "cat.png", bytes.NewReader(smaller), 1<<20); err != nil {
				t.Fatal(err)
			}
			if w := serveUpload(thumbs, c, "GET", nil); !bytes.Equal(w.Body.Bytes(), smaller) {
				t.Fatalf("written again: %d bytes", w.Body.Len())
			}
			// the same sniffing and limits as Save
			if _, err := thumbs.SaveAs(ctx, s.Key+".160", "x", strings.NewReader("plain text"), 1<<20); !errors.Is(err, ErrUploadType) {
				t.Errorf("a type Types does not list: %v", err)
			}
			if _, err := thumbs.SaveAs(ctx, s.Key+".160", "x", bytes.NewReader(pngUpload), 10); !errors.Is(err, ErrUploadTooLarge) {
				t.Errorf("past its limit: %v", err)
			}
			if w := serveUpload(thumbs, Stored{Key: s.Key + ".160", Type: "image/png"}, "GET", nil); w.Code != 404 {
				t.Errorf("a refused copy was kept: %d", w.Code)
			}
			if err := thumbs.Remove(c.Key); err != nil {
				t.Fatal(err)
			}
			if w := serveUpload(thumbs, c, "GET", nil); w.Code != 404 {
				t.Errorf("removed and served: %d", w.Code)
			}
			if w := serveUpload(pictures, s, "GET", nil); w.Code != 200 {
				t.Errorf("the picture went with its copy: %d", w.Code)
			}
		})
	}
}

func TestUploadsSaveAsTakesOnlyAFilesKeyAndASuffix(t *testing.T) {
	u := &Uploads{Dir: t.TempDir()}
	key := strings.Repeat("ab", 16)
	for _, k := range []string{"", "x", key + ".", key + "..", key + ".640/x", key + "./", key + ".ABC", key + ".a.b", key + "x",
		key + "." + strings.Repeat("a", 17), "../" + key, key + ".640\x00", key[:31] + "g"} {
		if _, err := u.SaveAs(context.Background(), k, "f", bytes.NewReader(pngUpload), 1<<20); err == nil {
			t.Errorf("SaveAs took %q", k)
		}
		if w := serveUpload(u, Stored{Key: k}, "GET", nil); w.Code != 404 {
			t.Errorf("served %q: %d", k, w.Code)
		}
	}
	for _, k := range []string{key, key + ".640", key + ".p-1_x", key + "." + strings.Repeat("z", 16)} {
		if _, err := u.SaveAs(context.Background(), k, "f", bytes.NewReader(pngUpload), 1<<20); err != nil {
			t.Errorf("SaveAs refused %q: %v", k, err)
		}
	}
	if _, err := u.SaveAs(context.Background(), key+".1", "f", nil, 1); !errors.Is(err, ErrNoUpload) {
		t.Errorf("no reader: %v", err)
	}
}

// The context Save is given is the one the store writes with: a client
// that leaves mid-upload ends the write to a bucket
func TestUploadsSaveContextHandsItsContextToTheStore(t *testing.T) {
	type key struct{}
	rec := &ctxStore{Store: storage.Disk{Dir: t.TempDir()}}
	u := &Uploads{Store: rec}
	ctx := context.WithValue(context.Background(), key{}, "this request")
	if _, err := u.SaveContext(ctx, uploadedFile(t, "a.png", "image/png", pngBytes)); err != nil {
		t.Fatal(err)
	}
	if _, err := u.SaveReaderContext(ctx, "a.png", bytes.NewReader(pngUpload), 1<<20); err != nil {
		t.Fatal(err)
	}
	if _, err := u.SaveAs(ctx, strings.Repeat("c", 32)+".1", "a.png", bytes.NewReader(pngUpload), 1<<20); err != nil {
		t.Fatal(err)
	}
	if len(rec.got) != 3 {
		t.Fatalf("%d puts", len(rec.got))
	}
	for i, c := range rec.got {
		if c.Value(key{}) != "this request" {
			t.Errorf("put %d was not given the caller's context", i)
		}
	}
	// and one already over writes nothing
	done, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := (&Uploads{Store: storage.Disk{Dir: t.TempDir()}}).SaveReaderContext(done, "a.png", bytes.NewReader(pngUpload), 1<<20); err == nil {
		t.Error("a write with its context over was kept")
	}
}

type ctxStore struct {
	storage.Store
	got []context.Context
}

func (s *ctxStore) Put(ctx context.Context, key string, r io.Reader, size int64, opts storage.PutOptions) (storage.Info, error) {
	s.got = append(s.got, ctx)
	return s.Store.Put(ctx, key, r, size, opts)
}
