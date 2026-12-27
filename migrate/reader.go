//go:build !borgo_old_reader

package migrate

// oldReader is false in every build but the one that proves the engine's own
// refusal: see reader_old.go
const oldReader = false
