// Package imagecodec gives /_image its AVIF and WebP encoders, and an AVIF
// decoder, from one import in main.go:
//
//	import _ "github.com/LuigiDavideMicca/borgo/imagecodec/v2"
//
// The codecs are libavif with aom and libwebp, compiled to WebAssembly and run
// inside the Go binary by wazero (through github.com/gen2brain/avif and
// github.com/gen2brain/webp): no cgo, no shared library, nothing installed on
// the host. The binary stays one static file. What that costs, measured on a
// laptop: a 1280-pixel AVIF takes about 2 to 4 seconds and a WebP about 2, and
// an encode holds up to a few hundred megabytes while it runs; /_image makes
// each size once and keeps it, and runs at most a few at a time.
//
// The two libraries would otherwise look for a libavif or a libwebp on the
// host first, and link the binary to the C library to do it: borgo build and
// borgo dev compile with -tags nodynamic, which leaves that path out. A binary
// built some other way should pass the same tag; one built without it says so
// in a line at boot.
package imagecodec

import (
	"image"
	"io"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/gen2brain/avif"
	"github.com/gen2brain/webp"
)

func init() {
	borgo.RegisterImageEncoder("avif", encodeAVIF)
	borgo.RegisterImageEncoder("webp", encodeWebP)
	borgo.RegisterImageDecoder("avif", borgo.ImageDecoder{
		Config: avif.DecodeConfig,
		Decode: func(r io.Reader) (image.Image, error) { return avif.Decode(r) },
		Magic:  isAVIF,
		// with -tags nodynamic the decoder is libavif compiled to WebAssembly
		// and run by wazero; without it, it may be a libavif of the host,
		// which /_image hands no bytes of another site
		Sandboxed: avifSandboxed(),
	})
	warnDynamic()
}

// avifSandboxed is whether AVIF is decoded inside the binary: the library
// says why it has no library of the host, and has one when it says nothing
func avifSandboxed() bool { return avif.Dynamic() != nil }

// effort 0 is the fastest and 9 the smallest file, as images.ts says it;
// aom's speed runs the other way, from 10 to 0
func encodeAVIF(w io.Writer, img image.Image, quality, effort int) error {
	speed := min(max(10-effort, 0), 10)
	return avif.Encode(w, img, avif.Options{Quality: quality, QualityAlpha: quality, Speed: speed, ChromaSubsampling: image.YCbCrSubsampleRatio420})
}

// libwebp's method is 0 to 6
func encodeWebP(w io.Writer, img image.Image, quality, effort int) error {
	return webp.Encode(w, img, webp.Options{Quality: quality, Method: min(max(effort, 0), 6)})
}

// an ISO media file whose brand is avif, or avis for a sequence
func isAVIF(head []byte) bool {
	if len(head) < 12 || string(head[4:8]) != "ftyp" {
		return false
	}
	brand := string(head[8:12])
	return brand == "avif" || brand == "avis"
}
