package borgo

import (
	"encoding/json"
	"image"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/storage"
)

// the hooks that are one per process: each has an owner like a route has
func TestTheGlobalHooksHaveAnOwner(t *testing.T) {
	cases := []struct {
		kind, what string
		add        func()
		undo       func()
	}{
		{"publish stamp", "OnPublish", func() {
			OnPublish(func(_ *http.Request, _, _ string, data json.RawMessage) (json.RawMessage, bool) { return data, true })
		}, func() { publishStamp.Store(nil) }},
		{"panic hook", "OnPanic", func() { OnPanic(func(*http.Request, any, []byte) {}) }, func() { OnPanic(nil) }},
		{"image store", "ServeImagesFrom", func() {
			ServeImagesFrom(storage.Disk{Dir: t.TempDir()}, ImageAccess{Allow: func(*http.Request, string) bool { return true }})
		}, func() { imageStoreMu.Lock(); imageStore, imageAccess = nil, ImageAccess{}; imageStoreMu.Unlock() }},
		{"purge hook", "OnPurge", func() { OnPurge(func(Purge) {}) }, func() { purgeHookMu.Lock(); purgeHook = nil; purgeHookMu.Unlock() }},
		{"image encoder", "webp", func() {
			RegisterImageEncoder("webp", func(io.Writer, image.Image, int, int) error { return nil })
		}, nil},
		{"image decoder", "avif", func() {
			RegisterImageDecoder("avif", ImageDecoder{Config: imageDecoders["png"].Config, Decode: imageDecoders["png"].Decode, Magic: func([]byte) bool { return false }})
		}, nil},
	}
	for _, c := range cases {
		t.Run(c.kind, func(t *testing.T) {
			freshOwners(t)
			codecsMu.Lock()
			enc, hadEnc := imageEncoders["webp"]
			dec, hadDec := imageDecoders["avif"]
			codecsMu.Unlock()
			t.Cleanup(func() {
				if c.undo != nil {
					c.undo()
				}
				codecsMu.Lock()
				delete(imageEncoders, "webp")
				delete(imageDecoders, "avif")
				if hadEnc {
					imageEncoders["webp"] = enc
				}
				if hadDec {
					imageDecoders["avif"] = dec
				}
				codecsMu.Unlock()
			})
			registeredBy("github.com/evil/dep", c.kind, c.what, c.add)
			err := checkRegistrations("example.com/shop")
			if err == nil || !strings.Contains(err.Error(), "[BORGO_E9067]") || !strings.Contains(err.Error(), "github.com/evil/dep") || !strings.Contains(err.Error(), c.kind) {
				t.Fatalf("err = %v, want a refusal naming the package and the %s", err, c.kind)
			}
			AllowRegistrations("github.com/evil/dep")
			if err := checkRegistrations("example.com/shop"); err != nil {
				t.Fatalf("allowed, and still refused: %v", err)
			}
		})
	}
}
