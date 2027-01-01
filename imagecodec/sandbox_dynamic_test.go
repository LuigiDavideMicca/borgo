//go:build !nodynamic

package imagecodec

import (
	"testing"

	"github.com/gen2brain/avif"
)

// built without the tag, the decoder says it is shut in exactly when no
// library of the host was loaded: where one was, /_image hands it no bytes of
// another site
func TestAVIFDecoderSaysWhenItIsTheHosts(t *testing.T) {
	hosts := avif.Dynamic() == nil
	if avifSandboxed() == hosts {
		t.Fatalf("a library of the host loaded: %v, and the decoder says it is shut in: %v", hosts, avifSandboxed())
	}
	t.Logf("a libavif of the host is in use on this machine: %v", hosts)
}
