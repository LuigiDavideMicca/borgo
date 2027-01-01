package borgo

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

func TestUploadsOpenReadsBackWhatWasSaved(t *testing.T) {
	ctx := context.Background()
	base := t.TempDir()
	for name, u := range map[string]*Uploads{
		"a directory":             {Dir: t.TempDir()},
		"a folder of a directory": {Dir: t.TempDir(), Prefix: "avatars"},
		"a store":                 {Store: storage.Disk{Dir: t.TempDir()}},
		"a folder of a store":     {Store: storage.Disk{Dir: base}, Prefix: "avatars/"},
	} {
		s, err := u.SaveReader("a.txt", strings.NewReader("what was saved"), 100)
		if err != nil {
			t.Fatal(name, err)
		}
		if _, err := u.SaveAs(ctx, s.Key+".640", "", strings.NewReader("smaller"), 100); err != nil {
			t.Fatal(name, err)
		}
		for key, want := range map[string]string{s.Key: "what was saved", s.Key + ".640": "smaller"} {
			o, err := u.Open(ctx, key)
			if err != nil {
				t.Errorf("%s: %v", name, err)
				continue
			}
			got, err := io.ReadAll(o)
			if string(got) != want || err != nil || o.Info().Size != int64(len(want)) {
				t.Errorf("%s: read %q of %d, %v", name, got, o.Info().Size, err)
			}
			o.Close()
		}
		if err := u.Remove(s.Key); err != nil {
			t.Fatal(err)
		}
		if _, err := u.Open(ctx, s.Key); !errors.Is(err, storage.ErrNotFound) {
			t.Errorf("%s: a file removed: %v", name, err)
		}
	}
}

// a key is often what a client sent: whatever Serve answers 404, Open does
// not find
func TestUploadsOpenTakesTheKeysServeTakes(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "secret"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "avatars"), 0o700); err != nil {
		t.Fatal(err)
	}
	key := strings.Repeat("a", 32)
	if err := os.WriteFile(filepath.Join(dir, key), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, u := range []*Uploads{{Dir: dir, Prefix: "avatars"}, {Store: storage.Disk{Dir: dir}, Prefix: "avatars"}} {
		for _, bad := range []string{"", "secret", "../secret", "../" + key, `..\` + key, "/" + key, strings.ToUpper(key), key + ".", key + "./../x", key} {
			if o, err := u.Open(ctx, bad); !errors.Is(err, storage.ErrNotFound) {
				t.Errorf("%q: %v, %v", bad, o, err)
			}
		}
	}
	// the app's own mistake is not a file that is missing
	if _, err := (&Uploads{Dir: dir, Prefix: "../up"}).Open(ctx, key); err == nil || errors.Is(err, storage.ErrNotFound) {
		t.Errorf("a prefix that is none: %v", err)
	}
}

func TestUploadsOpenSaysAStoreThatFails(t *testing.T) {
	refused := errors.New("refused")
	u := &Uploads{Store: failingOpen{err: refused}}
	if _, err := u.Open(context.Background(), strings.Repeat("a", 32)); !errors.Is(err, refused) || errors.Is(err, storage.ErrNotFound) {
		t.Errorf("%v", err)
	}
}

type failingOpen struct {
	storage.Store
	err error
}

func (f failingOpen) Open(context.Context, string) (storage.Object, error) { return nil, f.err }
