//go:build nodynamic

package imagecodec

import "testing"

// built as borgo build builds it, the decoder is the one inside the binary:
// /_image hands it the bytes of another site
func TestAVIFDecoderIsShutInWithTheTag(t *testing.T) {
	if !avifSandboxed() {
		t.Fatal("built with -tags nodynamic, the avif decoder does not say it runs inside the binary")
	}
}
