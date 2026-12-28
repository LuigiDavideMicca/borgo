//go:build race

package dbtest

// the race detector is on: every statement costs many times what it does
const raceOn = true
