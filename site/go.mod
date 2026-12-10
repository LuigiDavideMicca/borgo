module site

go 1.27.4

tool github.com/LuigiDavideMicca/borgo/cmd/borgogen

// the version this app was scaffolded with, the same as borgo-framework in
// package.json: the two halves are released together and must agree.
// `go mod tidy` fetches it and writes go.sum.
require github.com/LuigiDavideMicca/borgo v1.4.1

require (
	golang.org/x/image v0.48.0 // indirect
	golang.org/x/mod v0.43.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/tools v0.53.0 // indirect
)

// to develop against a local borgo checkout instead, uncomment:
// replace github.com/LuigiDavideMicca/borgo => ../path/to/borgo
