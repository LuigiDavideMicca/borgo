package storage

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

// A bucket keeps Avatars/Ada and avatars/ada as two files. A directory on a
// disk that folds case - windows, macos - has one file for both, and a key
// read, replaced or deleted the file of another. A key is its exact spelling
// on every disk: the other spelling is not found, and where the disk cannot
// keep both, the second Put is a conflict.
func TestAKeyIsItsExactSpellingOnEveryDisk(t *testing.T) {
	d := Disk{Dir: t.TempDir()}
	ctx := context.Background()
	if _, err := d.Put(ctx, "Avatars/Ada", strings.NewReader("x"), 1, PutOptions{}); err != nil {
		t.Fatal(err)
	}
	read := func(key string) string {
		obj, err := d.Open(ctx, key)
		if err != nil {
			return "error: " + err.Error()
		}
		defer obj.Close()
		b, _ := io.ReadAll(obj)
		return string(b)
	}
	for _, other := range []string{"avatars/ada", "Avatars/ada", "avatars/Ada", "AVATARS/ADA"} {
		if _, err := d.Open(ctx, other); !errors.Is(err, ErrNotFound) {
			t.Errorf("Open(%s) of a store that holds Avatars/Ada: %v", other, err)
		}
		if _, err := d.Stat(ctx, other); !errors.Is(err, ErrNotFound) {
			t.Errorf("Stat(%s): %v", other, err)
		}
		if err := d.Delete(ctx, other); err != nil {
			t.Errorf("Delete(%s): %v", other, err)
		}
		if got := read("Avatars/Ada"); got != "x" {
			t.Fatalf("Delete(%s) took Avatars/Ada: %q", other, got)
		}
		// two keys where the disk keeps them apart, a conflict where it cannot:
		// never the first key's file under the second's name
		_, err := d.Put(ctx, other, strings.NewReader("y"), 1, PutOptions{})
		if err != nil && !errors.Is(err, ErrKeyConflict) {
			t.Errorf("Put(%s): %v", other, err)
		}
		if got := read("Avatars/Ada"); got != "x" {
			t.Fatalf("Put(%s) replaced Avatars/Ada: %q", other, got)
		}
		if err == nil {
			if got := read(other); got != "y" {
				t.Errorf("Put(%s) kept, and reads %q", other, got)
			}
		}
	}
}
