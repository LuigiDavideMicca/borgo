module intarsio-devfixture

go 1.27.5

tool github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen

require github.com/LuigiDavideMicca/borgo/v2 v2.0.0

require (
	golang.org/x/image v0.49.0 // indirect
	golang.org/x/mod v0.44.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/tools v0.54.0 // indirect
)

// the spec copies the app to examples/tasks/borgo-*/, three levels under the repo
replace github.com/LuigiDavideMicca/borgo/v2 => ../../..
