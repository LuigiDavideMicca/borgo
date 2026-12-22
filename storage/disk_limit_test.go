package storage

import (
	"context"
	"math"
	"strings"
	"testing"
)

// the most an int64 holds is a way to say "no limit", and one past it wrapped
// round to a limit below zero: the file was kept empty and nothing was said
func TestPutWithTheLargestLimitKeepsTheFile(t *testing.T) {
	d := Disk{Dir: t.TempDir()}
	info, err := d.Put(context.Background(), "a", strings.NewReader("whole"), -1, PutOptions{Max: math.MaxInt64})
	if err != nil || info.Size != 5 {
		t.Fatalf("kept %d bytes of 5, %v", info.Size, err)
	}
}
