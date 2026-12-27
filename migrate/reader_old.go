//go:build borgo_old_reader

package migrate

// oldReader takes the reader back to where it parted from postgres before the
// reviews: the bodies, the string that goes on after a line end, the E after a
// name, the words cut by Go's rules. No app is built with this tag. The test
// that is (dbtest, the same tag) gives the runner the texts that once ran a
// statement nobody had read, and sees postgres refuse each one - which is the
// proof that the refusal does not lean on the reader being right.
const oldReader = true
