module {{name}}

go 1.27.0

tool github.com/LuigiDavideMicca/borgo/cmd/borgogen

// the version this app was scaffolded with, the same as borgo-framework in
// package.json: the two halves are released together and must agree.
// `go mod tidy` fetches it and writes go.sum.
require github.com/LuigiDavideMicca/borgo {{goVersion}}

// to develop against a local borgo checkout instead, uncomment:
// replace github.com/LuigiDavideMicca/borgo => ../path/to/borgo
