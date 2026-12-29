package borgo

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"sync"

	"golang.org/x/image/draw"
	"golang.org/x/image/webp"
)

// ImageEncoder writes img in one format: quality from 1 to 100, effort from
// 0 (fastest) to 9 (smallest file), as images.ts says them.
type ImageEncoder func(w io.Writer, img image.Image, quality, effort int) error

// ImageDecoder reads the dimensions of a picture of one format, and the
// picture itself.
type ImageDecoder struct {
	Config func(r io.Reader) (image.Config, error)
	Decode func(r io.Reader) (image.Image, error)
	// Magic says whether the first bytes are this format's
	Magic func(head []byte) bool
	// Sandboxed says the decoder cannot reach outside itself whatever bytes
	// it is handed: Go's own code, or code run in a sandbox such as
	// WebAssembly - not a C library of the host. The bytes of another site
	// (runtime.remote of images.ts) are handed to a decoder that says so and
	// to no other; the app's own files are decoded either way. New in 2.0.
	Sandboxed bool
}

var (
	codecsMu      sync.RWMutex
	imageEncoders = map[string]ImageEncoder{}
	imageDecoders = map[string]ImageDecoder{
		// the four borgo reads itself are go's own code
		"jpeg": {Sandboxed: true, Config: jpeg.DecodeConfig, Decode: jpeg.Decode, Magic: func(h []byte) bool { return bytes.HasPrefix(h, []byte("\xff\xd8\xff")) }},
		"png":  {Sandboxed: true, Config: png.DecodeConfig, Decode: png.Decode, Magic: func(h []byte) bool { return bytes.HasPrefix(h, []byte("\x89PNG\r\n\x1a\n")) }},
		// the first frame: gif.Decode stops there, so a gif of a thousand
		// frames costs one
		"gif": {Sandboxed: true, Config: gif.DecodeConfig, Decode: decodeGIF, Magic: func(h []byte) bool {
			return bytes.HasPrefix(h, []byte("GIF87a")) || bytes.HasPrefix(h, []byte("GIF89a"))
		}},
		"webp": {Sandboxed: true, Config: webp.DecodeConfig, Decode: webp.Decode, Magic: func(h []byte) bool {
			return len(h) >= 12 && bytes.Equal(h[:4], []byte("RIFF")) && bytes.Equal(h[8:12], []byte("WEBP"))
		}},
	}
)

// decodeGIF is a gif's first frame in its place on the canvas. gif.Decode
// answers the frame alone, which may cover a part of it, and a picture is
// taken to be as large as its header says: the frame was stretched over it
func decodeGIF(r io.Reader) (image.Image, error) {
	b := bufio.NewReader(r)
	head, err := b.Peek(10)
	if err != nil {
		return nil, err
	}
	canvas := image.Rect(0, 0, int(binary.LittleEndian.Uint16(head[6:])), int(binary.LittleEndian.Uint16(head[8:])))
	frame, err := gif.Decode(b)
	if err != nil || frame.Bounds() == canvas {
		return frame, err
	}
	whole := image.NewRGBA(canvas)
	draw.Draw(whole, frame.Bounds(), frame, frame.Bounds().Min, draw.Src)
	return whole, nil
}

// RegisterImageEncoder makes format one /_image can write, beside the JPEG
// and PNG it writes itself: "avif" or "webp". Package
// github.com/LuigiDavideMicca/borgo/imagecodec/v2 registers both, from an import
// in main.go; an app may register an encoder of its own instead. Called
// before Serve, like Handle: images.ts listing a format no encoder writes
// refuses the boot.
func RegisterImageEncoder(format string, enc ImageEncoder) {
	if format != "avif" && format != "webp" {
		panic(`borgo.RegisterImageEncoder: format is "avif" or "webp" - jpeg and png are written by borgo itself; got "` + format + `"`)
	}
	if enc == nil {
		panic("borgo.RegisterImageEncoder: nil encoder for " + format)
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.RegisterImageEncoder: registered after borgo.Serve: import the codec package from main, or register in init()")
	}
	codecsMu.Lock()
	imageEncoders[format] = enc
	codecsMu.Unlock()
	recordOwner("image encoder", format, "")
}

// RegisterImageDecoder makes format one /_image reads, beside the JPEG, PNG,
// GIF and WebP it reads itself: "avif". Package imagecodec registers it.
func RegisterImageDecoder(format string, dec ImageDecoder) {
	if format != "avif" {
		panic(`borgo.RegisterImageDecoder: format is "avif" - jpeg, png, gif and webp are read by borgo itself; got "` + format + `"`)
	}
	if dec.Config == nil || dec.Decode == nil || dec.Magic == nil {
		panic("borgo.RegisterImageDecoder: Config, Decode and Magic are all needed")
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.RegisterImageDecoder: registered after borgo.Serve: import the codec package from main, or register in init()")
	}
	codecsMu.Lock()
	imageDecoders[format] = dec
	codecsMu.Unlock()
	recordOwner("image decoder", format, "")
}

func imageEncoder(format string) ImageEncoder {
	codecsMu.RLock()
	defer codecsMu.RUnlock()
	return imageEncoders[format]
}

var (
	errNotPicture    = errors.New("not a jpeg, png, gif, webp or avif this server reads")
	errPictureTooBig = errors.New("more pixels than this server decodes")
	// a kind of errNotPicture
	errPictureScans = fmt.Errorf("%w: a jpeg of more than %d scans", errNotPicture, maxJPEGScans)
)

// maxJPEGScans is the most scans a jpeg may have and be decoded. A
// progressive jpeg as an encoder writes it has about ten; the decoder goes
// through every block of the picture for each one, however few bytes the scan
// is, so a file of thirteen-byte scans is minutes of work to the megabyte
const maxJPEGScans = 100

// jpegScans counts the scans of a jpeg by its markers, and stops counting
// past stop: it reads the segments' lengths and walks the entropy-coded
// bytes for the next marker, and decodes nothing
func jpegScans(data []byte, stop int) int {
	scans := 0
	i := 2
	for i+3 < len(data) && scans <= stop {
		if data[i] != 0xff {
			// not at a marker: the file is broken here, and the decoder will say so
			return scans
		}
		marker := data[i+1]
		switch {
		case marker == 0xff:
			// fill
			i++
			continue
		case marker == 0xd9:
			return scans
		case marker == 0x01 || (marker >= 0xd0 && marker <= 0xd8):
			i += 2
			continue
		}
		i += 2 + int(binary.BigEndian.Uint16(data[i+2:]))
		if marker != 0xda {
			continue
		}
		scans++
		// the scan's bytes, to the next marker that is one: ff 00 is a byte
		// of the scan, and the restarts are inside it
		for ; i+1 < len(data); i++ {
			if data[i] == 0xff && data[i+1] != 0x00 && data[i+1] != 0xff && !(data[i+1] >= 0xd0 && data[i+1] <= 0xd7) {
				break
			}
		}
	}
	return scans
}

// pictureDecoder is the format the first bytes are, and what reads it
func pictureDecoder(data []byte) (string, ImageDecoder) {
	head := data
	if len(head) > 32 {
		head = head[:32]
	}
	codecsMu.RLock()
	defer codecsMu.RUnlock()
	for name, d := range imageDecoders {
		if d.Magic(head) {
			return name, d
		}
	}
	return "", ImageDecoder{}
}

// pictureInfo is what a picture's header says
type pictureInfo struct {
	format string
	// as the picture is meant to be seen: a photograph taken with the phone
	// on its side is as tall as it is shown, not as it was stored
	width, height int
	// the EXIF orientation of a jpeg, 1 to 8; 1 for anything else
	orientation int
}

// inspectPicture reads the header and nothing more: a picture past the limits
// is refused here, before a pixel is decoded. A few hundred bytes of PNG can
// say they are 60000 x 60000 and ask for gigabytes when decoded
func inspectPicture(data []byte, maxPixels int64, maxSide int) (pictureInfo, ImageDecoder, error) {
	format, dec := pictureDecoder(data)
	if format == "" {
		return pictureInfo{}, dec, errNotPicture
	}
	if format == "jpeg" && jpegScans(data, maxJPEGScans) > maxJPEGScans {
		return pictureInfo{}, dec, errPictureScans
	}
	cfg, err := safeConfig(dec, data)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return pictureInfo{}, dec, errNotPicture
	}
	info := pictureInfo{format: format, width: cfg.Width, height: cfg.Height, orientation: 1}
	if cfg.Width > maxSide || cfg.Height > maxSide || int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return info, dec, fmt.Errorf("%w: %d x %d", errPictureTooBig, cfg.Width, cfg.Height)
	}
	if format == "jpeg" {
		info.orientation = jpegOrientation(bytes.NewReader(data))
		if info.orientation >= 5 {
			info.width, info.height = info.height, info.width
		}
	}
	return info, dec, nil
}

// a decoder that panics on a hostile file is a refused file, not a dead process
func safeConfig(dec ImageDecoder, data []byte) (cfg image.Config, err error) {
	defer func() {
		if recover() != nil {
			err = errNotPicture
		}
	}()
	return dec.Config(bufio.NewReader(bytes.NewReader(data)))
}

func safeDecode(dec ImageDecoder, data []byte) (img image.Image, err error) {
	defer func() {
		if recover() != nil {
			err = errNotPicture
		}
	}()
	return dec.Decode(bufio.NewReader(bytes.NewReader(data)))
}

// fitWidth is the size a picture of w x h is drawn at to be width wide,
// never larger than it is
func fitWidth(w, h, width int) (int, int) {
	if width >= w {
		return w, h
	}
	return width, max(1, int((int64(h)*int64(width)+int64(w)/2)/int64(w)))
}

// resizePicture draws src width pixels wide (at most its own width), upright
func resizePicture(src image.Image, info pictureInfo, width int) *image.RGBA {
	w, h := fitWidth(info.width, info.height, width)
	// drawn in the orientation it was stored in, then turned: the sides swap
	// for a picture stored on its side
	sw, sh := w, h
	if info.orientation >= 5 {
		sw, sh = h, w
	}
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, sw, sh))
	if b.Dx() == sw && b.Dy() == sh {
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
	} else {
		shrink(dst, src)
	}
	return orient(dst, info.orientation)
}

// orient turns a picture stored as EXIF orientation o says upright
func orient(src *image.RGBA, o int) *image.RGBA {
	if o < 2 || o > 8 {
		return src
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2: // mirrored
				dx, dy = w-1-x, y
			case 3: // upside down
				dx, dy = w-1-x, h-1-y
			case 4: // mirrored upside down
				dx, dy = x, h-1-y
			case 5: // mirrored, on its side
				dx, dy = y, x
			case 6: // turned a quarter to the left: a quarter to the right puts it up
				dx, dy = h-1-y, x
			case 7: // mirrored, on its other side
				dx, dy = h-1-y, w-1-x
			case 8: // turned a quarter to the right
				dx, dy = y, w-1-x
			}
			si := src.PixOffset(x, y)
			di := dst.PixOffset(dx, dy)
			copy(dst.Pix[di:di+4], src.Pix[si:si+4])
		}
	}
	return dst
}

// opaquePicture says whether nothing in the picture can be seen through
func opaquePicture(img *image.RGBA) bool {
	for i := 3; i < len(img.Pix); i += 4 {
		if img.Pix[i] != 0xff {
			return false
		}
	}
	return true
}

// encodePicture writes img as format: "avif" and "webp" through what is
// registered, "jpeg" and "png" by Go's own encoders, which write the pixels
// and their size and nothing else - whatever the original carried, its
// place, its camera and its time, stays with it
func encodePicture(w io.Writer, img *image.RGBA, format string, quality, effort int) error {
	switch format {
	case "jpeg":
		return jpeg.Encode(w, img, &jpeg.Options{Quality: quality})
	case "png":
		level := png.DefaultCompression
		switch {
		case effort <= 0:
			level = png.NoCompression
		case effort <= 3:
			level = png.BestSpeed
		case effort >= 8:
			level = png.BestCompression
		}
		return (&png.Encoder{CompressionLevel: level}).Encode(w, img)
	}
	enc := imageEncoder(format)
	if enc == nil {
		return fmt.Errorf("no encoder for %s is registered", format)
	}
	return enc(w, img, quality, effort)
}

// jpegOrientation finds the orientation in a jpeg's EXIF, in the segments
// before the picture begins; 1 when there is none or it cannot be read.
// At most the first megabyte is looked at.
func jpegOrientation(r io.Reader) int {
	br := bufio.NewReader(io.LimitReader(r, 1<<20))
	var soi [2]byte
	if _, err := io.ReadFull(br, soi[:]); err != nil || soi != [2]byte{0xff, 0xd8} {
		return 1
	}
	for {
		b, err := br.ReadByte()
		if err != nil || b != 0xff {
			return 1
		}
		marker, err := br.ReadByte()
		for err == nil && marker == 0xff {
			marker, err = br.ReadByte()
		}
		if err != nil {
			return 1
		}
		switch {
		case marker == 0xd9 || marker == 0xda: // the end, or the picture itself
			return 1
		case marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7): // no length
			continue
		}
		var size [2]byte
		if _, err := io.ReadFull(br, size[:]); err != nil {
			return 1
		}
		n := int(binary.BigEndian.Uint16(size[:])) - 2
		if n < 0 {
			return 1
		}
		if marker == 0xe1 && n >= 14 {
			seg := make([]byte, n)
			if _, err := io.ReadFull(br, seg); err != nil {
				return 1
			}
			if bytes.HasPrefix(seg, []byte("Exif\x00\x00")) {
				return tiffOrientation(seg[6:])
			}
			continue
		}
		if _, err := br.Discard(n); err != nil {
			return 1
		}
	}
}

// tiffOrientation reads tag 0x0112 of the first directory of an EXIF block
func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(t[2:4]) != 42 {
		return 1
	}
	at := int64(order.Uint32(t[4:8]))
	if at < 8 || at+2 > int64(len(t)) {
		return 1
	}
	count := int64(order.Uint16(t[at : at+2]))
	for i := int64(0); i < count; i++ {
		e := at + 2 + i*12
		if e+12 > int64(len(t)) {
			return 1
		}
		if order.Uint16(t[e:e+2]) != 0x0112 {
			continue
		}
		// a SHORT, held in the first two bytes of the value
		if order.Uint16(t[e+2:e+4]) != 3 {
			return 1
		}
		if o := int(order.Uint16(t[e+8 : e+10])); o >= 1 && o <= 8 {
			return o
		}
		return 1
	}
	return 1
}
