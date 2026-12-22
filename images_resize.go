package borgo

import (
	"image"
	"math"

	"golang.org/x/image/draw"
)

// The resizing of /_image: Catmull-Rom, as golang.org/x/image/draw does it
// and with its weights. That one keeps every row of the original, already
// narrowed, until it writes the first of the picture: 185 MB for a
// photograph of 12 million pixels at a width of 1920, in each of four
// workers. The rows one row of the picture is made of are enough, and a
// row is let go once nothing below needs it.

// contribution is what one column or row is made of: weights[i] of the
// original's from+i
type contribution struct {
	from    int
	weights []float32
}

// contributions spreads the filter over size originals for each of the to
func contributions(to, size int) []contribution {
	scale := float64(size) / float64(to)
	// shrinking, the filter is as wide as what it covers
	stretch := max(scale, 1)
	reach := draw.CatmullRom.Support * stretch
	out := make([]contribution, to)
	for i := range out {
		centre := (float64(i)+0.5)*scale - 0.5
		first := max(int(math.Floor(centre-reach)), 0)
		last := min(int(math.Ceil(centre+reach)), size-1)
		weights := make([]float32, 0, last-first+1)
		total := 0.0
		at := func(j int) float64 {
			if t := math.Abs(centre-float64(j)) / stretch; t < draw.CatmullRom.Support {
				return draw.CatmullRom.At(t)
			}
			return 0
		}
		for j := first; j <= last; j++ {
			total += at(j)
		}
		for j := first; j <= last; j++ {
			weights = append(weights, float32(at(j)/total))
		}
		out[i] = contribution{from: first, weights: weights}
	}
	return out
}

// shrink draws the whole of src over the whole of dst
func shrink(dst *image.RGBA, src image.Image) {
	b := src.Bounds()
	w, h := dst.Rect.Dx(), dst.Rect.Dy()
	columns, rows := contributions(w, b.Dx()), contributions(h, b.Dy())
	most := 0
	for _, r := range rows {
		most = max(most, len(r.weights))
	}
	// the last rows of the original that were narrowed, row y at y % most
	kept := make([]float32, most*w*4)
	line := image.NewRGBA(image.Rect(0, 0, b.Dx(), 1))
	sum := make([]float32, w*4)
	next := 0
	for y, row := range rows {
		for next = max(next, row.from); next < row.from+len(row.weights); next++ {
			// one row, as 8 bit premultiplied, whatever it is kept as
			draw.Draw(line, line.Rect, src, image.Pt(b.Min.X, b.Min.Y+next), draw.Src)
			at := next % most * w * 4
			narrow(kept[at:at+w*4], line.Pix, columns)
		}
		clear(sum)
		for i, weight := range row.weights {
			at := (row.from + i) % most * w * 4
			for j, v := range kept[at : at+w*4] {
				sum[j] += v * weight
			}
		}
		out := dst.Pix[y*dst.Stride:][:w*4]
		for j := 0; j < len(out); j += 4 {
			alpha := clampByte(sum[j+3], 255)
			// a colour past its alpha is none: the filter overshoots at an edge
			out[j] = uint8(clampByte(sum[j], alpha))
			out[j+1] = uint8(clampByte(sum[j+1], alpha))
			out[j+2] = uint8(clampByte(sum[j+2], alpha))
			out[j+3] = uint8(alpha)
		}
	}
}

func narrow(out []float32, line []uint8, columns []contribution) {
	for x, c := range columns {
		var r, g, b, a float32
		from := line[c.from*4:][:len(c.weights)*4]
		for i, weight := range c.weights {
			p := from[i*4 : i*4+4 : i*4+4]
			r += float32(p[0]) * weight
			g += float32(p[1]) * weight
			b += float32(p[2]) * weight
			a += float32(p[3]) * weight
		}
		o := out[x*4 : x*4+4 : x*4+4]
		o[0], o[1], o[2], o[3] = r, g, b, a
	}
}

// clampByte rounds v into 0 to most
func clampByte(v float32, most int32) int32 {
	return min(max(int32(v+0.5), 0), most)
}
