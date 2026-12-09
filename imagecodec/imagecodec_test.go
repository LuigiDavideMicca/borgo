package imagecodec

import (
	"bytes"
	"image"
	"image/color"
	"testing"

	"github.com/gen2brain/avif"
	"github.com/gen2brain/webp"
)

func picture() *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, 96, 64))
	for y := 0; y < 64; y++ {
		for x := 0; x < 96; x++ {
			img.Set(x, y, color.RGBA{uint8(x * 2), uint8(y * 3), 120, 255})
		}
	}
	return img
}

func TestEncodersWriteWhatTheirDecodersRead(t *testing.T) {
	var a bytes.Buffer
	if err := encodeAVIF(&a, picture(), 50, 2); err != nil {
		t.Fatal(err)
	}
	if !isAVIF(a.Bytes()[:12]) {
		t.Fatalf("the avif does not begin as one: % x", a.Bytes()[:12])
	}
	cfg, err := avif.DecodeConfig(bytes.NewReader(a.Bytes()))
	if err != nil || cfg.Width != 96 || cfg.Height != 64 {
		t.Errorf("avif read back as %+v, %v", cfg, err)
	}
	var w bytes.Buffer
	if err := encodeWebP(&w, picture(), 75, 4); err != nil {
		t.Fatal(err)
	}
	cfg, err = webp.DecodeConfig(bytes.NewReader(w.Bytes()))
	if err != nil || cfg.Width != 96 || cfg.Height != 64 {
		t.Errorf("webp read back as %+v, %v", cfg, err)
	}
	// effort past either range is clamped, not refused
	if err := encodeWebP(&w, picture(), 75, 9); err != nil {
		t.Error(err)
	}
}

func TestIsAVIF(t *testing.T) {
	for head, want := range map[string]bool{
		"\x00\x00\x00\x1cftypavif": true,
		"\x00\x00\x00\x1cftypavis": true,
		"\x00\x00\x00\x1cftypheic": false,
		"\x00\x00\x00\x1cftyp":     false,
		"RIFF\x00\x00\x00\x00WEBP": false,
	} {
		if got := isAVIF([]byte(head)); got != want {
			t.Errorf("%q: %v", head, got)
		}
	}
}
