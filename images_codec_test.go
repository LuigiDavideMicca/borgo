package borgo

import (
	"bytes"
	"image"
	"image/color"
	"image/color/palette"
	"image/draw"
	"image/gif"
	"math/rand/v2"
	"testing"

	xdraw "golang.org/x/image/draw"
)

// noise is a picture no smooth filter is kind to: hard edges, and holes to
// see through where alpha is set
func noise(img draw.Image, alpha bool) image.Image {
	random := rand.New(rand.NewPCG(1, 2))
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			c := color.NRGBA{uint8(random.IntN(256)), uint8(x), uint8(y * 3), 255}
			if (x/7+y/5)%3 == 0 {
				c.R, c.G, c.B = 255, 255, 255
			}
			if alpha {
				c.A = uint8(random.IntN(4) * 85)
			}
			img.Set(x, y, c)
		}
	}
	return img
}

func noiseYCbCr(r image.Rectangle) image.Image {
	random := rand.New(rand.NewPCG(3, 4))
	img := image.NewYCbCr(r, image.YCbCrSubsampleRatio420)
	for i := range img.Y {
		img.Y[i] = uint8(random.IntN(256))
	}
	for i := range img.Cb {
		img.Cb[i], img.Cr[i] = uint8(i), uint8(random.IntN(256))
	}
	return img
}

// the pictures are the ones golang.org/x/image/draw makes, which held four
// floats for every column asked for of every row of the original
func TestAPictureIsResizedAsBefore(t *testing.T) {
	at := image.Rect(3, 5, 203, 155)
	for name, src := range map[string]image.Image{
		"jpeg": noiseYCbCr(at), "rgba": noise(image.NewRGBA(at), true), "nrgba": noise(image.NewNRGBA(at), true),
		"gray": noise(image.NewGray(at), false), "sixteen bits": noise(image.NewNRGBA64(at), true),
	} {
		for _, to := range [][2]int{{100, 75}, {64, 48}, {199, 149}, {1, 1}, {200, 1}, {1, 150}, {200, 40}} {
			got, want := image.NewRGBA(image.Rect(0, 0, to[0], to[1])), image.NewRGBA(image.Rect(0, 0, to[0], to[1]))
			shrink(got, src)
			xdraw.CatmullRom.Scale(want, want.Bounds(), src, src.Bounds(), xdraw.Src, nil)
			for i := range want.Pix {
				if d := int(got.Pix[i]) - int(want.Pix[i]); d < -2 || d > 2 {
					t.Fatalf("%s to %v: byte %d is %d, was %d", name, to, i, got.Pix[i], want.Pix[i])
				}
			}
			for i := 0; i < len(got.Pix); i += 4 {
				if a := got.Pix[i+3]; got.Pix[i] > a || got.Pix[i+1] > a || got.Pix[i+2] > a {
					t.Fatalf("%s to %v: a colour past its alpha at %d", name, to, i)
				}
			}
		}
	}
}

func BenchmarkResizeAPhotograph(b *testing.B) {
	src := noiseYCbCr(image.Rect(0, 0, 4032, 3024))
	info := pictureInfo{width: 4032, height: 3024, orientation: 1}
	for _, w := range []struct {
		name string
		to   int
	}{{"to640", 640}, {"to1920", 1920}} {
		b.Run(w.name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				resizePicture(src, info, w.to)
			}
		})
	}
}

// a gif's first frame may cover a part of its canvas: it is drawn in its
// place, with nothing around it, as a browser draws it, and not stretched
func TestAGifFrameSmallerThanItsCanvasKeepsItsPlace(t *testing.T) {
	frame := image.NewPaletted(image.Rect(40, 20, 60, 30), palette.Plan9)
	draw.Draw(frame, frame.Rect, image.NewUniform(color.RGBA{255, 0, 0, 255}), image.Point{}, draw.Src)
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, &gif.GIF{Image: []*image.Paletted{frame}, Delay: []int{0}, Config: image.Config{Width: 100, Height: 100, ColorModel: color.Palette(palette.Plan9)}}); err != nil {
		t.Fatal(err)
	}
	info, dec, err := inspectPicture(b.Bytes(), 1e6, maxImageSide)
	if err != nil {
		t.Fatal(err)
	}
	img, err := safeDecode(dec, b.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	for _, width := range []int{100, 50} {
		out := resizePicture(img, info, width)
		if out.Rect != image.Rect(0, 0, width, width) {
			t.Fatalf("%d wide: %v", width, out.Rect)
		}
		at := func(x, y int) color.RGBA { return out.RGBAAt(x*width/100, y*width/100) }
		if got := at(50, 25); got != (color.RGBA{255, 0, 0, 255}) {
			t.Errorf("%d wide: the middle of the frame is %v", width, got)
		}
		for _, p := range []image.Point{{4, 4}, {50, 60}, {90, 25}, {20, 25}} {
			if got := at(p.X, p.Y); got.A != 0 {
				t.Errorf("%d wide: %v, outside the frame, is %v", width, p, got)
			}
		}
	}
}
