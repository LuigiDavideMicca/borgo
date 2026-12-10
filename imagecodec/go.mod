module github.com/LuigiDavideMicca/borgo/imagecodec

go 1.27.4

// borgo's AVIF and WebP codecs, a module of its own so that what it depends
// on - the codecs compiled to WebAssembly, and the runtime that runs them - is
// required by the apps that import it and by nobody else: borgo's own module
// requires no dependency outside the standard library but golang.org/x/image.
// Versions pinned exactly; a bump is a reviewed change of its own
require (
	github.com/LuigiDavideMicca/borgo v1.4.1 // x-release-please-version
	github.com/gen2brain/avif v0.6.0
	github.com/gen2brain/webp v0.6.4
)

require (
	github.com/ebitengine/purego v0.10.1 // indirect
	github.com/tetratelabs/wazero v1.12.0 // indirect
	golang.org/x/image v0.48.0 // indirect
	golang.org/x/sys v0.50.0 // indirect
)

// developed beside the borgo it registers with; ignored where the module is
// required from elsewhere, which resolves borgo at the version above
replace github.com/LuigiDavideMicca/borgo => ../
