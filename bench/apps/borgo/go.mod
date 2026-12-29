module benchborgo

go 1.27.5

require github.com/LuigiDavideMicca/borgo/v2 v2.0.0

require (
	golang.org/x/image v0.49.0 // indirect
	golang.org/x/mod v0.44.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/tools v0.54.0 // indirect
)

// the benchmark measures the borgo in this checkout, not a published release
replace github.com/LuigiDavideMicca/borgo/v2 => ../../..

tool github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen
